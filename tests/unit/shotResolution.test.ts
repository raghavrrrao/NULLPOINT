import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { HitZone, HitboxGait } from "../../packages/shared/src/combat/hitbox.ts";
import {
  CAMERA_REPORT_CLAMP,
  ShotOutcome,
  clampCameraOffset,
  createShotResult,
  muzzlePosition,
  nominalCameraOffset,
  placeCamera,
  resolveShot,
  shotDamage,
  shotPivot,
  shotSpreadSeed,
  viewDirection,
  type ShotRequest,
  type ShotTarget,
  type StaticRaycast,
} from "../../packages/shared/src/combat/shot.ts";
import { ASSAULT_RIFLE, type WeaponDefinition } from "../../packages/shared/src/combat/weapon.ts";
import { CAMERA_CONFIG } from "../../packages/shared/src/constants/camera.ts";
import { CAMERA_REPORT_MAX_REACH, HITBOX_CONFIG, SHOT_MUZZLE_OFFSET } from "../../packages/shared/src/constants/combat.ts";
import type { Vec3 } from "../../packages/shared/src/math/index.ts";

/** No spread, so a test can aim exactly. */
const EXACT: WeaponDefinition = { ...ASSAULT_RIFLE, hipSpread: 0, aimSpread: 0 };

interface Box {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** Slab-method ray/box test, standing in for Rapier's static query. */
function boxes(...walls: Box[]): StaticRaycast {
  return (origin, direction, maxDistance) => {
    let best: number | null = null;
    for (const wall of walls) {
      let near = 0;
      let far = maxDistance;
      let hit = true;
      for (const axis of ["x", "y", "z"] as const) {
        const o = origin[axis];
        const d = direction[axis];
        if (Math.abs(d) < 1e-12) {
          if (o < wall.min[axis] || o > wall.max[axis]) hit = false;
          continue;
        }
        let t1 = (wall.min[axis] - o) / d;
        let t2 = (wall.max[axis] - o) / d;
        if (t1 > t2) [t1, t2] = [t2, t1];
        near = Math.max(near, t1);
        far = Math.min(far, t2);
        if (near > far) hit = false;
      }
      if (hit && (best === null || near < best)) best = near;
    }
    return best;
  };
}

const OPEN: StaticRaycast = () => null;

/** A shooter at the origin facing −Z, camera straight behind the pivot unless told otherwise. */
function request(overrides: Partial<ShotRequest> = {}): ShotRequest {
  return {
    shooterId: 1,
    feet: { x: 0, y: 0, z: 0 },
    crouching: false,
    yaw: 0,
    pitch: 0,
    aiming: false,
    cameraOffset: { x: 0, y: 0, z: 3 },
    shotCounter: 1,
    ...overrides,
  };
}

/** A player at `(x, 0, z)`, facing the shooter, who looks down −Z from the origin. */
function target(playerId: number, x: number, z: number, crouched = false): ShotTarget {
  return { playerId, feet: { x, y: 0, z }, crouched, yaw: Math.PI, gait: HitboxGait.Upright };
}

/**
 * Pitch that brings the crosshair ray down to `height` at `distance` ahead of
 * the shooter. The ray starts at the default test camera, 3 m behind the pivot.
 */
function pitchTo(height: number, distance: number): number {
  return Math.atan2(CAMERA_CONFIG.pivotHeight - height, distance + 3);
}

describe("shot geometry", () => {
  it("looks along −Z at yaw 0, and down for a positive pitch", () => {
    const forward = viewDirection(0, 0, { x: 0, y: 0, z: 0 });
    assert.deepEqual(forward, { x: -0, y: -0, z: -1 });
    const down = viewDirection(0, 0.3, { x: 0, y: 0, z: 0 });
    assert.ok(down.y < 0);
    assert.ok(Math.abs(Math.hypot(down.x, down.y, down.z) - 1) < 1e-12);
  });

  it("pivots at the camera's pivot height, lower when crouched", () => {
    const feet = { x: 1, y: 2, z: 3 };
    assert.equal(shotPivot(feet, false, { x: 0, y: 0, z: 0 }).y, 2 + CAMERA_CONFIG.pivotHeight);
    assert.equal(shotPivot(feet, true, { x: 0, y: 0, z: 0 }).y, 2 + CAMERA_CONFIG.crouchPivotHeight);
  });

  it("puts the nominal muzzle right of, below and ahead of the pivot", () => {
    const pivot = { x: 0, y: 1.62, z: 0 };
    const muzzle = muzzlePosition(pivot, 0, 0, { x: 0, y: 0, z: 0 });
    assert.ok(Math.abs(muzzle.x - SHOT_MUZZLE_OFFSET.right) < 1e-12);
    assert.ok(Math.abs(muzzle.y - (1.62 + SHOT_MUZZLE_OFFSET.up)) < 1e-12);
    assert.ok(Math.abs(muzzle.z + SHOT_MUZZLE_OFFSET.forward) < 1e-12);
    // Facing −X (yaw π/2) the right-hand side is −Z.
    const turned = muzzlePosition(pivot, Math.PI / 2, 0, { x: 0, y: 0, z: 0 });
    assert.ok(Math.abs(turned.x + SHOT_MUZZLE_OFFSET.forward) < 1e-12);
    assert.ok(Math.abs(turned.z + SHOT_MUZZLE_OFFSET.right) < 1e-12);
  });

  it("keeps the nominal camera within the reach a report may claim", () => {
    for (const aiming of [false, true]) {
      for (const pitch of [CAMERA_CONFIG.minPitch, 0, CAMERA_CONFIG.maxPitch]) {
        const offset = nominalCameraOffset(1.1, pitch, aiming, { x: 0, y: 0, z: 0 });
        assert.ok(Math.hypot(offset.x, offset.y, offset.z) < CAMERA_REPORT_MAX_REACH);
      }
    }
    const level = nominalCameraOffset(0, 0, false, { x: 0, y: 0, z: 0 });
    assert.ok(Math.abs(level.x - CAMERA_CONFIG.shoulderOffset) < 1e-12, "shoulder to the right");
    assert.ok(Math.abs(level.z - CAMERA_CONFIG.distance) < 1e-12, "boom behind");
  });

  it("clamps a reported camera just inside the reach and leaves a near one alone", () => {
    const far = clampCameraOffset({ x: 0, y: 30, z: 40 }, { x: 0, y: 0, z: 0 });
    assert.ok(Math.abs(Math.hypot(far.x, far.y, far.z) - CAMERA_REPORT_CLAMP) < 1e-12);
    assert.ok(CAMERA_REPORT_CLAMP < CAMERA_REPORT_MAX_REACH);
    assert.deepEqual(clampCameraOffset({ x: 1, y: 2, z: 2 }, { x: 0, y: 0, z: 0 }), { x: 1, y: 2, z: 2 });
  });

  it("pulls a camera reported behind a wall in front of it", () => {
    const wall = boxes({ min: { x: -5, y: 0, z: 1 }, max: { x: 5, y: 5, z: 1.2 } });
    const pivot = { x: 0, y: 1.62, z: 0 };
    const camera = placeCamera(pivot, { x: 0, y: 0, z: 3 }, wall, { x: 0, y: 0, z: 0 });
    assert.ok(camera.z < 1 && camera.z > 0.9, `camera at z ${camera.z}`);
  });
});

describe("resolveShot", () => {
  const out = createShotResult();

  it("hits a player in the head for double damage", () => {
    const result = resolveShot(request(), [target(2, 0, -10)], OPEN, EXACT, out);
    assert.equal(result.outcome, ShotOutcome.Player);
    assert.equal(result.victimId, 2);
    assert.equal(result.zone, HitZone.Head);
    assert.equal(shotDamage(EXACT, result.distance, result.zone), 50);
  });

  it("hits a player in the body for the weapon's damage", () => {
    const result = resolveShot(request({ pitch: pitchTo(1.0, 10) }), [target(2, 0, -10)], OPEN, EXACT, out);
    assert.equal(result.outcome, ShotOutcome.Player);
    assert.equal(result.zone, HitZone.Body);
    assert.equal(shotDamage(EXACT, result.distance, result.zone), 25);
  });

  it("is stopped by a wall between the two", () => {
    const wall = boxes({ min: { x: -3, y: 0, z: -5.2 }, max: { x: 3, y: 4, z: -5 } });
    const result = resolveShot(request(), [target(2, 0, -10)], wall, EXACT, out);
    assert.equal(result.outcome, ShotOutcome.World);
    assert.equal(result.victimId, 0);
    assert.ok(Math.abs(result.end.z + 5) < 1e-9, `ended at z ${result.end.z}`);
  });

  it("passes over cover lower than the shot", () => {
    const low = boxes({ min: { x: -3, y: 0, z: -5.5 }, max: { x: 3, y: 1.0, z: -5 } });
    const result = resolveShot(request(), [target(2, 0, -10)], low, EXACT, out);
    assert.equal(result.outcome, ShotOutcome.Player);
  });

  it("shoots the wall, not through it, when pressed up against it", () => {
    // The capsule's front is 0.34 m ahead; the nominal muzzle is 0.8 m ahead.
    const wall = boxes({ min: { x: -3, y: 0, z: -2 }, max: { x: 3, y: 4, z: -0.4 } });
    const result = resolveShot(request(), [target(2, 0, -10)], wall, EXACT, out);
    assert.equal(result.outcome, ShotOutcome.World);
    assert.equal(result.distance, 0);
    assert.ok(result.end.z > -0.41, `ended at z ${result.end.z}`);
  });

  it("cannot hit around a corner the muzzle is behind, whatever the camera sees", () => {
    // A wall ahead and to the right hides the target from the muzzle (0.2 m
    // right of the pivot); a camera reported out to the left sees past it.
    const corner = boxes({ min: { x: 0, y: 0, z: -3 }, max: { x: 3, y: 4, z: -2 } });
    const peeking = request({ cameraOffset: { x: -0.5, y: 0, z: 2 } });
    const victim = target(2, -0.5, -10);
    // Control: with the wall gone, this camera and aim do hit the target.
    assert.equal(resolveShot(peeking, [victim], OPEN, EXACT, out).victimId, 2);
    const result = resolveShot(peeking, [victim], corner, EXACT, out);
    assert.equal(result.outcome, ShotOutcome.World);
    assert.ok(Math.abs(result.end.z + 2) < 1e-9, `ended at z ${result.end.z}`);
  });

  it("never hits the shooter", () => {
    const self = target(1, 0, 0);
    const result = resolveShot(request(), [self], OPEN, EXACT, out);
    assert.equal(result.outcome, ShotOutcome.Miss);
  });

  it("does not aim at a player standing between the camera and the shooter", () => {
    // The crosshair is on player 2's head. Player 3 stands behind the shooter,
    // across the crosshair ray from the camera. Taking them as the aim point
    // would leave the shot no direction to the crosshair, and it would no
    // longer land on the head.
    const behind = target(3, 0, 1.5);
    const result = resolveShot(request(), [behind, target(2, 0, -10)], OPEN, EXACT, out);
    assert.equal(result.victimId, 2);
    assert.equal(result.zone, HitZone.Head);
    assert.equal(resolveShot(request(), [behind], OPEN, EXACT, out).outcome, ShotOutcome.Miss);
  });

  it("hits the nearer of two players in line", () => {
    const result = resolveShot(request(), [target(3, 0, -20), target(2, 0, -10)], OPEN, EXACT, out);
    assert.equal(result.victimId, 2);
  });

  it("misses a player beyond the weapon's range", () => {
    const result = resolveShot(request(), [target(2, 0, -(EXACT.range + 5))], OPEN, EXACT, out);
    assert.equal(result.outcome, ShotOutcome.Miss);
    assert.ok(Math.abs(result.distance - EXACT.range) < 1e-9);
  });

  it("passes over a crouched player at standing head height", () => {
    const result = resolveShot(request(), [target(2, 0, -10, true)], OPEN, EXACT, out);
    assert.equal(result.outcome, ShotOutcome.Miss);
    const low = resolveShot(request({ pitch: pitchTo(HITBOX_CONFIG.crouchHeadHeight, 10) }), [target(2, 0, -10, true)], OPEN, EXACT, out);
    assert.equal(low.zone, HitZone.Head);
  });

  it("still converges on the crosshair with no camera report", () => {
    const result = resolveShot(request({ cameraOffset: null, pitch: pitchTo(1.0, 10) }), [target(2, 0.55, -10)], OPEN, EXACT, out);
    assert.equal(result.outcome, ShotOutcome.Player);
  });

  it("spreads identically for the same shot and differently for the next", () => {
    const hip = request({ cameraOffset: { x: 0, y: 0, z: 3 } });
    const first = { ...resolveShot(hip, [], OPEN, ASSAULT_RIFLE, out).end };
    const again = { ...resolveShot(hip, [], OPEN, ASSAULT_RIFLE, out).end };
    const next = { ...resolveShot({ ...hip, shotCounter: 2 }, [], OPEN, ASSAULT_RIFLE, out).end };
    assert.deepEqual(again, first);
    assert.notDeepEqual(next, first);
  });

  it("keeps every spread shot inside the weapon's cone", () => {
    const pivot = shotPivot({ x: 0, y: 0, z: 0 }, false, { x: 0, y: 0, z: 0 });
    for (let shot = 1; shot <= 200; shot++) {
      const result = resolveShot(request({ shotCounter: shot }), [], OPEN, ASSAULT_RIFLE, out);
      // With nothing to hit the aim point is at full range straight ahead.
      const aim = { x: 0, y: pivot.y, z: -ASSAULT_RIFLE.range };
      const base = { x: aim.x - result.muzzle.x, y: aim.y - result.muzzle.y, z: aim.z - result.muzzle.z };
      const shotDirection = { x: result.end.x - result.muzzle.x, y: result.end.y - result.muzzle.y, z: result.end.z - result.muzzle.z };
      const cos =
        (base.x * shotDirection.x + base.y * shotDirection.y + base.z * shotDirection.z) /
        (Math.hypot(base.x, base.y, base.z) * Math.hypot(shotDirection.x, shotDirection.y, shotDirection.z));
      assert.ok(Math.acos(Math.min(1, cos)) <= ASSAULT_RIFLE.hipSpread + 1e-9, `shot ${shot}`);
    }
  });
});

describe("shotDamage", () => {
  it("is the weapon's damage on the body and double on the head, within falloff", () => {
    assert.equal(shotDamage(ASSAULT_RIFLE, 10, HitZone.Body), 25);
    assert.equal(shotDamage(ASSAULT_RIFLE, ASSAULT_RIFLE.falloffStart, HitZone.Head), 50);
  });

  it("falls off with distance, in whole hit points", () => {
    // Halfway from 40 m to 120 m: 25 × (1 − 0.45 × 0.5) = 19.375.
    assert.equal(shotDamage(ASSAULT_RIFLE, 80, HitZone.Body), 19);
    assert.equal(shotDamage(ASSAULT_RIFLE, ASSAULT_RIFLE.range, HitZone.Body), 14);
    assert.equal(shotDamage(ASSAULT_RIFLE, ASSAULT_RIFLE.range, HitZone.Head), 28);
  });

  it("is nothing for a miss", () => {
    assert.equal(shotDamage(ASSAULT_RIFLE, 5, HitZone.None), 0);
  });
});

describe("shotSpreadSeed", () => {
  it("differs between players and between shots", () => {
    const seen = new Set<number>();
    for (let player = 1; player <= 8; player++) {
      for (let shot = 0; shot < 500; shot++) seen.add(shotSpreadSeed(player, shot));
    }
    assert.equal(seen.size, 8 * 500);
  });

  it("is a 32-bit unsigned integer", () => {
    const seed = shotSpreadSeed(65534, 0xffffffff);
    assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff);
  });
});
