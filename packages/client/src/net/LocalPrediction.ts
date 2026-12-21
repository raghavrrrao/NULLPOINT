import {
  SIM_DT,
  StateFlag,
  createMoveIntent,
  intentFromCommand,
  releasedCommand,
  type InputCommand,
  type MoveIntent,
  type PlayerSnapshotState,
  type Vec3,
} from "@nullpoint/shared";

import type { CharacterMotor } from "../physics/CharacterMotor.ts";
import type { PhysicsWorld } from "../physics/PhysicsWorld.ts";
import {
  Predictor,
  ReconcileOutcome,
  type AuthoritativeState,
  type PredictedSimulation,
  type PredictionStats,
} from "./Predictor.ts";

/**
 * The local character as prediction sees it: the shared tick on the client's
 * Rapier world. Replayed ticks are separated by a collider sync rather than a
 * full world step — `tests/integration/simParity.test.ts` proves the two give
 * identical results.
 */
export class MotorSimulation implements PredictedSimulation {
  private readonly motor: CharacterMotor;
  private readonly physics: PhysicsWorld;
  private readonly aimSpeedMultiplier: number;
  private readonly intent: MoveIntent = createMoveIntent();
  /**
   * The server last said the player was dead: their commands run with every
   * button released, live and in replay, as the server applies them (§4.2.2).
   */
  dead = false;

  constructor(motor: CharacterMotor, physics: PhysicsWorld, aimSpeedMultiplier: number) {
    this.motor = motor;
    this.physics = physics;
    this.aimSpeedMultiplier = aimSpeedMultiplier;
  }

  get state(): CharacterMotor["state"] {
    return this.motor.state;
  }

  /** The intent a command means — the same mapping the server applies. */
  intentFor(command: InputCommand): MoveIntent {
    return intentFromCommand(this.dead ? releasedCommand(command) : command, this.aimSpeedMultiplier, this.intent);
  }

  apply(command: InputCommand): void {
    this.motor.advance(this.intentFor(command), SIM_DT);
  }

  placeAtState(): void {
    this.motor.placeAtState();
  }

  settleBetweenTicks(): void {
    this.physics.syncColliders();
  }
}

export function authoritativeFrom(state: PlayerSnapshotState): AuthoritativeState {
  return {
    position: state.position,
    velocity: state.velocity,
    yaw: state.yaw,
    grounded: (state.stateFlags & StateFlag.Grounded) !== 0,
    crouching: (state.stateFlags & StateFlag.Crouched) !== 0,
  };
}

export const LocalStateResult = {
  /** Prediction starts from this state. */
  Spawned: "spawned",
  ...ReconcileOutcome,
} as const;
export type LocalStateResult = (typeof LocalStateResult)[keyof typeof LocalStateResult];

/**
 * Prediction for the local player across a whole network session.
 *
 * Until the server has said where the player is, nothing is predicted: the
 * first snapshot of a session places the character outright, and only then do
 * commands start. The server holds a new player still until their first
 * command arrives, so that command is applied to exactly the state the client
 * started from. Each later snapshot is reconciled. A new session — the first,
 * or one after a reconnect — throws away every prediction, because the new
 * server-side player has never heard of those commands.
 */
export class LocalPrediction {
  private readonly simulation: PredictedSimulation;
  private readonly predictor = new Predictor();
  private isSpawned = false;
  private readonly before: Vec3 = { x: 0, y: 0, z: 0 };
  private beforeYaw = 0;

  constructor(simulation: PredictedSimulation) {
    this.simulation = simulation;
  }

  get spawned(): boolean {
    return this.isSpawned;
  }

  get stats(): PredictionStats {
    return this.predictor.stats;
  }

  /** Where the character was simulated before the latest correction. */
  get positionBeforeCorrection(): Readonly<Vec3> {
    return this.before;
  }

  get yawBeforeCorrection(): number {
    return this.beforeYaw;
  }

  sessionStarted(): void {
    this.predictor.reset();
    this.isSpawned = false;
  }

  sessionEnded(): void {
    this.isSpawned = false;
  }

  localState(ack: number, wire: PlayerSnapshotState): LocalStateResult {
    const state = this.simulation.state;
    this.before.x = state.position.x;
    this.before.y = state.position.y;
    this.before.z = state.position.z;
    this.beforeYaw = state.yaw;

    const server = authoritativeFrom(wire);
    if (!this.isSpawned) {
      state.position.x = server.position.x;
      state.position.y = server.position.y;
      state.position.z = server.position.z;
      state.velocity.x = server.velocity.x;
      state.velocity.y = server.velocity.y;
      state.velocity.z = server.velocity.z;
      state.yaw = server.yaw;
      state.grounded = server.grounded;
      state.crouching = server.crouching;
      // The timers are not on the wire. A grounded spawn is one that can jump
      // now, as it can on the server; anything older is irrelevant.
      state.timeSinceGrounded = server.grounded ? 0 : Number.POSITIVE_INFINITY;
      state.jumpBufferRemaining = 0;
      this.simulation.placeAtState();
      this.isSpawned = true;
      return LocalStateResult.Spawned;
    }
    return this.predictor.reconcile(ack, server, this.simulation);
  }

  /** Call after the live tick has run `command`, to remember what it predicted. */
  recorded(command: InputCommand): void {
    this.predictor.record(command, this.simulation.state);
  }
}
