import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MAX_REWIND_MS } from "../../packages/shared/src/constants/combat.ts";
import {
  TELEPORT_DISTANCE,
  blendFactor,
  createRewoundPlayer,
  rewindTime,
  sampleHistory,
  type RewindableState,
  type TimedStates,
} from "../../packages/shared/src/combat/lagCompensation.ts";
import { StateFlag } from "../../packages/shared/src/protocol/constants.ts";
import { HitboxGait, hitboxGait } from "../../packages/shared/src/combat/hitbox.ts";
import { EntityInterpolator, createRemotePose } from "../../packages/client/src/net/Interpolator.ts";

interface Recorded extends RewindableState {
  readonly playerId: number;
  readonly velocity: { x: number; y: number; z: number };
  readonly yaw: number;
  readonly pitch: number;
}

function state(playerId: number, x: number, z: number, options: { crouched?: boolean; health?: number; yaw?: number; speed?: number } = {}): Recorded {
  return {
    playerId,
    position: { x, y: 0, z },
    velocity: { x: (options.speed ?? 0) * 0.6, y: 0, z: -(options.speed ?? 0) * 0.8 },
    yaw: options.yaw ?? 0,
    pitch: 0,
    stateFlags: StateFlag.Grounded | (options.crouched === true ? StateFlag.Crouched : 0),
    health: options.health ?? 100,
  };
}

function entry(timeMs: number, ...states: Recorded[]): TimedStates {
  return { timeMs, states: new Map(states.map((s) => [s.playerId, s])) };
}

describe("rewindTime", () => {
  const now = 10_000;

  it("keeps a view time inside the window", () => {
    assert.equal(rewindTime(now - 120, now), now - 120);
  });

  it("allows exactly the maximum rewind", () => {
    assert.equal(rewindTime(now - MAX_REWIND_MS, now), now - MAX_REWIND_MS);
  });

  it("clamps a view time 1 ms past the maximum to the maximum", () => {
    assert.equal(rewindTime(now - MAX_REWIND_MS - 1, now), now - MAX_REWIND_MS);
  });

  it("never resolves in the future", () => {
    assert.equal(rewindTime(now + 50, now), now);
  });

  it("treats a non-finite view time as the present", () => {
    assert.equal(rewindTime(Number.NaN, now), now);
  });
});

describe("sampleHistory", () => {
  const out = createRewoundPlayer();

  it("interpolates linearly between the states either side", () => {
    const history = [entry(1000, state(2, 0, 0)), entry(1050, state(2, 1, -2))];
    assert.equal(sampleHistory(history, 1020, 2, out), true);
    assert.ok(Math.abs(out.feet.x - 0.4) < 1e-12);
    assert.ok(Math.abs(out.feet.z + 0.8) < 1e-12);
  });

  it("holds the oldest state before the history and the newest after it", () => {
    const history = [entry(1000, state(2, 1, 0)), entry(1050, state(2, 2, 0))];
    sampleHistory(history, 500, 2, out);
    assert.equal(out.feet.x, 1);
    sampleHistory(history, 2000, 2, out);
    assert.equal(out.feet.x, 2);
  });

  it("takes the crouch flag from whichever state is nearer in time", () => {
    const history = [entry(1000, state(2, 0, 0)), entry(1050, state(2, 0, 0, { crouched: true }))];
    sampleHistory(history, 1024, 2, out);
    assert.equal(out.crouched, false);
    sampleHistory(history, 1025, 2, out);
    assert.equal(out.crouched, true);
  });

  it("does not blend across a teleport", () => {
    const history = [entry(1000, state(2, 0, 0)), entry(1050, state(2, TELEPORT_DISTANCE + 1, 0))];
    sampleHistory(history, 1040, 2, out);
    assert.equal(out.feet.x, 0);
  });

  it("refuses a player dead in either state around the time", () => {
    const dying = [entry(1000, state(2, 0, 0)), entry(1050, state(2, 0, 0, { health: 0 }))];
    assert.equal(sampleHistory(dying, 1010, 2, out), false, "about to die");
    const respawning = [entry(1000, state(2, 0, 0, { health: 0 })), entry(1050, state(2, 9, 9))];
    assert.equal(sampleHistory(respawning, 1040, 2, out), false, "not yet respawned");
    assert.equal(sampleHistory(respawning, 1060, 2, out), true, "after the respawn");
  });

  it("uses the one state there is for a player who joined between two", () => {
    const history = [entry(1000), entry(1050, state(3, 5, 5))];
    assert.equal(sampleHistory(history, 1010, 3, out), true);
    assert.equal(out.feet.x, 5);
  });

  it("reports a player it has never recorded as not there", () => {
    assert.equal(sampleHistory([entry(1000, state(2, 0, 0))], 1000, 9, out), false);
    assert.equal(sampleHistory([], 1000, 2, out), false);
  });

  it("finds the right pair in a long history", () => {
    const history: TimedStates[] = [];
    for (let i = 0; i < 20; i++) history.push(entry(1000 + i * 50, state(2, i, 0)));
    sampleHistory(history, 1000 + 7 * 50 + 10, 2, out);
    assert.ok(Math.abs(out.feet.x - 7.2) < 1e-12);
  });

  it("turns the facing the short way round, across ±π", () => {
    const history = [entry(1000, state(2, 0, 0, { yaw: 3.0 })), entry(1050, state(2, 0, 0, { yaw: -3.0 }))];
    sampleHistory(history, 1025, 2, out);
    // 3.0 to −3.0 is 0.28 rad through π, not 6 rad through 0.
    assert.ok(Math.abs(Math.abs(out.yaw) - Math.PI) < 1e-9, `facing ${out.yaw}`);
    sampleHistory(history, 1010, 2, out);
    assert.ok(Math.abs(out.yaw - (3.0 + (2 * Math.PI - 6.0) * 0.2)) < 1e-9, `facing ${out.yaw}`);
  });

  it("treats two samples at one time as the newer", () => {
    assert.equal(blendFactor(1000, 1000, 1000), 1);
  });

  it("takes the gait from the distance travelled, not the commanded velocity", () => {
    // Sprinting into a wall: a sprint's velocity on every state, but standing
    // still, and drawn standing (the clip follows the speed achieved).
    const blocked = [entry(1000, state(2, 0, 0, { speed: 8 })), entry(1050, state(2, 0, 0, { speed: 8 }))];
    sampleHistory(blocked, 1025, 2, out);
    assert.equal(out.gait, HitboxGait.Upright, "blocked");
    sampleHistory(blocked, 1100, 2, out);
    assert.equal(out.gait, HitboxGait.Upright, "blocked, held after the last state");
    // Covering 0.4 m in 50 ms is 8 m/s, a sprint, whatever the velocity says.
    const sprinting = [entry(1000, state(2, 0, 0)), entry(1050, state(2, 0, -0.4))];
    sampleHistory(sprinting, 1025, 2, out);
    assert.equal(out.gait, HitboxGait.Sprint, "sprinting");
    sampleHistory(sprinting, 1100, 2, out);
    assert.equal(out.gait, HitboxGait.Sprint, "sprinting, held after the last state");
  });

  it("places a player exactly where the client's interpolator draws them", () => {
    // The parity that makes lag compensation fair: for the same snapshots and
    // the same playback time, the server's rewind and the client's drawing agree.
    const interpolator = new EntityInterpolator();
    const history: TimedStates[] = [];
    // A winding path whose speed rises and falls across the walk, run and
    // sprint thresholds, so the gait changes from one pair to the next.
    const at = { x: 0, z: 0 };
    const path = (i: number): Recorded => {
      const speed = 4 + 4 * Math.sin(i * 0.7);
      at.x += Math.cos(i * 0.3) * speed * 0.05;
      at.z += Math.sin(i * 0.3) * speed * 0.05;
      return state(4, at.x, at.z, {
        crouched: i % 5 === 2,
        // The facing sweeps through ±π more than once, where a naive blend would spin.
        yaw: Math.atan2(Math.sin(2.6 + i * 0.9), Math.cos(2.6 + i * 0.9)),
      });
    };
    for (let i = 0; i < 16; i++) {
      const timeMs = 1000 + i * 50;
      const recorded = path(i);
      history.push(entry(timeMs, recorded));
      interpolator.push(timeMs, recorded);
    }
    const pose = createRemotePose();
    const gaits = new Set<number>();
    for (let timeMs = 1000; timeMs <= 1750; timeMs += 7) {
      assert.equal(interpolator.sample(timeMs, pose), true);
      assert.equal(sampleHistory(history, timeMs, 4, out), true);
      assert.ok(Math.abs(out.feet.x - pose.position.x) < 1e-12, `x at ${timeMs}`);
      assert.ok(Math.abs(out.feet.y - pose.position.y) < 1e-12, `y at ${timeMs}`);
      assert.ok(Math.abs(out.feet.z - pose.position.z) < 1e-12, `z at ${timeMs}`);
      assert.equal(out.crouched, (pose.stateFlags & StateFlag.Crouched) !== 0, `crouch at ${timeMs}`);
      assert.ok(Math.abs(out.yaw - pose.yaw) < 1e-12, `facing at ${timeMs}: ${out.yaw} rewound, ${pose.yaw} drawn`);
      const drawnGait = hitboxGait(pose.travelSpeed, pose.stateFlags);
      assert.equal(out.gait, drawnGait, `gait at ${timeMs}`);
      gaits.add(drawnGait);
    }
    // Every gait was drawn somewhere on the path: the comparison is not vacuous.
    assert.deepEqual([...gaits].sort(), [HitboxGait.Upright, HitboxGait.Run, HitboxGait.Sprint]);
  });
});
