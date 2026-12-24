import {
  CLIENT_BASELINE_HISTORY,
  SNAPSHOT_FLAG_FULL,
  reconstructSnapshot,
  type SelfState,
  type SnapshotMessage,
  type SnapshotStates,
} from "@nullpoint/shared";

/** A snapshot rebuilt to full state, whatever form it arrived in. */
export interface ReceivedSnapshot {
  readonly tick: number;
  readonly serverTimeMs: number;
  /** Newest of this client's commands the server had applied (§5.3). */
  readonly ackInputSequence: number;
  readonly full: boolean;
  readonly states: SnapshotStates;
  /** The local player's weapon and respawn timer, as of `ackInputSequence`. Never delta-coded. */
  readonly self: SelfState;
}

export interface SnapshotReceiverStats {
  readonly received: number;
  readonly full: number;
  readonly deltas: number;
  /** Deltas thrown away because their baseline was no longer held. */
  readonly missingBaseline: number;
  /** Deltas that named a player without a complete prior state — a server bug. */
  readonly incomplete: number;
  /** Snapshots no newer than one already applied. */
  readonly stale: number;
}

/**
 * Turns the snapshot stream back into full world states (§5.3).
 *
 * Keeps the last `CLIENT_BASELINE_HISTORY` reconstructed states, keyed by tick,
 * for deltas to be applied against. The newest applied tick is what the client
 * acknowledges in `C_INPUT.ackSnapshotTick`, which is how the server chooses the
 * next baseline. A delta whose baseline is gone is discarded, never guessed at;
 * the server falls back to a FULL snapshot once the acknowledgements stop
 * advancing.
 */
export class SnapshotReceiver {
  private readonly baselines = new Map<number, SnapshotStates>();
  private newestTick = 0;
  private counts = { received: 0, full: 0, deltas: 0, missingBaseline: 0, incomplete: 0, stale: 0 };

  /** The tick to acknowledge: the newest snapshot applied, or 0 for none. */
  get ackTick(): number {
    return this.newestTick;
  }

  get stats(): SnapshotReceiverStats {
    return { ...this.counts };
  }

  receive(message: SnapshotMessage): ReceivedSnapshot | null {
    this.counts.received += 1;
    if (message.tick <= this.newestTick) {
      this.counts.stale += 1;
      return null;
    }
    const result = reconstructSnapshot(message, (tick) => this.baselines.get(tick));
    if (!result.ok) {
      if (result.reason === "missing-baseline") this.counts.missingBaseline += 1;
      else this.counts.incomplete += 1;
      return null;
    }

    const full = (message.flags & SNAPSHOT_FLAG_FULL) !== 0;
    if (full) this.counts.full += 1;
    else this.counts.deltas += 1;

    this.baselines.set(message.tick, result.states);
    // Insertion order is tick order, because only newer ticks are ever stored.
    while (this.baselines.size > CLIENT_BASELINE_HISTORY) {
      const oldest = this.baselines.keys().next();
      if (oldest.done === true) break;
      this.baselines.delete(oldest.value);
    }
    this.newestTick = message.tick;

    return {
      tick: message.tick,
      serverTimeMs: message.serverTimeMs,
      ackInputSequence: message.ackInputSequence,
      full,
      states: result.states,
      self: message.self,
    };
  }

  /** A new connection: the old ticks mean nothing to the new server session. */
  reset(): void {
    this.baselines.clear();
    this.newestTick = 0;
    this.counts = { received: 0, full: 0, deltas: 0, missingBaseline: 0, incomplete: 0, stale: 0 };
  }
}
