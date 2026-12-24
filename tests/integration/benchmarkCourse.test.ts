import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { CourseRunner, turnToward } from "../../packages/client/src/benchmark/course.ts";
import { ServerPlayer } from "../../packages/server/src/sim/ServerPlayer.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";
import { Button, MAP01_GAMEPLAY, SIM_DT, SIM_HZ, createInputCommand, wrapAngle } from "../../packages/shared/src/index.ts";

before(async () => {
  await initPhysics();
});

describe("the benchmark course", () => {
  for (const spawn of MAP01_GAMEPLAY.spawns) {
    for (const reversed of [false, true]) {
      it(`is run without getting stuck from ${spawn.id}, ${reversed ? "backwards" : "forwards"}`, () => {
        const world = new ServerWorld(MAP01_GAMEPLAY);
        const player = new ServerPlayer(1, "runner", world, spawn);
        const course = new CourseRunner(spawn.position, reversed);
        let yaw = spawn.yaw;
        let aim = yaw;
        let lastReached = 0;
        let since = 0;
        for (let i = 0; i < 60 * SIM_HZ; i++) {
          const { x, z } = player.state.position;
          // As often as the page looks.
          if (i % 6 === 0) aim = course.steer(x, z);
          yaw = wrapAngle(turnToward(yaw, aim, 5 * SIM_DT));
          player.applyCommand(createInputCommand(i + 1, Button.Forward | Button.Sprint, yaw, 0), SIM_DT);
          world.syncColliders();
          since = course.reached === lastReached ? since + 1 : 0;
          lastReached = course.reached;
          assert.ok(since < 5 * SIM_HZ, `stuck at (${x.toFixed(1)}, ${z.toFixed(1)}) after ${course.reached} waypoints`);
        }
        assert.ok(course.reached > 30, `reached ${course.reached} waypoints in a minute`);
        player.dispose();
        world.dispose();
      });
    }
  }
});
