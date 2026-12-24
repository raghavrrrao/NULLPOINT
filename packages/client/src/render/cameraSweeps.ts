import type * as RAPIER from "@dimforge/rapier3d-compat";

import { CAMERA_CONFIG, clamp, type Vec3 } from "@nullpoint/shared";

import type { CastHit, PhysicsWorld } from "../physics/PhysicsWorld.ts";

const config = CAMERA_CONFIG;

export const UP: Readonly<Vec3> = { x: 0, y: 1, z: 0 };
export const DOWN: Readonly<Vec3> = { x: 0, y: -1, z: 0 };

/**
 * How far the walls let the camera go along each leg of its path from the look
 * pivot: up, then right to the shoulder, then back along the boom.
 *
 * Every leg is a sphere swept through the physics world. A sphere rather than a
 * ray, because a ray squeezes through the gap between two colliders and lets the
 * near plane clip into geometry.
 *
 * A `margin` fattens the sphere without moving where a wall stops it, so that
 * whatever passes that close counts as in the way.
 */
export class CameraSweeps {
  private readonly physics: PhysicsWorld;
  private ignored: RAPIER.Collider | undefined;

  /** To the right of the view given to {@link aim}, and back from it toward the camera. Unit length. */
  readonly right: Vec3 = { x: 1, y: 0, z: 0 };
  readonly back: Vec3 = { x: 0, y: 0, z: 1 };

  // Scratch: these run dozens of times a frame and must not allocate.
  private readonly anchor: Vec3 = { x: 0, y: 0, z: 0 };

  constructor(physics: PhysicsWorld) {
    this.physics = physics;
  }

  /** Excludes a collider from every sweep: the followed character's, inside which they start. */
  ignore(collider: RAPIER.Collider): void {
    this.ignored = collider;
  }

  /** Points `right` and `back` for a view along `yaw` and `pitch`. */
  aim(yaw: number, pitch: number): void {
    const cosPitch = Math.cos(pitch);
    this.right.x = Math.cos(yaw);
    this.right.z = -Math.sin(yaw);
    this.back.x = Math.sin(yaw) * cosPitch;
    this.back.y = Math.sin(pitch);
    this.back.z = Math.cos(yaw) * cosPitch;
  }

  /** The first surface in the way of a sphere, or `null` within `distance`. */
  sweep(from: Readonly<Vec3>, direction: Readonly<Vec3>, distance: number, margin = 0): CastHit | null {
    return this.physics.sweepSphere(from, direction, config.collisionRadius + margin, distance, this.ignored);
  }

  /** How far the camera gets along `direction`, up to `wanted`, stopping short of a surface. */
  clear(from: Readonly<Vec3>, direction: Readonly<Vec3>, wanted: number, margin = 0): number {
    if (wanted <= 0) return 0;
    const contact = this.contact(from, direction, wanted, margin);
    return contact === null ? wanted : clamp(contact - config.collisionPadding, 0, wanted);
  }

  /** The offset to the right it gets from `rise` above `pivot`, up to `wanted`. */
  shoulder(pivot: Readonly<Vec3>, rise: number, wanted: number, margin = 0): number {
    this.lift(pivot, rise, 0);
    return this.clear(this.anchor, this.right, wanted, margin);
  }

  /**
   * The boom's length from a raised, offset pivot: up to the full
   * `CAMERA_CONFIG.distance`, whatever the current framing wants of it.
   *
   * Never lengthened toward a preferred distance: `minDistance` only spends the
   * padding when room is very short, and is itself capped by the contact, so the
   * camera is never beyond what the sweep found.
   */
  boom(pivot: Readonly<Vec3>, rise: number, shoulder: number, margin = 0): number {
    this.lift(pivot, rise, shoulder);
    const contact = this.contact(this.anchor, this.back, config.distance, margin);
    if (contact === null) return config.distance;
    return clamp(contact - config.collisionPadding, Math.min(config.minDistance, contact), config.distance);
  }

  /** Puts `anchor` above and to the right of `pivot`. */
  private lift(pivot: Readonly<Vec3>, rise: number, shoulder: number): void {
    this.anchor.x = pivot.x + this.right.x * shoulder;
    this.anchor.y = pivot.y + rise;
    this.anchor.z = pivot.z + this.right.z * shoulder;
  }

  /**
   * How far the sphere gets before it touches something, if that is within the
   * padding of `wanted`. The padding is part of the sweep: without it, a surface
   * just past the end would go unseen until it was touched, and then take the
   * whole padding back at once.
   */
  private contact(
    from: Readonly<Vec3>,
    direction: Readonly<Vec3>,
    wanted: number,
    margin: number,
  ): number | null {
    const hit = this.sweep(from, direction, wanted + config.collisionPadding, margin);
    return hit === null ? null : hit.distance + margin;
  }
}
