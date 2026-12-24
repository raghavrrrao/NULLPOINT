/**
 * Delta snapshots, §5.3 — the server's diff and the client's reconstruction.
 *
 * Both halves live here, side by side, because they are one contract: what the
 * server omits, the client must be able to put back exactly. "Unchanged" is
 * therefore judged on the **wire** representation — f32 positions and quantised
 * angles — not on the server's doubles. Two states that encode to the same
 * bytes are the same state, so a reconstructed snapshot equals, bit for bit,
 * the FULL snapshot the server could have sent instead.
 *
 * Presence is the one thing a delta cannot express: there is no "removed" bit.
 * The server never needs one, because it sends a delta only against a baseline
 * holding exactly the same players; any join or leave since then gets a FULL.
 */

import type { Vec3 } from "../math/index.ts";
import { EntityField, IMPLEMENTED_ENTITY_FIELDS, SNAPSHOT_FLAG_FULL } from "./constants.ts";
import type { EntityState, SnapshotMessage } from "./messages.ts";
import { decodePitch, decodeYaw, encodePitch, encodeYaw } from "./quantise.ts";

/** One player with every v4 field present. */
export interface PlayerSnapshotState {
  readonly playerId: number;
  readonly position: Readonly<Vec3>;
  readonly velocity: Readonly<Vec3>;
  /** Radians. */
  readonly yaw: number;
  /** Radians. */
  readonly pitch: number;
  readonly stateFlags: number;
  /** 0–100; 0 is dead. A whole number, so its wire form is itself. */
  readonly health: number;
}

/** Players by id, as of one snapshot tick. */
export type SnapshotStates = ReadonlyMap<number, PlayerSnapshotState>;

/**
 * The state as the receiving client will decode it. Every comparison and every
 * stored baseline uses this form, so "equal" means "identical on the wire".
 */
export function toWireState(state: PlayerSnapshotState): PlayerSnapshotState {
  return {
    playerId: state.playerId,
    position: { x: Math.fround(state.position.x), y: Math.fround(state.position.y), z: Math.fround(state.position.z) },
    velocity: { x: Math.fround(state.velocity.x), y: Math.fround(state.velocity.y), z: Math.fround(state.velocity.z) },
    yaw: decodeYaw(encodeYaw(state.yaw)),
    pitch: decodePitch(encodePitch(state.pitch)),
    stateFlags: state.stateFlags,
    health: state.health,
  };
}

function sameVec(a: Readonly<Vec3>, b: Readonly<Vec3>): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

/** Fields of `current` that differ from `baseline`. Both must be wire states. */
export function changedFields(baseline: PlayerSnapshotState, current: PlayerSnapshotState): number {
  let mask = 0;
  if (!sameVec(baseline.position, current.position)) mask |= EntityField.Position;
  if (!sameVec(baseline.velocity, current.velocity)) mask |= EntityField.Velocity;
  if (encodeYaw(baseline.yaw) !== encodeYaw(current.yaw)) mask |= EntityField.Yaw;
  if (encodePitch(baseline.pitch) !== encodePitch(current.pitch)) mask |= EntityField.Pitch;
  if (baseline.stateFlags !== current.stateFlags) mask |= EntityField.StateFlags;
  if (baseline.health !== current.health) mask |= EntityField.Health;
  return mask;
}

/** An entity record carrying exactly the fields in `mask`. */
function entityWith(state: PlayerSnapshotState, mask: number): EntityState {
  const entity: {
    playerId: number;
    fieldMask: number;
    position?: Vec3;
    velocity?: Vec3;
    yaw?: number;
    pitch?: number;
    stateFlags?: number;
    health?: number;
  } = { playerId: state.playerId, fieldMask: mask };
  if ((mask & EntityField.Position) !== 0) entity.position = { ...state.position };
  if ((mask & EntityField.Velocity) !== 0) entity.velocity = { ...state.velocity };
  if ((mask & EntityField.Yaw) !== 0) entity.yaw = state.yaw;
  if ((mask & EntityField.Pitch) !== 0) entity.pitch = state.pitch;
  if ((mask & EntityField.StateFlags) !== 0) entity.stateFlags = state.stateFlags;
  if ((mask & EntityField.Health) !== 0) entity.health = state.health;
  return entity;
}

/** Every player, every field: the entity list of a FULL snapshot. */
export function fullEntities(current: readonly PlayerSnapshotState[]): EntityState[] {
  return current.map((state) => entityWith(state, IMPLEMENTED_ENTITY_FIELDS));
}

/** True when a delta against `baseline` can describe `current` — same players exactly. */
export function samePlayers(baseline: SnapshotStates, current: readonly PlayerSnapshotState[]): boolean {
  if (baseline.size !== current.length) return false;
  for (const state of current) if (!baseline.has(state.playerId)) return false;
  return true;
}

/**
 * The entity list of a delta: changed fields only, unchanged players omitted.
 * The caller must have checked {@link samePlayers}.
 */
export function deltaEntities(baseline: SnapshotStates, current: readonly PlayerSnapshotState[]): EntityState[] {
  const entities: EntityState[] = [];
  for (const state of current) {
    const before = baseline.get(state.playerId);
    const mask = before === undefined ? IMPLEMENTED_ENTITY_FIELDS : changedFields(before, state);
    if (mask !== 0) entities.push(entityWith(state, mask));
  }
  return entities;
}

export type ReconstructResult =
  | { readonly ok: true; readonly states: SnapshotStates }
  | { readonly ok: false; readonly reason: "missing-baseline" | "incomplete-entity" };

/**
 * Rebuilds the full state a snapshot describes.
 *
 * A FULL snapshot stands alone. A delta needs the states of its `baselineTick`,
 * which `baselineFor` supplies; if the client no longer holds them it must
 * discard the delta and wait for the next FULL rather than guess (§5.3).
 */
export function reconstructSnapshot(
  message: SnapshotMessage,
  baselineFor: (tick: number) => SnapshotStates | undefined,
): ReconstructResult {
  const full = (message.flags & SNAPSHOT_FLAG_FULL) !== 0;
  let base: SnapshotStates;
  if (full) {
    base = new Map();
  } else {
    const found = baselineFor(message.baselineTick);
    if (found === undefined) return { ok: false, reason: "missing-baseline" };
    base = found;
  }

  const states = new Map(base);
  for (const entity of message.entities) {
    const before = states.get(entity.playerId);
    const mask = entity.fieldMask;
    if (before === undefined && (mask & IMPLEMENTED_ENTITY_FIELDS) !== IMPLEMENTED_ENTITY_FIELDS) {
      return { ok: false, reason: "incomplete-entity" };
    }
    const position = (mask & EntityField.Position) !== 0 ? entity.position : before?.position;
    const velocity = (mask & EntityField.Velocity) !== 0 ? entity.velocity : before?.velocity;
    const yaw = (mask & EntityField.Yaw) !== 0 ? entity.yaw : before?.yaw;
    const pitch = (mask & EntityField.Pitch) !== 0 ? entity.pitch : before?.pitch;
    const stateFlags = (mask & EntityField.StateFlags) !== 0 ? entity.stateFlags : before?.stateFlags;
    const health = (mask & EntityField.Health) !== 0 ? entity.health : before?.health;
    if (
      position === undefined ||
      velocity === undefined ||
      yaw === undefined ||
      pitch === undefined ||
      stateFlags === undefined ||
      health === undefined
    ) {
      return { ok: false, reason: "incomplete-entity" };
    }
    states.set(entity.playerId, { playerId: entity.playerId, position, velocity, yaw, pitch, stateFlags, health });
  }
  return { ok: true, states };
}
