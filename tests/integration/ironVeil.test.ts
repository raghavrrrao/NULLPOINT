import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { CourseRunner, turnToward } from "../../packages/client/src/benchmark/course.ts";
import { placeSpawn } from "../../packages/server/src/rooms/spawnPlacement.ts";
import { validateGameplayMap } from "../../packages/server/src/sim/collision.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";
import {
  Button,
  IRON_VEIL_GAMEPLAY as MAP,
  MAX_PLAYERS_PER_ROOM,
  PLAYER_CONFIG,
  SIM_DT,
  SIM_HZ,
  createRandom,
  type ArenaBox,
  type GameplayMap,
  type SpawnPoint,
  type Vec3,
} from "../../packages/shared/src/index.ts";
import { Runner } from "../fixtures/movementRunner.ts";

/**
 * IRON VEIL as a place to fight in: where a player can go, and where not.
 *
 * `Runner` walks it as the server and as the client at once and fails on the
 * first tick the two differ, so every walk here is a parity test too.
 */

/** `PROJECT_STATUS.md`, Phase 6, Standards and Budgets. */
const MOST_BOXES = 250;
const NARROWEST_GAP = 1.2;

/** Generous for a jump: 1.27 m of it, and the 0.45 m a character steps up. */
const JUMP_UP = 1.75;
const JUMP_ACROSS = 5.5;

before(async () => {
  await initPhysics();
});

const startingAt = (spawn: SpawnPoint): GameplayMap => ({ ...MAP, spawns: [spawn] });
const from = (x: number, y: number, z: number): GameplayMap =>
  startingAt({ id: "test", position: { x, y: y + 0.05, z }, yaw: 0, cover: "" });

/** Walks from waypoint to waypoint, and says where it ended. */
async function walk(map: GameplayMap, route: readonly (readonly [number, number])[], buttons: number = Button.Forward): Promise<Vec3> {
  const runner = await Runner.on(map);
  for (const [x, z] of route) {
    let ticks = 0;
    while (Math.hypot(runner.at.x - x, runner.at.z - z) > 0.25) {
      runner.tick(buttons, Math.atan2(runner.at.x - x, runner.at.z - z));
      assert.ok(++ticks < 10 * SIM_HZ, `held at (${Object.values(runner.at).map((v) => v.toFixed(2)).join(", ")}) on the way to (${x}, ${z})`);
    }
  }
  const at = { ...runner.at };
  runner.dispose();
  return at;
}

const span = (box: ArenaBox, axis: 0 | 1 | 2): readonly [number, number] => [
  box.position[axis] - box.size[axis] / 2,
  box.position[axis] + box.size[axis] / 2,
];
/** How far apart two boxes are along an axis; negative if they overlap on it. */
const apart = (a: ArenaBox, b: ArenaBox, axis: 0 | 1 | 2): number =>
  Math.max(span(a, axis)[0], span(b, axis)[0]) - Math.min(span(a, axis)[1], span(b, axis)[1]);

/** Whether something stands in the gap between two boxes, as the first step does between the dock and the second. */
function filled(a: ArenaBox, b: ArenaBox, across: 0 | 2, along: 0 | 2): boolean {
  const middle = (axis: 0 | 1 | 2): number => {
    const ends = [...span(a, axis), ...span(b, axis)].sort((x, y) => x - y);
    return ((ends[1] ?? 0) + (ends[2] ?? 0)) / 2;
  };
  const at: readonly (readonly [0 | 1 | 2, number])[] = [[across, middle(across)], [1, middle(1)], [along, middle(along)]];
  return MAP.geometry.some((box) => at.every(([axis, value]) => span(box, axis)[0] <= value && value <= span(box, axis)[1]));
}

describe("IRON VEIL", () => {
  it("is a sound map within its budget of boxes", () => {
    assert.deepEqual(validateGameplayMap(MAP), []);
    assert.ok(MAP.geometry.length <= MOST_BOXES, `${MAP.geometry.length} boxes`);
  });

  it("has no gap that a player could wedge into", () => {
    const boxes = MAP.geometry.filter((box) => box.rotation === undefined);
    for (const [i, a] of boxes.entries()) {
      for (const b of boxes.slice(i + 1)) {
        // Side by side for more than a step's height: a pair to walk between.
        if (apart(a, b, 1) > -PLAYER_CONFIG.stepHeight) continue;
        for (const [across, along] of [[0, 2], [2, 0]] as const) {
          if (apart(a, b, along) >= 0) continue;
          const gap = apart(a, b, across);
          if (gap > 0 && filled(a, b, across, along)) continue;
          assert.ok(gap < 0.5 || gap > NARROWEST_GAP - 1e-6, `${gap.toFixed(2)} m between ${a.name} and ${b.name}`);
        }
      }
    }
  });

  it("keeps its low cover below, and its medium cover above, the heights that make them so", () => {
    const height = (name: string): number => MAP.geometry.find((box) => box.name === name)?.size[1] ?? Number.NaN;
    for (const name of ["iv-dock", "iv-block-a", "iv-pallet-a"]) assert.equal(height(name), 1, name);
    for (const name of ["iv-generator", "iv-machine", "iv-cabinet-yard"]) assert.ok(height(name) >= 2, name);
  });

  const routes: readonly (readonly [string, GameplayMap, readonly (readonly [number, number])[], number])[] = [
    ["up the ramp and in at the first bay", from(-16.4, 0, 8), [[-16.4, 0], [-12, -0.5], [-12, -5]], 1],
    ["in at the third bay from the dock", from(-8, 1, -0.5), [[-4, -0.5], [-4, -5.5]], 1],
    ["up the dock's steps", from(11, 0, -0.5), [[4, -0.5]], 1],
    ["down the dock's steps", from(4, 1, -0.5), [[11, -0.5]], 0],
    ["up the east steps and in", from(10.5, 0, -8), [[2.5, -8]], 1],
    ["out by the east steps", from(2.5, 1, -8), [[10.5, -8]], 0],
    ["down the ramp", from(-16.4, 1, 0), [[-16.4, 8]], 0],
    ["through the open container", from(13, 0, -1), [[13, -12.5]], 0],
    ["back through the open container", from(13, 0, -12.5), [[13, -1]], 0],
    ["behind the container stack", from(16.4, 0, 0), [[16.4, 12.5], [11, 12.5]], 0],
    ["round the machine", from(-9, 1, -6), [[-9, -10.4], [-1.6, -10.4], [-1.6, -6], [-9, -6]], 1],
    ["round the container in the yard", from(-1.5, 0, 6), [[-1.5, 11.5], [-9.9, 11.5], [-10.2, 6.4], [-1.5, 6.2]], 0],
  ];
  for (const [what, map, route, floor] of routes) {
    for (const [gait, buttons] of [["walking", Button.Forward], ["sprinting", Button.Forward | Button.Sprint]] as const) {
      it(`lets a player go ${what}, ${gait}`, async () => {
        const { y } = await walk(map, route, buttons);
        assert.ok(Math.abs(y - floor) < 0.1, `ended at height ${y.toFixed(2)}, not ${floor}`);
      });
    }
  }

  it("lets a player jump up onto the dock from the yard", async () => {
    const { y } = await walk(from(-9, 0, 4), [[-9, 0]], Button.Forward | Button.Jump);
    assert.ok(y > 0.9, `at height ${y.toFixed(2)}`);
  });

  it("cannot be climbed out of", () => {
    // From every surface a player could be on to every other that a jump might reach.
    const reached = new Set(MAP.geometry.filter((box) => box.surface === "floor"));
    const top = (box: ArenaBox): number => span(box, 1)[1];
    // Not one with another resting on all of it, as the posts of a bay have.
    const open = MAP.geometry.filter(
      (box) => !MAP.geometry.some((other) => Math.abs(apart(box, other, 1)) < 1e-6 && top(other) > top(box) && [0, 2].every((axis) => {
        const [[low, high], [from, to]] = [span(box, axis as 0 | 2), span(other, axis as 0 | 2)];
        return from <= low + 1e-6 && to >= high - 1e-6;
      })),
    );
    for (let before = -1; before !== reached.size; ) {
      before = reached.size;
      for (const box of open) {
        if ([...reached].some((other) => top(box) <= top(other) + JUMP_UP && Math.hypot(Math.max(0, apart(box, other, 0)), Math.max(0, apart(box, other, 2))) <= JUMP_ACROSS)) {
          reached.add(box);
        }
      }
    }
    const names = [...reached].map((box) => box.name);
    assert.ok(names.includes("iv-container-low"), "the check itself: a container is climbed by way of a crate");
    assert.deepEqual(names.filter((name) => /^iv-(fence|roof|back|side|front|end|bay)/.test(name)), []);
  });

  it("holds a player who runs and jumps about at random", async () => {
    for (let seed = 1; seed <= 6; seed++) {
      const spawn = MAP.spawns[seed % MAP.spawns.length];
      assert.ok(spawn !== undefined);
      const runner = await Runner.on(startingAt(spawn));
      const random = createRandom(seed);
      let yaw = random() * 2 * Math.PI;
      for (let i = 0; i < 40 * SIM_HZ; i++) {
        if (i % 45 === 0) yaw = random() * 2 * Math.PI;
        runner.tick(Button.Forward | Button.Sprint | (random() < 0.05 ? Button.Jump : 0), yaw);
        const { x, y, z } = runner.at;
        assert.ok(Math.abs(x) < 18 && Math.abs(z) < 14 && y > -0.05, `seed ${seed} got to (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})`);
      }
      runner.dispose();
    }
  });
});

describe("IRON VEIL's spawns", () => {
  it("take a full room, everyone clear of everything and of each other", () => {
    const world = new ServerWorld(MAP);
    const taken: Vec3[] = [];
    for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) {
      const { position } = placeSpawn(MAP.spawns, i, (feet, start) =>
        world.canStandAt(feet, start) && taken.every((other) => Math.hypot(other.x - feet.x, other.z - feet.z) >= 2 * PLAYER_CONFIG.radius),
      );
      assert.ok(world.canStandAt(position), `player ${i + 1}`);
      assert.ok(taken.every((other) => Math.hypot(other.x - position.x, other.z - position.z) >= 2 * PLAYER_CONFIG.radius), `player ${i + 1} is in another`);
      taken.push(position);
    }
    world.dispose();
  });

  it("are out of each other's sight", () => {
    const world = new ServerWorld(MAP);
    const feet = (spawn: SpawnPoint): number => spawn.position.y - 0.6;
    for (const a of MAP.spawns) {
      for (const b of MAP.spawns) {
        if (a === b) continue;
        for (const height of [0.3, 1.1, 1.7]) {
          const eye = { x: a.position.x, y: feet(a) + 1.62, z: a.position.z };
          const to = { x: b.position.x - eye.x, y: feet(b) + height - eye.y, z: b.position.z - eye.z };
          const distance = Math.hypot(to.x, to.y, to.z);
          const direction = { x: to.x / distance, y: to.y / distance, z: to.z / distance };
          assert.notEqual(world.castStaticRay(eye, direction, distance), null, `${a.id} sees ${b.id} at ${height} m`);
        }
      }
    }
    world.dispose();
  });
});

describe("the benchmark course on IRON VEIL", () => {
  for (const spawn of MAP.spawns) {
    for (const reversed of [false, true]) {
      it(`is run without getting stuck from ${spawn.id}, ${reversed ? "backwards" : "forwards"}`, async () => {
        const runner = await Runner.on(startingAt(spawn));
        const course = new CourseRunner(spawn.position, reversed, MAP.id);
        let yaw = spawn.yaw;
        let aim = yaw;
        let lastReached = 0;
        let since = 0;
        for (let i = 0; i < 60 * SIM_HZ; i++) {
          const { x, y, z } = runner.at;
          // As often as the page looks.
          if (i % 6 === 0) aim = course.steer(x, z);
          yaw = turnToward(yaw, aim, 5 * SIM_DT);
          runner.tick(Button.Forward | Button.Sprint, yaw);
          since = course.reached === lastReached ? since + 1 : 0;
          lastReached = course.reached;
          assert.ok(since < 5 * SIM_HZ, `stuck at (${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}) after ${course.reached} waypoints`);
        }
        assert.ok(course.reached > 30, `reached ${course.reached} waypoints in a minute`);
        runner.dispose();
      });
    }
  }
});
