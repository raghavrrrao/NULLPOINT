import { createServer, type IncomingMessage, type Server as HttpServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

import {
  MAX_FRAME_BYTES,
  MAX_PLAYERS_PER_ROOM,
  PROTOCOL_VERSION,
  ReasonCode,
  SIM_HZ,
  SNAPSHOT_FLAG_FULL,
  ServerMessageType,
  closeCodeFor,
  createLogger,
} from "@nullpoint/shared";

import { deliversTo, type CombatDiagnostics } from "../combat/CombatSystem.ts";
import { DEFAULT_ALLOWED_ORIGINS, isLoopbackHost } from "../config/index.ts";
import { Room, type RoomDiagnostics } from "../rooms/Room.ts";
import { monotonicClock, type Clock } from "../sim/clock.ts";
import { TickLoop } from "../sim/tickLoop.ts";
import type { ServerWorld } from "../sim/world.ts";
import { handleHttpRequest, type HealthReport } from "./health.ts";
import { RESUME_GRACE_MS, ResumeTokens } from "./resumption.ts";
import { Session, type Admission } from "./session.ts";

const log = createLogger("net");

const SIM_DT_MS = 1000 / SIM_HZ;
/** Longest catch-up a single wake-up may perform, ms. */
const MAX_CATCHUP_MS = 250;
/** Window the health endpoint's achieved tick rate is measured over, ms. */
const RATE_WINDOW_MS = 1000;
/** No `C_HELLO` within this window closes the connection (§3, code 9). */
export const HANDSHAKE_TIMEOUT_MS = 5000;
/** No traffic for this long after the handshake closes the connection (§3, code 10). */
export const IDLE_TIMEOUT_MS = 10_000;

/**
 * Largest frame the transport will buffer at all, bytes.
 *
 * `ws` assembles a whole message in memory before handing it over, and its
 * default ceiling is 100 MiB — so without this, one hostile frame costs that
 * much memory before §6 step 2 ever sees it. Above `MAX_FRAME_BYTES` so that
 * ordinary oversize frames still reach the protocol layer and get the
 * documented `S_REJECT` + 4006; anything past this cap is cut off by `ws`
 * itself with the standard 1009 ("message too big"). `NETWORK_PROTOCOL.md` §6.
 */
export const TRANSPORT_MAX_PAYLOAD_BYTES = 8 * MAX_FRAME_BYTES;

/** `ws` error code raised when a frame exceeds `maxPayload`. */
const WS_ERR_TOO_LARGE = "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH";
/**
 * The close code a browser sends as its page closes, reloads or navigates away
 * (RFC 6455 §7.4.1, "going away") — even a page that had no chance to say
 * goodbye. A lost link arrives as 1006 instead, a silent one as the idle
 * timeout: only those are worth holding the player for (§3.1).
 */
const GOING_AWAY = 1001;

/**
 * Default ceiling on simultaneous WebSocket connections, identified or not.
 *
 * The room admits `MAX_PLAYERS_PER_ROOM`; the headroom is for connections still
 * handshaking or being refused. Without a ceiling, unidentified sockets — each
 * held for up to the 5 s handshake window — are free to open, and reconnecting
 * resets every per-connection rate limit.
 */
export const DEFAULT_MAX_CONNECTIONS = MAX_PLAYERS_PER_ROOM * 4;

/**
 * Plain-HTTP timeouts, ms. Node's defaults (60 s for headers, 300 s for a
 * request) let a client hold a socket open by sending a request slowly; the
 * only HTTP this server serves is a small health report.
 */
const HTTP_HEADERS_TIMEOUT_MS = 5_000;
const HTTP_REQUEST_TIMEOUT_MS = 10_000;

interface Connection {
  readonly socket: WebSocket;
  readonly session: Session;
  readonly openedAtMs: number;
  lastReceivedMs: number;
}

export interface GameServerOptions {
  /** `0` asks the OS for a free port; `ready()` reports the one chosen. */
  readonly port: number;
  /** Interface to bind. Defaults to `127.0.0.1` — loopback only. */
  readonly host?: string;
  readonly devAuth: boolean;
  /**
   * Exact `Origin` values a browser may connect from. A WebSocket handshake
   * carrying any other `Origin` is refused with 403 before a socket exists.
   */
  readonly allowedOrigins?: readonly string[];
  /** Defaults to `DEFAULT_MAX_CONNECTIONS`. */
  readonly maxConnections?: number;
  /** Defaults to the monotonic clock. Tests inject one they control. */
  readonly clock?: Clock;
  /** How long a dropped player is kept to be resumed, ms. Defaults to `RESUME_GRACE_MS`. */
  readonly resumeGraceMs?: number;
}

/**
 * The transport and the authoritative clock.
 *
 * One HTTP server carries both the WebSocket upgrade and the health endpoint,
 * so the game has a single port. Everything time-dependent — the tick loop, the
 * rate limits, the handshake and idle timeouts, the timestamps sent to clients
 * — reads one injected monotonic clock. The interval timer only decides *when
 * to look*; what happens is decided by elapsed clock time, so a client's frame
 * rate, a stalled client, or a jittery timer cannot change how fast the world
 * runs or when a connection expires.
 */
export class GameServer {
  private readonly http: HttpServer;
  private readonly wss: WebSocketServer;
  private readonly room: Room;
  private readonly connections = new Map<WebSocket, Connection>();
  private readonly resumeTokens: ResumeTokens;
  private readonly devAuth: boolean;
  private readonly clock: Clock;
  private readonly startedAtMs: number;
  private readonly loop: TickLoop;
  private readonly listening: Promise<number>;
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly maxConnections: number;
  /** Bound to loopback, so a `Host` that is not a loopback name means DNS rebinding. */
  private readonly loopbackOnly: boolean;

  private timer: NodeJS.Timeout | null = null;
  /** Upgrades accepted but not yet turned into a `connection` event. */
  private pendingUpgrades = 0;
  /** Set when a tick throws; the server then refuses all traffic (see `failSafe`). */
  private failure: string | null = null;

  constructor(world: ServerWorld, options: GameServerOptions) {
    this.room = new Room(world);
    this.resumeTokens = new ResumeTokens(options.resumeGraceMs ?? RESUME_GRACE_MS);
    this.devAuth = options.devAuth;
    this.clock = options.clock ?? monotonicClock;
    this.startedAtMs = this.clock.now();
    this.loop = new TickLoop(this.startedAtMs, {
      hz: SIM_HZ,
      maxCatchUpMs: MAX_CATCHUP_MS,
      rateWindowMs: RATE_WINDOW_MS,
    });

    this.allowedOrigins = new Set((options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS).map(normaliseOrigin));
    this.maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
    const host = options.host ?? "127.0.0.1";
    this.loopbackOnly = isLoopbackHost(host);

    this.http = createServer((request, response) => {
      if (this.loopbackOnly && !isLoopbackHostHeader(request.headers.host)) {
        response.writeHead(421, { "Content-Length": 0, Connection: "close" }).end();
        return;
      }
      handleHttpRequest(request, response, () => this.health());
    });
    this.http.headersTimeout = HTTP_HEADERS_TIMEOUT_MS;
    this.http.requestTimeout = HTTP_REQUEST_TIMEOUT_MS;

    // `noServer`: upgrades are inspected here first, so a refused browser never
    // gets as far as a WebSocket.
    this.wss = new WebSocketServer({ noServer: true, maxPayload: TRANSPORT_MAX_PAYLOAD_BYTES });
    this.http.on("upgrade", (request: IncomingMessage, socket: Socket, head: Buffer) => {
      this.onUpgrade(request, socket, head);
    });

    this.wss.on("connection", (socket) => this.onConnection(socket));
    this.wss.on("error", (error) => log.error(`websocket server error: ${error.message}`));
    this.http.on("error", (error) => log.error(`http server error: ${error.message}`));

    this.listening = new Promise<number>((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(options.port, host, () => {
        const port = (this.http.address() as AddressInfo).port;
        log.info(`listening on ws://${host}:${port} (map ${this.room.map.id}), health at /health`);
        if (!this.loopbackOnly) log.warn(`bound to ${host}: reachable from other machines`);
        resolve(port);
      });
    });
  }

  /**
   * Admission control for a WebSocket handshake, before `ws` sees it.
   *
   * **Origin.** A browser always sends `Origin` on a WebSocket handshake and page
   * script cannot change or remove it, so this is what stops an arbitrary web
   * page the developer happens to have open from joining the game — including
   * one that has DNS-rebound its own name to 127.0.0.1, since its `Origin` stays
   * its own. A request with no `Origin` is not a browser: a native client could
   * claim any `Origin` anyway, so it is admitted and left to the protocol's own
   * checks. `null` (sandboxed frames, `file:`) is refused like any other unlisted
   * origin.
   */
  private onUpgrade(request: IncomingMessage, socket: Socket, head: Buffer): void {
    socket.on("error", () => socket.destroy());

    if (this.failure !== null) {
      refuseUpgrade(socket, 503, "Service Unavailable");
      return;
    }
    const origin = request.headers.origin;
    if (origin !== undefined && !this.allowedOrigins.has(normaliseOrigin(origin))) {
      log.warn(`refused a WebSocket from origin ${JSON.stringify(origin.slice(0, 100))}`);
      refuseUpgrade(socket, 403, "Forbidden");
      return;
    }
    if (this.connections.size + this.pendingUpgrades >= this.maxConnections) {
      log.warn(`refused a WebSocket: ${this.maxConnections} connections already open`);
      refuseUpgrade(socket, 503, "Service Unavailable");
      return;
    }

    this.pendingUpgrades += 1;
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this.pendingUpgrades -= 1;
      this.wss.emit("connection", ws, request);
    });
  }

  /** Resolves with the bound port once the server is accepting connections. */
  ready(): Promise<number> {
    return this.listening;
  }

  get diagnostics(): RoomDiagnostics & { connections: number; suspended: number } {
    return {
      ...this.room.diagnostics,
      connections: this.connections.size,
      suspended: this.resumeTokens.suspendedCount,
    };
  }

  /** In-process only: never on `/health`, which says nothing about players. */
  get combatDiagnostics(): CombatDiagnostics {
    return this.room.combatDiagnostics;
  }

  /** Measured, not configured, tick rate — see `TickLoop.measuredHz`. */
  get measuredTickHz(): number {
    return this.loop.measuredHz;
  }

  health(): HealthReport {
    const room = this.room.diagnostics;
    return {
      status: this.failure === null ? "ok" : "failed",
      protocolVersion: PROTOCOL_VERSION,
      uptimeSeconds: Math.max(0, this.clock.now() - this.startedAtMs) / 1000,
      simHz: SIM_HZ,
      measuredTickHz: this.loop.measuredHz,
      tick: room.tick,
      // One room per process until room discovery is decided (Q14).
      rooms: 1,
      players: room.players,
      connections: this.connections.size,
      lastTickMs: room.lastTickMs,
      worstTickMs: room.worstTickMs,
      droppedMs: this.loop.droppedMs,
    };
  }

  /**
   * Server time for the wire: integer milliseconds since start (`CLAUDE.md` §5).
   * Relative to start so it fits the protocol's `u32` for ~49 days of uptime.
   */
  private serverTimeMs(): number {
    return Math.floor(this.clock.now() - this.startedAtMs);
  }

  private onConnection(socket: WebSocket): void {
    socket.binaryType = "nodebuffer";
    const now = this.clock.now();

    const session = new Session(
      this.room,
      {
        onHandshake: (requestedName, resumeToken, nowMs) => this.admit(requestedName, resumeToken, nowMs),
        onLeave: (reason) => this.removeConnection(socket, reason),
      },
      this.devAuth,
      now,
    );

    const connection: Connection = { socket, session, openedAtMs: now, lastReceivedMs: now };
    this.connections.set(socket, connection);

    socket.on("message", (data, isBinary) => this.onMessage(connection, data, isBinary));
    socket.on("close", (code) => this.removeConnection(socket, ReasonCode.Normal, code === GOING_AWAY));
    socket.on("error", (error: Error & { code?: string }) => {
      // `ws` has already closed the socket with 1009 for an over-cap frame;
      // this only records why, so the room is told the right reason.
      if (error.code === WS_ERR_TOO_LARGE) {
        log.warn("frame over the transport cap");
        this.removeConnection(socket, ReasonCode.MessageTooLarge);
        return;
      }
      log.warn(`socket error: ${error.message}`);
      this.removeConnection(socket, ReasonCode.InternalError);
    });
  }

  private onMessage(connection: Connection, data: unknown, isBinary: boolean): void {
    const { socket, session } = connection;
    if (!this.connections.has(socket)) return;

    // §6 step 1: text frames are not part of this protocol.
    if (!isBinary) {
      this.closeWith(socket, ReasonCode.ProtocolError);
      return;
    }

    const now = this.clock.now();
    connection.lastReceivedMs = now;

    try {
      const wasIdentified = session.identified;
      const action = session.handleFrame(toBytes(data), now, this.serverTimeMs());
      for (const frame of action.send) this.send(socket, frame);
      if (action.close !== undefined) {
        socket.close(action.close.code);
        this.removeConnection(socket, action.close.reason);
        return;
      }
      // After the welcome has gone out, so §3's order holds on the wire:
      // S_WELCOME, then the roster, then snapshots.
      if (!wasIdentified && session.identified) this.announceJoin(connection, session.resumed);
    } catch (error) {
      // The session is written not to throw. If it ever does, that is a server
      // fault: close this one connection cleanly rather than let it reach the
      // process (§6: "never a crash").
      log.error(`frame handling failed: ${error instanceof Error ? error.message : String(error)}`);
      this.closeWith(socket, ReasonCode.InternalError);
    }
  }

  /**
   * Takes back the suspended player a resume token names, or failing that
   * admits a new one; `null` when the room is full (§3.1).
   */
  private admit(requestedName: string, resumeToken: Uint8Array | undefined, nowMs: number): Admission | null {
    const resumed = this.resumeTokens.claim(resumeToken, nowMs);
    if (resumed !== null && this.room.resumePlayer(resumed, nowMs) !== undefined) {
      return { playerId: resumed, resumed: true, resumeToken: this.resumeTokens.issue(resumed) };
    }
    if (this.room.isFull) return null;
    const playerId = this.room.addPlayer(requestedName, nowMs).playerId;
    return { playerId, resumed: false, resumeToken: this.resumeTokens.issue(playerId) };
  }

  /**
   * Tears a connection down exactly once.
   *
   * Idempotent because it is reached from several directions — a protocol
   * rejection, a socket close and a socket error can all fire for the same
   * connection, and a player must not be removed from the room twice.
   *
   * A connection that simply ended — the transport was lost, or went silent
   * past the idle timeout — without saying goodbye leaves its player
   * **suspended** for the client to resume (§3.1): that is how a browser that
   * froze or dropped its connection for a while finds itself where it was. A
   * goodbye, a page the browser closed (`pageClosed`), a refusal of anything
   * the client sent, or the server stopping removes the player at once.
   */
  private removeConnection(socket: WebSocket, reason: ReasonCode, pageClosed = false): void {
    const connection = this.connections.get(socket);
    if (connection === undefined) return;
    this.connections.delete(socket);

    const session = connection.session;
    const playerId = session.id;
    if (playerId === 0) return;
    const resumable =
      session.identified &&
      !session.leftGracefully &&
      !pageClosed &&
      (reason === ReasonCode.Normal || reason === ReasonCode.Timeout);
    if (resumable) {
      this.resumeTokens.suspend(playerId, this.clock.now());
      this.room.suspendPlayer(playerId);
      return;
    }
    this.dropPlayer(playerId, reason);
  }

  /** Removes a player for good and tells everyone. */
  private dropPlayer(playerId: number, reason: ReasonCode): void {
    this.resumeTokens.forget(playerId);
    this.room.removePlayer(playerId);
    this.broadcast(Session.frame({ type: ServerMessageType.PlayerLeave, playerId, reasonCode: reason }));
  }

  /**
   * Introduces a newly identified player: to them, everyone present — themselves
   * included, so they learn their own validated name — and them to everyone
   * else (§5.5). A resumed player was never announced as gone, so only they
   * are sent the roster.
   */
  private announceJoin(connection: Connection, resumed: boolean): void {
    const newcomer = this.room.getPlayer(connection.session.id);
    if (newcomer === undefined) return;
    for (const player of this.room.players()) {
      this.send(
        connection.socket,
        Session.frame({ type: ServerMessageType.PlayerJoin, playerId: player.playerId, displayName: player.displayName }),
      );
    }
    if (resumed) return;
    const frame = Session.frame({
      type: ServerMessageType.PlayerJoin,
      playerId: newcomer.playerId,
      displayName: newcomer.displayName,
    });
    for (const other of this.connections.values()) {
      if (other !== connection && other.session.identified) this.send(other.socket, frame);
    }
  }

  private closeWith(socket: WebSocket, reason: ReasonCode): void {
    try {
      this.send(socket, Session.frame({ type: ServerMessageType.Reject, reasonCode: reason, detail: "" }));
      socket.close(closeCodeFor(reason));
    } finally {
      this.removeConnection(socket, reason);
    }
  }

  private send(socket: WebSocket, frame: Uint8Array): void {
    if (socket.readyState !== socket.OPEN) return;
    socket.send(frame, { binary: true });
  }

  /** To identified players only: a connection still handshaking is not in the room. */
  private broadcast(frame: Uint8Array): void {
    for (const connection of this.connections.values()) {
      if (connection.session.identified) this.send(connection.socket, frame);
    }
  }

  start(): void {
    if (this.timer !== null) return;
    // Woken more often than the tick rate so the accumulator rarely has to
    // consume more than one step, which keeps tick spacing even.
    this.timer = setInterval(() => this.pump(), Math.floor(SIM_DT_MS / 2));
  }

  /** One wake-up: expire stale connections, then run whatever steps are due. */
  private pump(): void {
    try {
      const now = this.clock.now();
      this.expireConnections(now);
      this.loop.advance(now, () => {
        this.room.tickOnce(this.serverTimeMs());
        this.sendCombatEvents();
        if (this.room.shouldSnapshot()) this.broadcastSnapshot();
      });
    } catch (error) {
      this.failSafe(error);
    }
  }

  /**
   * A tick threw: the world may be half-advanced, so it is not advanced again.
   *
   * Nothing a client sends is known to reach this — it would be a server bug,
   * such as a simulation value the encoder refuses. Rather than let the
   * exception end the process, the loop stops, every player is closed with
   * `REASON_INTERNAL_ERROR`, new connections are refused, and `/health` reports
   * `failed` with a 503 so the fault is visible rather than silent.
   */
  private failSafe(error: unknown): void {
    if (this.failure !== null) return;
    this.failure = error instanceof Error ? error.message : String(error);
    log.error(`simulation failed; refusing all traffic: ${this.failure}`);
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const connection of [...this.connections.values()]) {
      this.closeWith(connection.socket, ReasonCode.InternalError);
    }
  }

  /** §3: the handshake and idle timeouts, and §3.1's grace, judged on clock time. */
  private expireConnections(now: number): void {
    for (const playerId of this.resumeTokens.expire(now)) {
      log.info(`player ${playerId} was not resumed in time`);
      this.dropPlayer(playerId, ReasonCode.Timeout);
    }
    for (const connection of [...this.connections.values()]) {
      if (!connection.session.identified) {
        if (now - connection.openedAtMs >= HANDSHAKE_TIMEOUT_MS) {
          log.warn("handshake timeout");
          this.closeWith(connection.socket, ReasonCode.HandshakeTimeout);
        }
      } else if (now - connection.lastReceivedMs >= IDLE_TIMEOUT_MS) {
        log.warn(`player ${connection.session.id} idle timeout`);
        this.closeWith(connection.socket, ReasonCode.Timeout);
      }
    }
  }

  /**
   * The tick's combat events, each to the players §5.7 sends it to, ahead of
   * the tick's snapshot. A suspended player has no connection and is sent
   * nothing; the snapshots they get on resuming carry their health.
   */
  private sendCombatEvents(): void {
    for (const { to, event } of this.room.drainCombatEvents()) {
      const frame = Session.frame({ type: ServerMessageType.Combat, event });
      for (const connection of this.connections.values()) {
        const session = connection.session;
        if (session.identified && deliversTo(to, session.id)) this.send(connection.socket, frame);
      }
    }
  }

  /** One snapshot per client: baseline and `ackInputSequence` are per recipient. */
  private broadcastSnapshot(): void {
    const snapshots = this.room.buildSnapshots(this.serverTimeMs(), this.clock.now());
    for (const connection of this.connections.values()) {
      const snapshot = snapshots.get(connection.session.id);
      if (snapshot === undefined) continue;
      const frame = Session.frame(snapshot);
      this.room.recordSnapshotBytes(frame.byteLength, (snapshot.flags & SNAPSHOT_FLAG_FULL) !== 0);
      this.send(connection.socket, frame);
    }
  }

  async stop(): Promise<void> {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const connection of [...this.connections.values()]) {
      this.send(
        connection.socket,
        Session.frame({
          type: ServerMessageType.Reject,
          reasonCode: ReasonCode.ServerShutdown,
          detail: "server stopping",
        }),
      );
      connection.socket.close(closeCodeFor(ReasonCode.ServerShutdown));
      this.removeConnection(connection.socket, ReasonCode.ServerShutdown);
    }
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    // `wss` in `noServer` mode does not own the HTTP server; plain HTTP
    // keep-alive sockets would otherwise hold the process open.
    this.http.closeAllConnections();
    await new Promise<void>((resolve) => this.http.close(() => resolve()));
  }
}

/** `ws` hands over a Buffer, an ArrayBuffer or an array of Buffers. */
function toBytes(data: unknown): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data as Buffer[]));
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  return new Uint8Array(0);
}

/** Origins compare case-insensitively on scheme and host, and never with a trailing slash. */
function normaliseOrigin(origin: string): string {
  return origin.trim().toLowerCase().replace(/\/+$/, "");
}

/**
 * True when an HTTP `Host` header names this machine. A loopback-bound server
 * receiving any other name is being reached through DNS rebinding — a page that
 * pointed its own hostname at 127.0.0.1 to read local responses.
 */
function isLoopbackHostHeader(host: string | undefined): boolean {
  if (host === undefined) return false;
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : (host.split(":")[0] ?? "");
  return name === "localhost" || name === "127.0.0.1" || name === "[::1]";
}

function refuseUpgrade(socket: Socket, status: number, text: string): void {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
