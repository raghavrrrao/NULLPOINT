import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import {
  Button,
  MAP01_GAMEPLAY,
  PLAYER_CONFIG,
  SIM_DT,
  createRandom,
  type ArenaBox,
  type GameplayMap,
  type Vec3,
} from "../../packages/shared/src/index.ts";
import { initPhysics } from "../../packages/server/src/sim/world.ts";
import { Runner, box, field } from "../fixtures/movementRunner.ts";

/**
 * One jump for each landing.
 *
 * The physics calls a capsule grounded when it is close above anything, and a
 * character rising past the edge of cover is. Believing it handed out a second
 * jump in mid-air. `Watched` holds every tick of every scenario to the rules
 * that follow, and the runner holds client and server to the same state.
 */

const { colliderOffset: SKIN, coyoteTime, gravity, jumpVelocity, stepHeight } = PLAYER_CONFIG;
const TAKE_OFF = Math.fround(jumpVelocity);
const COYOTE_TICKS = Math.round(coyoteTime / SIM_DT);
/** What one jump reaches, m, and how many ticks it rises for. */
const { height: FULL_JUMP, ticks: RISE_TICKS } = ((): { height: number; ticks: number } => {
  let height = 0;
  let ticks = 0;
  for (let v = jumpVelocity; v > 0; v += gravity * SIM_DT) {
    height += v * SIM_DT;
    ticks += 1;
  }
  return { height, ticks };
})();

class Watched {
  takeOffs = 0;
  private readonly runner: Runner;
  private sinceStanding = Number.POSITIVE_INFINITY;

  private constructor(runner: Runner) {
    this.runner = runner;
  }

  static async on(map: GameplayMap): Promise<Watched> {
    const watched = new Watched(await Runner.on(map));
    watched.tick(0);
    assert.equal(watched.sinceStanding, 0, "starts on the ground");
    return watched;
  }

  tick(buttons: number, yaw = 0): void {
    const { state } = this.runner.server;
    const before = state.velocity.y;
    this.runner.tick(buttons, yaw);
    const now = state.velocity.y;
    const { x, y, z } = state.position;
    const where = `at (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})`;

    assert.ok(!(now > 0 && state.grounded), `grounded while rising at ${now.toFixed(1)} m/s ${where}`);
    if (before > 0) assert.ok(now < before, `jumped again while rising at ${before.toFixed(1)} m/s ${where}`);
    if (now === TAKE_OFF) {
      assert.ok(this.sinceStanding <= COYOTE_TICKS, `jumped ${this.sinceStanding} ticks after last standing ${where}`);
      this.takeOffs += 1;
      // A jump spends the coyote time with it.
      this.sinceStanding = Number.POSITIVE_INFINITY;
    } else {
      this.sinceStanding = state.grounded ? 0 : this.sinceStanding + 1;
    }
  }

  get at(): Readonly<Vec3> {
    return this.runner.at;
  }

  get grounded(): boolean {
    return this.runner.grounded;
  }

  dispose(): void {
    this.runner.dispose();
  }
}

/** MAP01 with the character starting at `position`. */
function map01At(position: Vec3): GameplayMap {
  return { ...MAP01_GAMEPLAY, spawns: [{ id: "start", position, yaw: 0, cover: "" }] };
}

/** A straight slope rising away from the start, `degrees` steep, meeting the floor at z = −2. */
function slope(degrees: number): ArenaBox {
  const angle = (degrees * Math.PI) / 180;
  const length = 12;
  const thick = 0.5;
  const z = -2 - (length / 2) * Math.cos(angle) + (thick / 2) * Math.sin(angle);
  const y = (length / 2) * Math.sin(angle) - (thick / 2) * Math.cos(angle);
  return box([0, y, z], [10, thick, length], [angle, 0]);
}

const GAITS = [
  ["standing", 0],
  ["running", Button.Forward],
  ["sprinting", Button.Forward | Button.Sprint],
] as const;

before(async () => {
  await initPhysics();
});

describe("a second press of jump", () => {
  /** Heights through one jump beside 1 m cover, jump pressed again on tick `second` if given. */
  async function rise(buttons: number, runUp: number, second?: number): Promise<number[]> {
    const player = await Watched.on(field([box([0, 0.5, -3], [20, 1, 1])]));
    for (let i = 0; i < runUp; i++) player.tick(Button.Forward);
    const heights: number[] = [];
    for (let i = 0; i < RISE_TICKS; i++) {
      player.tick(i === 0 || i === second ? buttons | Button.Jump : buttons);
      heights.push(player.at.y);
    }
    assert.equal(player.takeOffs, 1);
    player.dispose();
    return heights;
  }

  it("changes nothing beside 1 m cover, on any tick of the rise", async () => {
    for (const [how, buttons] of GAITS) {
      for (const runUp of [45, 52, 59]) {
        const once = await rise(buttons, runUp);
        const top = Math.max(...once);
        // The solver may step up over the edge in passing, by less than a step.
        assert.ok(top > FULL_JUMP && top < FULL_JUMP + stepHeight, `${how}: one jump reached ${top.toFixed(2)} m`);
        for (let second = 1; second < RISE_TICKS; second++) {
          assert.deepEqual(await rise(buttons, runUp, second), once, `${how}, pressed again on tick ${second}`);
        }
      }
    }
  });

  const places: readonly (readonly [string, readonly ArenaBox[]])[] = [
    ["in the open", []],
    ["beside 1 m cover", [box([0, 0.5, -3], [20, 1, 1])]],
    ["beside cover of any height", [0.5, 0.7, 0.9, 1.1, 1.3, 1.5].map((h, i) => box([(i - 2.5) * 1.5, h / 2, -3], [1.5, h, 1]))],
    ["against a wall", [box([0, 3, -3], [20, 6, 1])]],
    ["in a corner", [box([0, 3, -3], [20, 6, 1]), box([2, 3, 0], [1, 6, 10])]],
    ["at a step", [box([0, 0.2, -5], [12, 0.4, 6])]],
    ["on a 20° slope", [slope(20)]],
    ["on a 35° slope", [slope(35)]],
    ["on a 45° slope", [slope(45)]],
    ["on a slope too steep to walk", [slope(60)]],
    ["under a low ceiling", [box([0, 2.7, 0], [20, 1, 12])]],
  ];
  for (const [where, solids] of places) {
    it(`waits for a landing ${where}, with jump pressed on every tick`, async () => {
      for (const [, buttons] of GAITS) {
        for (const yaw of [0, 0.5, -0.9]) {
          const player = await Watched.on(field(solids));
          for (let i = 0; i < 35; i++) player.tick(Button.Forward, yaw);
          for (let i = 0; i < 150; i++) player.tick(buttons | Button.Jump, yaw);
          // Every landing gives the jump back, so there are several.
          assert.ok(player.takeOffs >= 3, `only ${player.takeOffs} jumps`);
          player.dispose();
        }
      }
    });
  }

  it("waits for a landing all over MAP01, stairs, ramp and platform included", async () => {
    const starts: readonly Vec3[] = [
      { x: 0, y: SKIN, z: 14 },
      { x: 13, y: SKIN, z: 1.5 },
      { x: -13, y: SKIN, z: 1.5 },
      ...MAP01_GAMEPLAY.spawns.map((spawn) => spawn.position),
    ];
    let jumps = 0;
    for (const [i, start] of starts.entries()) {
      const player = await Watched.on(map01At(start));
      const random = createRandom(i + 1);
      let yaw = 0;
      for (let tick = 0; tick < 900; tick++) {
        if (tick > 150 && tick % 25 === 0) yaw += (random() - 0.5) * 1.6;
        const gait = tick % 200 < 100 ? Button.Forward : Button.Forward | Button.Sprint;
        player.tick(random() < 0.4 ? gait | Button.Jump : gait, yaw);
      }
      jumps += player.takeOffs;
      player.dispose();
    }
    assert.ok(jumps > 100, `only ${jumps} jumps`);
  });
});

describe("landing", () => {
  it("gives the jump back at once, on the floor and on top of cover", async () => {
    for (const [solids, height] of [
      [[], 0],
      [[box([0, 0.5, -5], [20, 1, 8])], 1],
    ] as const) {
      const player = await Watched.on(field(solids));
      for (let i = 0; i < 45; i++) player.tick(Button.Forward);
      player.tick(Button.Forward | Button.Jump);
      let ticks = 1;
      for (; !player.grounded; ticks++) {
        assert.ok(ticks < 60, "never landed");
        player.tick(Button.Forward);
      }
      assert.ok(Math.abs(player.at.y - height - SKIN) < 0.05, `landed at ${player.at.y.toFixed(2)} m`);
      player.tick(Button.Jump);
      assert.equal(player.takeOffs, 2);
      player.dispose();
    }
  });

  it("comes after the time a jump takes", async () => {
    const player = await Watched.on(field());
    player.tick(Button.Jump);
    let ticks = 1;
    for (; !player.grounded; ticks++) player.tick(0);
    // Up and down again under gravity; the ground catches the last tick or two.
    const air = (2 * jumpVelocity) / -gravity / SIM_DT;
    assert.ok(Math.abs(ticks - air) <= 2, `${ticks} ticks, not ${air.toFixed(1)}`);
    player.dispose();
  });
});

describe("walking off an edge", () => {
  // Off a 2 m ledge, 1.5 m from its edge.
  const ledge = (): GameplayMap => field([box([0, 1, 4], [12, 2, 8])], { x: 0.3, y: 2 + SKIN, z: 1.5 });

  async function overTheEdge(): Promise<Watched> {
    const player = await Watched.on(ledge());
    for (let i = 0; player.grounded; i++) {
      assert.ok(i < 60, "never left the ledge");
      player.tick(Button.Forward);
    }
    return player;
  }

  it("allows one jump for a moment, and only one", async () => {
    const player = await overTheEdge();
    for (let i = 0; i < 3; i++) player.tick(Button.Forward);
    for (let i = 0; i < RISE_TICKS; i++) player.tick(Button.Forward | Button.Jump);
    assert.equal(player.takeOffs, 1);
    player.dispose();
  });

  it("allows none after that, until the floor below", async () => {
    const player = await overTheEdge();
    for (let i = 0; i <= COYOTE_TICKS; i++) player.tick(Button.Forward);
    player.tick(Button.Forward | Button.Jump);
    assert.equal(player.takeOffs, 0);
    for (let i = 0; !player.grounded; i++) {
      assert.ok(i < 60, "never landed");
      player.tick(Button.Forward);
    }
    player.tick(Button.Jump);
    assert.equal(player.takeOffs, 1);
    player.dispose();
  });
});
