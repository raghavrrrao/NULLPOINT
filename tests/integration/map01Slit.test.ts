import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { CAMERA_CONFIG, MAP01_GAMEPLAY, PLAYER_CONFIG, type Vec3 } from "../../packages/shared/src/index.ts";
import { CameraRig, type CameraFrame, type Play } from "../fixtures/cameraRig.ts";

/**
 * The passage in MAP01 between the side of the east stairs (x = 15.5) and the
 * north end of the east route wall (x = 16.3), entered from both ends.
 *
 * It was 0.70 m wide, and the capsule needs 0.72 m with its skin: too narrow
 * for a player by a hair, and wide enough to press into and jam. It is 0.80 m
 * now, and still the tightest place on the map for the movement and the camera.
 */

interface Entry {
  readonly feet: Vec3;
  readonly yaw: number;
  /** Which way along z the player is heading. */
  readonly heading: -1 | 1;
  readonly sprint: boolean;
}

const ENTRIES: readonly Entry[] = Array.from({ length: 32 }, (_, i) => {
  const north = i % 2 === 0;
  const sprint = i % 4 >= 2;
  const step = Math.floor(i / 4);
  return north
    ? { feet: { x: 15.62 + step * 0.03, y: 0.02, z: 1.5 + step * 0.021 }, yaw: 0, heading: -1, sprint }
    : { feet: { x: 15.88, y: 0.02, z: -7.6 + step * 0.021 }, yaw: Math.PI, heading: 1, sprint };
});

const SOLIDS = MAP01_GAMEPLAY.geometry.filter((box) => box.rotation === undefined && box.name !== "m01-floor");

/** From the capsule's surface to the nearest wall, stair or block, m; negative inside one. */
function capsuleClearance(feet: Readonly<Vec3>): number {
  const { radius, standHeight } = PLAYER_CONFIG;
  return Math.min(
    ...SOLIDS.map(({ position: [x, y, z], size: [w, h, d] }) =>
      Math.hypot(
        Math.max(0, Math.abs(feet.x - x) - w / 2),
        Math.max(0, y - h / 2 - (feet.y + standHeight - radius), feet.y + radius - (y + h / 2)),
        Math.max(0, Math.abs(feet.z - z) - d / 2),
      ) - radius,
    ),
  );
}

/** Between two boxes, seen from above, m. */
function gap(one: string, other: string): number {
  const [a, b] = [one, other].map((name) => MAP01_GAMEPLAY.geometry.find((box) => box.name === name));
  assert.ok(a !== undefined && b !== undefined, `${one} and ${other} are on the map`);
  const apart = (axis: 0 | 2): number =>
    Math.max(0, Math.abs(a.position[axis] - b.position[axis]) - (a.size[axis] + b.size[axis]) / 2);
  return Math.hypot(apart(0), apart(2));
}

function travelled(frames: readonly CameraFrame[]): number {
  const [first, last] = [frames[0]?.feet, frames.at(-1)?.feet];
  assert.ok(first !== undefined && last !== undefined);
  return Math.hypot(last.x - first.x, last.z - first.z);
}

describe("the passage beside MAP01's east stairs", () => {
  let current: CameraRig | null = null;

  afterEach(() => {
    current?.dispose();
    current = null;
  });

  /** Walks in and keeps pressing: three seconds, every tick of them. */
  async function pressIn({ feet, yaw, sprint }: Entry): Promise<{ rig: CameraRig; frames: CameraFrame[]; play: Play }> {
    current?.dispose();
    const rig = await CameraRig.create(MAP01_GAMEPLAY, feet, yaw, 0);
    current = rig;
    const play = { forward: 1, sprint };
    return { rig, frames: rig.play(180, play), play };
  }

  it("is wide enough for a player, and so is the one beside the ramp", () => {
    // Eight centimetres to spare beyond the body and its skin on both sides.
    const needed = 2 * (PLAYER_CONFIG.radius + PLAYER_CONFIG.colliderOffset);
    for (const [wall, climb] of [["m01-route-wall-e", "m01-stair-0"], ["m01-route-wall-w", "m01-ramp"]] as const) {
      const width = gap(wall, climb);
      assert.ok(width > needed + 0.079, `${wall} to ${climb}: ${width.toFixed(3)} m, a player needs ${needed.toFixed(2)}`);
    }
  });

  it("never lets the player into the geometry", async () => {
    for (const [i, entry] of ENTRIES.entries()) {
      const { frames } = await pressIn(entry);
      const closest = Math.min(...frames.map((frame) => capsuleClearance(frame.feet)));
      const lowest = Math.min(...frames.map((frame) => frame.feet.y));
      // The controller keeps its 20 mm skin, give or take a few.
      assert.ok(closest > 0.01, `entry ${i}: ${(closest * 1000).toFixed(1)} mm from a surface`);
      assert.ok(lowest > 0, `entry ${i}: ${(lowest * 1000).toFixed(1)} mm into the floor`);
    }
  });

  it("never puts the camera into a wall, or so near one that it is seen through", async () => {
    for (const [i, entry] of ENTRIES.entries()) {
      const { frames } = await pressIn(entry);
      const closest = Math.min(...frames.map((frame) => frame.clearance));
      assert.ok(closest > CAMERA_CONFIG.near, `entry ${i}: camera ${closest.toFixed(2)} m from a surface`);
    }
  });

  it("traps nobody for good: backing away and jumping gets everyone out", async () => {
    for (const [i, entry] of ENTRIES.entries()) {
      const { rig } = await pressIn(entry);
      const back = { forward: -1, jump: true };
      const out = travelled([...rig.play(42, back), ...rig.play(42, back)]);
      assert.ok(out > 1, `entry ${i}: got ${out.toFixed(2)} m away in 1.4 s and two jumps`);
    }
  });

  it("lets the player out by simply walking back", async () => {
    let held = 0;
    for (const entry of ENTRIES) {
      const { rig } = await pressIn(entry);
      if (travelled(rig.play(90, { forward: -1 })) < 1) held += 1;
    }
    assert.equal(held, 0, `${held} of ${ENTRIES.length} players were held for a second and a half`);
  });

  it("does not jam a player who walks on", async () => {
    let jammed = 0;
    for (const entry of ENTRIES) {
      const { rig, play } = await pressIn(entry);
      const more = rig.play(60, play);
      const end = more.at(-1)?.feet.z ?? 0;
      const through = entry.heading === -1 ? end < -8 : end > 0.3;
      if (!through && travelled(more) < 0.2) jammed += 1;
    }
    assert.equal(jammed, 0, `${jammed} of ${ENTRIES.length} walks ended jammed`);
  });
});
