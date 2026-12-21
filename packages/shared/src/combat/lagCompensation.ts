import { MAX_REWIND_MS } from "../constants/combat.ts";
import { angleDelta, wrapAngle, type Vec3 } from "../math/index.ts";
import { StateFlag } from "../protocol/constants.ts";
import { HitboxGait, hitboxGait } from "./hitbox.ts";

/**
 * Lag compensation: where every other player was when a shooter saw them.
 *
 * A client draws remote players in the past — at its playback time, about
 * 100 ms plus half a round trip behind the server — by interpolating the
 * snapshots it received. A shot aimed at what was on screen is therefore aimed
 * at where its target *was*. The server keeps the same snapshot states, keyed by
 * the same `serverTimeMs`, and rewinds to the shooter's view time with the same
 * interpolation the client drew with, so "what you saw is what you hit".
 *
 * The rewind is clamped to {@link MAX_REWIND_MS}: past that, the victim's
 * experience — being hit long after reaching cover — outweighs the shooter's.
 */

/**
 * Two consecutive states further apart than this are a teleport — a respawn —
 * and are never blended across, by the client's drawing or by a rewind. Nothing
 * a player can do moves them 4 m in one 50 ms snapshot interval.
 */
export const TELEPORT_DISTANCE = 4;

/** What a rewind needs of a player's recorded state. */
export interface RewindableState {
  readonly position: Readonly<Vec3>;
  /** The body's facing, radians. */
  readonly yaw: number;
  readonly stateFlags: number;
  readonly health: number;
}

/** Every player's state at one server time. */
export interface TimedStates {
  readonly timeMs: number;
  readonly states: ReadonlyMap<number, RewindableState>;
}

/** A player as they stood at a rewound time. */
export interface RewoundPlayer {
  readonly feet: Vec3;
  crouched: boolean;
  yaw: number;
  gait: HitboxGait;
}

export function createRewoundPlayer(): RewoundPlayer {
  return { feet: { x: 0, y: 0, z: 0 }, crouched: false, yaw: 0, gait: HitboxGait.Upright };
}

/**
 * The time a shot is resolved at: the shooter's view time, held within the
 * rewind window ending at the server's present.
 *
 * Not a validation: a view time outside the window is what a client on a slow
 * link legitimately reports, so it is clamped, never refused.
 */
export function rewindTime(viewTimeMs: number, nowMs: number, maxRewindMs = MAX_REWIND_MS): number {
  if (!Number.isFinite(viewTimeMs)) return nowMs;
  return Math.min(nowMs, Math.max(nowMs - maxRewindMs, viewTimeMs));
}

/** Blend factor of `timeMs` between two sample times, as the client computes it. */
export function blendFactor(fromMs: number, toMs: number, timeMs: number): number {
  const span = toMs - fromMs;
  if (span <= 0) return 1;
  return (timeMs - fromMs) / span;
}

/** True when two consecutive positions are too far apart to blend between. */
export function isTeleport(from: Readonly<Vec3>, to: Readonly<Vec3>): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) > TELEPORT_DISTANCE;
}

/**
 * Where `playerId` was at `timeMs`, by the recorded history, written to `out`.
 * `history` runs oldest to newest; its last entry is normally the present.
 *
 * Returns `false` — the player cannot be hit at that time — when they are in no
 * entry around it, or are dead in either entry the time falls between. A player
 * who has just respawned is therefore not hittable at a time before their
 * respawn, and one who has just died is not hittable at a time after it.
 */
export function sampleHistory(
  history: readonly TimedStates[],
  timeMs: number,
  playerId: number,
  out: RewoundPlayer,
): boolean {
  const count = history.length;
  const first = history[0];
  const last = history[count - 1];
  if (first === undefined || last === undefined) return false;

  // Held before the first entry or after the last: moving at the speed of the
  // pair at that end, as the client's interpolator reports it.
  if (timeMs <= first.timeMs) return writeState(first.states.get(playerId), edgeSpeed(first, history[1], playerId), out);
  if (timeMs >= last.timeMs) return writeState(last.states.get(playerId), edgeSpeed(history[count - 2], last, playerId), out);

  // The newest pair straddling `timeMs`, searched from the newest end as the
  // client's interpolator does.
  let index = count - 2;
  while (index > 0 && (history[index]?.timeMs ?? Number.NEGATIVE_INFINITY) > timeMs) index -= 1;
  const from = history[index];
  const to = history[index + 1];
  if (from === undefined || to === undefined) return writeState(last.states.get(playerId), 0, out);
  const a = from.states.get(playerId);
  const b = to.states.get(playerId);

  // Joined or left between the two: only one side knows them.
  if (a === undefined || b === undefined) return writeState(a ?? b, 0, out);
  if (a.health <= 0 || b.health <= 0) return false;

  const t = blendFactor(from.timeMs, to.timeMs, timeMs);
  if (isTeleport(a.position, b.position)) return writeState(t < 1 ? a : b, 0, out);

  out.feet.x = a.position.x + (b.position.x - a.position.x) * t;
  out.feet.y = a.position.y + (b.position.y - a.position.y) * t;
  out.feet.z = a.position.z + (b.position.z - a.position.z) * t;
  // The short way round, exactly as the client's interpolator turns what it draws.
  out.yaw = wrapAngle(a.yaw + angleDelta(a.yaw, b.yaw) * t);
  // Flags are discrete: whichever state is nearer in time, as the client draws.
  const flags = (t < 0.5 ? a : b).stateFlags;
  out.crouched = (flags & StateFlag.Crouched) !== 0;
  // The gait from the distance actually travelled between the two, as the
  // client's animation picks it: a player sprinting into a wall keeps a
  // sprint's velocity, but stands, and is drawn standing.
  out.gait = hitboxGait(travelSpeed(a.position, b.position, to.timeMs - from.timeMs), flags);
  return true;
}

/**
 * Horizontal speed actually travelled from one recorded position to the next,
 * m/s: 0 across a teleport, or with no time between them. The client's
 * interpolator reports the same for the pair it draws between.
 */
export function travelSpeed(from: Readonly<Vec3>, to: Readonly<Vec3>, spanMs: number): number {
  if (spanMs <= 0 || isTeleport(from, to)) return 0;
  return Math.hypot(to.x - from.x, to.z - from.z) / (spanMs / 1000);
}

/** The travel speed of playerId over a pair of entries, or 0 if either lacks them. */
function edgeSpeed(from: TimedStates | undefined, to: TimedStates | undefined, playerId: number): number {
  const a = from?.states.get(playerId);
  const b = to?.states.get(playerId);
  if (from === undefined || to === undefined || a === undefined || b === undefined) return 0;
  return travelSpeed(a.position, b.position, to.timeMs - from.timeMs);
}

function writeState(state: RewindableState | undefined, speed: number, out: RewoundPlayer): boolean {
  if (state === undefined || state.health <= 0) return false;
  out.feet.x = state.position.x;
  out.feet.y = state.position.y;
  out.feet.z = state.position.z;
  out.yaw = state.yaw;
  out.crouched = (state.stateFlags & StateFlag.Crouched) !== 0;
  out.gait = hitboxGait(speed, state.stateFlags);
  return true;
}
