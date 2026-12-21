import {
  PREDICTION_HISTORY,
  RECONCILE_POSITION_TOLERANCE,
  RECONCILE_VELOCITY_TOLERANCE,
  copyCharacterState,
  createCharacterSimState,
  type CharacterSimState,
  type InputCommand,
  type Vec3,
} from "@nullpoint/shared";

/**
 * What prediction needs from the local character. `CharacterMotor` provides it
 * in the game; the unit tests provide a stand-in.
 */
export interface PredictedSimulation {
  readonly state: CharacterSimState;
  /** Runs one command for one fixed tick. */
  apply(command: InputCommand): void;
  /** Puts the physics body where `state` says, after `state` was overwritten. */
  placeAtState(): void;
  /**
   * Between two replayed ticks: makes the world see the body where the last
   * tick left it, without stepping anything else (`ARCHITECTURE.md` §4.4).
   */
  settleBetweenTicks(): void;
}

/** The server's authoritative word on the local player, from a snapshot. */
export interface AuthoritativeState {
  readonly position: Readonly<Vec3>;
  readonly velocity: Readonly<Vec3>;
  readonly yaw: number;
  readonly grounded: boolean;
  readonly crouching: boolean;
}

export const ReconcileOutcome = {
  /** Nothing new was acknowledged. */
  None: "none",
  /** The prediction at the acknowledged command matched the server. */
  Confirmed: "confirmed",
  /** It did not: rewound to the server's state and replayed. */
  Corrected: "corrected",
  /** No usable history: the server's state was taken outright. */
  Reset: "reset",
} as const;
export type ReconcileOutcome = (typeof ReconcileOutcome)[keyof typeof ReconcileOutcome];

export interface PredictionStats {
  readonly confirmed: number;
  readonly corrected: number;
  readonly resets: number;
  /** Commands replayed across all corrections. */
  readonly replayed: number;
  /** Position error at the acknowledged command, metres, latest and largest. */
  readonly lastError: number;
  readonly worstError: number;
  /** Commands predicted but not yet acknowledged. */
  readonly pending: number;
}

interface HistoryEntry {
  sequence: number;
  command: InputCommand;
  /** Predicted state after `command`. */
  readonly state: CharacterSimState;
}

function distance(a: Readonly<Vec3>, b: Readonly<Vec3>): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * Client-side prediction with server reconciliation (`ARCHITECTURE.md` §4.4).
 *
 * The local player is simulated immediately from each command; the command and
 * the state it produced are kept. When a snapshot acknowledges command *n*, the
 * server's state for the player is compared with what was predicted after *n*.
 * Within tolerance, prediction was right and nothing moves. Beyond it, the
 * character is put back to the server's state as of *n* and every command after
 * *n* is replayed — the same shared tick, so a correct replay lands exactly
 * where the server will.
 *
 * Only what the server sends is overwritten: position, velocity, facing and the
 * grounded and crouched flags. The jump buffer and coyote timer are not on the
 * wire, and are taken from the prediction at *n*.
 */
export class Predictor {
  private readonly history: HistoryEntry[] = [];
  private acknowledged = 0;
  private counts = { confirmed: 0, corrected: 0, resets: 0, replayed: 0 };
  private lastError = 0;
  private worstError = 0;

  get stats(): PredictionStats {
    return {
      ...this.counts,
      lastError: this.lastError,
      worstError: this.worstError,
      pending: this.history.length,
    };
  }

  /** Newest command the server has acknowledged. */
  get acknowledgedSequence(): number {
    return this.acknowledged;
  }

  /** Remembers a command and the state it was predicted to produce. */
  record(command: InputCommand, after: Readonly<CharacterSimState>): void {
    let entry: HistoryEntry | undefined;
    if (this.history.length >= PREDICTION_HISTORY) {
      // Reuse the oldest entry rather than allocating one per tick.
      entry = this.history.shift();
    }
    if (entry === undefined) {
      entry = { sequence: 0, command, state: createCharacterSimState({ x: 0, y: 0, z: 0 }) };
    }
    entry.sequence = command.sequence;
    entry.command = command;
    copyCharacterState(after, entry.state);
    this.history.push(entry);
  }

  reconcile(ack: number, server: AuthoritativeState, simulation: PredictedSimulation): ReconcileOutcome {
    if (ack <= this.acknowledged) return ReconcileOutcome.None;
    this.acknowledged = ack;

    // Everything before the acknowledged command is settled history.
    while (this.history.length > 0 && (this.history[0]?.sequence ?? 0) < ack) this.history.shift();
    const at = this.history[0];

    if (at === undefined || at.sequence !== ack) {
      // The acknowledged command is no longer (or was never) held — too far
      // behind, or the session restarted. Nothing to replay from.
      this.history.length = 0;
      this.adopt(server, simulation.state);
      simulation.placeAtState();
      this.counts.resets += 1;
      return ReconcileOutcome.Reset;
    }

    this.history.shift();
    const error = distance(at.state.position, server.position);
    this.lastError = error;
    if (error > this.worstError) this.worstError = error;

    if (
      error <= RECONCILE_POSITION_TOLERANCE &&
      distance(at.state.velocity, server.velocity) <= RECONCILE_VELOCITY_TOLERANCE &&
      at.state.grounded === server.grounded &&
      at.state.crouching === server.crouching
    ) {
      this.counts.confirmed += 1;
      return ReconcileOutcome.Confirmed;
    }

    // Rewind to the server's state as of `ack`, keeping the timers only the
    // client tracks, then replay everything since.
    copyCharacterState(at.state, simulation.state);
    this.adopt(server, simulation.state);
    simulation.placeAtState();
    for (const entry of this.history) {
      simulation.apply(entry.command);
      simulation.settleBetweenTicks();
      copyCharacterState(simulation.state, entry.state);
    }
    this.counts.corrected += 1;
    this.counts.replayed += this.history.length;
    return ReconcileOutcome.Corrected;
  }

  /** A new session: nothing predicted so far will ever be acknowledged. */
  reset(): void {
    this.history.length = 0;
    this.acknowledged = 0;
  }

  private adopt(server: AuthoritativeState, state: CharacterSimState): void {
    state.position.x = server.position.x;
    state.position.y = server.position.y;
    state.position.z = server.position.z;
    state.velocity.x = server.velocity.x;
    state.velocity.y = server.velocity.y;
    state.velocity.z = server.velocity.z;
    state.yaw = server.yaw;
    state.grounded = server.grounded;
    state.crouching = server.crouching;
  }
}
