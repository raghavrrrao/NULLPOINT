import type * as RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";

import { CAMERA_CONFIG, clamp, damp, wrapAngle } from "@nullpoint/shared";

import type { PhysicsWorld } from "../physics/PhysicsWorld.ts";
import { CameraCollision } from "./cameraCollision.ts";

const config = CAMERA_CONFIG;

/** Rate at which the measured motion of the character is smoothed, per second. */
const MOTION_SMOOTHING = 30;
/** Rate at which a turn of the view is taken to have died down, per second. It is seen to begin at once. */
const TURN_SETTLING = 12;
/** Fastest the character is taken to move, m/s: above a sprint, below a correction snapping them. */
const MOTION_LIMIT = 10;
/** Radius of the character's trunk, m, for how close the camera is to it. */
const TRUNK_RADIUS = 0.25;

/**
 * How fast the view is turning, from this frame's `measured` rate. Up at once,
 * because a wall may be a tenth of a second away; down gradually, because a
 * mouse reports unevenly and one quiet frame is not a stop.
 */
function turnRate(rate: number, measured: number, dt: number): number {
  return Math.abs(measured) > Math.abs(rate) ? measured : damp(rate, measured, TURN_SETTLING, dt);
}

/**
 * Over-the-shoulder third-person camera.
 *
 * Owns the yaw and pitch that the character's movement is resolved against, so
 * this is the authority on "where is forward" (`ARCHITECTURE.md` §4.2). The
 * character never drives the camera; the camera never drives the character's
 * position.
 *
 * The view always points exactly where the player aims. Walls only ever move
 * the camera (`cameraCollision.ts`), and it reports when it has come so close
 * to the character that they should be drawn faded ({@link characterOpacity}).
 */
export class ThirdPersonCamera {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly collision: CameraCollision;

  private yawAngle = 0;
  private pitchAngle = -0.12;

  /** Smoothed pivot, so the camera trails the character instead of snapping. */
  private readonly pivot = new THREE.Vector3();
  private pivotInitialised = false;

  /** How the character and the view are moving, smoothed, for the collision to look ahead with. */
  private readonly motion = { x: 0, y: 0, z: 0, yawRate: 0, pitchRate: 0 };
  private readonly last = { x: 0, z: 0, yaw: 0, pitch: 0, pivotHeight: 0 };

  /** What the collision is asked for each frame, reused. */
  private readonly framing = {
    feet: { x: 0, y: 0, z: 0 },
    pivot: this.pivot,
    pivotHeight: 0,
    yaw: 0,
    pitch: 0,
    shoulder: 0,
    distance: 0,
    maxRise: 0,
  };
  private opacity = 1;

  constructor(camera: THREE.PerspectiveCamera, physics: PhysicsWorld) {
    this.camera = camera;
    this.collision = new CameraCollision(physics);
    // Yaw, then pitch, as the look input is: never a roll.
    camera.rotation.order = "YXZ";
  }

  /**
   * Aim blend, 0 = hip, 1 = fully aimed. Drives boom length, shoulder offset,
   * pivot height and field of view together so the transition reads as one move.
   */
  private aimBlend = 0;
  private aimHeld = false;

  /**
   * Recoil applied to the *view* only, radians.
   *
   * Added on top of the player's own pitch and yaw rather than written into
   * them, so the view climbs while firing and returns by itself. Writing it into
   * `pitchAngle` would make every burst permanently re-aim the player.
   */
  private recoilPitch = 0;
  private recoilYaw = 0;

  /** Radians of look per pixel of mouse movement, per axis. */
  private horizontalSensitivity = config.sensitivity;
  private verticalSensitivity = config.sensitivity;

  /**
   * Excludes a collider — the followed character — from camera collision. The
   * sweeps start at the pivot, which is *inside* the character, so without this
   * the camera collides with the player it is following.
   */
  ignoreCollider(collider: RAPIER.Collider): void {
    this.collision.ignore(collider);
  }

  /** Requests the aim framing. Blended over several frames, never snapped. */
  setAiming(aiming: boolean): void {
    this.aimHeld = aiming;
  }

  /** Sets the current view recoil offset, radians. */
  setRecoil(pitch: number, yaw: number): void {
    this.recoilPitch = pitch;
    this.recoilYaw = yaw;
  }

  /** 0 = hip, 1 = fully aimed. */
  get aimAmount(): number {
    return this.aimBlend;
  }

  /**
   * Yaw actually used for the view this frame, including recoil.
   *
   * Movement is resolved against this rather than the raw stored yaw so that
   * the character continues to move where the player is looking while the
   * weapon is climbing.
   */
  get viewYaw(): number {
    return wrapAngle(this.viewYawUnbounded);
  }

  /**
   * The same view yaw, **not** normalised.
   *
   * Rendering uses this and gameplay uses the wrapped {@link viewYaw}. An Euler
   * angle of 7π and one of π describe the same orientation, so normalising is
   * invisible in a still frame — but it puts a ±2π step in the *value*, and any
   * consumer that ever interpolates or damps that value would sweep the long way
   * round and produce exactly the snap this camera must never have. Keeping the
   * rendered angle unbounded means no such seam can be introduced by accident.
   */
  private get viewYawUnbounded(): number {
    return this.yawAngle + this.recoilYaw;
  }

  /** Pitch actually used for the view this frame, including recoil. */
  get viewPitch(): number {
    return clamp(this.pitchAngle - this.recoilPitch, config.minPitch, config.maxPitch);
  }

  /**
   * Accumulated horizontal look, radians. **Unbounded and never reset.**
   *
   * Turning right past a full circle continues to 2π, 4π and beyond rather than
   * wrapping to −π, so the value is monotonic while the player keeps turning the
   * same way. That is what makes "rotate 1080° and check nothing snapped" a
   * question this code can answer.
   */
  get yaw(): number {
    return this.yawAngle;
  }

  get pitch(): number {
    return this.pitchAngle;
  }

  /** Sets the look sensitivity, radians per pixel, horizontal and vertical. */
  setLookSensitivity(horizontal: number, vertical: number): void {
    this.horizontalSensitivity = horizontal;
    this.verticalSensitivity = vertical;
  }

  /** Radians per pixel, per axis. Development hook. */
  get lookSensitivity(): { horizontal: number; vertical: number } {
    return { horizontal: this.horizontalSensitivity, vertical: this.verticalSensitivity };
  }

  /**
   * Turns the view by an angle, radians — for the game placing the view, as on
   * spawn. Positive turns left, matching yaw. Not scaled by sensitivity.
   */
  turnBy(radians: number): void {
    this.yawAngle += radians;
  }

  /**
   * Applies raw pointer-lock mouse movement, in pixels.
   *
   * Signs are not symmetric, and both are deliberate. Moving the mouse right
   * must turn the view right: forward is `(−sin yaw, −cos yaw)`, so turning
   * from north toward east requires yaw to *decrease*. Pushing the mouse away
   * must look up: the boom sits above the pivot at positive pitch, so looking up
   * means pitch *decreases* with a negative `deltaY`.
   */
  applyMouseDelta(deltaX: number, deltaY: number): void {
    // Deliberately not wrapped. Horizontal look is unlimited: it accumulates for
    // as long as the player keeps moving the mouse, in either direction.
    this.yawAngle -= deltaX * this.horizontalSensitivity;
    this.pitchAngle = clamp(
      this.pitchAngle + deltaY * this.verticalSensitivity,
      config.minPitch,
      config.maxPitch,
    );
  }

  /**
   * Positions the camera for this frame.
   *
   * @param targetX/Y/Z Character feet position.
   * @param pivotHeight Height of the look pivot above the feet.
   * @param dt          Real frame delta, seconds.
   */
  update(targetX: number, targetY: number, targetZ: number, pivotHeight: number, dt: number): void {
    this.aimBlend = damp(this.aimBlend, this.aimHeld ? 1 : 0, config.aimTransitionRate, dt);
    const t = this.aimBlend;

    // Boom, shoulder, pivot height and field of view all move together, so the
    // aim transition reads as one motion rather than four independent ones.
    const baseDistance = config.distance + (config.aimDistance - config.distance) * t;
    const shoulderOffset =
      config.shoulderOffset + (config.aimShoulderOffset - config.shoulderOffset) * t;
    const fov = config.fov + (config.aimFov - config.fov) * t;
    if (Math.abs(this.camera.fov - fov) > 1e-3) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }

    const goalY = targetY + pivotHeight + config.aimPivotLift * t;
    this.measureMotion(targetX, targetZ, dt);

    if (!this.pivotInitialised) {
      this.pivot.set(targetX, goalY, targetZ);
      this.pivotInitialised = true;
    } else {
      // Vertically the pivot follows more loosely than across the ground, so the
      // view climbs stairs instead of jumping with each step; the cap keeps a
      // fall or a jump from leaving the character out of frame.
      const before = this.pivot.y;
      const pivotY = damp(before, goalY, config.verticalFollowDamp, dt);
      this.pivot.set(
        damp(this.pivot.x, targetX, config.followDamp, dt),
        clamp(pivotY, goalY - config.maxVerticalLag, goalY + config.maxVerticalLag),
        damp(this.pivot.z, targetZ, config.followDamp, dt),
      );
      this.motion.y = dt > 0 ? (this.pivot.y - before) / dt : 0;
    }

    // How far into a crouch the character is, from the height the pivot was given.
    const crouch = clamp(
      (config.pivotHeight - pivotHeight) / (config.pivotHeight - config.crouchPivotHeight),
      0,
      1,
    );
    const { framing } = this;
    framing.feet.x = targetX;
    framing.feet.y = targetY;
    framing.feet.z = targetZ;
    // On the way into a crouch, where it ends rather than how far it has got.
    const sinking = pivotHeight < this.last.pivotHeight - 1e-4;
    framing.pivotHeight = (sinking ? config.crouchPivotHeight : pivotHeight) + config.aimPivotLift * t;
    this.last.pivotHeight = pivotHeight;
    framing.yaw = this.viewYawUnbounded;
    framing.pitch = this.viewPitch;
    framing.shoulder = shoulderOffset;
    framing.distance = baseDistance;
    framing.maxRise = config.maxRise + (config.crouchMaxRise - config.maxRise) * crouch;
    this.collision.place(framing, this.motion, dt);
    const { x, y, z } = this.collision.position;
    this.camera.position.set(x, y, z);

    // Orientation is the player's yaw and pitch and nothing else: not "look at
    // the pivot", which with a shoulder offset depends on the boom length, and
    // not tilted to keep the character in frame, which turned the view up to
    // 69° off the aim beside a wall. Screen centre must mean the aim direction,
    // because that is what every shot is traced along — by the server, too,
    // which knows only the player's aim.
    this.camera.rotation.set(-framing.pitch, framing.yaw, 0);

    this.opacity = this.opacityNear(targetX, targetY, targetZ, pivotHeight);
  }

  /** Tracks how the character and the view are moving, from where they were last frame. */
  private measureMotion(targetX: number, targetZ: number, dt: number): void {
    const { motion, last } = this;
    if (!this.pivotInitialised || dt <= 0) {
      motion.x = 0;
      motion.y = 0;
      motion.z = 0;
      motion.yawRate = 0;
      motion.pitchRate = 0;
    } else {
      let x = (targetX - last.x) / dt;
      let z = (targetZ - last.z) / dt;
      const speed = Math.hypot(x, z);
      if (speed > MOTION_LIMIT) {
        x *= MOTION_LIMIT / speed;
        z *= MOTION_LIMIT / speed;
      }
      motion.x = damp(motion.x, x, MOTION_SMOOTHING, dt);
      motion.z = damp(motion.z, z, MOTION_SMOOTHING, dt);
      // The player's own look, without recoil: a kick is over before it matters.
      motion.yawRate = turnRate(motion.yawRate, (this.yawAngle - last.yaw) / dt, dt);
      motion.pitchRate = turnRate(motion.pitchRate, (this.pitchAngle - last.pitch) / dt, dt);
    }
    last.x = targetX;
    last.z = targetZ;
    last.yaw = this.yawAngle;
    last.pitch = this.pitchAngle;
  }

  /** How solid to draw the character, from how near the camera is to their trunk. */
  private opacityNear(feetX: number, feetY: number, feetZ: number, pivotHeight: number): number {
    const at = this.camera.position;
    const height = clamp(at.y, feetY, feetY + pivotHeight);
    const gap = Math.hypot(at.x - feetX, at.y - height, at.z - feetZ) - TRUNK_RADIUS;
    const solid = clamp((gap - config.fadeEnd) / (config.fadeStart - config.fadeEnd), 0, 1);
    return solid * solid * (3 - 2 * solid);
  }

  /** Places the camera without smoothing. Used on spawn so frame one is correct. */
  snapTo(targetX: number, targetY: number, targetZ: number, pivotHeight: number): void {
    this.pivotInitialised = false;
    this.collision.reset();
    this.aimBlend = this.aimHeld ? 1 : 0;
    this.update(targetX, targetY, targetZ, pivotHeight, 1);
  }

  /** Current boom length in metres, after collision. Development hook. */
  get boomDistance(): number {
    return this.collision.placed.distance;
  }

  /** How far a wall has raised the camera above its pivot, metres. Development hook. */
  get rise(): number {
    return this.collision.placed.rise;
  }

  /**
   * How solid the followed character should be drawn on this player's own
   * screen: 1 normally, falling to 0 as a wall pushes the camera up against
   * them, so that they never fill the view.
   */
  get characterOpacity(): number {
    return this.opacity;
  }
}
