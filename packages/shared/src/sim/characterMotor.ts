/**
 * The character's physics contract — the one definition of how a player capsule
 * is configured and the one order in which a tick runs.
 *
 * Prediction only works if the client and the server agree about what an input
 * does, and that depends on more than `stepCharacterMovement`: the controller's
 * step height, slope limits and snap distance, the crouch headroom rule, and the
 * order of crouch → integrate → collide → commit → place. Each side used to
 * write those out itself, identically by discipline. They are now written once,
 * here, and each side supplies only a thin adapter that turns these calls into
 * Rapier calls.
 *
 * `shared` cannot import Rapier (`ARCHITECTURE.md` §3.2), so the controller is
 * described by the subset of `KinematicCharacterController` it needs; Rapier's
 * own class satisfies that shape structurally.
 */

import { PLAYER_CONFIG, capsuleHalfHeight, type PlayerConfig } from "../constants/player.ts";
import { vec3, type Vec3 } from "../math/index.ts";
import type { CharacterSimState, MoveIntent } from "../types/index.ts";
import { commitMovementResult, stepCharacterMovement } from "./movement.ts";

/** Every setting a player's kinematic character controller is created with. */
export interface CharacterControllerSettings {
  /** Collide-and-slide skin width, m. */
  readonly offset: number;
  readonly up: Readonly<Vec3>;
  readonly autostep: {
    readonly maxHeight: number;
    readonly minWidth: number;
    readonly includeDynamicBodies: boolean;
  };
  readonly snapToGroundDistance: number;
  readonly maxSlopeClimbAngle: number;
  readonly minSlopeSlideAngle: number;
  readonly applyImpulsesToDynamicBodies: boolean;
}

/**
 * How far above its resting height the capsule is carried through a tick of
 * walking, m. See {@link moveOverGround}.
 */
const GROUND_CLEARANCE = 0.02;
/** How far that tick presses back down, m: half the clearance, so it ends clear of the skin. */
const GROUND_PRESS = 0.01;
/** How far above the feet's own sphere the floor probe starts, so a capsule already in the floor still finds it, m. */
const FLOOR_PROBE_RAISE = 0.3;
/** How far below the feet the floor probe looks, m. Further down there is no floor to be clear of. */
const FLOOR_PROBE_REACH = 0.2;

/** Derived from `PLAYER_CONFIG`, so a tuning change reaches both sides at once. */
export const CHARACTER_CONTROLLER: CharacterControllerSettings = {
  offset: PLAYER_CONFIG.colliderOffset,
  up: { x: 0, y: 1, z: 0 },
  autostep: {
    // Rapier measures a step from the capsule, which walks this much higher.
    maxHeight: PLAYER_CONFIG.stepHeight - GROUND_CLEARANCE,
    minWidth: PLAYER_CONFIG.stepMinWidth,
    includeDynamicBodies: true,
  },
  snapToGroundDistance: PLAYER_CONFIG.snapToGroundDistance,
  maxSlopeClimbAngle: PLAYER_CONFIG.maxSlopeClimbAngle,
  minSlopeSlideAngle: PLAYER_CONFIG.minSlopeSlideAngle,
  // Nothing in the game is a dynamic body; pushing one would only cost time.
  applyImpulsesToDynamicBodies: false,
};

/** The part of Rapier's `KinematicCharacterController` that configuration touches. */
export interface CharacterControllerSetup {
  setUp(vector: { x: number; y: number; z: number }): void;
  enableAutostep(maxHeight: number, minWidth: number, includeDynamicBodies: boolean): void;
  enableSnapToGround(distance: number): void;
  setMaxSlopeClimbAngle(angle: number): void;
  setMinSlopeSlideAngle(angle: number): void;
  setApplyImpulsesToDynamicBodies(enabled: boolean): void;
}

/**
 * Applies {@link CHARACTER_CONTROLLER} to a freshly created controller. The
 * offset is not here because Rapier takes it at creation:
 * `world.createCharacterController(CHARACTER_CONTROLLER.offset)`.
 */
export function configureCharacterController(
  controller: CharacterControllerSetup,
  settings: CharacterControllerSettings = CHARACTER_CONTROLLER,
): void {
  controller.setUp(settings.up);
  controller.enableAutostep(
    settings.autostep.maxHeight,
    settings.autostep.minWidth,
    settings.autostep.includeDynamicBodies,
  );
  controller.enableSnapToGround(settings.snapToGroundDistance);
  controller.setMaxSlopeClimbAngle(settings.maxSlopeClimbAngle);
  controller.setMinSlopeSlideAngle(settings.minSlopeSlideAngle);
  controller.setApplyImpulsesToDynamicBodies(settings.applyImpulsesToDynamicBodies);
}

/** Half-height of the capsule's cylinder standing or crouched, m. */
export function characterHalfHeight(crouching: boolean, config: PlayerConfig = PLAYER_CONFIG): number {
  return capsuleHalfHeight(crouching ? config.crouchHeight : config.standHeight, config.radius);
}

/**
 * Where the capsule's centre goes for a character whose feet are at `feet`.
 * Rapier capsules are centred on their body; the simulation tracks feet.
 */
export function capsuleCentre(
  feet: Readonly<Vec3>,
  crouching: boolean,
  out: Vec3,
  config: PlayerConfig = PLAYER_CONFIG,
): Vec3 {
  out.x = feet.x;
  out.y = feet.y + characterHalfHeight(crouching, config) + config.radius;
  out.z = feet.z;
  return out;
}

/**
 * The physics operations a character tick needs, and nothing else.
 *
 * Each side implements this over its own Rapier world in a few lines. None of
 * the methods makes a decision — every number and every rule is supplied by the
 * caller, from this module.
 */
export interface CharacterPhysics {
  /** Resizes the capsule's cylinder to `halfHeight`. The radius never changes. */
  setCapsuleHalfHeight(halfHeight: number): void;
  /**
   * Teleports the capsule so its centre is at `centre`, the collider included.
   * A crouch resizes and places it in the middle of a tick, and the solve that
   * follows starts from the collider: one left behind hangs the crouched
   * capsule above the floor, and the tick's downward push sinks it in.
   */
  placeCapsule(centre: Readonly<Vec3>): void;
  /** Sweeps a sphere straight up. True if it hits anything other than this character. */
  sweepUpBlocked(origin: Readonly<Vec3>, radius: number, distance: number): boolean;
  /**
   * Sweeps a sphere straight down. Returns how far it travels before touching
   * anything other than this character, or null if nothing is within `distance`.
   */
  sweepDown(origin: Readonly<Vec3>, radius: number, distance: number): number | null;
  /**
   * Collide-and-slide `requested` from the capsule's current position. Writes the
   * displacement actually achieved into `applied` and returns whether the
   * character ended grounded.
   */
  moveCapsule(requested: Readonly<Vec3>, applied: Vec3): boolean;
}

/**
 * Radius of the headroom and floor probes as a fraction of the capsule's.
 * Slightly smaller so a character standing against a wall does not graze it.
 */
const PROBE_SCALE = 0.92;

/** Rise that a tick of walking may end in the air with, m: rounding, not a hop. */
const WALK_RISE_TOLERANCE = 0.001;

/** Scratch space for one character tick. One per character; never shared. */
export interface CharacterTickScratch {
  readonly requested: Vec3;
  /** What walking asks of the physics in place of `requested`. */
  readonly press: Vec3;
  readonly applied: Vec3;
  readonly centre: Vec3;
  readonly probe: Vec3;
}

export function createCharacterTickScratch(): CharacterTickScratch {
  return { requested: vec3(), press: vec3(), applied: vec3(), centre: vec3(), probe: vec3() };
}

/**
 * True when a standing capsule fits at `feet`.
 *
 * A sphere sweep rather than a ray: the capsule has width, and a ray up the
 * centre line happily stands the player into a beam their shoulders would hit.
 * The sweep starts at the crouched capsule's top sphere and travels the height
 * difference.
 */
export function hasHeadroomToStand(
  feet: Readonly<Vec3>,
  physics: CharacterPhysics,
  probe: Vec3,
  config: PlayerConfig = PLAYER_CONFIG,
): boolean {
  const gap = config.standHeight - config.crouchHeight;
  if (gap <= 0) return true;
  probe.x = feet.x;
  probe.y = feet.y + config.crouchHeight - config.radius;
  probe.z = feet.z;
  return !physics.sweepUpBlocked(probe, config.radius * PROBE_SCALE, gap);
}

/**
 * Applies a crouch request, refusing to stand up when something is overhead.
 * The capsule is resized about the feet, not its centre, so the feet stay on
 * the floor.
 */
export function resolveCrouch(
  state: CharacterSimState,
  wantsCrouch: boolean,
  physics: CharacterPhysics,
  scratch: CharacterTickScratch,
  config: PlayerConfig = PLAYER_CONFIG,
): void {
  if (wantsCrouch === state.crouching) return;
  if (!wantsCrouch && !hasHeadroomToStand(state.position, physics, scratch.probe, config)) return;

  state.crouching = wantsCrouch;
  physics.setCapsuleHalfHeight(characterHalfHeight(wantsCrouch, config));
  physics.placeCapsule(capsuleCentre(state.position, wantsCrouch, scratch.centre, config));
}

/** How far the capsule must rise to be `GROUND_CLEARANCE` above where it rests on the floor, m. */
function groundLift(feet: Readonly<Vec3>, physics: CharacterPhysics, probe: Vec3, config: PlayerConfig): number {
  const radius = config.radius * PROBE_SCALE;
  probe.x = feet.x;
  probe.y = feet.y + config.radius + FLOOR_PROBE_RAISE;
  probe.z = feet.z;
  const travel = physics.sweepDown(probe, radius, FLOOR_PROBE_RAISE + FLOOR_PROBE_REACH);
  if (travel === null) return 0;
  const gap = travel - FLOOR_PROBE_RAISE - (config.radius - radius);
  return Math.max(0, config.colliderOffset + GROUND_CLEARANCE - gap);
}

/**
 * Collides one tick of walking, whose `requested` is horizontal travel plus the
 * push that holds the character to the ground.
 *
 * That push cannot simply be handed to Rapier. A capsule at rest is exactly its
 * skin width from the floor, where the contact normals the controller gets for a
 * slanted move are unreliable: it slides a few millimetres *into* the floor
 * each tick, and once in a while reads the floor as a wall too steep to climb
 * and discards the whole move. That stopped a run dead on an empty floor, for up
 * to 100 ticks at a time. So the tick is solved from slightly above the floor,
 * with only a light press, and the controller's own ground snap puts the
 * capsule back.
 *
 * The clearance is measured, not assumed: a fixed lift ratchets the character
 * up any wall it leans on, because the snap gives up when it touches the wall.
 *
 * Pure function of the state and the map, so prediction can replay it.
 */
function moveOverGround(
  state: Readonly<CharacterSimState>,
  physics: CharacterPhysics,
  scratch: CharacterTickScratch,
  config: PlayerConfig,
): boolean {
  const { requested, applied, press, centre, probe } = scratch;
  const { x, y, z } = state.position;
  press.x = requested.x;
  press.z = requested.z;

  const lift = groundLift(state.position, physics, probe, config);
  probe.x = x;
  probe.y = y + lift;
  probe.z = z;
  physics.placeCapsule(capsuleCentre(probe, state.crouching, centre, config));
  press.y = -GROUND_PRESS;
  const grounded = physics.moveCapsule(press, applied);
  applied.y += lift;
  if (grounded || applied.y <= WALK_RISE_TOLERANCE) return grounded;

  // Walking never throws a character into the air. Leaning on a wall, the
  // step-up can climb onto nothing; the move is then taken along the level.
  physics.placeCapsule(capsuleCentre(state.position, state.crouching, centre, config));
  press.y = 0;
  return physics.moveCapsule(press, applied);
}

/**
 * Rounds position and velocity to 32-bit floats — the precision `S_SNAPSHOT`
 * carries them at (§5.3).
 *
 * The simulation keeps its state *at* wire precision, on both sides, so that
 * the server's state and the state a client reads from a snapshot are the same
 * numbers, not merely close ones. They have to be: the character controller
 * makes discrete decisions — whether a seam between two floor boxes catches
 * the capsule, whether a step is climbed — and a difference of 1e-7 m can flip
 * one, which turns a rounding error into a full tick of divergence. Measured,
 * not theoretical: without this a client reconciling against MAP01 corrected
 * every few seconds by exactly one tick of sprint, 0.13 m.
 *
 * The cost is nothing anyone can see: 1 ulp of f32 at 100 m is under 10 µm.
 */
export function quantiseCharacterState(state: CharacterSimState): void {
  state.position.x = Math.fround(state.position.x);
  state.position.y = Math.fround(state.position.y);
  state.position.z = Math.fround(state.position.z);
  state.velocity.x = Math.fround(state.velocity.x);
  state.velocity.y = Math.fround(state.velocity.y);
  state.velocity.z = Math.fround(state.velocity.z);
}

/**
 * Advances one character by one fixed tick. **The** tick: the client's
 * prediction, its reconciliation replay and the server's authority all call
 * this, so the order below cannot differ between them.
 *
 * 1. crouch — first, because it changes the collider the solve runs against;
 * 2. integrate — `stepCharacterMovement` decides where the character wants to go;
 * 3. collide — the physics answers where it actually ends up, by way of
 *    {@link moveOverGround} when walking;
 * 4. commit — the result is written back to the simulation state, at wire
 *    precision ({@link quantiseCharacterState});
 * 5. place — the capsule is moved to match, ready for the next tick.
 */
export function advanceCharacter(
  state: CharacterSimState,
  intent: MoveIntent,
  dt: number,
  physics: CharacterPhysics,
  scratch: CharacterTickScratch,
  config: PlayerConfig = PLAYER_CONFIG,
): void {
  resolveCrouch(state, intent.crouch, physics, scratch, config);
  stepCharacterMovement(state, intent, dt, config, scratch.requested);
  const { requested, applied } = scratch;
  const walking = state.grounded && requested.y <= 0 && (requested.x !== 0 || requested.z !== 0);
  const grounded = walking
    ? moveOverGround(state, physics, scratch, config)
    : physics.moveCapsule(requested, applied);
  commitMovementResult(state, applied, requested, grounded, dt, config);
  quantiseCharacterState(state);
  physics.placeCapsule(capsuleCentre(state.position, state.crouching, scratch.centre, config));
}

/**
 * Makes the capsule match `state` exactly — its height for the crouch flag and
 * its position for the feet. Used on spawn and when reconciliation rewinds the
 * character to an authoritative state. The state is brought to wire precision
 * first, so a spawn point that f32 cannot represent starts both sides from the
 * same numbers.
 */
export function placeCharacter(
  state: CharacterSimState,
  physics: CharacterPhysics,
  scratch: CharacterTickScratch,
  config: PlayerConfig = PLAYER_CONFIG,
): void {
  quantiseCharacterState(state);
  physics.setCapsuleHalfHeight(characterHalfHeight(state.crouching, config));
  physics.placeCapsule(capsuleCentre(state.position, state.crouching, scratch.centre, config));
}

/** Copies every field of a character state, so a history entry is not aliased. */
export function copyCharacterState(from: Readonly<CharacterSimState>, to: CharacterSimState): CharacterSimState {
  to.position.x = from.position.x;
  to.position.y = from.position.y;
  to.position.z = from.position.z;
  to.velocity.x = from.velocity.x;
  to.velocity.y = from.velocity.y;
  to.velocity.z = from.velocity.z;
  to.yaw = from.yaw;
  to.grounded = from.grounded;
  to.crouching = from.crouching;
  to.measuredSpeed = from.measuredSpeed;
  to.timeSinceGrounded = from.timeSinceGrounded;
  to.jumpBufferRemaining = from.jumpBufferRemaining;
  to.movementState = from.movementState;
  return to;
}
