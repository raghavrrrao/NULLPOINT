/**
 * Fixed-timestep accumulator for the authoritative simulation.
 *
 * Pure: it is told the time and told what a step is, and owns no timer. The
 * transport wakes it on an approximate interval; this turns elapsed time into
 * whole `SIM_DT` steps, so how often or how evenly it is woken never changes how
 * fast the world runs. Separated from the transport so the rate it holds can be
 * proven with an injected clock rather than measured on a loaded machine.
 *
 * Time is accumulated in **ms·Hz** units, in which one step costs exactly 1000.
 * The obvious alternative — subtracting a `1000 / hz` ms step — is inexact for
 * 60 Hz (16.666… ms has no exact binary form), so a loop advanced by exactly N
 * steps could run N−1 and carry the rest. Scaling the elapsed time instead keeps
 * integer-millisecond inputs exact.
 */

export interface TickLoopOptions {
  /** Steps per second. */
  readonly hz: number;
  /**
   * Most time a single wake-up may convert into steps, ms. After a long stall,
   * replaying every missed step would freeze the process trying to catch up, so
   * the excess is dropped instead and counted in `droppedMs`.
   */
  readonly maxCatchUpMs: number;
  /** Window over which the achieved tick rate is measured, ms. */
  readonly rateWindowMs: number;
}

/** Cost of one step in ms·Hz units. */
const STEP_UNITS = 1000;

export class TickLoop {
  private readonly options: TickLoopOptions;
  private readonly maxUnits: number;

  private accumulatorUnits = 0;
  private lastMs: number;
  private ticks = 0;
  private droppedUnits = 0;

  private windowStartMs: number;
  private windowStartTicks = 0;
  private measured = 0;

  constructor(startMs: number, options: TickLoopOptions) {
    if (!(options.hz > 0) || !(options.maxCatchUpMs * options.hz >= STEP_UNITS) || !(options.rateWindowMs > 0)) {
      throw new Error("TickLoop: hz > 0, maxCatchUpMs of at least one step, and rateWindowMs > 0 are required");
    }
    this.options = options;
    this.maxUnits = options.maxCatchUpMs * options.hz;
    this.lastMs = startMs;
    this.windowStartMs = startMs;
  }

  /** Steps run since construction. */
  get tickCount(): number {
    return this.ticks;
  }

  /** Total time discarded by the catch-up clamp, ms. */
  get droppedMs(): number {
    return this.droppedUnits / this.options.hz;
  }

  /**
   * Achieved steps per second over the most recent complete window; `0` until
   * the first window completes.
   */
  get measuredHz(): number {
    return this.measured;
  }

  /**
   * Consumes the time elapsed since the previous call, running `step` once per
   * whole step. Returns how many steps ran.
   *
   * A clock that appears to go backwards is treated as no time passing rather
   * than as negative time, which would otherwise wind the accumulator below zero
   * and silently skip future steps.
   */
  advance(nowMs: number, step: () => void): number {
    const elapsedMs = Math.max(0, nowMs - this.lastMs);
    this.lastMs = Math.max(this.lastMs, nowMs);

    let units = this.accumulatorUnits + elapsedMs * this.options.hz;
    if (units > this.maxUnits) {
      this.droppedUnits += units - this.maxUnits;
      units = this.maxUnits;
    }

    let ran = 0;
    while (units >= STEP_UNITS) {
      units -= STEP_UNITS;
      step();
      ran += 1;
    }
    this.accumulatorUnits = units;
    this.ticks += ran;

    const windowElapsed = this.lastMs - this.windowStartMs;
    if (windowElapsed >= this.options.rateWindowMs) {
      this.measured = ((this.ticks - this.windowStartTicks) * 1000) / windowElapsed;
      this.windowStartMs = this.lastMs;
      this.windowStartTicks = this.ticks;
    }
    return ran;
  }
}
