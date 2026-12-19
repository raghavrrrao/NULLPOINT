import type { Clock } from "../../packages/server/src/sim/clock.ts";

/**
 * A clock that moves only when a test moves it.
 *
 * Lets timeouts, rate limits and the tick loop be tested as logic, with no
 * sleeping on the wall clock (`CLAUDE.md` §9).
 */
export class ManualClock implements Clock {
  private ms: number;

  constructor(startMs = 1_000) {
    this.ms = startMs;
  }

  now(): number {
    return this.ms;
  }

  advance(ms: number): void {
    if (!(ms >= 0)) throw new Error("a monotonic clock cannot go backwards");
    this.ms += ms;
  }
}
