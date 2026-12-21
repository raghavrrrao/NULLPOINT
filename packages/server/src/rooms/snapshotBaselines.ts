import {
  BASELINE_ACK_TIMEOUT_MS,
  BASELINE_MAX_INTERVAL_MS,
  SERVER_BASELINE_HISTORY,
  samePlayers,
  type PlayerSnapshotState,
  type SnapshotStates,
  type TimedStates,
} from "@nullpoint/shared";

/**
 * What the server remembers to send delta snapshots (§5.3).
 *
 * Every snapshot tick's player states are recorded once, in wire form, for the
 * whole room — a baseline is the world at a tick, the same for every recipient.
 * What differs per recipient is which tick it has acknowledged, and so which
 * baseline it holds.
 *
 * The same record is what a shot is rewound through (§4.5): each entry keeps
 * the server time its snapshot carried, so the server can interpolate the
 * players exactly as a client drew them. 32 entries at 20 Hz is 1.6 s, well
 * past the 300 ms a rewind may reach.
 */
export class SnapshotHistory {
  private readonly ticks: number[] = [];
  private readonly entries = new Map<number, TimedStates & { readonly states: SnapshotStates }>();

  record(tick: number, timeMs: number, current: readonly PlayerSnapshotState[]): void {
    this.entries.set(tick, { timeMs, states: new Map(current.map((state) => [state.playerId, state])) });
    this.ticks.push(tick);
    while (this.ticks.length > SERVER_BASELINE_HISTORY) {
      const oldest = this.ticks.shift();
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  get(tick: number): SnapshotStates | undefined {
    return this.entries.get(tick)?.states;
  }

  /** Every recorded snapshot, oldest first. */
  timeline(): TimedStates[] {
    const timeline: TimedStates[] = [];
    for (const tick of this.ticks) {
      const entry = this.entries.get(tick);
      if (entry !== undefined) timeline.push(entry);
    }
    return timeline;
  }
}

/** One recipient's acknowledgement state. */
export class RecipientBaseline {
  /** Newest snapshot tick this client has acknowledged; 0 = none. */
  private ackTick = 0;
  private ackAtMs: number;
  private lastFullAtMs = Number.NEGATIVE_INFINITY;

  constructor(joinedAtMs: number) {
    this.ackAtMs = joinedAtMs;
  }

  get acknowledgedTick(): number {
    return this.ackTick;
  }

  /** Records a `C_INPUT.ackSnapshotTick`. Only a newer tick counts as fresh. */
  acknowledge(tick: number, nowMs: number): void {
    if (tick <= this.ackTick) return;
    this.ackTick = tick;
    this.ackAtMs = nowMs;
  }

  /**
   * The baseline to delta against, or `null` for a FULL snapshot. FULL when the
   * client has acknowledged nothing yet (including on join), has not
   * acknowledged anything for `BASELINE_ACK_TIMEOUT_MS`, has gone
   * `BASELINE_MAX_INTERVAL_MS` without a FULL, acknowledged a tick this server
   * no longer holds, or when the room's players have changed since that tick —
   * a delta cannot say that a player has gone.
   */
  choose(
    history: SnapshotHistory,
    current: readonly PlayerSnapshotState[],
    nowMs: number,
  ): { readonly tick: number; readonly states: SnapshotStates } | null {
    if (this.ackTick === 0) return null;
    if (nowMs - this.ackAtMs > BASELINE_ACK_TIMEOUT_MS) return null;
    if (nowMs - this.lastFullAtMs >= BASELINE_MAX_INTERVAL_MS) return null;
    const states = history.get(this.ackTick);
    if (states === undefined || !samePlayers(states, current)) return null;
    return { tick: this.ackTick, states };
  }

  sentFull(nowMs: number): void {
    this.lastFullAtMs = nowMs;
  }
}
