import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createRandom } from "../../packages/shared/src/combat/ballistics.ts";
import { SIM_HZ } from "../../packages/shared/src/constants/sim.ts";
import { TickLoop } from "../../packages/server/src/sim/tickLoop.ts";

/**
 * The authoritative tick rate, proven with an injected clock.
 *
 * `PROJECT_STATUS.md` Phase 3: "the tick loop holds SIM_HZ ±1 Hz over 60
 * seconds". Here that is shown as logic — 60 simulated seconds of the irregular
 * wake-ups a real `setInterval` produces, with no sleeping. The same property is
 * measured on real timers by `tests/soak/tickRate.soak.test.ts`.
 */

const OPTIONS = { hz: SIM_HZ, maxCatchUpMs: 250, rateWindowMs: 1000 } as const;

/** Drives the loop through `durationMs` of wake-ups whose spacing `nextGap` picks. */
function run(loop: TickLoop, startMs: number, durationMs: number, nextGap: () => number): number[] {
  const rates: number[] = [];
  let now = startMs;
  let lastRate = loop.measuredHz;
  while (now - startMs < durationMs) {
    now = Math.min(startMs + durationMs, now + nextGap());
    loop.advance(now, () => {});
    if (loop.measuredHz !== lastRate) {
      lastRate = loop.measuredHz;
      rates.push(lastRate);
    }
  }
  return rates;
}

describe("TickLoop", () => {
  it(`holds ${SIM_HZ} Hz ±1 over 60 s of evenly spaced wake-ups`, () => {
    const loop = new TickLoop(0, OPTIONS);
    run(loop, 0, 60_000, () => 8);
    assert.ok(Math.abs(loop.tickCount - SIM_HZ * 60) <= 1, `${loop.tickCount} ticks in 60 s`);
  });

  it(`holds ${SIM_HZ} Hz ±1 over 60 s of jittery wake-ups, in every 1 s window`, () => {
    // 1–30 ms between wake-ups: far rougher than an idle Node timer.
    const random = createRandom(0x5eed);
    const loop = new TickLoop(0, OPTIONS);
    const rates = run(loop, 0, 60_000, () => 1 + random() * 29);

    assert.ok(Math.abs(loop.tickCount - SIM_HZ * 60) <= 1, `${loop.tickCount} ticks in 60 s`);
    assert.ok(rates.length >= 55, `only ${rates.length} rate windows measured`);
    for (const hz of rates) {
      assert.ok(Math.abs(hz - SIM_HZ) <= 1, `a window measured ${hz.toFixed(3)} Hz`);
    }
    assert.equal(loop.droppedMs, 0, "no time should be dropped at these gaps");
  });

  it("runs no step until a whole step has elapsed, then exactly one", () => {
    // At 60 Hz a step is 16.67 ms: 16 ms is short of one, 17 ms covers it.
    const loop = new TickLoop(0, OPTIONS);
    assert.equal(loop.advance(16, () => {}), 0);
    assert.equal(loop.advance(17, () => {}), 1);
    assert.equal(loop.tickCount, 1);
  });

  it("carries the sub-step remainder rather than discarding it", () => {
    const loop = new TickLoop(0, OPTIONS);
    // 25 ms is 1.5 steps; 9 ms more is 0.54. Two steps in total, not one.
    assert.equal(loop.advance(25, () => {}), 1);
    assert.equal(loop.advance(34, () => {}), 1);
    assert.equal(loop.tickCount, 2);
  });

  it("clamps catch-up after a stall and records what it dropped", () => {
    const loop = new TickLoop(0, OPTIONS);
    const ran = loop.advance(5_000, () => {});
    // 250 ms at 60 Hz is 15 steps, however long the stall.
    assert.equal(ran, 15);
    assert.equal(loop.droppedMs, 4_750);
  });

  it("treats a clock that goes backwards as no time passing", () => {
    const loop = new TickLoop(1_000, OPTIONS);
    loop.advance(1_100, () => {});
    const before = loop.tickCount;
    assert.equal(loop.advance(900, () => {}), 0);
    // And the backwards reading did not wind the accumulator negative.
    assert.equal(loop.advance(1_117, () => {}), 1);
    assert.equal(loop.tickCount, before + 1);
  });

  it("calls the step function once per step, in order", () => {
    const loop = new TickLoop(0, OPTIONS);
    const seen: number[] = [];
    // 50 ms at 60 Hz is exactly three steps.
    loop.advance(50, () => seen.push(seen.length));
    assert.deepEqual(seen, [0, 1, 2]);
  });

  it("reports 0 Hz until the first measurement window completes", () => {
    // Advanced in 10 ms wake-ups: one large jump would trip the catch-up clamp.
    const loop = new TickLoop(0, OPTIONS);
    run(loop, 0, 990, () => 10);
    assert.equal(loop.measuredHz, 0);
    loop.advance(1_000, () => {});
    assert.ok(Math.abs(loop.measuredHz - SIM_HZ) <= 1, `${loop.measuredHz} Hz`);
  });

  it("refuses nonsensical options", () => {
    assert.throws(() => new TickLoop(0, { ...OPTIONS, hz: 0 }));
    assert.throws(() => new TickLoop(0, { ...OPTIONS, maxCatchUpMs: 1 }));
    assert.throws(() => new TickLoop(0, { ...OPTIONS, rateWindowMs: Number.NaN }));
  });
});
