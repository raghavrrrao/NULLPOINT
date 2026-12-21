import {
  ClientMessageType,
  PING_INTERVAL_MS,
  ServerMessageType,
  WELCOME_FLAG_RESUMED,
  createLogger,
  sanitizeDisplayName,
  fallbackDisplayName,
  type InputCommand,
  type PlayerSnapshotState,
  type ServerMessage,
  type SnapshotMessage,
  type WelcomeMessage,
} from "@nullpoint/shared";

import { CommandStream } from "./CommandStream.ts";
import { Connection, type SocketFactory, type Timers } from "./Connection.ts";
import { EntityInterpolator } from "./Interpolator.ts";
import { NetClock } from "./NetClock.ts";
import { RateMeter } from "./NetStats.ts";
import { ReconnectPolicy, describeReason, type CloseInfo } from "./ReconnectPolicy.ts";
import { SnapshotReceiver, type SnapshotReceiverStats } from "./SnapshotReceiver.ts";

const log = createLogger("net");

export const NetStatus = {
  Connecting: "connecting",
  Connected: "connected",
  Reconnecting: "reconnecting",
  /** Final: no further attempt will be made. */
  Disconnected: "disconnected",
} as const;
export type NetStatus = (typeof NetStatus)[keyof typeof NetStatus];

/**
 * What the game hears from the session, always from inside {@link
 * NetworkSession.pump} — so on the game's own loop, at a tick boundary, never
 * from a socket callback in the middle of a frame.
 */
export interface NetworkListener {
  /** A connection reached `S_WELCOME`. Everything predicted before it is void. */
  onSessionStart(playerId: number): void;
  /** The connection was lost; the session will try again unless told it may not. */
  onSessionEnd(): void;
  onPlayerJoin(playerId: number, displayName: string): void;
  onPlayerLeave(playerId: number): void;
  /** The server's state for the local player, and the newest command it reflects. */
  onLocalState(ackInputSequence: number, state: PlayerSnapshotState): void;
}

export interface RemoteEntry {
  readonly playerId: number;
  /** Sanitised again on receipt; rendered only as text. */
  readonly displayName: string;
  readonly interpolator: EntityInterpolator;
}

/**
 * Where the session keeps its resume token (`NETWORK_PROTOCOL.md` §3.1). In
 * the browser that is the tab's `sessionStorage`, so the token outlives a
 * reload — or the browser discarding the tab — but never reaches another tab.
 */
export interface ResumeTokenStore {
  load(): Uint8Array | null;
  save(token: Uint8Array): void;
  clear(): void;
}

export interface NetworkSessionOptions {
  readonly url: string;
  /** Development auth: doubles as the requested display name. */
  readonly token: string;
  readonly createSocket: SocketFactory;
  readonly timers: Timers;
  /** Local monotonic time, ms. */
  readonly now: () => number;
  readonly random?: () => number;
  /**
   * The map the client has already built. A server running any other map is
   * refused at the first welcome, as a map change is on a reconnect.
   */
  readonly mapId?: string;
  /** Keeps the resume token between connections and page loads. Without one, only between connections. */
  readonly resumeStore?: ResumeTokenStore;
}

export interface NetDiagnostics {
  readonly status: NetStatus;
  readonly statusDetail: string;
  readonly playerId: number;
  readonly mapId: string;
  readonly connections: number;
  /** Connections that took back this client's player rather than joining as a new one. */
  readonly resumes: number;
  readonly reconnectAttempts: number;
  readonly nextAttemptInMs: number;
  readonly rttMs: number;
  readonly latestRttMs: number;
  readonly jitterMs: number;
  readonly snapshotJitterMs: number;
  readonly interpolationDelayMs: number;
  readonly bytesInPerSecond: number;
  readonly bytesOutPerSecond: number;
  readonly snapshotsPerSecond: number;
  readonly inputsPerSecond: number;
  readonly totalBytesIn: number;
  readonly totalBytesOut: number;
  readonly snapshots: SnapshotReceiverStats;
  readonly ackTick: number;
  readonly latestSequence: number;
  readonly droppedCommands: number;
  readonly players: readonly { readonly id: number; readonly name: string; readonly local: boolean }[];
}

type QueuedEvent =
  | { readonly kind: "start"; readonly playerId: number }
  | { readonly kind: "end" }
  | { readonly kind: "join"; readonly playerId: number; readonly name: string }
  | { readonly kind: "leave"; readonly playerId: number }
  | { readonly kind: "local"; readonly ack: number; readonly state: PlayerSnapshotState };

/**
 * The client's whole network session: one connection at a time, reconnecting
 * when the policy allows, and everything derived from what the server sends.
 *
 * Measurements (round trip, snapshot arrival, bandwidth) are taken when a
 * message arrives, because that is when they are true. Anything that changes
 * the game — players joining and leaving, the authoritative state of the local
 * player — is queued and handed over in {@link pump}, on the game's loop.
 *
 * No DOM and no Three.js: the socket, the timers, the clock and the randomness
 * are all injected, so the whole session runs in Node against a real server.
 */
export class NetworkSession {
  private readonly options: NetworkSessionOptions;
  private readonly policy: ReconnectPolicy;
  private readonly clock = new NetClock();
  private readonly receiver = new SnapshotReceiver();
  private readonly commands = new CommandStream();
  private readonly inbound = new RateMeter();
  private readonly outbound = new RateMeter();
  private readonly snapshotRate = new RateMeter();
  private readonly inputRate = new RateMeter();

  private readonly remoteEntries = new Map<number, RemoteEntry>();
  private readonly names = new Map<number, string>();
  private readonly queue: QueuedEvent[] = [];
  private listener: NetworkListener | null = null;

  private connection: Connection | null = null;
  private pingTimer: unknown = null;
  private lastPingAtMs = Number.NEGATIVE_INFINITY;
  private resumeToken: Uint8Array | null;
  private resumes = 0;
  private retryTimer: unknown = null;
  private retryAtMs = 0;
  private stopped = false;

  private currentStatus: NetStatus = NetStatus.Connecting;
  private detail = "";
  private localId = 0;
  private map = "";
  private established = 0;

  private resolveFirst: ((welcome: WelcomeMessage) => void) | null = null;
  private rejectFirst: ((error: Error) => void) | null = null;
  private readonly firstWelcome: Promise<WelcomeMessage>;

  constructor(options: NetworkSessionOptions) {
    this.options = options;
    this.policy = new ReconnectPolicy(options.random);
    this.resumeToken = options.resumeStore?.load() ?? null;
    this.firstWelcome = new Promise<WelcomeMessage>((resolve, reject) => {
      this.resolveFirst = resolve;
      this.rejectFirst = reject;
    });
    // A rejection nobody awaited yet must not surface as unhandled.
    this.firstWelcome.catch(() => undefined);
  }

  /**
   * Connects, retrying per the policy. Resolves with the first welcome, or
   * rejects if the server refuses this client in a way retrying cannot fix —
   * including running a map other than {@link NetworkSessionOptions.mapId}.
   */
  start(): Promise<WelcomeMessage> {
    if (this.connection === null && this.retryTimer === null && !this.stopped) this.connect();
    return this.firstWelcome;
  }

  setListener(listener: NetworkListener): void {
    this.listener = listener;
  }

  get status(): NetStatus {
    return this.currentStatus;
  }

  get statusDetail(): string {
    return this.detail;
  }

  get playerId(): number {
    return this.localId;
  }

  get mapId(): string {
    return this.map;
  }

  get isEstablished(): boolean {
    return this.connection?.established ?? false;
  }

  /** Remote players by id, the local player excluded. */
  get remotes(): ReadonlyMap<number, RemoteEntry> {
    return this.remoteEntries;
  }

  /** The server time remote players should be drawn at. Once per frame. */
  playbackTime(): number {
    return this.clock.playbackTime(this.options.now());
  }

  get synchronised(): boolean {
    return this.clock.synchronised;
  }

  /** Hands queued events to the listener, in arrival order. */
  pump(): void {
    const listener = this.listener;
    while (this.queue.length > 0) {
      const event = this.queue.shift();
      if (event === undefined || listener === null) continue;
      switch (event.kind) {
        case "start":
          listener.onSessionStart(event.playerId);
          break;
        case "end":
          listener.onSessionEnd();
          break;
        case "join":
          listener.onPlayerJoin(event.playerId, event.name);
          break;
        case "leave":
          listener.onPlayerLeave(event.playerId);
          break;
        case "local":
          listener.onLocalState(event.ack, event.state);
          break;
      }
    }
  }

  /** Numbers the local player's next command. One per fixed tick. */
  nextCommand(buttons: number, yaw: number, pitch: number): InputCommand {
    return this.commands.next(buttons, yaw, pitch);
  }

  /** Sends whatever commands are new. Once per rendered frame. */
  flush(): void {
    const connection = this.connection;
    if (connection === null || !connection.established) return;
    const message = this.commands.flush(this.receiver.ackTick);
    if (message === null) return;
    const now = this.options.now();
    const bytes = connection.send(message);
    if (bytes > 0) {
      this.outbound.record(bytes, now);
      this.inputRate.record(bytes, now);
    }
  }

  /** Leaves on purpose. No reconnect follows. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cancelRetry();
    this.stopPing();
    const saidGoodbye = this.connection?.leave() ?? false;
    this.connection = null;
    // Without a goodbye the server still holds the player, suspended, and the
    // stored token is this tab's only way back to it.
    if (saidGoodbye) this.forgetResumeToken();
    this.setStatus(NetStatus.Disconnected, "left");
    this.rejectFirst?.(new Error("session stopped before the server answered"));
    this.clearFirst();
  }

  diagnostics(): NetDiagnostics {
    const now = this.options.now();
    const players: { id: number; name: string; local: boolean }[] = [];
    for (const [id, name] of this.names) players.push({ id, name, local: id === this.localId });
    players.sort((a, b) => a.id - b.id);
    return {
      status: this.currentStatus,
      statusDetail: this.detail,
      playerId: this.localId,
      mapId: this.map,
      connections: this.established,
      resumes: this.resumes,
      reconnectAttempts: this.policy.attempts,
      nextAttemptInMs: this.retryTimer === null ? 0 : Math.max(0, this.retryAtMs - now),
      rttMs: this.clock.rttMs,
      latestRttMs: this.clock.latestRttMs,
      jitterMs: this.clock.jitterMs,
      snapshotJitterMs: this.clock.snapshotJitterMs,
      interpolationDelayMs: this.clock.interpolationDelayMs,
      bytesInPerSecond: this.inbound.bytesPerSecond(now),
      bytesOutPerSecond: this.outbound.bytesPerSecond(now),
      snapshotsPerSecond: this.snapshotRate.messagesPerSecond(now),
      inputsPerSecond: this.inputRate.messagesPerSecond(now),
      totalBytesIn: this.inbound.totalBytes,
      totalBytesOut: this.outbound.totalBytes,
      snapshots: this.receiver.stats,
      ackTick: this.receiver.ackTick,
      latestSequence: this.commands.latestSequence,
      droppedCommands: this.commands.droppedCommands,
      players,
    };
  }

  private connect(): void {
    this.retryTimer = null;
    this.setStatus(
      this.established === 0 ? NetStatus.Connecting : NetStatus.Reconnecting,
      this.policy.attempts === 0 ? "connecting" : `attempt ${this.policy.attempts + 1}`,
    );
    this.connection = new Connection(
      this.options.url,
      this.options.token,
      this.options.createSocket,
      this.options.timers,
      this.options.now,
      {
        onWelcome: (welcome) => this.onWelcome(welcome),
        onMessage: (message, bytes) => this.onMessage(message, bytes),
        onClose: (info) => this.onClose(info),
      },
      this.resumeToken ?? undefined,
    );
  }

  private onWelcome(welcome: WelcomeMessage): void {
    const built = this.established > 0 ? this.map : this.options.mapId;
    if (built !== undefined && welcome.mapId !== built) {
      // The client has another map loaded; joining would put it on geometry it
      // does not have. Only a reload with the right map can fix that.
      this.fail(`the server runs map ${welcome.mapId}, not ${built}; reload to join`);
      return;
    }
    this.established += 1;
    this.policy.established();
    this.localId = welcome.playerId;
    this.map = welcome.mapId;
    // Kept for the next connection, should this one drop.
    this.resumeToken = welcome.resumeToken;
    this.options.resumeStore?.save(welcome.resumeToken);
    const resumed = (welcome.flags & WELCOME_FLAG_RESUMED) !== 0;
    if (resumed) this.resumes += 1;

    this.receiver.reset();
    this.commands.reset();
    this.clock.reset();
    this.remoteEntries.clear();
    this.names.clear();

    this.setStatus(NetStatus.Connected, `player ${welcome.playerId}`);
    // Either way the session starts afresh: a resumed player's state comes in
    // the first snapshot, like a new one's, and nothing predicted before
    // carries over.
    log.info(`${resumed ? "resumed" : "joined"} as player ${welcome.playerId} on ${welcome.mapId}`);
    this.queue.push({ kind: "start", playerId: welcome.playerId });
    this.startPing();

    this.resolveFirst?.(welcome);
    this.clearFirst();
  }

  private onMessage(message: ServerMessage, bytes: number): void {
    const now = this.options.now();
    this.inbound.record(bytes, now);
    switch (message.type) {
      case ServerMessageType.Snapshot:
        this.snapshotRate.record(bytes, now);
        this.onSnapshot(message, now);
        this.keepAlive(now);
        return;
      case ServerMessageType.Pong: {
        // The echo is the client's own clock, truncated to u32; recover the
        // round trip modulo 2^32 so a wrap cannot produce a negative sample.
        const elapsed = ((Math.floor(now) >>> 0) - message.clientTimeMs) >>> 0;
        if (elapsed < 60_000) this.clock.onPong(now - elapsed, now);
        return;
      }
      case ServerMessageType.PlayerJoin: {
        // Already validated by the server and bounded by the decoder; sanitised
        // again here because the client must not depend on the server for it.
        const name = sanitizeDisplayName(message.displayName, fallbackDisplayName(message.playerId));
        this.names.set(message.playerId, name);
        if (message.playerId !== this.localId) {
          this.remoteEntries.set(message.playerId, {
            playerId: message.playerId,
            displayName: name,
            interpolator: new EntityInterpolator(),
          });
        }
        this.queue.push({ kind: "join", playerId: message.playerId, name });
        return;
      }
      case ServerMessageType.PlayerLeave:
        this.names.delete(message.playerId);
        this.remoteEntries.delete(message.playerId);
        this.queue.push({ kind: "leave", playerId: message.playerId });
        return;
      case ServerMessageType.Welcome:
      case ServerMessageType.Reject:
        // Handled by the connection; never delivered here.
        return;
    }
  }

  private onSnapshot(message: SnapshotMessage, now: number): void {
    const snapshot = this.receiver.receive(message);
    if (snapshot === null) return;
    this.clock.onSnapshot(snapshot.serverTimeMs, now);
    for (const [id, state] of snapshot.states) {
      if (id === this.localId) {
        this.queueLocalState(snapshot.ackInputSequence, state);
        continue;
      }
      this.remoteEntries.get(id)?.interpolator.push(snapshot.serverTimeMs, state);
    }
  }

  private onClose(info: CloseInfo): void {
    this.connection = null;
    this.stopPing();
    if (info.established) this.queue.push({ kind: "end" });
    this.remoteEntries.clear();
    this.names.clear();
    if (this.stopped) return;

    const decision = this.policy.next(info);
    const why = `${describeReason(info.reason)}: ${info.detail}`;
    if (!decision.retry) {
      this.fail(why);
      return;
    }
    log.warn(`connection ended (${why}); retrying in ${decision.delayMs} ms`);
    this.setStatus(this.established === 0 ? NetStatus.Connecting : NetStatus.Reconnecting, why);
    this.retryAtMs = this.options.now() + decision.delayMs;
    this.retryTimer = this.options.timers.setTimeout(() => this.connect(), decision.delayMs);
  }

  /**
   * Queues the local player's newest server state — replacing one still
   * waiting, if nothing has come between them.
   *
   * Only the newest matters: reconciling against it gives the same result as
   * reconciling against every one before it in turn. And while the page is in
   * the background the game loop — which empties this queue — does not run at
   * all, but snapshots keep arriving, twenty a second; kept, they would pile up
   * without limit and all be reconciled in the first frame back.
   */
  private queueLocalState(ack: number, state: PlayerSnapshotState): void {
    const last = this.queue.length - 1;
    if (this.queue[last]?.kind === "local") this.queue[last] = { kind: "local", ack, state };
    else this.queue.push({ kind: "local", ack, state });
  }

  /**
   * Pings when the ping timer has fallen behind.
   *
   * A browser throttles a background page's timers — in time, to one run a
   * minute — and a client that falls silent for the idle timeout is
   * disconnected. Arriving messages are not throttled, so each snapshot gives
   * the client a chance to send the ping its timer did not. On a page that is
   * awake the timer is never that late, and this sends nothing.
   */
  private keepAlive(now: number): void {
    if (now - this.lastPingAtMs >= 2 * PING_INTERVAL_MS) this.sendPing();
  }

  private sendPing(): void {
    const connection = this.connection;
    if (connection === null || !connection.established) return;
    const now = this.options.now();
    const bytes = connection.send({ type: ClientMessageType.Ping, clientTimeMs: Math.floor(now) >>> 0 });
    if (bytes > 0) {
      this.outbound.record(bytes, now);
      this.lastPingAtMs = now;
    }
  }

  /** The player this token named is gone for good: a goodbye, or a refusal. */
  private forgetResumeToken(): void {
    this.resumeToken = null;
    this.options.resumeStore?.clear();
  }

  private fail(why: string): void {
    log.error(`disconnected: ${why}`);
    this.stopped = true;
    this.cancelRetry();
    this.stopPing();
    this.connection?.leave();
    this.connection = null;
    this.forgetResumeToken();
    this.setStatus(NetStatus.Disconnected, why);
    this.rejectFirst?.(new Error(why));
    this.clearFirst();
  }

  private startPing(): void {
    this.stopPing();
    this.sendPing();
    this.pingTimer = this.options.timers.setInterval(() => this.sendPing(), PING_INTERVAL_MS);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      this.options.timers.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private cancelRetry(): void {
    if (this.retryTimer !== null) {
      this.options.timers.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private setStatus(status: NetStatus, detail: string): void {
    this.currentStatus = status;
    this.detail = detail;
  }

  private clearFirst(): void {
    this.resolveFirst = null;
    this.rejectFirst = null;
  }
}
