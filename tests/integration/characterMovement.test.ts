import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import {
  Button,
  MAP01_GAMEPLAY,
  PLAYER_CONFIG,
  SIM_DT,
  SIM_HZ,
  createRandom,
  type ArenaBox,
  type GameplayMap,
} from "../../packages/shared/src/index.ts";
import { initPhysics } from "../../packages/server/src/sim/world.ts";
import { Runner, box, field } from "../fixtures/movementRunner.ts";

/**
 * How the character moves over real geometry, on the real physics.
 *
 * Every scenario drives the server's character and the client's prediction with
 * the same commands and holds them to the same state, bit for bit, on every
 * tick: a movement fix that one side alone had would be worse than the defect.
 *
 * "Stopped" is judged against room to move: a tick that covered less than half
 * of what was asked for, with nothing in the way.
 */

const { colliderOffset: SKIN, jumpVelocity, gravity, runSpeed, sprintSpeed, stepHeight } = PLAYER_CONFIG;
/** What a jump in the open reaches, m: the integral of the ticks as they are run. */
const FULL_JUMP = ((): number => {
  let height = 0;
  for (let v = jumpVelocity; v > 0; v += gravity * SIM_DT) height += v * SIM_DT;
  return height;
})();

/** Runs a wandering course and reports what went wrong with it. */
async function wander(map: GameplayMap, buttons: number, seeds: number, seconds: number): Promise<{ stops: string[]; heights: number[] }> {
  const stops: string[] = [];
  const heights: number[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const runner = await Runner.on(map);
    const random = createRandom(seed);
    let yaw = random() * 2 * Math.PI;
    let turn = 0;
    for (let i = 0; i < seconds * SIM_HZ; i++) {
      if (i % 40 === 0) turn = (random() - 0.5) * 0.12;
      yaw += turn;
      const from = { ...runner.at };
      const { moved, wanted } = runner.tick(buttons, yaw);
      // Off the edge of an unwalled floor the course is over.
      if (Math.abs(from.x) > 23.5 || Math.abs(from.z) > 19.5) break;
      // On the ground floor, clear of every wall and step.
      if (from.y > 0.1 || !runner.hasRoom(from)) continue;
      heights.push(runner.at.y);
      if (moved < wanted / 2) {
        stops.push(`seed ${seed} tick ${i} at (${from.x.toFixed(2)}, ${from.z.toFixed(2)}): ${(moved * 1000).toFixed(0)} of ${(wanted * 1000).toFixed(0)} mm`);
      }
    }
    runner.dispose();
  }
  return { stops, heights };
}

before(async () => {
  await initPhysics();
});

describe("running", () => {
  for (const [gait, buttons] of [
    ["run", Button.Forward],
    ["sprint", Button.Forward | Button.Sprint],
  ] as const) {
    for (const [where, map] of [
      ["an empty floor", field()],
      ["MAP01", MAP01_GAMEPLAY],
    ] as const) {
      it(`never stops with nothing in the way: a ${gait} on ${where}`, async () => {
        const { stops, heights } = await wander(map, buttons, 4, 30);
        assert.ok(heights.length > 1500, `only ${heights.length} ticks in the open`);
        assert.equal(stops.length, 0, `stopped ${stops.length} times in ${heights.length} ticks: ${stops.slice(0, 4).join("; ")}`);
      });

      it(`rides on the floor, neither in it nor over it: a ${gait} on ${where}`, async () => {
        const { heights } = await wander(map, buttons, 4, 30);
        const low = Math.min(...heights) * 1000;
        const high = Math.max(...heights) * 1000;
        // The controller holds the capsule its skin above what it stands on.
        const skin = SKIN * 1000;
        assert.ok(low > skin - 5 && high < skin + 25, `between ${low.toFixed(1)} and ${high.toFixed(1)} mm`);
      });
    }

    it(`keeps its speed: a ${gait}`, async () => {
      const runner = await Runner.on(field([], { x: 0.3, y: SKIN, z: 18 }));
      for (let i = 0; i < 40; i++) runner.tick(buttons);
      const from = runner.at.z;
      for (let i = 0; i < 120; i++) runner.tick(buttons);
      const speed = (from - runner.at.z) / (120 * SIM_DT);
      const asked = gait === "run" ? runSpeed : sprintSpeed;
      assert.ok(Math.abs(speed - asked) < 0.005, `${speed.toFixed(3)} m/s of ${asked}`);
      runner.dispose();
    });
  }

  it("crosses the exact centre of a floor without falling into it", async () => {
    // Where a sweep that starts in contact is at its least reliable.
    for (let i = 0; i < 24; i++) {
      const yaw = (i / 24) * 2 * Math.PI;
      const runner = await Runner.on(field([], { x: 0, y: SKIN, z: 0 }));
      for (let tick = 0; tick < 30; tick++) {
        runner.tick(Button.Forward | (i % 2 === 0 ? 0 : Button.Sprint), yaw);
        assert.ok(Math.abs(runner.at.y - SKIN) < 0.01, `yaw ${yaw.toFixed(2)}, tick ${tick}: ${(runner.at.y * 1000).toFixed(1)} mm`);
      }
      runner.dispose();
    }
  });
});

describe("jumping", () => {
  /** How many of `count` jumps, each a little later and at another angle, reach full height. */
  async function jumps(solids: readonly ArenaBox[], buttons: number, count = 24): Promise<number[]> {
    const tops: number[] = [];
    for (let i = 0; i < count; i++) {
      const runner = await Runner.on(field(solids));
      const yaw = (i / count - 0.5) * 1.2;
      for (let tick = 0; tick < 45 + i; tick++) runner.tick(Button.Forward, yaw);
      const from = runner.at.y;
      let top = from;
      for (let tick = 0; tick < 45; tick++) {
        runner.tick(tick === 0 ? buttons | Button.Jump : buttons, yaw);
        top = Math.max(top, runner.at.y);
      }
      tops.push(top - from);
      runner.dispose();
    }
    return tops;
  }

  const places: readonly (readonly [string, readonly ArenaBox[]])[] = [
    ["in the open", []],
    ["against 1 m cover", [box([0, 0.5, -3], [20, 1, 1])]],
    ["against a wall", [box([0, 3, -3], [20, 6, 1])]],
    ["in a corner", [box([0, 3, -3], [20, 6, 1]), box([2, 3, 0], [1, 6, 10]), box([-2, 3, 0], [1, 6, 10])]],
  ];
  for (const [where, solids] of places) {
    it(`reaches its full height ${where}, however the player leans on it`, async () => {
      for (const [how, buttons] of [
        ["standing", 0],
        ["running", Button.Forward],
        ["running aslant", Button.Forward | Button.Right],
        ["sprinting", Button.Forward | Button.Sprint],
      ] as const) {
        const tops = await jumps(solids, buttons);
        const short = tops.filter((top) => top < FULL_JUMP - 0.02);
        assert.equal(short.length, 0, `${how}: ${short.length} of ${tops.length} fell short of ${FULL_JUMP.toFixed(2)} m, the least ${Math.min(...tops).toFixed(2)} m`);
      }
    });
  }

  it("still ends at a ceiling, at once", async () => {
    const runner = await Runner.on(field([box([0, 2.7, 0], [8, 1, 8])]));
    runner.tick(Button.Jump);
    let rising = 0;
    let ticks = 1;
    for (; !runner.grounded || ticks < 5; ticks++) {
      runner.tick(0);
      if (runner.server.state.velocity.y > 0) rising += 1;
      assert.ok(runner.at.y < 2.2 - PLAYER_CONFIG.standHeight, "through the ceiling");
      assert.ok(ticks < 60, "hung under it");
    }
    // 0.36 m of room at 7.6 m/s, slowing: up for four ticks, not for nineteen.
    assert.ok(rising <= 5, `still rising after ${rising} ticks`);
    runner.dispose();
  });
});

describe("walls, corners, steps and slopes", () => {
  it("stays on the floor while pressing into a wall or a corner", async () => {
    const solids = [box([0, 3, -4], [20, 6, 1]), box([4, 3, 0], [1, 6, 20])];
    for (const yaw of [0, 0.4, -0.4, -Math.PI / 4, -Math.PI / 2, -1.2]) {
      for (const buttons of [Button.Forward, Button.Forward | Button.Sprint]) {
        const runner = await Runner.on(field(solids));
        for (let i = 0; i < 180; i++) {
          runner.tick(buttons, yaw);
          assert.ok(runner.grounded, `yaw ${yaw}: off the ground at tick ${i}`);
          assert.ok(Math.abs(runner.at.y - SKIN) < 0.025, `yaw ${yaw}, tick ${i}: ${(runner.at.y * 1000).toFixed(1)} mm`);
        }
        runner.dispose();
      }
    }
  });

  it("never hops up a wall it is sprinting along", async () => {
    // Rapier's step-up can climb a smooth wall onto nothing.
    for (const side of [-1, 1]) {
      for (let z = -8; z <= 14; z += 0.7) {
        for (const slant of [0.2, 0.6, Math.PI - 0.2, Math.PI - 0.6]) {
          const at = { x: side * 23, y: SKIN, z };
          const runner = await Runner.on({ ...MAP01_GAMEPLAY, spawns: [{ id: "wall", position: at, yaw: 0, cover: "" }] });
          for (let i = 0; i < 40; i++) {
            runner.tick(Button.Forward | Button.Sprint, -side * slant);
            assert.ok(runner.grounded && runner.at.y < 0.06, `from z ${z.toFixed(1)}, slant ${slant.toFixed(1)}, tick ${i}: ${runner.at.y.toFixed(2)} m`);
          }
          runner.dispose();
        }
      }
    }
  });

  for (const [what, x] of [
    ["ramp", -13],
    ["stairs", 13],
  ] as const) {
    for (const buttons of [Button.Forward, Button.Forward | Button.Sprint]) {
      const gait = buttons === Button.Forward ? "running" : "sprinting";
      it(`climbs MAP01's ${what} ${gait}, and comes down, without leaving the ground`, async () => {
        const up = await Runner.on({ ...MAP01_GAMEPLAY, spawns: [{ id: "foot", position: { x, y: SKIN, z: 1.5 }, yaw: 0, cover: "" }] });
        for (let i = 0; i < 180; i++) {
          up.tick(buttons);
          assert.ok(up.grounded, `going up, tick ${i}, at ${up.at.y.toFixed(2)} m`);
        }
        assert.ok(up.at.y > 2.8, `reached ${up.at.y.toFixed(2)} m`);
        for (let i = 0; i < 180; i++) {
          up.tick(buttons, Math.PI);
          assert.ok(up.grounded, `coming down, tick ${i}, at ${up.at.y.toFixed(2)} m`);
        }
        assert.ok(up.at.y < 0.05, `came down to ${up.at.y.toFixed(2)} m`);
        up.dispose();
      });
    }
  }

  it("steps up what the step height allows and no more", async () => {
    // Whether a step is taken varies with where the stride meets it, so several.
    const climbs = async (height: number): Promise<number> => {
      let climbed = 0;
      for (let i = 0; i < 16; i++) {
        const runner = await Runner.on(field([box([0, height / 2, -5], [12, height, 6])], { x: 0.3, y: SKIN, z: 0.2 + i * 0.0217 }));
        let top = 0;
        for (let tick = 0; tick < 50; tick++) {
          runner.tick(i % 2 === 0 ? Button.Forward : Button.Forward | Button.Sprint, ((i % 8) - 3.5) * 0.12);
          top = Math.max(top, runner.at.y);
        }
        if (top > height) climbed += 1;
        runner.dispose();
      }
      return climbed;
    };
    for (const height of [0.2, 0.3, 0.4, stepHeight]) assert.equal(await climbs(height), 16, `${height} m is a step`);
    // Rapier's own margin is a few centimetres; past it, no approach gets up.
    for (const height of [stepHeight + 0.05, 0.55, 0.6]) assert.equal(await climbs(height), 0, `${height} m is not`);
  });
});
