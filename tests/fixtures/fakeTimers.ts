import type { Timers } from "../../packages/client/src/net/Connection.ts";
import type { ManualClock } from "./manualClock.ts";

interface Pending {
  readonly id: number;
  dueMs: number;
  readonly intervalMs: number | null;
  readonly callback: () => void;
}

/**
 * `setTimeout`/`setInterval` driven by a {@link ManualClock}.
 *
 * Callbacks run only from {@link advance}, in due order, so a client's
 * handshake timeout, ping interval and reconnect backoff are tested as logic
 * rather than by sleeping (`CLAUDE.md` §9).
 */
export class FakeTimers implements Timers {
  private readonly clock: ManualClock;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;

  constructor(clock: ManualClock) {
    this.clock = clock;
  }

  setTimeout(callback: () => void, ms: number): unknown {
    return this.add(callback, ms, null);
  }

  setInterval(callback: () => void, ms: number): unknown {
    return this.add(callback, ms, Math.max(1, ms));
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === "number") this.pending.delete(handle);
  }

  clearInterval(handle: unknown): void {
    this.clearTimeout(handle);
  }

  /** Timers currently scheduled, soonest first. */
  scheduled(): { dueInMs: number; repeating: boolean }[] {
    const now = this.clock.now();
    return [...this.pending.values()]
      .sort((a, b) => a.dueMs - b.dueMs)
      .map((timer) => ({ dueInMs: timer.dueMs - now, repeating: timer.intervalMs !== null }));
  }

  /** Moves the clock forward, firing every timer that falls due on the way. */
  advance(ms: number): void {
    const end = this.clock.now() + ms;
    for (;;) {
      let next: Pending | undefined;
      for (const timer of this.pending.values()) {
        if (timer.dueMs <= end && (next === undefined || timer.dueMs < next.dueMs)) next = timer;
      }
      if (next === undefined) break;
      const step = next.dueMs - this.clock.now();
      if (step > 0) this.clock.advance(step);
      if (next.intervalMs === null) this.pending.delete(next.id);
      else next.dueMs += next.intervalMs;
      next.callback();
    }
    const remaining = end - this.clock.now();
    if (remaining > 0) this.clock.advance(remaining);
  }

  private add(callback: () => void, ms: number, intervalMs: number | null): number {
    const id = this.nextId++;
    this.pending.set(id, { id, dueMs: this.clock.now() + Math.max(0, ms), intervalMs, callback });
    return id;
  }
}
