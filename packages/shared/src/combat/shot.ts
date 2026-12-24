import { CAMERA_CONFIG } from "../constants/camera.ts";
import {
  CAMERA_REPORT_MAX_REACH,
  CAMERA_WALL_PADDING,
  HEADSHOT_MULTIPLIER,
  SHOT_MUZZLE_OFFSET,
} from "../constants/combat.ts";
import type { Vec3 } from "../math/index.ts";
import { applySpread, createRandom, damageAtDistance } from "./ballistics.ts";
import { HitZone, createHitboxHit, raycastHitboxes, type HitboxPose } from "./hitbox.ts";
import { spreadFor, type WeaponDefinition } from "./weapon.ts";

/**
 * Where one hitscan shot goes — the same function on the server, which decides
 * it, and on the shooting client, which predicts the tracer.
 *
 * A third-person shot is two rays, as it always was on the client
 * (`WeaponSystem`): the **crosshair ray** from the camera finds the point the
 * player is aiming at, and the **shot ray** from the muzzle toward that point is
 * the one that hits. Only the second can hit anything, which is what stops a
 * player shooting from behind cover with nothing exposed but their camera.
 *
 * Nothing here touches Rapier or Three.js. Static geometry is asked through a
 * {@link StaticRaycast} callback, players through the analytic hitboxes.
 * Directions are unit vectors; yaw and pitch follow `ThirdPersonCamera`:
 * forward is `(−sin yaw · cos pitch, −sin pitch, −cos yaw · cos pitch)`, so a
 * positive pitch looks down.
 */

export const ShotOutcome = {
  /** Nothing within range. */
  Miss: 0,
  /** Stopped by the map. */
  World: 1,
  /** Struck a player's hitbox. */
  Player: 2,
} as const;
export type ShotOutcome = (typeof ShotOutcome)[keyof typeof ShotOutcome];

/** Distance along a ray to the first static surface within `maxDistance`, or `null`. */
export type StaticRaycast = (origin: Readonly<Vec3>, direction: Readonly<Vec3>, maxDistance: number) => number | null;

/** A player a shot may hit, standing as the shooter saw them. */
export interface ShotTarget extends HitboxPose {
  readonly playerId: number;
}

/** Everything a shot is decided from. All of it is the server's, bar the camera. */
export interface ShotRequest {
  readonly shooterId: number;
  /** The shooter's feet after the command that fired was applied. */
  readonly feet: Readonly<Vec3>;
  readonly crouching: boolean;
  /** The command's look direction, radians, as quantised on the wire. */
  readonly yaw: number;
  readonly pitch: number;
  readonly aiming: boolean;
  /**
   * The shooter's camera relative to their look pivot, as reported (`C_SHOT`)
   * and already within {@link CAMERA_REPORT_MAX_REACH}. `null` when no report
   * arrived: a nominal camera is used instead.
   */
  readonly cameraOffset: Readonly<Vec3> | null;
  /** The weapon's shot count including this shot. Seeds the spread. */
  readonly shotCounter: number;
}

export interface ShotResult {
  /** The nominal muzzle the shot left from. */
  readonly muzzle: Vec3;
  /** Where it stopped: a surface, a hitbox, or the end of its range. */
  readonly end: Vec3;
  outcome: ShotOutcome;
  /** The player hit, or `0`. */
  victimId: number;
  zone: HitZone;
  /** From the muzzle to `end`, m. Damage falls off with it. */
  distance: number;
}

export function createShotResult(): ShotResult {
  return {
    muzzle: { x: 0, y: 0, z: 0 },
    end: { x: 0, y: 0, z: 0 },
    outcome: ShotOutcome.Miss,
    victimId: 0,
    zone: HitZone.None,
    distance: 0,
  };
}

/** The view direction for a yaw and pitch. */
export function viewDirection(yaw: number, pitch: number, out: Vec3): Vec3 {
  const cosPitch = Math.cos(pitch);
  out.x = -Math.sin(yaw) * cosPitch;
  out.y = -Math.sin(pitch);
  out.z = -Math.cos(yaw) * cosPitch;
  return out;
}

/** The look pivot: the point the camera orbits, above the feet. */
export function shotPivot(feet: Readonly<Vec3>, crouching: boolean, out: Vec3): Vec3 {
  out.x = feet.x;
  out.y = feet.y + (crouching ? CAMERA_CONFIG.crouchPivotHeight : CAMERA_CONFIG.pivotHeight);
  out.z = feet.z;
  return out;
}

/** The nominal muzzle: the pivot plus {@link SHOT_MUZZLE_OFFSET} in the aim frame. */
export function muzzlePosition(pivot: Readonly<Vec3>, yaw: number, pitch: number, out: Vec3): Vec3 {
  const forward = viewDirection(yaw, pitch, scratch.basisForward);
  // Right is level, so a rifle does not roll as the player looks up or down.
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);
  // up = right × forward.
  const upX = -forward.y * rightZ;
  const upY = rightZ * forward.x - rightX * forward.z;
  const upZ = rightX * forward.y;
  const { right, up, forward: ahead } = SHOT_MUZZLE_OFFSET;
  out.x = pivot.x + rightX * right + upX * up + forward.x * ahead;
  out.y = pivot.y + upY * up + forward.y * ahead;
  out.z = pivot.z + rightZ * right + upZ * up + forward.z * ahead;
  return out;
}

/**
 * Where the camera nominally sits relative to the pivot: the unobstructed boom
 * and shoulder offset of `ThirdPersonCamera`. Used for a shot no report arrived
 * for, so it still converges on roughly the right aim point.
 */
export function nominalCameraOffset(yaw: number, pitch: number, aiming: boolean, out: Vec3): Vec3 {
  const distance = aiming ? CAMERA_CONFIG.aimDistance : CAMERA_CONFIG.distance;
  const shoulder = aiming ? CAMERA_CONFIG.aimShoulderOffset : CAMERA_CONFIG.shoulderOffset;
  const lift = aiming ? CAMERA_CONFIG.aimPivotLift : 0;
  const cosPitch = Math.cos(pitch);
  out.x = Math.cos(yaw) * shoulder + Math.sin(yaw) * cosPitch * distance;
  out.y = lift + Math.sin(pitch) * distance;
  out.z = -Math.sin(yaw) * shoulder + Math.cos(yaw) * cosPitch * distance;
  return out;
}

/**
 * The largest camera offset a client reports, m: just inside the server's
 * limit, so millimetre rounding on the wire cannot carry a clamped offset over
 * it.
 */
export const CAMERA_REPORT_CLAMP = CAMERA_REPORT_MAX_REACH - 0.01;

/** Shortens an offset to {@link CAMERA_REPORT_CLAMP}. The client's half of the reach rule. */
export function clampCameraOffset(offset: Readonly<Vec3>, out: Vec3): Vec3 {
  const length = Math.hypot(offset.x, offset.y, offset.z);
  const scale = length > CAMERA_REPORT_CLAMP ? CAMERA_REPORT_CLAMP / length : 1;
  out.x = offset.x * scale;
  out.y = offset.y * scale;
  out.z = offset.z * scale;
  return out;
}

/**
 * The spread seed for one shot: a 32-bit hash of who fired and their shot
 * count, so the client's predicted tracer and the server's ray deviate
 * identically without either side sending a random number.
 */
export function shotSpreadSeed(playerId: number, shotCounter: number): number {
  let h = Math.imul((playerId ^ 0x9e3779b9) >>> 0, 0x85ebca6b) ^ Math.imul(shotCounter >>> 0, 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Damage a hit does, whole hit points: the weapon's falloff at that distance,
 * doubled on the head. Whole numbers keep health exact on the wire (`u16`).
 */
export function shotDamage(definition: WeaponDefinition, distance: number, zone: HitZone): number {
  if (zone === HitZone.None) return 0;
  const multiplier = zone === HitZone.Head ? HEADSHOT_MULTIPLIER : 1;
  return Math.round(damageAtDistance(definition, distance) * multiplier);
}

interface RayHit {
  distance: number;
  outcome: ShotOutcome;
  victimId: number;
  zone: HitZone;
}

const scratch = {
  pivot: { x: 0, y: 0, z: 0 },
  forward: { x: 0, y: 0, z: 0 },
  basisForward: { x: 0, y: 0, z: 0 },
  offset: { x: 0, y: 0, z: 0 },
  camera: { x: 0, y: 0, z: 0 },
  aimStart: { x: 0, y: 0, z: 0 },
  aimPoint: { x: 0, y: 0, z: 0 },
  direction: { x: 0, y: 0, z: 0 },
  spread: { x: 0, y: 0, z: 0 },
  hitbox: createHitboxHit(),
  hit: { distance: 0, outcome: ShotOutcome.Miss, victimId: 0, zone: HitZone.None } as RayHit,
};

/** The nearest static surface or hitbox along a ray, excluding the shooter. */
function nearestHit(
  origin: Readonly<Vec3>,
  direction: Readonly<Vec3>,
  maxDistance: number,
  targets: readonly ShotTarget[],
  shooterId: number,
  castStatic: StaticRaycast,
  out: RayHit,
): RayHit {
  out.distance = maxDistance;
  out.outcome = ShotOutcome.Miss;
  out.victimId = 0;
  out.zone = HitZone.None;

  const wall = castStatic(origin, direction, maxDistance);
  if (wall !== null && wall <= maxDistance) {
    out.distance = Math.max(0, wall);
    out.outcome = ShotOutcome.World;
  }
  for (const target of targets) {
    if (target.playerId === shooterId) continue;
    if (!raycastHitboxes(origin, direction, out.distance, target, scratch.hitbox)) continue;
    // Strictly nearer than a wall at the same distance: the wall wins a tie.
    if (out.outcome === ShotOutcome.World && scratch.hitbox.distance >= out.distance) continue;
    out.distance = scratch.hitbox.distance;
    out.outcome = ShotOutcome.Player;
    out.victimId = target.playerId;
    out.zone = scratch.hitbox.zone;
  }
  return out;
}

function pointAlong(origin: Readonly<Vec3>, direction: Readonly<Vec3>, distance: number, out: Vec3): Vec3 {
  out.x = origin.x + direction.x * distance;
  out.y = origin.y + direction.y * distance;
  out.z = origin.z + direction.z * distance;
  return out;
}

/**
 * The camera position a shot is aimed from: the pivot plus the offset, pulled
 * in front of any wall between them. A reported camera can therefore never sit
 * behind geometry the shooter's own pivot cannot see past.
 */
export function placeCamera(
  pivot: Readonly<Vec3>,
  offset: Readonly<Vec3>,
  castStatic: StaticRaycast,
  out: Vec3,
): Vec3 {
  const length = Math.hypot(offset.x, offset.y, offset.z);
  if (length < 1e-6) {
    out.x = pivot.x;
    out.y = pivot.y;
    out.z = pivot.z;
    return out;
  }
  const direction = scratch.direction;
  direction.x = offset.x / length;
  direction.y = offset.y / length;
  direction.z = offset.z / length;
  const wall = castStatic(pivot, direction, length);
  const reach = wall === null ? length : Math.max(0, Math.min(length, wall - CAMERA_WALL_PADDING));
  return pointAlong(pivot, direction, reach, out);
}

/**
 * Resolves one shot against the map and the given targets, writing the result
 * into `out`.
 *
 * `targets` should hold the players as the shooter saw them (see
 * `lagCompensation.ts`) and only those who can be hit; the shooter is skipped
 * whether listed or not.
 */
export function resolveShot(
  request: ShotRequest,
  targets: readonly ShotTarget[],
  castStatic: StaticRaycast,
  definition: WeaponDefinition,
  out: ShotResult,
): ShotResult {
  const range = definition.range;
  const pivot = shotPivot(request.feet, request.crouching, scratch.pivot);
  const forward = viewDirection(request.yaw, request.pitch, scratch.forward);

  // 1. The crosshair ray. It starts level with the shooter, not at the camera,
  //    so nothing between the camera and the shooter can become the aim point.
  const offset = request.cameraOffset ?? nominalCameraOffset(request.yaw, request.pitch, request.aiming, scratch.offset);
  const camera = placeCamera(pivot, offset, castStatic, scratch.camera);
  const depth = Math.max(
    0,
    (pivot.x - camera.x) * forward.x + (pivot.y - camera.y) * forward.y + (pivot.z - camera.z) * forward.z,
  );
  const aimStart = pointAlong(camera, forward, depth, scratch.aimStart);
  const aim = nearestHit(aimStart, forward, range, targets, request.shooterId, castStatic, scratch.hit);
  const aimPoint = pointAlong(aimStart, forward, aim.distance, scratch.aimPoint);

  // 2. Out from the pivot to the muzzle. A wall or a player in that span takes
  //    the shot at point blank: the muzzle is inside or beyond it.
  const muzzle = muzzlePosition(pivot, request.yaw, request.pitch, out.muzzle);
  const toMuzzle = scratch.direction;
  toMuzzle.x = muzzle.x - pivot.x;
  toMuzzle.y = muzzle.y - pivot.y;
  toMuzzle.z = muzzle.z - pivot.z;
  const armLength = Math.hypot(toMuzzle.x, toMuzzle.y, toMuzzle.z);
  toMuzzle.x /= armLength;
  toMuzzle.y /= armLength;
  toMuzzle.z /= armLength;
  const arm = nearestHit(pivot, toMuzzle, armLength, targets, request.shooterId, castStatic, scratch.hit);
  if (arm.outcome !== ShotOutcome.Miss) {
    pointAlong(pivot, toMuzzle, arm.distance, out.end);
    out.outcome = arm.outcome;
    out.victimId = arm.victimId;
    out.zone = arm.zone;
    out.distance = 0;
    return out;
  }

  // 3. From the muzzle toward the aim point, deflected by the seeded spread. An
  //    aim point at or behind the muzzle — a target pressed against the shooter
  //    — gives no usable direction, so the view direction stands in.
  const direction = scratch.direction;
  direction.x = aimPoint.x - muzzle.x;
  direction.y = aimPoint.y - muzzle.y;
  direction.z = aimPoint.z - muzzle.z;
  const toAim = Math.hypot(direction.x, direction.y, direction.z);
  const ahead = direction.x * forward.x + direction.y * forward.y + direction.z * forward.z;
  if (toAim < 1e-3 || ahead <= 0) {
    direction.x = forward.x;
    direction.y = forward.y;
    direction.z = forward.z;
  } else {
    direction.x /= toAim;
    direction.y /= toAim;
    direction.z /= toAim;
  }
  const random = createRandom(shotSpreadSeed(request.shooterId, request.shotCounter));
  const shotDirection = applySpread(direction, spreadFor(definition, request.aiming), random, scratch.spread);

  const shot = nearestHit(muzzle, shotDirection, range, targets, request.shooterId, castStatic, scratch.hit);
  pointAlong(muzzle, shotDirection, shot.distance, out.end);
  out.outcome = shot.outcome;
  out.victimId = shot.victimId;
  out.zone = shot.zone;
  out.distance = shot.distance;
  return out;
}
