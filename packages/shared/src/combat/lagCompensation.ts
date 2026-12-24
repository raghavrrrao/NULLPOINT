import { MAX_REWIND_MS } from "../constants/combat.ts";
import { PLAYER_CONFIG } from "../constants/player.ts";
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

/**
 * How long a body takes to follow a change of pace, s (`strideSpeed`). Measured
 * on the drawn character, whose speed and clips are eased: 0.15 to 0.22 all fit,
 * at 60 frames a second and at 10.
 */
export const STRIDE_SMOOTHING_SECONDS = 0.18;

/** How many recorded steps a stride looks back over: half a second, past which nothing is left of a pace. */
const STRIDE_STEPS = 10;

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

  const stride = strideSpeed(history, (entry) => entry.states.get(playerId), timeMs);
  // Held before the first entry or after the last.
  if (timeMs <= first.timeMs) return writeState(first.states.get(playerId), stride, out);
  if (timeMs >= last.timeMs) return writeState(last.states.get(playerId), stride, out);

  // The newest pair straddling `timeMs`, searched from the newest end as the
  // client's interpolator does.
  let index = count - 2;
  while (index > 0 && (history[index]?.timeMs ?? Number.NEGATIVE_INFINITY) > timeMs) index -= 1;
  const from = history[index];
  const to = history[index + 1];
  if (from === undefined || to === undefined) return writeState(last.states.get(playerId), stride, out);
  const a = from.states.get(playerId);
  const b = to.states.get(playerId);

  // Joined or left between the two: only one side knows them.
  if (a === undefined || b === undefined) return writeState(a ?? b, stride, out);
  if (a.health <= 0 || b.health <= 0) return false;

  const t = blendFactor(from.timeMs, to.timeMs, timeMs);
  if (isTeleport(a.position, b.position)) return writeState(t < 1 ? a : b, stride, out);

  out.feet.x = a.position.x + (b.position.x - a.position.x) * t;
  out.feet.y = a.position.y + (b.position.y - a.position.y) * t;
  out.feet.z = a.position.z + (b.position.z - a.position.z) * t;
  // The short way round, exactly as the client's interpolator turns what it draws.
  out.yaw = wrapAngle(a.yaw + angleDelta(a.yaw, b.yaw) * t);
  // Flags are discrete: whichever state is nearer in time, as the client draws.
  const flags = (t < 0.5 ? a : b).stateFlags;
  out.crouched = (flags & StateFlag.Crouched) !== 0;
  out.gait = strideGait(stride, flags);
  return true;
}

/** What a stride is read from: one recorded moment of a player. */
type StrideState = Pick<RewindableState, "position" | "stateFlags">;

/**
 * How fast a player is seen striding at `timeMs`, m/s, which decides how far
 * their upper body leans (`HitboxGait`).
 *
 * The distance actually travelled between recorded states, not the commanded
 * velocity: a player sprinting into a wall keeps a sprint's velocity, but
 * stands. In the air nobody strides. And eased, because the body on the
 * shooter's screen is: someone who turns back at a sprint passes through a
 * standstill in no time, and is never seen to stand up. Taken from the instant,
 * the head's volume was up to 23 cm from the drawn head for 0.1 to 0.2 s after
 * every start, stop, turn and landing at a sprint.
 *
 * The server's rewind and the client's interpolator both ask here, of the same
 * states.
 *
 * @param stateOf The player's state in an entry; `undefined` if they are not in it.
 */
export function strideSpeed<Entry extends { readonly timeMs: number }>(
  entries: readonly Entry[],
  stateOf: (entry: Entry) => StrideState | undefined,
  timeMs: number,
): number {
  let newest = entries.length - 1;
  while (newest > 1 && (entries[newest - 1]?.timeMs ?? Number.NEGATIVE_INFINITY) >= timeMs) newest -= 1;

  let stride: number | null = null;
  for (let i = Math.max(1, newest - STRIDE_STEPS + 1); i <= newest; i++) {
    const from = entries[i - 1];
    const to = entries[i];
    if (from === undefined || to === undefined) continue;
    const a = stateOf(from);
    const b = stateOf(to);
    if (a === undefined || b === undefined) continue;
    const striding = (a.stateFlags & b.stateFlags & StateFlag.Grounded) !== 0;
    const pace = striding ? Math.min(travelSpeed(a.position, b.position, to.timeMs - from.timeMs), PLAYER_CONFIG.sprintSpeed) : 0;
    const seconds = Math.max(0, (i === newest ? timeMs : to.timeMs) - from.timeMs) / 1000;
    stride = stride === null ? pace : pace + (stride - pace) * Math.exp(-seconds / STRIDE_SMOOTHING_SECONDS);
  }
  return stride ?? 0;
}

/** The gait of a stride. Being in the air is in the stride already, and fades with it. */
export function strideGait(stride: number, stateFlags: number): HitboxGait {
  return hitboxGait(stride, stateFlags | StateFlag.Grounded);
}

/**
 * Horizontal speed actually travelled from one recorded position to the next,
 * m/s: 0 across a teleport, or with no time between them.
 */
export function travelSpeed(from: Readonly<Vec3>, to: Readonly<Vec3>, spanMs: number): number {
  if (spanMs <= 0 || isTeleport(from, to)) return 0;
  return Math.hypot(to.x - from.x, to.z - from.z) / (spanMs / 1000);
}

function writeState(state: RewindableState | undefined, stride: number, out: RewoundPlayer): boolean {
  if (state === undefined || state.health <= 0) return false;
  out.feet.x = state.position.x;
  out.feet.y = state.position.y;
  out.feet.z = state.position.z;
  out.yaw = state.yaw;
  out.crouched = (state.stateFlags & StateFlag.Crouched) !== 0;
  out.gait = strideGait(stride, state.stateFlags);
  return true;
}
