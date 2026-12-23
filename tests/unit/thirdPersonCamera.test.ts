import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as THREE from "three";

import { viewDirection } from "../../packages/shared/src/combat/shot.ts";
import { CAMERA_CONFIG } from "../../packages/shared/src/constants/camera.ts";
import type { PhysicsWorld } from "../../packages/client/src/physics/PhysicsWorld.ts";
import { ThirdPersonCamera } from "../../packages/client/src/render/ThirdPersonCamera.ts";

const config = CAMERA_CONFIG;
const FRAME = 1 / 60;

interface Vec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A solid filling everything at or beyond `bound` along one axis: a wall face. */
interface Solid {
  readonly axis: "x" | "z";
  bound: number;
}

/**
 * Just enough of `PhysicsWorld` for the camera: a sphere cast against flat wall
 * faces, solved exactly. Matches Rapier's `castShape` with stop-at-penetration,
 * which is what the real sweep uses: a sphere that starts touching or inside a
 * solid reports a hit at distance 0.
 */
class WallWorld {
  readonly solids: Solid[] = [];

  sweepSphere(
    origin: Vec,
    direction: Vec,
    radius: number,
    maxDistance: number,
  ): { distance: number; normal: Vec } | null {
    let nearest: number | null = null;
    let axis: Solid["axis"] = "x";
    for (const solid of this.solids) {
      const start = origin[solid.axis];
      const along = direction[solid.axis];
      let distance: number | null = null;
      if (start + radius >= solid.bound) distance = 0;
      else if (along > 1e-9) distance = (solid.bound - radius - start) / along;
      if (distance !== null && distance <= maxDistance && (nearest === null || distance < nearest)) {
        nearest = distance;
        axis = solid.axis;
      }
    }
    if (nearest === null) return null;
    return { distance: nearest, normal: { x: axis === "x" ? -1 : 0, y: 0, z: axis === "z" ? -1 : 0 } };
  }
}

function rig(world: WallWorld): { camera: ThirdPersonCamera; view: THREE.PerspectiveCamera } {
  const view = new THREE.PerspectiveCamera(config.fov, 16 / 9, config.near, config.far);
  // A structural stand-in: the camera only ever calls `sweepSphere`.
  const camera = new ThirdPersonCamera(view, world as unknown as PhysicsWorld);
  return { camera, view };
}

/** Between the centre of the picture and the player's aim, radians. */
function offAim(camera: ThirdPersonCamera, view: THREE.PerspectiveCamera): number {
  view.updateMatrixWorld(true);
  const { x, y, z } = viewDirection(camera.viewYaw, camera.viewPitch, { x: 0, y: 0, z: 0 });
  return view.getWorldDirection(new THREE.Vector3()).angleTo(new THREE.Vector3(x, y, z));
}

/** Runs `count` 60 Hz frames with the feet where `feet(i)` puts them, and records the camera. */
function run(
  camera: ThirdPersonCamera,
  view: THREE.PerspectiveCamera,
  count: number,
  feet: (frame: number) => Vec,
): { position: THREE.Vector3; boom: number; offAim: number; feet: Vec }[] {
  const out = [];
  for (let i = 0; i < count; i++) {
    const at = feet(i);
    camera.update(at.x, at.y, at.z, config.pivotHeight, FRAME);
    out.push({ position: view.position.clone(), boom: camera.boomDistance, offAim: offAim(camera, view), feet: at });
  }
  return out;
}

/** Camera height above the feet with the pivot exactly in place, at the default pitch and full boom. */
const RESTING_HEIGHT = config.pivotHeight + Math.sin(-0.12) * config.distance;

describe("third-person camera: shoulder", () => {
  // At yaw 0 the view looks along −Z, so the right shoulder is +X and the boom runs to +Z.
  it("keeps the boom's start out of a wall at the right shoulder", () => {
    const world = new WallWorld();
    // 0.6 m to the right of the character: inside reach of the 0.55 m shoulder plus the 0.22 m sphere.
    world.solids.push({ axis: "x", bound: 0.6 });
    const { camera, view } = rig(world);
    camera.snapTo(0, 0, 0, config.pivotHeight);
    const frames = run(camera, view, 30, () => ({ x: 0, y: 0, z: 0 }));

    for (const frame of frames) {
      // Nothing is behind the character, so the boom has all of its length.
      assert.ok(frame.boom > config.distance * 0.98, `boom ${frame.boom.toFixed(2)} m`);
      assert.ok(frame.offAim < 1e-3, `the view is ${frame.offAim.toFixed(3)} rad off the aim`);
      // And the camera stays clear of the wall face by its own radius.
      assert.ok(frame.position.x <= 0.6 - config.collisionRadius + 1e-9, `camera x ${frame.position.x.toFixed(3)}`);
    }
  });

  it("pulls in the moment a wall arrives, and eases back out once it has gone", () => {
    const world = new WallWorld();
    const { camera, view } = rig(world);
    camera.snapTo(0, 0, 0, config.pivotHeight);
    const open = run(camera, view, 10, () => ({ x: 0, y: 0, z: 0 })).at(-1);
    assert.ok(open !== undefined);
    assert.ok(Math.abs(open.position.x - config.shoulderOffset) < 1e-6, "open: the full shoulder offset");

    const wall: Solid = { axis: "x", bound: 0.5 };
    world.solids.push(wall);
    const arrived = run(camera, view, 1, () => ({ x: 0, y: 0, z: 0 })).at(-1);
    assert.ok(arrived !== undefined);
    assert.ok(arrived.position.x <= 0.5 - config.collisionRadius + 1e-9, "clear of the wall on the first frame");

    wall.bound = 100;
    const easing = run(camera, view, 90, () => ({ x: 0, y: 0, z: 0 }));
    let previous = arrived.position.x;
    for (const frame of easing) {
      // Out again smoothly — a few centimetres a frame, never a jump.
      assert.ok(frame.position.x - previous < 0.05, `stepped ${(frame.position.x - previous).toFixed(3)} m`);
      assert.ok(frame.position.x >= previous - 1e-9, "and never back in");
      previous = frame.position.x;
    }
    assert.ok(Math.abs(previous - config.shoulderOffset) < 0.01, `settled at ${previous.toFixed(3)} m`);
  });
});

describe("third-person camera: shoulder while aiming", () => {
  it("stays clear of a wall that only the wider aim offset reaches", () => {
    const world = new WallWorld();
    // Clear of the hip offset (0.55 + 0.22 m), inside reach of the aim offset (0.78 + 0.22 m).
    world.solids.push({ axis: "x", bound: 0.9 });
    const { camera, view } = rig(world);
    camera.snapTo(0, 0, 0, config.pivotHeight);
    const hip = run(camera, view, 10, () => ({ x: 0, y: 0, z: 0 })).at(-1);
    assert.ok(hip !== undefined);
    assert.ok(Math.abs(hip.position.x - config.shoulderOffset) < 1e-6, "the hip offset is untouched");

    camera.setAiming(true);
    for (const frame of run(camera, view, 60, () => ({ x: 0, y: 0, z: 0 }))) {
      assert.ok(frame.position.x <= 0.9 - config.collisionRadius + 1e-9, `camera x ${frame.position.x.toFixed(3)}`);
    }
  });
});

describe("third-person camera: backed into a wall", () => {
  /** A wall behind the character placed so the boom gets `room` metres. */
  function wallBehindFor(room: number): Solid {
    return { axis: "z", bound: (room + config.collisionPadding) * Math.cos(-0.12) + config.collisionRadius };
  }

  it("does not tilt the view while the boom still has comfortable room", () => {
    const world = new WallWorld();
    world.solids.push(wallBehindFor(2.0));
    const { camera, view } = rig(world);
    camera.snapTo(0, 0, 0, config.pivotHeight);
    const last = run(camera, view, 120, () => ({ x: 0, y: 0, z: 0 })).at(-1);
    assert.ok(last !== undefined);
    assert.ok(last.offAim < 1e-3, `the view is ${last.offAim.toFixed(3)} rad off the aim with 2 m of room`);
    assert.ok(Math.abs(last.boom - 2.0) < 0.01, `boom ${last.boom.toFixed(2)} m`);
  });

  it("does not tilt it with no room at all either, and stays this side of the wall", () => {
    // It used to: the boom swung overhead and took the view with it, up to 69°
    // away from where the player was aiming (first two-browser playtest).
    const world = new WallWorld();
    world.solids.push(wallBehindFor(0.3));
    const { camera, view } = rig(world);
    camera.snapTo(0, 0, 0, config.pivotHeight);
    const last = run(camera, view, 60, () => ({ x: 0, y: 0, z: 0 })).at(-1);
    assert.ok(last !== undefined);
    assert.ok(last.offAim < 1e-3, `the view is ${last.offAim.toFixed(3)} rad off the aim`);
    assert.ok(last.position.z < (wallBehindFor(0.3).bound - config.collisionRadius) + 1e-9, "never beyond the wall");
  });
});

describe("third-person camera: vertical follow", () => {
  it("smooths stair steps instead of jumping with each one", () => {
    const world = new WallWorld();
    const { camera, view } = rig(world);
    camera.snapTo(0, 0, 0, config.pivotHeight);
    // A 0.3 m rise every 8 frames: sprinting up 0.9 m treads.
    const frames = run(camera, view, 120, (i) => ({ x: 0, y: 0.3 * Math.floor(i / 8), z: -0.9 * (i / 8) }));

    let worst = 0;
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1];
      const b = frames[i];
      assert.ok(a !== undefined && b !== undefined);
      worst = Math.max(worst, Math.abs(b.position.y - a.position.y));
    }
    // The feet jump 0.3 m in one frame; the view climbs a fifth of that at most.
    assert.ok(worst < 0.06, `camera rose ${worst.toFixed(3)} m in one frame`);
  });

  it("settles exactly on the character once the climb ends", () => {
    const world = new WallWorld();
    const { camera, view } = rig(world);
    camera.snapTo(0, 0, 0, config.pivotHeight);
    run(camera, view, 40, (i) => ({ x: 0, y: 0.3 * Math.floor(i / 8), z: 0 }));
    const last = run(camera, view, 120, () => ({ x: 0, y: 1.5, z: 0 })).at(-1);
    assert.ok(last !== undefined);
    assert.ok(Math.abs(last.position.y - (1.5 + RESTING_HEIGHT)) < 1e-3, `camera y ${last.position.y.toFixed(4)}`);
  });

  it("never lets a fall drop the character out of frame", () => {
    const world = new WallWorld();
    const { camera, view } = rig(world);
    camera.snapTo(0, 10, 0, config.pivotHeight);
    // Falling at terminal-ish speed, 9 m/s, for a second.
    const frames = run(camera, view, 60, (i) => ({ x: 0, y: 10 - 9 * i * FRAME, z: 0 }));
    for (const frame of frames) {
      const lag = frame.position.y - (frame.feet.y + RESTING_HEIGHT);
      assert.ok(lag <= config.maxVerticalLag + 1e-9, `camera ${lag.toFixed(3)} m above where it should be`);
    }
  });

  it("follows across the ground as tightly as before", () => {
    const world = new WallWorld();
    const { camera, view } = rig(world);
    camera.snapTo(0, 0, 0, config.pivotHeight);
    // Sprinting along X at 6.5 m/s.
    const last = run(camera, view, 60, (i) => ({ x: 6.5 * i * FRAME, y: 0, z: 0 })).at(-1);
    assert.ok(last !== undefined);
    const behind = last.feet.x + config.shoulderOffset - last.position.x;
    // The horizontal follow rate is unchanged. Damping a target that moves `step`
    // each frame settles at a trail of step·q / (1 − q), with q the per-frame decay.
    const step = 6.5 * FRAME;
    const q = Math.exp(-config.followDamp * FRAME);
    assert.ok(Math.abs(behind - (step * q) / (1 - q)) < 1e-3, `trailing by ${behind.toFixed(4)} m`);
  });
});
