import type * as RAPIER from "@dimforge/rapier3d-compat";

import {
  PLAYER_CONFIG,
  advanceCharacter,
  characterHalfHeight,
  createCharacterSimState,
  createCharacterTickScratch,
  placeCharacter,
  type CharacterPhysics,
  type CharacterSimState,
  type MoveIntent,
  type Vec3,
} from "@nullpoint/shared";

import type { PhysicsWorld } from "./PhysicsWorld.ts";

const UP = { x: 0, y: 1, z: 0 };
const DOWN = { x: 0, y: -1, z: 0 };

/**
 * The local character's simulation: its state, its Rapier capsule and the
 * shared tick that moves one with the other.
 *
 * The client's half of the shared `CharacterPhysics` contract. Each method is
 * one Rapier call, mirroring the server's `ServerCharacterPhysics`; every rule
 * and number comes from `advanceCharacter` in `@nullpoint/shared`. Free of
 * Three.js on purpose, so prediction and replay can be tested in Node against
 * the server's own world.
 */
export class CharacterMotor implements CharacterPhysics {
  readonly state: CharacterSimState;
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;

  private readonly physics: PhysicsWorld;
  private readonly controller: RAPIER.KinematicCharacterController;
  private readonly scratch = createCharacterTickScratch();

  constructor(physics: PhysicsWorld, spawn: Readonly<Vec3>) {
    this.physics = physics;
    this.state = createCharacterSimState(spawn);
    const created = physics.createCharacterBody(spawn, characterHalfHeight(false), PLAYER_CONFIG.radius);
    this.body = created.body;
    this.collider = created.collider;
    this.controller = physics.createCharacterController();
  }

  /** Advances one fixed tick through the shared character tick. */
  advance(intent: Readonly<MoveIntent>, dt: number): void {
    advanceCharacter(this.state, intent, dt, this, this.scratch);
  }

  /**
   * Makes the capsule match `state` and brings the collider up to date at once,
   * so the next solve — typically the first of a replay — starts from it.
   */
  placeAtState(): void {
    placeCharacter(this.state, this, this.scratch);
    this.physics.syncColliders();
  }

  setCapsuleHalfHeight(halfHeight: number): void {
    this.collider.setHalfHeight(halfHeight);
  }

  placeCapsule(centre: Readonly<Vec3>): void {
    this.body.setTranslation(centre, true);
    this.physics.syncColliders();
  }

  sweepUpBlocked(origin: Readonly<Vec3>, radius: number, distance: number): boolean {
    return this.physics.sweepSphere(origin, UP, radius, distance, this.collider) !== null;
  }

  sweepDown(origin: Readonly<Vec3>, radius: number, distance: number): number | null {
    return this.physics.sweepSphere(origin, DOWN, radius, distance, this.collider)?.distance ?? null;
  }

  moveCapsule(requested: Readonly<Vec3>, applied: Vec3): boolean {
    this.controller.computeColliderMovement(this.collider, requested);
    const movement = this.controller.computedMovement();
    applied.x = movement.x;
    applied.y = movement.y;
    applied.z = movement.z;
    return this.controller.computedGrounded();
  }

  dispose(): void {
    this.physics.world.removeCharacterController(this.controller);
    this.physics.world.removeCollider(this.collider, false);
    this.physics.world.removeRigidBody(this.body);
  }
}
