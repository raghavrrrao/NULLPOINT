import {
  HITBOX_CONFIG,
  nominalCameraOffset,
  shotPivot,
  type GameplayMap,
  type Vec3,
} from "../../packages/shared/src/index.ts";

/**
 * A combat test range, and how to aim across it.
 *
 * Open floor with two spawns 10 m apart, facing each other: the first player to
 * join stands at the origin, the second 10 m down −Z.
 */

export const RANGE: GameplayMap = {
  id: "test-range",
  name: "Range",
  summary: "Combat test range",
  bounds: { x: [-20, 20], z: [-40, 20] },
  geometry: [{ name: "floor", position: [0, -0.5, -10], size: [40, 1, 60], surface: "floor" }],
  spawns: [
    { id: "alpha", position: { x: 0, y: 0.05, z: 0 }, yaw: 0, cover: "none" },
    { id: "bravo", position: { x: 0, y: 0.05, z: -10 }, yaw: Math.PI, cover: "none" },
  ],
};

/** The same, with a full-height wall halfway between the spawns, its near face at z −4.8. */
export const WALLED: GameplayMap = {
  ...RANGE,
  id: "test-range-walled",
  geometry: [...RANGE.geometry, { name: "wall", position: [0, 2, -5], size: [6, 4, 0.4], surface: "wall" }],
};

/** Midway up the body hitbox, above the feet, m. */
export const CHEST = (HITBOX_CONFIG.bodyBottom + HITBOX_CONFIG.bodyTop) / 2;

export interface Look {
  yaw: number;
  pitch: number;
}

export function above(feet: Readonly<Vec3>, height: number): Vec3 {
  return { x: feet.x, y: feet.y + height, z: feet.z };
}

/**
 * The yaw and pitch whose crosshair passes through `target`, for a shooter
 * standing at `feet` with the nominal aiming camera — what a player lining the
 * crosshair up on it would send.
 */
export function aimAt(feet: Readonly<Vec3>, target: Readonly<Vec3>): Look {
  const pivot = shotPivot(feet, false, { x: 0, y: 0, z: 0 });
  const offset = { x: 0, y: 0, z: 0 };
  let yaw = Math.atan2(-(target.x - pivot.x), -(target.z - pivot.z));
  let pitch = 0;
  // The camera moves with the look, so the look that lines it up is a fixed
  // point; the camera is far enough behind for this to converge quickly.
  for (let i = 0; i < 30; i++) {
    nominalCameraOffset(yaw, pitch, true, offset);
    const dx = target.x - (pivot.x + offset.x);
    const dy = target.y - (pivot.y + offset.y);
    const dz = target.z - (pivot.z + offset.z);
    yaw = Math.atan2(-dx, -dz);
    pitch = Math.atan2(-dy, Math.hypot(dx, dz));
  }
  return { yaw, pitch };
}
