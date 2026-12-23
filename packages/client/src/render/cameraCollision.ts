import type * as RAPIER from "@dimforge/rapier3d-compat";

import { CAMERA_CONFIG, PLAYER_CONFIG, type Vec3 } from "@nullpoint/shared";

import type { PhysicsWorld } from "../physics/PhysicsWorld.ts";
import { Give } from "./cameraGive.ts";
import { CameraLookAhead, type Framing, type Room, type ViewMotion } from "./cameraLookAhead.ts";
import { CameraSweeps, DOWN, UP } from "./cameraSweeps.ts";

const config = CAMERA_CONFIG;

/** Height above the feet that is inside the character's capsule standing or crouched, m. */
const BODY_HEIGHT = PLAYER_CONFIG.crouchHeight - PLAYER_CONFIG.radius;

/**
 * Where the walls let the third-person camera go.
 *
 * The view direction is the player's aim and is never touched here: whatever
 * the walls do, the camera only moves. From the pivot it goes up, right, then
 * back along the boom, each leg swept from where the last one ended
 * ({@link CameraSweeps}), so it can never be on the far side of anything.
 *
 * Three things keep that from being a series of cuts:
 *
 * - **It sees walls coming**, and spends the time before one arrives closing in
 *   ({@link CameraLookAhead}).
 * - **It rises instead of colliding, when that helps.** Over low cover the boom
 *   keeps its length; beside a wall that takes the shoulder offset, the player
 *   looks over the character's head instead of at the back of it.
 * - **It lets go gently** ({@link Give}).
 *
 * What the walls allow this very frame always wins, so an obstruction nobody
 * could see coming — a flick of the mouse into a pillar — still cuts.
 */
export class CameraCollision {
  private readonly sweeps: CameraSweeps;
  private readonly shoulder = new Give(config.aimShoulderOffset);
  private readonly boom = new Give(config.distance);
  private readonly ahead: CameraLookAhead;

  private rise = 0;
  private riseSpeed = 0;
  /** Where the player stood and looked when an edge last cleared. */
  private readonly edge = { x: 0, z: 0, yaw: 0, pitch: 0 };

  private readonly result: Room = { rise: 0, shoulder: 0, distance: 0 };
  private readonly at: Vec3 = { x: 0, y: 0, z: 0 };

  // Scratch: this runs every frame and must not allocate.
  /** A point the character's capsule keeps clear of walls, standing or crouched. */
  private readonly body: Vec3 = { x: 0, y: 0, z: 0 };
  /** The pivot, or as near to it as the walls let it be this frame. */
  private readonly pivot: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly trail: Vec3 = { x: 0, y: 0, z: 0 };

  constructor(physics: PhysicsWorld) {
    this.sweeps = new CameraSweeps(physics);
    this.ahead = new CameraLookAhead(this.sweeps, this.boom, this.shoulder);
  }

  /** Excludes the followed character's collider: every sweep starts inside it. */
  ignore(collider: RAPIER.Collider): void {
    this.sweeps.ignore(collider);
  }

  /** Forgets the past: the next {@link place} settles at once, as on spawn. */
  reset(): void {
    this.rise = 0;
    this.riseSpeed = 0;
    this.shoulder.reset(config.aimShoulderOffset);
    this.boom.reset(config.distance);
  }

  /** The camera relative to the pivot: up, right, and back along the boom. */
  get placed(): Readonly<Room> {
    return this.result;
  }

  /** Where the camera goes, in the world. */
  get position(): Readonly<Vec3> {
    return this.at;
  }

  /** Moves the camera for this frame. The result is {@link position}. */
  place(framing: Framing, motion: ViewMotion, dt: number): void {
    const { ahead } = this;
    this.settlePivot(framing);
    ahead.look(framing, motion, this.pivot, this.body);
    this.riseToward(ahead.wanted.rise, dt);
    this.shoulder.toward(ahead.wanted.shoulder, config.shoulderSpeed, dt);
    this.boom.toward(ahead.wanted.distance, ahead.closingSpeed, dt);
    this.moveOn(framing);
    this.fit(framing);
  }

  /** Lets go of a held camera once the player has left the edge behind, rather than swaying past it. */
  private moveOn({ feet, yaw, pitch }: Framing): void {
    const { boom, shoulder, edge } = this;
    if (boom.justCleared || shoulder.justCleared) {
      edge.x = feet.x;
      edge.z = feet.z;
      edge.yaw = yaw;
      edge.pitch = pitch;
      return;
    }
    const moved = Math.hypot(feet.x - edge.x, feet.z - edge.z) / config.holdDistance;
    const turned = Math.hypot(yaw - edge.yaw, pitch - edge.pitch) / config.holdAngle;
    if (moved + turned < 1) return;
    boom.letGo();
    shoulder.letGo();
  }

  /**
   * Up from inside the character to the pivot's height, then across to where it
   * trails. Everything else is swept from here, so here must be clear: a sweep
   * that starts in a wall finds no room in any direction.
   */
  private settlePivot({ feet, pivot }: Framing): void {
    const { sweeps, trail, body } = this;
    body.x = feet.x;
    body.y = feet.y + BODY_HEIGHT;
    body.z = feet.z;
    const up = pivot.y - body.y;
    this.pivot.x = body.x;
    this.pivot.y = body.y + (up >= 0 ? sweeps.clear(body, UP, up) : -sweeps.clear(body, DOWN, -up));
    this.pivot.z = body.z;
    const length = Math.hypot(pivot.x - body.x, pivot.z - body.z);
    if (length < 1e-4) return;
    trail.x = (pivot.x - body.x) / length;
    trail.z = (pivot.z - body.z) / length;
    const reached = sweeps.clear(this.pivot, trail, length);
    this.pivot.x += trail.x * reached;
    this.pivot.z += trail.z * reached;
  }

  /** Critically damped both ways: the camera leaves and arrives gently. */
  private riseToward(target: number, dt: number): void {
    const gap = this.rise - target;
    const drift = this.riseSpeed + config.riseRate * gap;
    const decay = Math.exp(-config.riseRate * dt);
    this.rise = Math.max(0, target + (gap + drift * dt) * decay);
    this.riseSpeed = (this.riseSpeed - config.riseRate * drift * dt) * decay;
  }

  /** Puts the camera where it is easing to, as far as the walls allow this very frame. */
  private fit(framing: Framing): void {
    const { pivot, sweeps } = this;
    const { right, back } = sweeps;
    sweeps.aim(framing.yaw, framing.pitch);
    const wantedShoulder = Math.min(this.shoulder.value, framing.shoulder);
    const wantedBoom = Math.min(this.boom.value, framing.distance);

    const rise = sweeps.clear(pivot, UP, this.rise);
    const shoulder = sweeps.shoulder(pivot, rise, wantedShoulder);
    const distance = Math.min(sweeps.boom(pivot, rise, shoulder), wantedBoom);

    if (rise < this.rise) {
      this.rise = rise;
      this.riseSpeed = 0;
    }
    if (shoulder < wantedShoulder) this.shoulder.cut(shoulder);
    if (distance < wantedBoom) this.boom.cut(distance);
    this.result.rise = rise;
    this.result.shoulder = shoulder;
    this.result.distance = distance;
    this.at.x = pivot.x + right.x * shoulder + back.x * distance;
    this.at.y = pivot.y + rise + back.y * distance;
    this.at.z = pivot.z + right.z * shoulder + back.z * distance;
  }
}
