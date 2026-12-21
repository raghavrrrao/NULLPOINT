import type { CombatEvent, PlayerSnapshotState, SelfState } from "@nullpoint/shared";

import type { SocketFactory, Timers } from "./Connection.ts";
import type { EntityInterpolator } from "./Interpolator.ts";
import type { SnapshotReceiverStats } from "./SnapshotReceiver.ts";

/**
 * The network session's public shapes: its status, what it tells the game, how
 * it is configured, and what it reports. Declared apart from `NetworkSession`
 * so the class's file holds only its behaviour; that file re-exports them all.
 */

export const NetStatus = {
  Connecting: "connecting",
  Connected: "connected",
  Reconnecting: "reconnecting",
  /** Final: no further attempt will be made. */
  Disconnected: "disconnected",
} as const;
export type NetStatus = (typeof NetStatus)[keyof typeof NetStatus];

/**
 * What the game hears from the session, always from inside
 * `NetworkSession.pump` — so on the game's own loop, at a tick boundary, never
 * from a socket callback in the middle of a frame.
 */
export interface NetworkListener {
  /** A connection reached `S_WELCOME`. Everything predicted before it is void. */
  onSessionStart(playerId: number): void;
  /** The connection was lost; the session will try again unless told it may not. */
  onSessionEnd(): void;
  onPlayerJoin(playerId: number, displayName: string): void;
  onPlayerLeave(playerId: number): void;
  /**
   * The server's state for the local player, the newest command it reflects,
   * and the player's weapon and respawn timer as of that command.
   */
  onLocalState(ackInputSequence: number, state: PlayerSnapshotState, self: SelfState): void;
  /** A combat event (`S_COMBAT`, §5.6). Cosmetic: the state it changed arrives in snapshots too. */
  onCombat(event: CombatEvent): void;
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
  /** `C_SHOT` reports sent this session. */
  readonly shotsReported: number;
  /** Combat events dropped unread because the game loop was not running to take them. */
  readonly droppedCombatEvents: number;
  readonly players: readonly { readonly id: number; readonly name: string; readonly local: boolean }[];
}

/** What `NetworkSession` holds for `pump` to hand over, in arrival order. */
export type QueuedEvent =
  | { readonly kind: "start"; readonly playerId: number }
  | { readonly kind: "end" }
  | { readonly kind: "join"; readonly playerId: number; readonly name: string }
  | { readonly kind: "leave"; readonly playerId: number }
  | { readonly kind: "local"; readonly ack: number; readonly state: PlayerSnapshotState; readonly self: SelfState }
  | { readonly kind: "combat"; readonly event: CombatEvent };
