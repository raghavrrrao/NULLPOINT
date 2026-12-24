import type { Vec3 } from "../math/index.ts";

import type {
  ClientMessageType,
  CombatEventKind,
  ReasonCode,
  ServerMessageType,
  WeaponStateCode,
} from "./constants.ts";

/**
 * Decoded protocol messages, as plain data.
 *
 * Deliberately free of Three.js, Rapier, WebSocket and DOM types: the protocol
 * layer is shared by a browser and a Node process and must mean the same thing
 * in both. Angles here are **radians** and positions **metres** — the quantised
 * wire forms exist only inside the codec.
 */

export interface HelloMessage {
  readonly type: typeof ClientMessageType.Hello;
  readonly protocolVersion: number;
  /** Firebase ID token. Verified from Phase 7; a dev token until then. */
  readonly idToken: string;
  /**
   * The token from this client's last `S_WELCOME` (v3, §3.1), asking to resume
   * the player it was issued for. Absent is "none", and is how the decoder
   * reports an all-zero field.
   */
  readonly resumeToken?: Uint8Array;
}

export interface InputCommand {
  /** Strictly increasing per connection. */
  readonly sequence: number;
  /** Bitfield, see `Button`. */
  readonly buttons: number;
  /** Radians. Quantised to `u16` on the wire. */
  readonly yaw: number;
  /** Radians, clamped to ±π/2. Quantised to `i16` on the wire. */
  readonly pitch: number;
}

export interface InputMessage {
  readonly type: typeof ClientMessageType.Input;
  /** Newest snapshot tick received; `0` = none. */
  readonly ackSnapshotTick: number;
  /** 1–8 commands, oldest → newest, strictly increasing sequences. */
  readonly commands: readonly InputCommand[];
}

export interface PingMessage {
  readonly type: typeof ClientMessageType.Ping;
  /** Client monotonic ms, truncated to 32 bits. Echoed, never trusted. */
  readonly clientTimeMs: number;
}

export interface LeaveMessage {
  readonly type: typeof ClientMessageType.Leave;
}

/**
 * How one shot was aimed (v4, §4.5): never what it hit. The server fires the
 * shot itself, from the command `sequence`; this only tells it where the
 * shooter's camera was and what moment of the world they were looking at.
 */
export interface ShotReportMessage {
  readonly type: typeof ClientMessageType.Shot;
  /** The command whose application fires the shot. */
  readonly sequence: number;
  /** Which shot of that command, from 0. 0–3. */
  readonly shotIndex: number;
  /** Server time the client was drawing other players at, ms. */
  readonly viewTimeMs: number;
  /** Camera minus look pivot, metres. Millimetres on the wire, at most 6 m long. */
  readonly cameraOffset: Vec3;
}

export type ClientMessage = HelloMessage | InputMessage | PingMessage | LeaveMessage | ShotReportMessage;

export interface WelcomeMessage {
  readonly type: typeof ServerMessageType.Welcome;
  readonly protocolVersion: number;
  /** Server-assigned authoritative identity, 1–65534. */
  readonly playerId: number;
  readonly serverTimeMs: number;
  readonly currentTick: number;
  readonly simHz: number;
  readonly snapshotHz: number;
  /**
   * The map the server is simulating (v2). The client builds its world from
   * this, never from its own choice: predicting against different geometry
   * from the server's would be wrong on every tick.
   */
  readonly mapId: string;
  /** Bitfield (v3), see `WELCOME_FLAG_RESUMED`. */
  readonly flags: number;
  /**
   * Secret the client sends back in its next `C_HELLO` to resume this player
   * if the connection drops (v3, §3.1). Fresh on every welcome; never logged.
   */
  readonly resumeToken: Uint8Array;
}

export interface RejectMessage {
  readonly type: typeof ServerMessageType.Reject;
  readonly reasonCode: ReasonCode;
  /** Diagnostics only. The client keys behaviour off `reasonCode`. */
  readonly detail: string;
}

export interface EntityState {
  readonly playerId: number;
  /** Which fields are present, see `EntityField`. */
  readonly fieldMask: number;
  readonly position?: Vec3;
  readonly velocity?: Vec3;
  /** Radians. */
  readonly yaw?: number;
  /** Radians. */
  readonly pitch?: number;
  /** Bitfield, see `StateFlag`. */
  readonly stateFlags?: number;
  /** 0–100 (v4); 0 is dead. */
  readonly health?: number;
}

/**
 * The recipient's own weapon and respawn state (v4, §5.3), as of the command
 * `ackInputSequence` — the same moment as their entity.
 */
export interface SelfState {
  readonly magazine: number;
  readonly reserve: number;
  readonly weaponState: WeaponStateCode;
  /** Seconds until the next shot is allowed; may be negative. An `f32`. */
  readonly cooldown: number;
  /** Seconds left in a reload, 0 when not reloading. An `f32`. */
  readonly reloadRemaining: number;
  /** Shots fired since joining. Seeds each shot's spread. */
  readonly shotCounter: number;
  /** Until the server respawns this player, ms; 0 while alive. */
  readonly respawnMs: number;
}

export interface SnapshotMessage {
  readonly type: typeof ServerMessageType.Snapshot;
  readonly tick: number;
  readonly serverTimeMs: number;
  /** Last `InputCommand.sequence` applied for this client. Drives reconciliation. */
  readonly ackInputSequence: number;
  /** bit0 = FULL. */
  readonly flags: number;
  /** Tick this delta is against; `0` when FULL. */
  readonly baselineTick: number;
  /** Never delta encoded: in every snapshot. */
  readonly self: SelfState;
  readonly entities: readonly EntityState[];
}

export interface PongMessage {
  readonly type: typeof ServerMessageType.Pong;
  readonly clientTimeMs: number;
  readonly serverTimeMs: number;
}

export interface PlayerJoinMessage {
  readonly type: typeof ServerMessageType.PlayerJoin;
  readonly playerId: number;
  /** From the verified token, never client-supplied. */
  readonly displayName: string;
}

export interface PlayerLeaveMessage {
  readonly type: typeof ServerMessageType.PlayerLeave;
  readonly playerId: number;
  readonly reasonCode: ReasonCode;
}

/** `SHOT`: someone else fired. For drawing their muzzle flash and tracer. */
export interface ShotEvent {
  readonly kind: typeof CombatEventKind.Shot;
  readonly shooterId: number;
  /** The tick it was fired on, as server time. */
  readonly serverTimeMs: number;
  /** Where it stopped. */
  readonly end: Vec3;
  /** 0 nothing in range, 1 the map, 2 a player (`ShotOutcome`). */
  readonly outcome: number;
}

/** `HIT`: your shot struck someone. The only source of a hit marker. */
export interface HitEvent {
  readonly kind: typeof CombatEventKind.Hit;
  readonly victimId: number;
  readonly damage: number;
  /** 1 body, 2 head (`HitZone`). */
  readonly zone: number;
  readonly killed: boolean;
  /** Where the round struck, as the server resolved it (v5). */
  readonly point: Vec3;
}

/** `DAMAGED`: you were struck. */
export interface DamagedEvent {
  readonly kind: typeof CombatEventKind.Damaged;
  readonly attackerId: number;
  readonly damage: number;
  /** 1 body, 2 head. */
  readonly zone: number;
  /** Left after it, 0–100. */
  readonly health: number;
  /** The attacker's feet when they fired, for the damage indicator. */
  readonly attackerPosition: Vec3;
}

/** `DEATH`: a player was killed. */
export interface DeathEvent {
  readonly kind: typeof CombatEventKind.Death;
  readonly victimId: number;
  readonly killerId: number;
  readonly headshot: boolean;
  /** Until the victim respawns, ms. */
  readonly respawnMs: number;
  /** The yaw the killing round was fired along, radians, quantised on the wire (v5). For drawing the fall. */
  readonly shotYaw: number;
}

/** `RESPAWN`: a player was placed at a spawn, with full health and ammunition. */
export interface RespawnEvent {
  readonly kind: typeof CombatEventKind.Respawn;
  readonly playerId: number;
  /** Feet. */
  readonly position: Vec3;
  /** Radians, quantised on the wire. */
  readonly yaw: number;
}

export type CombatEvent = ShotEvent | HitEvent | DamagedEvent | DeathEvent | RespawnEvent;

/** One combat event the server decided (v4, §5.7). */
export interface CombatMessage {
  readonly type: typeof ServerMessageType.Combat;
  readonly event: CombatEvent;
}

export type ServerMessage =
  | WelcomeMessage
  | RejectMessage
  | SnapshotMessage
  | PongMessage
  | PlayerJoinMessage
  | PlayerLeaveMessage
  | CombatMessage;

export type ProtocolMessage = ClientMessage | ServerMessage;

/**
 * Why a frame was refused.
 *
 * Decoding returns this rather than throwing: §6 requires a clean close on every
 * malformed frame and forbids throwing out of the read path, so the failure has
 * to be an ordinary value the caller must look at.
 */
export interface DecodeFailure {
  readonly ok: false;
  readonly reason: ReasonCode;
  /**
   * Developer-facing description, written by the decoder. It may quote a
   * number from the frame (a type id, a length, a version) but never client
   * text. The server forwards it as `S_REJECT.detail` (truncated to
   * that field's 256 bytes), which §5.2 defines as diagnostics for the
   * developer console; clients act on the reason code only.
   */
  readonly detail: string;
}

export interface DecodeSuccess<T> {
  readonly ok: true;
  readonly message: T;
}

export type DecodeResult<T> = DecodeSuccess<T> | DecodeFailure;

export function decodeFailure(reason: ReasonCode, detail: string): DecodeFailure {
  return { ok: false, reason, detail };
}

export function decodeSuccess<T>(message: T): DecodeSuccess<T> {
  return { ok: true, message };
}
