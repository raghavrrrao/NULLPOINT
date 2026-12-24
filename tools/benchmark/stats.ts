/** The figures a benchmark reports, from the raw samples it collected. */

export interface Distribution {
  readonly count: number;
  readonly mean: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
}

/** Null for no samples: a missing measurement is not a zero. */
export function distribution(samples: readonly number[]): Distribution | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (share: number): number => sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? Number.NaN;
  return {
    count: sorted.length,
    mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: at(1),
  };
}

export interface FrameRate {
  /** Frames over time — not the mean of each frame's rate, which flatters. */
  readonly average: number;
  /** The rate of the slowest hundredth of the frames: what a stutter feels like. */
  readonly onePercentLow: number;
  /** Share of frames longer than 1/60 s and 1/30 s, with a tenth of tolerance for timer jitter. */
  readonly over60Hz: number;
  readonly over30Hz: number;
}

export function frameRate(frameMs: readonly number[]): FrameRate | null {
  if (frameMs.length === 0) return null;
  const total = frameMs.reduce((sum, ms) => sum + ms, 0);
  const slowest = [...frameMs].sort((a, b) => b - a).slice(0, Math.max(1, Math.round(frameMs.length / 100)));
  const share = (limit: number): number => frameMs.filter((ms) => ms > limit * 1.1).length / frameMs.length;
  return {
    average: (1000 * frameMs.length) / total,
    onePercentLow: (1000 * slowest.length) / slowest.reduce((sum, ms) => sum + ms, 0),
    over60Hz: share(1000 / 60),
    over30Hz: share(1000 / 30),
  };
}
