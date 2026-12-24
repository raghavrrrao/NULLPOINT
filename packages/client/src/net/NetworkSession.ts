import {
  ClientMessageType,
  PING_INTERVAL_MS,
  ServerMessageType,
  WELCOME_FLAG_RESUMED,
  createLogger,
  sanitizeDisplayName,
  fallbackDisplayName,
  type InputCommand,
  type ServerMessage,
  type ShotReportMessage,
  type SnapshotMessage,
  type WelcomeMessage,
} from "@nullpoint/shared";

import { CommandStream } from "./CommandStream.ts";
import { Connection } from "./Connection.ts";
import { EntityInterpolator } from "./Interpolator.ts";
import { NetClock } from "./NetClock.ts";
import { RateMeter } from "./NetStats.ts";
import { ReconnectPolicy, describeReason, type CloseInfo } from "./ReconnectPolicy.ts";
import { SessionQueue } from "./SessionQueue.ts";
import { SnapshotReceiver } from "./SnapshotReceiver.ts";
import {
  NetStatus,
  type NetDiagnostics,
  type NetworkListener,
  type NetworkSessionOptions,
  type RemoteEntry,
} from "./sessionTypes.ts";

const log = createLogger("net");

/** Shot reports held for the next flush at most: far more than one frame fires. */
const MAX_PENDING_SHOT_REPORTS = 32;

export { NetStatus } from "./sessionTypes.ts";
export type {
  NetDiagnostics,
  NetworkListener,
  NetworkSessionOptions,
  RemoteEntry,
  ResumeTokenStore,
} from "./sessionTypes.ts";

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
  private readonly queue = new SessionQueue();
  private readonly shotReports: ShotReportMessage[] = [];
  private shotsReported = 0;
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
    this.queue.drain(this.listener);
  }

  /** Numbers the local player's next command. One per fixed tick. */
  nextCommand(buttons: number, yaw: number, pitch: number): InputCommand {
    return this.commands.next(buttons, yaw, pitch);
  }

  /**
   * Holds a `C_SHOT` for the next {@link flush}, which sends it ahead of the
   * `C_INPUT` carrying its command (§4.5). Call it on the tick that predicted
   * the shot, after {@link nextCommand} numbered the command.
   */
  reportShot(report: ShotReportMessage): void {
    if (!this.isEstablished || this.shotReports.length >= MAX_PENDING_SHOT_REPORTS) return;
    this.shotReports.push(report);
  }

  /** Sends whatever shot reports and commands are new. Once per rendered frame. */
  flush(): void {
    const connection = this.connection;
    if (connection === null || !connection.established) {
      this.shotReports.length = 0;
      return;
    }
    const now = this.options.now();
    // Before the input: the server holds a report until its command is applied,
    // and a command that arrives first fires without one.
    for (const report of this.shotReports) {
      const bytes = connection.send(report);
      if (bytes > 0) {
        this.outbound.record(bytes, now);
        this.shotsReported += 1;
      }
    }
    this.shotReports.length = 0;
    const message = this.commands.flush(this.receiver.ackTick);
    if (message === null) return;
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
      shotsReported: this.shotsReported,
      droppedCombatEvents: this.queue.droppedCombatEvents,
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
    this.shotReports.length = 0;
    this.clock.reset();
    this.remoteEntries.clear();
    this.names.clear();

    this.setStatus(NetStatus.Connected, `player ${welcome.playerId}`);
    // Either way the session starts afresh: a resumed player's state comes in
    // the first snapshot, like a new one's, and nothing predicted before
    // carries over.
    log.info(`${resumed ? "resumed" : "joined"} as player ${welcome.playerId} on ${welcome.mapId}`);
    this.queue.roster({ kind: "start", playerId: welcome.playerId });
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
        this.queue.roster({ kind: "join", playerId: message.playerId, name });
        return;
      }
      case ServerMessageType.Combat:
        this.queue.combatEvent(message.event);
        return;
      case ServerMessageType.PlayerLeave:
        this.names.delete(message.playerId);
        this.remoteEntries.delete(message.playerId);
        this.queue.roster({ kind: "leave", playerId: message.playerId });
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
        this.queue.local(snapshot.ackInputSequence, state, snapshot.self);
        continue;
      }
      this.remoteEntries.get(id)?.interpolator.push(snapshot.serverTimeMs, state);
    }
  }

  private onClose(info: CloseInfo): void {
    this.connection = null;
    this.stopPing();
    if (info.established) this.queue.roster({ kind: "end" });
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
