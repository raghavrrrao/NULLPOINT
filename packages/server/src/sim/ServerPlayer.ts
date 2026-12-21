import {
  ASSAULT_RIFLE,
  MovementState,
  PLAYER_CONFIG,
  advanceCharacter,
  characterHalfHeight,
  createCharacterSimState,
  createCharacterTickScratch,
  createMoveIntent,
  idleIntent,
  intentFromCommand,
  placeCharacter,
  releasedCommand,
  type CharacterSimState,
  type InputCommand,
  type SpawnPoint,
} from "@nullpoint/shared";

import { ServerCharacterPhysics, type CharacterBody, type ServerWorld } from "./world.ts";

/**
 * A player, as the server sees one.
 *
 * The authoritative half of what the client predicts. It runs the shared
 * `advanceCharacter` — the identical tick the client's prediction and replay
 * run — on a Rapier capsule configured by the shared `CHARACTER_CONTROLLER`,
 * and turns each wire command into an intent through the shared
 * `intentFromCommand`. Nothing about movement is decided in this file.
 *
 * No rendering, animation or camera: those are presentation and stay on the
 * client.
 */

/**
 * The carried weapon's aimed movement speed. One weapon exists until the roster
 * is decided (`PROJECT.md` Q4), and the client carries the same one, so both
 * sides slow an aiming player by the same factor.
 */
const AIM_SPEED_MULTIPLIER = ASSAULT_RIFLE.aimMoveSpeedMultiplier;

export class ServerPlayer {
  readonly playerId: number;
  readonly displayName: string;
  readonly state: CharacterSimState;

  private readonly world: ServerWorld;
  private readonly character: CharacterBody;
  private readonly physics: ServerCharacterPhysics;
  private readonly scratch = createCharacterTickScratch();
  private readonly intent = createMoveIntent();

  /** Highest input sequence actually applied. Echoed back for reconciliation. */
  private lastAppliedSequence = 0;
  /** Aim pitch, radians. Carried for presentation; not used by movement. */
  private aimPitch = 0;

  constructor(playerId: number, displayName: string, world: ServerWorld, spawn: SpawnPoint) {
    this.playerId = playerId;
    this.displayName = displayName;
    this.world = world;

    this.state = createCharacterSimState(spawn.position);
    this.state.yaw = spawn.yaw;
    this.intent.cameraYaw = spawn.yaw;

    this.character = world.createCharacterBody(spawn.position, characterHalfHeight(false), PLAYER_CONFIG.radius);
    this.physics = new ServerCharacterPhysics(world.world, this.character);
    // From the first tick the state is at wire precision, as every client's is.
    placeCharacter(this.state, this.physics, this.scratch);
  }

  get acknowledgedSequence(): number {
    return this.lastAppliedSequence;
  }

  /** A resumed connection numbers its commands afresh, from 1 (§3.1). */
  restartSequence(): void {
    this.lastAppliedSequence = 0;
  }

  get pitch(): number {
    return this.aimPitch;
  }

  /**
   * Applies one input command and advances the simulation by one tick.
   *
   * The command's yaw and pitch are taken as the player's look direction — a
   * client is trusted to say where it is *looking*, because looking is not a
   * gameplay outcome. It is never trusted about where it *is*.
   *
   * A dead player's command is applied with every button released (§4.2.2):
   * it is still acknowledged, and only its look direction is taken.
   */
  applyCommand(command: InputCommand, dt: number, dead = false): void {
    intentFromCommand(dead ? releasedCommand(command) : command, AIM_SPEED_MULTIPLIER, this.intent);
    this.aimPitch = command.pitch;
    advanceCharacter(this.state, this.intent, dt, this.physics, this.scratch);
    this.lastAppliedSequence = command.sequence;
  }

  /** Advances with no new input — the player keeps falling and settling. */
  applyIdleTick(dt: number): void {
    idleIntent(this.intent, this.intent);
    advanceCharacter(this.state, this.intent, dt, this.physics, this.scratch);
  }

  /**
   * Teleports to a spawn and clears momentum. Used on join and respawn.
   *
   * The player arrives as a new one does: standing on nothing until the
   * spawner lands them, so that what the first snapshot shows is where they
   * stand. The collider is brought along at once, because the controller solves
   * from the collider, not the body — a respawn comes after the tick's sync, and
   * the next solve would otherwise start from the corpse, in the corpse's shape.
   */
  respawnAt(spawn: SpawnPoint): void {
    this.state.position.x = spawn.position.x;
    this.state.position.y = spawn.position.y;
    this.state.position.z = spawn.position.z;
    this.state.velocity.x = 0;
    this.state.velocity.y = 0;
    this.state.velocity.z = 0;
    this.state.yaw = spawn.yaw;
    this.state.grounded = false;
    this.state.crouching = false;
    this.state.movementState = MovementState.Idle;
    placeCharacter(this.state, this.physics, this.scratch);
    this.world.syncColliders();
  }

  dispose(): void {
    this.world.removeCharacter(this.character);
  }
}
