/**
 * What a room counts about itself, for `/health` and the tests. Kept apart from
 * `Room` so the room's own file is only the rules it applies.
 */

export interface RoomDiagnostics {
  readonly tick: number;
  readonly players: number;
  readonly lastTickMs: number;
  readonly worstTickMs: number;
  readonly snapshotsSent: number;
  readonly fullSnapshotsSent: number;
  readonly lastSnapshotBytes: number;
  readonly averageSnapshotBytes: number;
  /** Bytes of every snapshot sent, and of the FULL ones among them, since start. */
  readonly totalSnapshotBytes: number;
  readonly fullSnapshotBytes: number;
  /** Ticks on which a player was held for want of input, since start. */
  readonly heldTicks: number;
  /** Extra commands applied to recover held time, since start. */
  readonly catchUpCommands: number;
  /** New commands queued, since start — not counting redundant repeats. */
  readonly commandsAccepted: number;
  /**
   * Times a player's hold ran out and the room began simulating them idle,
   * since start. With {@link queueOverflows} and {@link inputGaps}, every time
   * the room departed from a client's commands — the only times that client's
   * prediction can be wrong.
   */
  readonly idleRuns: number;
  /** Times a player's queue overflowed and its oldest commands were dropped, since start. */
  readonly queueOverflows: number;
  /** Times a player's commands resumed past a gap — commands lost beyond the redundancy — since start. */
  readonly inputGaps: number;
}

/** The running counts behind {@link RoomDiagnostics}. The room increments them directly. */
export class RoomStats {
  lastTickMs = 0;
  worstTickMs = 0;
  snapshotsSent = 0;
  fullSnapshotsSent = 0;
  lastSnapshotBytes = 0;
  totalSnapshotBytes = 0;
  fullSnapshotBytes = 0;
  heldTicks = 0;
  catchUpCommands = 0;
  commandsAccepted = 0;
  idleRuns = 0;
  queueOverflows = 0;
  inputGaps = 0;

  tickTook(ms: number): void {
    this.lastTickMs = ms;
    if (ms > this.worstTickMs) this.worstTickMs = ms;
  }

  snapshotSent(bytes: number, full: boolean): void {
    this.snapshotsSent += 1;
    if (full) {
      this.fullSnapshotsSent += 1;
      this.fullSnapshotBytes += bytes;
    }
    this.lastSnapshotBytes = bytes;
    this.totalSnapshotBytes += bytes;
  }

  report(tick: number, players: number): RoomDiagnostics {
    return {
      tick,
      players,
      lastTickMs: this.lastTickMs,
      worstTickMs: this.worstTickMs,
      snapshotsSent: this.snapshotsSent,
      fullSnapshotsSent: this.fullSnapshotsSent,
      lastSnapshotBytes: this.lastSnapshotBytes,
      averageSnapshotBytes: this.snapshotsSent === 0 ? 0 : this.totalSnapshotBytes / this.snapshotsSent,
      totalSnapshotBytes: this.totalSnapshotBytes,
      fullSnapshotBytes: this.fullSnapshotBytes,
      heldTicks: this.heldTicks,
      catchUpCommands: this.catchUpCommands,
      commandsAccepted: this.commandsAccepted,
      idleRuns: this.idleRuns,
      queueOverflows: this.queueOverflows,
      inputGaps: this.inputGaps,
    };
  }
}
