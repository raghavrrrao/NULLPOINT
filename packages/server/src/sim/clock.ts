/**
 * The server's only source of time.
 *
 * `ARCHITECTURE.md` §5.2: the tick loop runs on a **monotonic** clock, never on
 * `Date.now()`, which jumps whenever the system clock is corrected (NTP, a
 * manual change, a VM resuming) and can run backwards. A backwards step would
 * stall the tick loop and refill rate-limit buckets early; a forward step would
 * burst ticks and expire every connection's timeout at once.
 *
 * Injected rather than imported so tests can drive time explicitly instead of
 * sleeping on the wall clock (`CLAUDE.md` §9).
 */
export interface Clock {
  /** Milliseconds from an arbitrary fixed origin. Never decreases. */
  now(): number;
}

/** `performance.now()`: monotonic, sub-millisecond, unaffected by clock changes. */
export const monotonicClock: Clock = {
  now: () => performance.now(),
};
