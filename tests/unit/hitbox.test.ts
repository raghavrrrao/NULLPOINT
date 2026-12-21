import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createRandom } from "../../packages/shared/src/combat/ballistics.ts";
import {
  HitZone,
  HitboxGait,
  createHitboxHit,
  raySphere,
  rayVerticalCapsule,
  hitboxGait,
  raycastHitboxes,
  type HitboxPose,
} from "../../packages/shared/src/combat/hitbox.ts";
import { PLAYER_CONFIG } from "../../packages/shared/src/constants/player.ts";
import { StateFlag } from "../../packages/shared/src/protocol/constants.ts";
import { HITBOX_CONFIG } from "../../packages/shared/src/constants/combat.ts";
import type { Vec3 } from "../../packages/shared/src/math/index.ts";

const ORIGIN: Vec3 = { x: 0, y: 0, z: 0 };

function unit(x: number, y: number, z: number): Vec3 {
  const length = Math.hypot(x, y, z);
  return { x: x / length, y: y / length, z: z / length };
}

function along(origin: Vec3, direction: Vec3, t: number): Vec3 {
  return { x: origin.x + direction.x * t, y: origin.y + direction.y * t, z: origin.z + direction.z * t };
}

/** Marches a ray in 1 mm steps and returns the first distance inside the shape, or null. */
function marchFirstInside(origin: Vec3, direction: Vec3, maxDistance: number, signedDistance: (p: Vec3) => number): number | null {
  const step = 0.001;
  for (let t = 0; t <= maxDistance; t += step) {
    if (signedDistance(along(origin, direction, t)) <= 0) return t;
  }
  return null;
}

/**
 * Holds an analytic result to the march. Where both hit they agree to the step
 * size. The march finding the inside of the shape where the analytic test says
 * miss is a bug; the reverse is allowed only for a graze too thin for the
 * march's steps, so the analytic point must then lie on the surface.
 */
function assertAgrees(
  label: string,
  analytic: number | null,
  marched: number | null,
  origin: Vec3,
  direction: Vec3,
  signedDistance: (p: Vec3) => number,
): boolean {
  if (marched !== null) {
    assert.ok(analytic !== null, `${label}: the march is inside at ${marched}, the analytic test missed`);
    assert.ok(Math.abs(analytic - marched) <= 0.0011, `${label}: march ${marched}, analytic ${analytic}`);
    return true;
  }
  if (analytic !== null) {
    const surface = signedDistance(along(origin, direction, analytic));
    assert.ok(Math.abs(surface) < 1e-6, `${label}: analytic hit at ${analytic} is ${surface} m off the surface`);
  }
  return false;
}

describe("raySphere", () => {
  it("hits a sphere ahead at the near surface", () => {
    assert.equal(raySphere({ x: 0, y: 0, z: -5 }, { x: 0, y: 0, z: 1 }, ORIGIN, 1), 4);
  });

  it("misses a sphere just to one side", () => {
    assert.equal(raySphere({ x: 1.001, y: 0, z: -5 }, { x: 0, y: 0, z: 1 }, ORIGIN, 1), null);
  });

  it("does not hit a sphere behind the ray", () => {
    assert.equal(raySphere({ x: 0, y: 0, z: 5 }, { x: 0, y: 0, z: 1 }, ORIGIN, 1), null);
  });

  it("reports 0 for a ray starting inside", () => {
    assert.equal(raySphere({ x: 0.2, y: 0.1, z: 0 }, { x: 0, y: 0, z: 1 }, ORIGIN, 1), 0);
  });

  it("agrees with a brute-force march on random rays", () => {
    const random = createRandom(11);
    const centre = { x: 0.4, y: 1.2, z: -0.3 };
    let hits = 0;
    for (let i = 0; i < 200; i++) {
      const origin = { x: (random() - 0.5) * 6, y: random() * 3, z: (random() - 0.5) * 6 };
      const towards = { x: centre.x + (random() - 0.5) * 0.8 - origin.x, y: centre.y + (random() - 0.5) * 0.8 - origin.y, z: centre.z + (random() - 0.5) * 0.8 - origin.z };
      const direction = unit(towards.x, towards.y, towards.z);
      const signed = (p: Vec3): number => Math.hypot(p.x - centre.x, p.y - centre.y, p.z - centre.z) - 0.3;
      const analytic = raySphere(origin, direction, centre, 0.3);
      const marched = marchFirstInside(origin, direction, 8, signed);
      if (assertAgrees(`ray ${i}`, analytic, marched, origin, direction, signed)) hits += 1;
    }
    // Aimed around the sphere, so both outcomes are exercised: the test is not vacuous.
    assert.ok(hits >= 50 && 200 - hits >= 50, `${hits} hits of 200`);
  });
});

describe("rayVerticalCapsule", () => {
  const capsule = { x: 0, z: 0, bottom: 0.5, top: 1.5, radius: 0.3 };
  const cast = (origin: Vec3, direction: Vec3): number | null =>
    rayVerticalCapsule(origin, direction, capsule.x, capsule.z, capsule.bottom, capsule.top, capsule.radius);

  it("hits the side wall within the band", () => {
    const t = cast({ x: -5, y: 1, z: 0 }, { x: 1, y: 0, z: 0 });
    assert.ok(t !== null && Math.abs(t - 4.7) < 1e-9, `got ${t}`);
  });

  it("hits the top cap from straight above", () => {
    const t = cast({ x: 0, y: 5, z: 0 }, { x: 0, y: -1, z: 0 });
    assert.ok(t !== null && Math.abs(t - (5 - 1.8)) < 1e-9, `got ${t}`);
  });

  it("hits the bottom cap from straight below", () => {
    const t = cast({ x: 0, y: -2, z: 0 }, { x: 0, y: 1, z: 0 });
    assert.ok(t !== null && Math.abs(t - (2 + 0.2)) < 1e-9, `got ${t}`);
  });

  it("misses a vertical ray just outside the radius", () => {
    assert.equal(cast({ x: 0.301, y: 5, z: 0 }, { x: 0, y: -1, z: 0 }), null);
  });

  it("misses a level ray passing over the top cap", () => {
    assert.equal(cast({ x: -5, y: 1.801, z: 0 }, { x: 1, y: 0, z: 0 }), null);
  });

  it("reports 0 for a ray starting inside", () => {
    assert.equal(cast({ x: 0.1, y: 1.6, z: 0 }, { x: 1, y: 0, z: 0 }), 0);
  });

  it("agrees with a brute-force march on random rays", () => {
    const random = createRandom(23);
    const signed = (p: Vec3): number => {
      const y = Math.min(capsule.top, Math.max(capsule.bottom, p.y));
      return Math.hypot(p.x - capsule.x, p.y - y, p.z - capsule.z) - capsule.radius;
    };
    let hits = 0;
    for (let i = 0; i < 300; i++) {
      const origin = { x: (random() - 0.5) * 8, y: random() * 4 - 1, z: (random() - 0.5) * 8 };
      const aim = { x: (random() - 0.5) * 0.9, y: random() * 2.4 - 0.2, z: (random() - 0.5) * 0.9 };
      const direction = unit(aim.x - origin.x, aim.y - origin.y, aim.z - origin.z);
      const analytic = cast(origin, direction);
      const marched = marchFirstInside(origin, direction, 10, signed);
      if (assertAgrees(`ray ${i}`, analytic, marched, origin, direction, signed)) hits += 1;
    }
    // Aimed around the capsule, so both outcomes are exercised: the test is not vacuous.
    assert.ok(hits >= 75 && 300 - hits >= 75, `${hits} hits of 300`);
  });
});

describe("raycastHitboxes", () => {
  const feet = { x: 0, y: 0, z: 0 };
  const level = (y: number): [Vec3, Vec3] => [{ x: 0, y, z: 10 }, { x: 0, y: 0, z: -1 }];
  // Facing −Z, away from these rays, which come from +Z: they meet the back of the head.
  const facingAway = (at: Vec3, crouched: boolean): HitboxPose => ({ feet: at, crouched, yaw: 0, gait: HitboxGait.Upright });

  it("calls a level ray at head height a headshot", () => {
    const hit = createHitboxHit();
    const [origin, direction] = level(HITBOX_CONFIG.headHeight);
    assert.equal(raycastHitboxes(origin, direction, 50, facingAway(feet, false), hit), true);
    assert.equal(hit.zone, HitZone.Head);
    assert.ok(Math.abs(hit.distance - (10 + HITBOX_CONFIG.headForward - HITBOX_CONFIG.headRadius)) < 1e-9);
  });

  it("calls a level ray at the chest a body hit", () => {
    const hit = createHitboxHit();
    const [origin, direction] = level(1.0);
    assert.equal(raycastHitboxes(origin, direction, 50, facingAway(feet, false), hit), true);
    assert.equal(hit.zone, HitZone.Body);
    assert.ok(Math.abs(hit.distance - (10 - HITBOX_CONFIG.bodyRadius)) < 1e-9);
  });

  it("calls the legs body", () => {
    const hit = createHitboxHit();
    const [origin, direction] = level(0.15);
    assert.equal(raycastHitboxes(origin, direction, 50, facingAway(feet, false), hit), true);
    assert.equal(hit.zone, HitZone.Body);
  });

  it("misses a level ray over the head", () => {
    const [origin, direction] = level(1.8);
    assert.equal(raycastHitboxes(origin, direction, 50, facingAway(feet, false), createHitboxHit()), false);
  });

  it("lets the nearer surface decide where head and body overlap", () => {
    const hit = createHitboxHit();
    // At 1.55 m the body's upper cap is wider than the head is: body first.
    let [origin, direction] = level(1.55);
    assert.equal(raycastHitboxes(origin, direction, 50, facingAway(feet, false), hit), true);
    assert.equal(hit.zone, HitZone.Body);
    // Above the body capsule's top (1.58 m) only the head remains.
    [origin, direction] = level(1.6);
    assert.equal(raycastHitboxes(origin, direction, 50, facingAway(feet, false), hit), true);
    assert.equal(hit.zone, HitZone.Head);
  });

  it("lowers both hitboxes when crouched", () => {
    const hit = createHitboxHit();
    let [origin, direction] = level(HITBOX_CONFIG.headHeight);
    assert.equal(raycastHitboxes(origin, direction, 50, facingAway(feet, true), hit), false, "a standing head shot passes over");
    [origin, direction] = level(HITBOX_CONFIG.crouchHeadHeight);
    assert.equal(raycastHitboxes(origin, direction, 50, facingAway(feet, true), hit), true);
    assert.equal(hit.zone, HitZone.Head);
  });

  it("follows the player's feet", () => {
    const hit = createHitboxHit();
    const raised = { x: 3, y: 2, z: -4 };
    const origin = { x: 3, y: 2 + HITBOX_CONFIG.headHeight, z: 6 };
    assert.equal(raycastHitboxes(origin, { x: 0, y: 0, z: -1 }, 50, facingAway(raised, false), hit), true);
    assert.equal(hit.zone, HitZone.Head);
    assert.ok(Math.abs(hit.distance - (10 + HITBOX_CONFIG.headForward - HITBOX_CONFIG.headRadius)) < 1e-9);
  });

  it("ignores a hit beyond the distance it is given", () => {
    const [origin, direction] = level(1.0);
    assert.equal(raycastHitboxes(origin, direction, 9.5, facingAway(feet, false), createHitboxHit()), false);
  });
});

describe("the drawn head (A-16)", () => {
  /**
   * The head mesh's centre on the character as drawn, in the body's frame —
   * measured by `tests/e2e/hitbox.spec.ts` on the shipped model: height, and
   * distance ahead of the feet along the facing. The rifle carry leans the
   * upper body forward, the run and sprint clips further, and a crouch further
   * still, so the head is not over the feet. Moving gaits are the median over
   * their clip (`motionfit`, 2026-12-21).
   */
  const MEASURED = [
    { pose: "standing", crouched: false, gait: HitboxGait.Upright, up: 1.645, forward: 0.143 },
    { pose: "aiming", crouched: false, gait: HitboxGait.Upright, up: 1.638, forward: 0.159 },
    { pose: "walking", crouched: false, gait: HitboxGait.Upright, up: 1.622, forward: 0.156 },
    { pose: "running", crouched: false, gait: HitboxGait.Run, up: 1.555, forward: 0.213 },
    { pose: "sprinting", crouched: false, gait: HitboxGait.Sprint, up: 1.489, forward: 0.268 },
    { pose: "crouched", crouched: true, gait: HitboxGait.Upright, up: 1.265, forward: 0.316 },
    { pose: "crouch-walking", crouched: true, gait: HitboxGait.Upright, up: 1.271, forward: 0.307 },
  ] as const;
  const FACINGS = [0, 1.1, Math.PI / 2, -2.4, Math.PI];
  const feet = { x: 2, y: 0.5, z: -3 };

  const drawnHead = (up: number, forward: number, yaw: number): Vec3 => ({
    x: feet.x - Math.sin(yaw) * forward,
    y: feet.y + up,
    z: feet.z - Math.cos(yaw) * forward,
  });

  it("is a headshot from the front, the side and behind, whichever way the player faces", () => {
    for (const { pose, crouched, gait, up, forward } of MEASURED) {
      for (const yaw of FACINGS) {
        const head = drawnHead(up, forward, yaw);
        const ahead = { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) };
        const right = { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) };
        for (const [from, direction] of [
          ["the front", { x: -ahead.x, y: 0, z: -ahead.z }],
          ["the side", { x: -right.x, y: 0, z: -right.z }],
          ["behind", ahead],
        ] as const) {
          const origin = along(head, direction, -10);
          const hit = createHitboxHit();
          const label = `${pose}, facing ${yaw.toFixed(2)}, from ${from}`;
          assert.equal(raycastHitboxes(origin, direction, 50, { feet, crouched, yaw, gait }, hit), true, label);
          assert.equal(hit.zone, HitZone.Head, label);
        }
      }
    }
  });

  it("turns with the player: the same ray past one turned away is no headshot", () => {
    for (const { pose, crouched, gait, up, forward } of MEASURED) {
      const yaw = 0.7;
      const head = drawnHead(up, forward, yaw);
      const side = { x: -Math.cos(yaw), y: 0, z: Math.sin(yaw) };
      const hit = createHitboxHit();
      const turned = raycastHitboxes(along(head, side, -10), side, 50, { feet, crouched, yaw: yaw + Math.PI, gait }, hit);
      assert.ok(!turned || hit.zone !== HitZone.Head, `${pose}: a headshot on the back of a head that faces away`);
    }
  });
  it("is no headshot in the air just above the drawn head, whatever the gait", () => {
    for (const { pose, crouched, gait, up, forward } of MEASURED) {
      const yaw = -0.4;
      // 5 cm above the top of the drawn head mesh, which is about 12 cm above its
      // centre: the sphere is 1 cm larger than the head, and a gait's head bobs
      // 3–4 cm about the median the volumes follow.
      const above = drawnHead(up + 0.17, forward, yaw);
      const side = { x: -Math.cos(yaw), y: 0, z: Math.sin(yaw) };
      const hit = createHitboxHit();
      const struck = raycastHitboxes(along(above, side, -10), side, 50, { feet, crouched, yaw, gait }, hit);
      assert.ok(!struck || hit.zone !== HitZone.Head, `${pose}: a headshot on the air above the head`);
    }
  });
});

describe("hitboxGait", () => {
  const grounded = StateFlag.Grounded;

  it("follows the clip thresholds: upright to a walk, then run, then sprint", () => {
    assert.equal(hitboxGait(0, grounded), HitboxGait.Upright);
    assert.equal(hitboxGait(PLAYER_CONFIG.walkSpeed, grounded), HitboxGait.Upright);
    assert.equal(hitboxGait(PLAYER_CONFIG.runSpeedThreshold - 0.01, grounded), HitboxGait.Upright);
    assert.equal(hitboxGait(PLAYER_CONFIG.runSpeed, grounded), HitboxGait.Run);
    assert.equal(hitboxGait(PLAYER_CONFIG.sprintSpeedThreshold, grounded), HitboxGait.Sprint);
    assert.equal(hitboxGait(PLAYER_CONFIG.sprintSpeed, grounded), HitboxGait.Sprint);
  });

  it("is upright when crouched or in the air, however fast", () => {
    assert.equal(hitboxGait(PLAYER_CONFIG.sprintSpeed, grounded | StateFlag.Crouched), HitboxGait.Upright);
    assert.equal(hitboxGait(PLAYER_CONFIG.sprintSpeed, 0), HitboxGait.Upright);
  });
});