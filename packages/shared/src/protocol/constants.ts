/**
 * Wire constants for protocol v4.
 *
 * Every value here is transcribed from `NETWORK_PROTOCOL.md`, which is the
 * source of truth. If the two disagree the document wins and this file is wrong.
 */

/**
 * Bumped for **any** change to a payload layout, field width or id.
 * v2 (Phase 4): `Button.Walk` (bit 9) and `S_WELCOME.mapId`.
 * v3 (Phase 4): session resumption — `C_HELLO.resumeToken`, `S_WELCOME.flags`
 * and `S_WELCOME.resumeToken`.
 * v4 (Phase 5): combat — `Button.Reload`, `C_SHOT`, the snapshot's self block,
 * entity health and the Reloading/Aiming state flags, and `S_COMBAT`.
 * v5 (Phase 5): `HIT.point` and `DEATH.shotYaw`, for drawing. See §10.
 */
export const PROTOCOL_VERSION = 5;

/**
 * Snapshot broadcast rate, Hz.
 *
 * `SIM_HZ` deliberately is **not** redeclared here — it already exists in
 * `constants/sim.ts` and the simulation and the wire format must never be able
 * to disagree about the tick rate.
 */
export const SNAPSHOT_HZ = 20;
/** Client input send rate, Hz. */
export const INPUT_HZ = 60;

/** Frames larger than this are refused before anything is parsed. */
export const MAX_FRAME_BYTES = 8192;

/** Client → server message ids. */
export const ClientMessageType = {
  Hello: 0x01,
  Input: 0x02,
  Ping: 0x03,
  Leave: 0x04,
  /** v4: how one shot was aimed (§4.5). */
  Shot: 0x06,
} as const;
export type ClientMessageType = (typeof ClientMessageType)[keyof typeof ClientMessageType];

/** Server → client message ids. */
export const ServerMessageType = {
  Welcome: 0x81,
  Reject: 0x82,
  Snapshot: 0x83,
  Pong: 0x84,
  PlayerJoin: 0x85,
  PlayerLeave: 0x86,
  /** v4: one combat event the server decided (§5.7). */
  Combat: 0x87,
} as const;
export type ServerMessageType = (typeof ServerMessageType)[keyof typeof ServerMessageType];

/**
 * Ids allocated but not implemented yet.
 *
 * Listed so that "reserved" and "unknown" stay distinguishable in the code: both
 * disconnect, but only one of them is a client bug rather than a future feature.
 */
export const RESERVED_CLIENT_IDS: readonly number[] = [0x05];
export const RESERVED_SERVER_IDS: readonly number[] = [0x88];

export const ReasonCode = {
  Normal: 0,
  ProtocolError: 1,
  VersionMismatch: 2,
  UnknownMessage: 3,
  BadLength: 4,
  InvalidField: 5,
  MessageTooLarge: 6,
  RateLimited: 7,
  AuthFailed: 8,
  HandshakeTimeout: 9,
  Timeout: 10,
  RoomFull: 11,
  ServerShutdown: 12,
  Kicked: 13,
  InternalError: 14,
} as const;
export type ReasonCode = (typeof ReasonCode)[keyof typeof ReasonCode];

/** WebSocket close code for a reason, inside the 4000–4999 application range. */
export function closeCodeFor(reason: ReasonCode): number {
  return 4000 + reason;
}

/** `InputCommand.buttons` bitfield. */
export const Button = {
  Forward: 1 << 0,
  Back: 1 << 1,
  Left: 1 << 2,
  Right: 1 << 3,
  Jump: 1 << 4,
  Crouch: 1 << 5,
  Sprint: 1 << 6,
  /** Held while the trigger is down. Fires the weapon from v4 (§4.2.2). */
  Fire: 1 << 7,
  /**
   * Shouldering the weapon. Acted on by movement since v2 (it turns the
   * character to the aim and slows it); from v4 it also narrows the spread.
   */
  Aim: 1 << 8,
  /** The walk modifier (v2). Movement mode confirmed by `PROJECT.md` Q9. */
  Walk: 1 << 9,
  /** Held while the reload key is down (v4). Its press starts a reload (§4.2.2). */
  Reload: 1 << 10,
} as const;
export type Button = (typeof Button)[keyof typeof Button];

/** Bits 11–15 must be zero; anything set there is a protocol violation. */
export const BUTTON_RESERVED_MASK = 0xf800;

/** `EntityState.fieldMask` bits, serialised in ascending bit order. */
export const EntityField = {
  Position: 1 << 0,
  Velocity: 1 << 1,
  Yaw: 1 << 2,
  Pitch: 1 << 3,
  StateFlags: 1 << 4,
  /** v4. 0–100 (`MAX_HEALTH`); 0 is dead. */
  Health: 1 << 5,
} as const;
export type EntityField = (typeof EntityField)[keyof typeof EntityField];

/** Fields v4 implements. A `FULL` snapshot sets exactly these. */
export const IMPLEMENTED_ENTITY_FIELDS =
  EntityField.Position |
  EntityField.Velocity |
  EntityField.Yaw |
  EntityField.Pitch |
  EntityField.StateFlags |
  EntityField.Health;

/** Bits 6–15 of `fieldMask` must be zero. */
export const ENTITY_FIELD_RESERVED_MASK = 0xffc0;

/** `EntityState.stateFlags` bits. */
export const StateFlag = {
  Grounded: 1 << 0,
  Crouched: 1 << 1,
  Sprinting: 1 << 2,
  /** v4: mid-reload. For drawing other players. */
  Reloading: 1 << 3,
  /** v4: Aim was held in the last command applied. For drawing other players. */
  Aiming: 1 << 4,
} as const;
export type StateFlag = (typeof StateFlag)[keyof typeof StateFlag];

/** Bits 5–7 of `stateFlags` must be zero. */
export const STATE_FLAG_RESERVED_MASK = 0xe0;

/** `S_SNAPSHOT.self.weaponState` (v4, §5.3). */
export const WeaponStateCode = {
  Idle: 0,
  Firing: 1,
  Reloading: 2,
  Empty: 3,
} as const;
export type WeaponStateCode = (typeof WeaponStateCode)[keyof typeof WeaponStateCode];

/** `S_COMBAT.kind` (v4, §5.7). */
export const CombatEventKind = {
  Shot: 1,
  Hit: 2,
  Damaged: 3,
  Death: 4,
  Respawn: 5,
} as const;
export type CombatEventKind = (typeof CombatEventKind)[keyof typeof CombatEventKind];

/** Each `S_COMBAT` kind's exact size, bytes, the type and kind bytes included. */
export const COMBAT_MESSAGE_BYTES: Readonly<Record<CombatEventKind, number>> = {
  [CombatEventKind.Shot]: 21,
  [CombatEventKind.Hit]: 20,
  [CombatEventKind.Damaged]: 21,
  [CombatEventKind.Death]: 11,
  [CombatEventKind.Respawn]: 18,
};

/** `S_COMBAT` `HIT.flags` bit 0: the hit killed. */
export const COMBAT_KILLED = 1 << 0;
/** `S_COMBAT` `DEATH.flags` bit 0: the killing hit was to the head. */
export const COMBAT_HEADSHOT = 1 << 0;
/** Bits 1–7 of either `flags` must be zero. */
export const COMBAT_FLAG_RESERVED_MASK = 0xfe;

/** A session's resume token, bytes (v3, §3.1). All zero in `C_HELLO` means "none". */
export const RESUME_TOKEN_BYTES = 16;

/** `S_WELCOME.flags` bit 0 (v3): this connection resumed a suspended player. */
export const WELCOME_FLAG_RESUMED = 1 << 0;
export const WELCOME_FLAG_RESERVED_MASK = 0xfe;

/** `S_SNAPSHOT.flags` bit 0: this snapshot is a baseline, not a delta. */
export const SNAPSHOT_FLAG_FULL = 1 << 0;
export const SNAPSHOT_FLAG_RESERVED_MASK = 0xfe;

/** Field domains from §6.2. */
export const LIMITS = {
  idTokenMinBytes: 1,
  idTokenMaxBytes: 4096,
  detailMaxBytes: 256,
  displayNameMaxBytes: 32,
  /** `S_WELCOME.mapId`, v2. Never empty — enforced by `WELCOME_MIN_BYTES`. */
  mapIdMaxBytes: 32,
  commandCountMin: 1,
  commandCountMax: 8,
  /** `0` is "none"/"world", `65535` is "invalid". */
  playerIdMin: 1,
  playerIdMax: 65534,
  /** `C_SHOT.shotIndex`, v4. */
  shotIndexMax: 3,
  /** Entity and `S_COMBAT` `health`, v4. Equal to `MAX_HEALTH`; a test holds them together. */
  healthMax: 100,
  /** `C_SHOT.cameraOffset` length, v4. `CAMERA_REPORT_MAX_REACH` in millimetres. */
  cameraOffsetMaxMm: 6000,
} as const;

/** Fixed message sizes, bytes. Used by the length check in §6 step 6. */
export const FIXED_SIZES = {
  ping: 5,
  leave: 1,
  pong: 9,
  playerLeave: 5,
  /** `C_SHOT`, v4. */
  shot: 16,
} as const;

/** `S_SNAPSHOT.self`, the recipient's own weapon and respawn state (v4, §5.3). */
export const SELF_STATE_BYTES = 18;
/** `S_SNAPSHOT` header, before the entity list: 19 bytes, then the self block (§5.3). */
export const SNAPSHOT_HEADER_BYTES = 19 + SELF_STATE_BYTES;
/** One entity carrying every v4 field: `2 + 2 + 12 + 12 + 2 + 2 + 1 + 2` (§8). */
export const FULL_ENTITY_BYTES = 35;
/**
 * Most entities a FULL snapshot can carry and still fit in `MAX_FRAME_BYTES`:
 * 233. This is a ceiling imposed by the wire format, independent of how many
 * players a match is designed for; the room limit must sit below it.
 */
export const MAX_FULL_SNAPSHOT_ENTITIES = Math.floor(
  (MAX_FRAME_BYTES - SNAPSHOT_HEADER_BYTES) / FULL_ENTITY_BYTES,
);

/** `C_INPUT` is `6 + commandCount * 10`. */
export const INPUT_HEADER_BYTES = 6;
export const INPUT_COMMAND_BYTES = 10;
/**
 * `C_HELLO` is `3 + 2 + tokenBytes + 16` (v3); nothing shorter can be valid.
 * The fixed part around the token, so also what its length is judged by.
 */
export const HELLO_MIN_BYTES = 21;
/** `S_WELCOME` is `15 + 2 + mapIdBytes + 1 + 16` (v3); the map id is at least one byte. */
export const WELCOME_MIN_BYTES = 35;
/** Bytes of any message ahead of its `protocolVersion`, and through it: the type and the `u16`. */
export const VERSION_PREFIX_BYTES = 3;

/**
 * Baseline rules, §5.3: a client that has not acknowledged a snapshot for this
 * long is sent a FULL one, ms.
 */
export const BASELINE_ACK_TIMEOUT_MS = 1000;
/** A FULL snapshot goes to every client at least this often regardless, ms. */
export const BASELINE_MAX_INTERVAL_MS = 5000;
