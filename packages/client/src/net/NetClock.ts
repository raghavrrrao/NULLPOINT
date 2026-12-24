import {
  INTERPOLATION_DELAY_MS,
  INTERPOLATION_SAMPLES,
  MAX_INTERPOLATION_DELAY_MS,
  SNAPSHOT_HZ,
} from "@nullpoint/shared";

const SNAPSHOT_INTERVAL_MS = 1000 / SNAPSHOT_HZ;

/** RFC 6298's smoothing gains for round-trip time and its variation. */
const RTT_GAIN = 1 / 8;
const RTT_VARIATION_GAIN = 1 / 4;
/** Smoothing for snapshot arrival jitter. */
const ARRIVAL_JITTER_GAIN = 1 / 8;
/**
 * Arrival jitter the delay must absorb, in standard deviations' worth. Three
 * keeps a starved interpolation buffer rare without inflating the delay for a
 * single late snapshot.
 */
const JITTER_MULTIPLIER = 3;
/** The playback clock may run at most this much fast or slow while it converges. */
const MAX_SLEW = 0.1;
/** An error larger than this is not converged on; the clock jumps. */
const SNAP_THRESHOLD_MS = 250;

/**
 * The client's view of time on the server.
 *
 * Two independent measurements:
 *
 * - **Round trip**, from `S_PONG`. Smoothed RTT and its variation, as TCP does.
 *   Shown on the netgraph; nothing in the simulation depends on it.
 * - **Snapshot arrival**, from `S_SNAPSHOT.serverTimeMs`. For each snapshot,
 *   `serverTime − localArrival` is an offset that already includes the one-way
 *   delay. The largest over a recent window is the snapshot that was delayed
 *   least, and is the steadiest estimate of "the newest server time that could
 *   have arrived by now".
 *
 * Remote players are drawn at the **playback time**: that estimate minus an
 * interpolation delay of at least two snapshot intervals, widened by measured
 * jitter up to a cap. The playback time is slewed rather than set, so it never
 * runs backwards and never jumps for an ordinary change — the remote players'
 * motion stays continuous while the estimate moves.
 *
 * Every method takes the local time; nothing here reads a clock.
 */
export class NetClock {
  private smoothedRtt = 0;
  private rttVariation = 0;
  private lastRtt = 0;
  private pongs = 0;

  private readonly offsets: number[] = [];
  private arrivalJitter = 0;

  private playback = 0;
  private lastPlaybackLocalMs = 0;
  private playbackStarted = false;

  /** Smoothed round-trip time, ms. 0 until the first pong. */
  get rttMs(): number {
    return this.smoothedRtt;
  }

  /** Round-trip variation, ms — the netgraph's "jitter". */
  get jitterMs(): number {
    return this.rttVariation;
  }

  get latestRttMs(): number {
    return this.lastRtt;
  }

  /** Variation in how late snapshots arrive, ms. */
  get snapshotJitterMs(): number {
    return this.arrivalJitter;
  }

  get hasPong(): boolean {
    return this.pongs > 0;
  }

  /** The current interpolation delay, ms. */
  get interpolationDelayMs(): number {
    const wanted = SNAPSHOT_INTERVAL_MS + JITTER_MULTIPLIER * this.arrivalJitter;
    return Math.min(MAX_INTERPOLATION_DELAY_MS, Math.max(INTERPOLATION_DELAY_MS, wanted));
  }

  /** Whether any snapshot has arrived, so a playback time exists. */
  get synchronised(): boolean {
    return this.offsets.length > 0;
  }

  onPong(sentLocalMs: number, nowMs: number): void {
    const sample = Math.max(0, nowMs - sentLocalMs);
    this.lastRtt = sample;
    if (this.pongs === 0) {
      this.smoothedRtt = sample;
      this.rttVariation = sample / 2;
    } else {
      this.rttVariation += RTT_VARIATION_GAIN * (Math.abs(this.smoothedRtt - sample) - this.rttVariation);
      this.smoothedRtt += RTT_GAIN * (sample - this.smoothedRtt);
    }
    this.pongs += 1;
  }

  onSnapshot(serverTimeMs: number, nowMs: number): void {
    const offset = serverTimeMs - nowMs;
    this.offsets.push(offset);
    if (this.offsets.length > INTERPOLATION_SAMPLES) this.offsets.shift();
    const best = this.bestOffset();
    this.arrivalJitter += ARRIVAL_JITTER_GAIN * (best - offset - this.arrivalJitter);
  }

  /** Estimated server time now, ms: the newest the client could have heard of. */
  serverNow(nowMs: number): number {
    return nowMs + this.bestOffset();
  }

  /**
   * The server time remote players should be drawn at, ms. Call once per frame.
   *
   * Before the first snapshot nothing is known of the server's clock, and the
   * value is the local estimate only. The playback clock starts with the first
   * snapshot: started earlier, it would begin at the local time — a page open
   * longer than the server has been up would then be stuck that far ahead,
   * since playback never runs backwards.
   */
  playbackTime(nowMs: number): number {
    const target = this.serverNow(nowMs) - this.interpolationDelayMs;
    if (!this.synchronised) return target;
    if (!this.playbackStarted) {
      this.playbackStarted = true;
      this.playback = target;
      this.lastPlaybackLocalMs = nowMs;
      return this.playback;
    }
    const elapsed = Math.max(0, nowMs - this.lastPlaybackLocalMs);
    this.lastPlaybackLocalMs = nowMs;
    const advanced = this.playback + elapsed;
    const error = target - advanced;
    if (Math.abs(error) > SNAP_THRESHOLD_MS) {
      // Too far to converge on smoothly — a stalled tab, or the first real
      // estimate after a bad one. Jump, but never backwards.
      this.playback = Math.max(this.playback, target);
    } else {
      const slew = Math.max(-MAX_SLEW * elapsed, Math.min(MAX_SLEW * elapsed, error));
      this.playback = advanced + slew;
    }
    return this.playback;
  }

  /** Forgets everything: a new connection, possibly to a restarted server. */
  reset(): void {
    this.smoothedRtt = 0;
    this.rttVariation = 0;
    this.lastRtt = 0;
    this.pongs = 0;
    this.offsets.length = 0;
    this.arrivalJitter = 0;
    this.playback = 0;
    this.lastPlaybackLocalMs = 0;
    this.playbackStarted = false;
  }

  private bestOffset(): number {
    let best = Number.NEGATIVE_INFINITY;
    for (const offset of this.offsets) if (offset > best) best = offset;
    return best === Number.NEGATIVE_INFINITY ? 0 : best;
  }
}
