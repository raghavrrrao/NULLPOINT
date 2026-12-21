import { HITBOX_CONFIG } from "../constants/combat.ts";
import { PLAYER_CONFIG } from "../constants/player.ts";
import type { Vec3 } from "../math/index.ts";
import { StateFlag } from "../protocol/constants.ts";
import { resolveMovementState } from "../sim/movement.ts";
import { MovementState } from "../types/index.ts";

/**
 * Player hitboxes and the ray tests against them.
 *
 * Analytic on purpose. Players are not in Rapier's broad phase on either side —
 * indexing their capsules there changes how the character controller resolves
 * contacts, which breaks prediction parity (`ServerWorld`) — so a shot cannot
 * ask Rapier whether it hit a player. These tests answer instead, in plain
 * arithmetic that runs identically in the browser and on the server.
 *
 * Every direction passed in must be unit length; every distance returned is
 * along it, in metres. A ray that starts inside a shape hits it at distance 0.
 */

export const HitZone = {
  None: 0,
  Body: 1,
  Head: 2,
} as const;
export type HitZone = (typeof HitZone)[keyof typeof HitZone];

export interface HitboxHit {
  /** Along the ray from its origin, m. */
  distance: number;
  zone: HitZone;
}

export function createHitboxHit(): HitboxHit {
  return { distance: 0, zone: HitZone.None };
}

/** Distance to the first intersection with a sphere, or `null`. */
export function raySphere(
  origin: Readonly<Vec3>,
  direction: Readonly<Vec3>,
  centre: Readonly<Vec3>,
  radius: number,
): number | null {
  const ox = origin.x - centre.x;
  const oy = origin.y - centre.y;
  const oz = origin.z - centre.z;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  if (c <= 0) return 0;
  const b = ox * direction.x + oy * direction.y + oz * direction.z;
  // Outside and pointing away: the sphere is behind the ray.
  if (b >= 0) return null;
  const discriminant = b * b - c;
  if (discriminant < 0) return null;
  return -b - Math.sqrt(discriminant);
}

/**
 * Distance to the first intersection with a vertical capsule — the segment
 * from `(x, bottom, z)` to `(x, top, z)` swept by `radius` — or `null`.
 *
 * The capsule is the union of a cylinder band and two end spheres, so its
 * first intersection is the nearest of the band's side wall (within the band)
 * and the two spheres. The band's flat ends need no test: they lie inside the
 * end spheres, which any ray crossing them has already entered.
 */
export function rayVerticalCapsule(
  origin: Readonly<Vec3>,
  direction: Readonly<Vec3>,
  x: number,
  z: number,
  bottom: number,
  top: number,
  radius: number,
): number | null {
  const ox = origin.x - x;
  const oz = origin.z - z;
  const r2 = radius * radius;

  const nearestY = origin.y < bottom ? bottom : origin.y > top ? top : origin.y;
  const dy = origin.y - nearestY;
  if (ox * ox + dy * dy + oz * oz <= r2) return 0;

  let best: number | null = null;

  const a = direction.x * direction.x + direction.z * direction.z;
  if (a > 1e-12) {
    const b = ox * direction.x + oz * direction.z;
    const c = ox * ox + oz * oz - r2;
    const discriminant = b * b - a * c;
    if (discriminant >= 0) {
      const t = (-b - Math.sqrt(discriminant)) / a;
      if (t >= 0) {
        const y = origin.y + direction.y * t;
        if (y >= bottom && y <= top) best = t;
      }
    }
  }

  const lower = raySphere(origin, direction, { x, y: bottom, z }, radius);
  if (lower !== null && (best === null || lower < best)) best = lower;
  const upper = raySphere(origin, direction, { x, y: top, z }, radius);
  if (upper !== null && (best === null || upper < best)) best = upper;
  return best;
}

/**
 * The gaits that carry the head lower and further ahead than standing: the
 * run and sprint clips lean the upper body into the stride (A-16).
 */
export const HitboxGait = {
  Upright: 0,
  Run: 1,
  Sprint: 2,
} as const;
export type HitboxGait = (typeof HitboxGait)[keyof typeof HitboxGait];

/**
 * The gait a player is drawn in, by the rule that picks their animation clip
 * (`resolveMovementState`): from the horizontal speed actually travelled —
 * not the commanded velocity, which a player pushing into a wall keeps — and
 * the grounded and crouched flags. Crouched or airborne, the head is placed as
 * upright, so vertical speed plays no part.
 */
export function hitboxGait(horizontalSpeed: number, stateFlags: number): HitboxGait {
  const state = resolveMovementState(
    horizontalSpeed,
    0,
    (stateFlags & StateFlag.Grounded) !== 0,
    (stateFlags & StateFlag.Crouched) !== 0,
    PLAYER_CONFIG,
  );
  if (state === MovementState.Sprint) return HitboxGait.Sprint;
  if (state === MovementState.Run) return HitboxGait.Run;
  return HitboxGait.Upright;
}

/** How a player stands, as far as their hitboxes care. */
export interface HitboxPose {
  readonly feet: Readonly<Vec3>;
  readonly crouched: boolean;
  /** The body's facing, radians, as drawn: forward is `(−sin yaw, 0, −cos yaw)`. */
  readonly yaw: number;
  /** Standing only: a crouch has its own heights. */
  readonly gait: HitboxGait;
}

/** The head sphere's centre above the feet and ahead of them, m. */
function headPlacement(pose: HitboxPose): { readonly up: number; readonly ahead: number } {
  const config = HITBOX_CONFIG;
  if (pose.crouched) return { up: config.crouchHeadHeight, ahead: config.crouchHeadForward };
  if (pose.gait === HitboxGait.Sprint) return { up: config.sprintHeadHeight, ahead: config.sprintHeadForward };
  if (pose.gait === HitboxGait.Run) return { up: config.runHeadHeight, ahead: config.runHeadForward };
  return { up: config.headHeight, ahead: config.headForward };
}

/**
 * Upper end of the body capsule's centre line above the feet, m. Lowered with
 * the head in a run or sprint, so the capsule does not cover the back of a
 * head that has dropped into it.
 */
function bodyTop(pose: HitboxPose): number {
  const config = HITBOX_CONFIG;
  if (pose.crouched) return config.crouchBodyTop;
  return config.bodyTop - (config.headHeight - headPlacement(pose).up);
}

/**
 * Centre of `pose`'s head sphere, written to `out`. Ahead of the feet along the
 * facing, because the drawn head is: the rifle carry leans the upper body
 * forward, a run or sprint further, and a crouch further still (A-16).
 */
export function headCentre(pose: HitboxPose, out: Vec3): Vec3 {
  const { up, ahead } = headPlacement(pose);
  out.x = pose.feet.x - Math.sin(pose.yaw) * ahead;
  out.y = pose.feet.y + up;
  out.z = pose.feet.z - Math.cos(pose.yaw) * ahead;
  return out;
}

/** Upper end of the body capsule's centre line, world height, m. */
export function bodyCapsuleTop(pose: HitboxPose): number {
  return pose.feet.y + bodyTop(pose);
}

const scratchHead: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * The nearest hit on one player's hitboxes within `maxDistance`, written into
 * `out`. Returns `false` (leaving `out` untouched) on a miss.
 *
 * Where the head and body overlap at the neck, the nearer surface decides; an
 * exact tie goes to the head.
 */
export function raycastHitboxes(
  origin: Readonly<Vec3>,
  direction: Readonly<Vec3>,
  maxDistance: number,
  pose: HitboxPose,
  out: HitboxHit,
): boolean {
  const config = HITBOX_CONFIG;
  const { feet } = pose;
  const head = raySphere(origin, direction, headCentre(pose, scratchHead), config.headRadius);
  const body = rayVerticalCapsule(
    origin,
    direction,
    feet.x,
    feet.z,
    feet.y + config.bodyBottom,
    bodyCapsuleTop(pose),
    config.bodyRadius,
  );

  const headDistance = head !== null && head <= maxDistance ? head : null;
  const bodyDistance = body !== null && body <= maxDistance ? body : null;
  if (headDistance !== null && (bodyDistance === null || headDistance <= bodyDistance)) {
    out.distance = headDistance;
    out.zone = HitZone.Head;
    return true;
  }
  if (bodyDistance !== null) {
    out.distance = bodyDistance;
    out.zone = HitZone.Body;
    return true;
  }
  return false;
}
