import RAPIER from "@dimforge/rapier3d-compat";

import {
  CHARACTER_CONTROLLER,
  PLAYER_CONFIG,
  capsuleCentre,
  characterHalfHeight,
  configureCharacterController,
  quaternionFromEulerXY,
  type CharacterPhysics,
  type GameplayMap,
  type Vec3,
} from "@nullpoint/shared";

import { mapColliders } from "./collision.ts";

/**
 * The authoritative physics world.
 *
 * Built from a `GameplayMap` in `@nullpoint/shared` — the same list the client
 * builds its meshes from, so what the server simulates and what the player sees
 * are the same geometry by construction rather than by discipline.
 *
 * Deliberately free of Three.js. The server has no renderer, and
 * `ARCHITECTURE.md` forbids it importing the client.
 */

/** Rapier ships as WASM and must be initialised once before any world is made. */
let rapierReady: Promise<void> | null = null;

export function initPhysics(): Promise<void> {
  rapierReady ??= RAPIER.init();
  return rapierReady;
}

export interface CharacterBody {
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  readonly controller: RAPIER.KinematicCharacterController;
}

const IDENTITY_ROTATION = { x: 0, y: 0, z: 0, w: 1 };
const UP = { x: 0, y: 1, z: 0 };
const DOWN = { x: 0, y: -1, z: 0 };
/** How far below a candidate spawn spot the floor may be, metres. */
const SPAWN_MAX_DROP = 2;

/**
 * The server's half of the shared `CharacterPhysics` contract: each method is
 * one Rapier call. Every number and every rule comes from `@nullpoint/shared`,
 * through `advanceCharacter`, so this cannot disagree with the client's adapter
 * about anything but which Rapier world it talks to.
 */
export class ServerCharacterPhysics implements CharacterPhysics {
  private readonly world: RAPIER.World;
  private readonly character: CharacterBody;

  constructor(world: RAPIER.World, character: CharacterBody) {
    this.world = world;
    this.character = character;
  }

  setCapsuleHalfHeight(halfHeight: number): void {
    this.character.collider.setHalfHeight(halfHeight);
  }

  placeCapsule(centre: Readonly<Vec3>): void {
    this.character.body.setTranslation(centre, true);
    this.world.propagateModifiedBodyPositionsToColliders();
  }

  sweepUpBlocked(origin: Readonly<Vec3>, radius: number, distance: number): boolean {
    return this.sweep(origin, UP, radius, distance) !== null;
  }

  sweepDown(origin: Readonly<Vec3>, radius: number, distance: number): number | null {
    return this.sweep(origin, DOWN, radius, distance);
  }

  private sweep(
    origin: Readonly<Vec3>,
    direction: Readonly<Vec3>,
    radius: number,
    distance: number,
  ): number | null {
    const hit = this.world.castShape(
      origin,
      IDENTITY_ROTATION,
      direction,
      new RAPIER.Ball(radius),
      0,
      distance,
      true,
      undefined,
      undefined,
      this.character.collider,
    );
    return hit === null ? null : hit.time_of_impact;
  }

  moveCapsule(requested: Readonly<Vec3>, applied: Vec3): boolean {
    const { controller, collider } = this.character;
    controller.computeColliderMovement(collider, requested);
    const movement = controller.computedMovement();
    applied.x = movement.x;
    applied.y = movement.y;
    applied.z = movement.z;
    return controller.computedGrounded();
  }
}

/**
 * The map's Rapier world, which every player's capsule moves through.
 *
 * **Stepped exactly once, when the map is built, and never again.** A step is
 * what puts colliders into Rapier's broad phase, and the character controller
 * resolves contacts in the order that structure yields them, so what else it
 * holds changes the result by rounding — measured: seven capsules anywhere in
 * the world, even 60 m away or disabled, or the moving capsule's own past
 * positions, move a wall slide by 1e-9 to 1e-3 m within two seconds, which the
 * controller's discrete step and seam decisions then amplify into a full
 * correction. The client can reproduce the static map exactly and nothing
 * else, so the broad phase holds the static map and nothing else, on both
 * sides. Capsules are only ever *synced* (`syncColliders`), which moves them
 * without indexing them.
 *
 * Two consequences, both deliberate:
 *
 * - **Players do not collide with each other** — each one's controller cannot
 *   see the others (`PROJECT.md` §6, Assumption A-1).
 * - **Queries against players need their own structure.** Phase 5's hit
 *   detection cannot ray-cast this world's broad phase for player capsules.
 *
 * `tests/integration/simParity.test.ts` holds both sides to this.
 */
export class ServerWorld {
  readonly world: RAPIER.World;
  readonly map: GameplayMap;

  constructor(map: GameplayMap) {
    this.map = map;
    // Gravity lives in the shared movement simulation, not in Rapier — the
    // character is kinematic and the client does exactly the same, so putting it
    // here would apply it twice.
    this.world = new RAPIER.World({ x: 0, y: 0, z: 0 });

    for (const box of mapColliders(map)) {
      // The same shared function the client's `Arena` uses, so a box rotated
      // about two axes is the same box on both sides.
      const q = quaternionFromEulerXY(box.rotation.x, box.rotation.y);
      const rotation = new RAPIER.Quaternion(q.x, q.y, q.z, q.w);

      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed()
          .setTranslation(box.translation.x, box.translation.y, box.translation.z)
          .setRotation(rotation),
      );
      this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(box.halfExtents.x, box.halfExtents.y, box.halfExtents.z),
        body,
      );
    }
    // Scene queries only see colliders a step has indexed. Without this the
    // first character tick in a new world has no floor — and the client, which
    // builds its world the same way, must agree with the server on that tick.
    // It is also the last step this world ever takes; see the class comment.
    this.world.step();
  }

  /**
   * Creates a player capsule and its character controller.
   *
   * Configured by the shared `CHARACTER_CONTROLLER` — the client's is too — so
   * the two cannot disagree about where a player can stand, which is the one
   * thing authority is supposed to settle.
   */
  createCharacterBody(feetPosition: Vec3, halfHeight: number, radius: number): CharacterBody {
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
        feetPosition.x,
        feetPosition.y + halfHeight + radius,
        feetPosition.z,
      ),
    );
    const collider = this.world.createCollider(RAPIER.ColliderDesc.capsule(halfHeight, radius), body);

    const controller = this.world.createCharacterController(CHARACTER_CONTROLLER.offset);
    configureCharacterController(controller);

    return { body, collider, controller };
  }

  /**
   * Brings colliders up to date with the bodies moved since the last sync. Run
   * after every character tick — between the two of an input catch-up too, so
   * the second solve starts where the first left the capsule, exactly as the
   * client's replay does. It is the only per-tick physics call: this world is
   * never stepped (see the class comment).
   */
  syncColliders(): void {
    this.world.propagateModifiedBodyPositionsToColliders();
  }

  /**
   * Whether the map leaves room for a standing character with its feet here:
   * nothing overlaps the capsule and there is floor not far below. Given
   * `from`, the capsule must also be able to slide here from there unobstructed,
   * so a spot is never on the far side of a wall.
   *
   * The map only. Players are never in the broad phase (see the class comment),
   * so whether another player stands here is the caller's to check.
   */
  canStandAt(feet: Readonly<Vec3>, from?: Readonly<Vec3>): boolean {
    // Lifted by the controller's own skin, so resting on the floor is not overlap.
    const lift = CHARACTER_CONTROLLER.offset;
    const shape = new RAPIER.Capsule(characterHalfHeight(false), PLAYER_CONFIG.radius);
    const centre = capsuleCentre({ x: feet.x, y: feet.y + lift, z: feet.z }, false, { x: 0, y: 0, z: 0 });
    if (this.world.intersectionWithShape(centre, IDENTITY_ROTATION, shape) !== null) return false;

    const floor = this.world.castRay(
      new RAPIER.Ray({ x: feet.x, y: feet.y + lift, z: feet.z }, { x: 0, y: -1, z: 0 }),
      SPAWN_MAX_DROP,
      true,
    );
    if (floor === null) return false;

    if (from !== undefined) {
      const dx = feet.x - from.x;
      const dz = feet.z - from.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 0) {
        const start = capsuleCentre({ x: from.x, y: from.y + lift, z: from.z }, false, { x: 0, y: 0, z: 0 });
        const hit = this.world.castShape(
          start,
          IDENTITY_ROTATION,
          { x: dx / distance, y: 0, z: dz / distance },
          shape,
          0,
          distance,
          true,
        );
        if (hit !== null) return false;
      }
    }
    return true;
  }

  /**
   * Distance along a ray to the first map surface within `maxDistance`, or
   * `null`: the map's half of a shot (`StaticRaycast`). `direction` is a unit
   * vector, so the time of impact is a distance.
   *
   * The map only, twice over: player capsules are never in the broad phase
   * (see the class comment), and the query refuses kinematic bodies anyway. A
   * player is hit through their analytic hitbox, never their movement capsule.
   * A query reads the world and changes nothing, so it cannot touch movement.
   */
  castStaticRay(origin: Readonly<Vec3>, direction: Readonly<Vec3>, maxDistance: number): number | null {
    if (!(maxDistance > 0)) return null;
    const hit = this.world.castRay(
      new RAPIER.Ray(origin, direction),
      maxDistance,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_KINEMATIC,
    );
    return hit === null ? null : hit.timeOfImpact;
  }

  removeCharacter(character: CharacterBody): void {
    this.world.removeCharacterController(character.controller);
    this.world.removeCollider(character.collider, false);
    this.world.removeRigidBody(character.body);
  }

  dispose(): void {
    this.world.free();
  }
}
