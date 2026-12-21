import type * as RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";

import {
  CORRECTION_SMOOTHING_RATE,
  CORRECTION_SNAP_DISTANCE,
  MovementState,
  PLAYER_CONFIG,
  StateFlag,
  angleDelta,
  damp,
  hitboxGait,
  type HitboxPose,
  vec3,
  wrapAngle,
  type CharacterSimState,
  type MoveIntent,
  type Vec3,
} from "@nullpoint/shared";

import { AnimationController } from "../character/AnimationController.ts";
import type { CharacterAsset } from "../character/CharacterAsset.ts";
import { FootGrounding } from "../character/footGrounding.ts";
import { armAnglesFromDown, measureBodyLandmarks, type BodyLandmarks } from "../character/bodyLandmarks.ts";
import { nextFall, toppleAngle } from "../character/deathPose.ts";
import { WeaponPose, type PoseInput, type WeaponGrips } from "../character/weaponPose.ts";
import { CharacterMotor } from "../physics/CharacterMotor.ts";
import type { PhysicsWorld } from "../physics/PhysicsWorld.ts";

const config = PLAYER_CONFIG;

/**
 * The local player: its simulation (a {@link CharacterMotor}) and its visual rig.
 *
 * The movement maths and the order of a tick live in `@nullpoint/shared`; the
 * server runs the same `advanceCharacter` against its own Rapier world, which is
 * what makes prediction possible (`ARCHITECTURE.md` §3.1, §4.4).
 */
export class Player {
  readonly state: CharacterSimState;
  readonly object: THREE.Object3D;
  /** The simulation half. Prediction rewinds and replays it directly. */
  readonly motor: CharacterMotor;

  private readonly animation: AnimationController;
  private readonly asset: CharacterAsset;
  private readonly pose: WeaponPose | null;
  private readonly grounding: FootGrounding | null;
  private readonly weaponJoint: THREE.Object3D;

  /** Render interpolation: the previous and current fixed-tick poses. */
  private previousPosition: Vec3 = vec3();
  private previousYaw = 0;
  private renderYaw = 0;
  /**
   * What is drawn minus what is simulated, after a reconciliation correction.
   * Decays to zero, so a corrected character glides to where the server says
   * it is instead of popping there.
   */
  private readonly correctionOffset: Vec3 = vec3();

  /** Smoothed capsule height, used only to drive the camera pivot. */
  private visualCrouchBlend = 0;
  /** The death topple, 0 standing to 1 on its back (`deathPose.ts`). */
  private fall = 0;

  constructor(physics: PhysicsWorld, asset: CharacterAsset, spawn: Vec3) {
    this.asset = asset;

    this.motor = new CharacterMotor(physics, spawn);
    this.state = this.motor.state;
    this.previousPosition = { ...spawn };

    this.object = new THREE.Object3D();
    this.object.name = "player";
    this.object.add(asset.root);
    this.object.position.set(spawn.x, spawn.y, spawn.z);
    // Facing first, then a death topple about the character's own right axis.
    this.object.rotation.order = "YXZ";

    this.animation = new AnimationController(asset);

    // The weapon mounts on the semantic weapon socket the rig provides. A GLB
    // without one falls back to the character root, so the weapon is still
    // visible and still follows the character.
    this.weaponJoint = asset.rig?.weaponSocket ?? asset.root;
    this.pose = asset.rig !== null ? new WeaponPose(asset.rig) : null;
    this.grounding = asset.rig !== null ? new FootGrounding(asset.rig) : null;
  }

  /** Joint a weapon should be parented to. */
  get weaponAttachment(): THREE.Object3D {
    return this.weaponJoint;
  }

  /** 0 = carrying, 1 = fully aimed. */
  get aimBlend(): number {
    return this.pose?.aimBlend ?? 0;
  }

  /**
   * Distance from each hand to its grip on the weapon, metres.
   *
   * The objective measure of "the rifle is actually held": if the IK is solving,
   * both are essentially zero. Development hook.
   */
  handGripError(): { right: number; left: number } {
    return this.pose?.gripError() ?? { right: -1, left: -1 };
  }

  /** Rendered character height, metres. */
  get characterHeight(): number {
    return this.asset.height;
  }

  /** Height of each foot above the character's ground plane, metres. */
  footHeight(): { right: number; left: number } {
    return this.pose?.footHeight() ?? { right: 0, left: 0 };
  }

  /** Both feet in character space, metres. Development hook. */
  footPositions(): { right: [number, number, number]; left: [number, number, number] } {
    return this.pose?.footPositions() ?? { right: [0, 0, 0], left: [0, 0, 0] };
  }

  /**
   * The drawn body relative to the feet and facing: what the hit volumes are
   * measured against (A-16). `null` without a rig or a skinned head.
   * Development hook.
   */
  bodyLandmarks(): BodyLandmarks | null {
    return this.asset.rig === null ? null : measureBodyLandmarks(this.object, this.asset.rig);
  }

  /**
   * The hit volumes' pose: where the character is drawn and which way it
   * faces, in the gait its animation is chosen by: the speed actually achieved.
   */
  hitboxPose(): HitboxPose {
    const flags = (this.grounded ? StateFlag.Grounded : 0) | (this.isCrouching ? StateFlag.Crouched : 0);
    return {
      feet: this.object.position,
      crouched: this.isCrouching,
      yaw: this.object.rotation.y,
      gait: hitboxGait(this.state.measuredSpeed, flags),
    };
  }

  /** Each upper arm's angle from straight down, degrees (`armAnglesFromDown`). Development hook. */
  armAngles(): { left: number; right: number } | null {
    return this.asset.rig === null ? null : armAnglesFromDown(this.asset.rig);
  }

  /** The locomotion clip currently playing. Development hook. */
  get animationClip(): string {
    return this.animation.currentClip ?? "NONE";
  }

  /** Current foot-grounding correction, metres. Development hook. */
  get groundingOffset(): number {
    return this.grounding?.offset ?? 0;
  }

  /** Torso, head and spine X rotations, radians. Development hook. */
  poseAngles(): { torso: number; head: number; spine: number } {
    return {
      torso: this.pose?.torsoPitch ?? 0,
      head: this.pose?.headPitch ?? 0,
      spine: this.pose?.spinePitch ?? 0,
    };
  }

  /** Tells the pose where the weapon's hand grips are. */
  setWeaponGrips(grips: WeaponGrips | null): void {
    this.pose?.setGrips(grips);
  }

  /** 0 = standing, 1 = fully crouched. Drives the weapon's crouch offset. */
  get crouchBlend(): number {
    return this.visualCrouchBlend;
  }

  /**
   * Applies the upper-body weapon pose.
   *
   * Called after {@link render} so it overrides the bones the animation mixer
   * has just written, leaving the legs to the locomotion clips.
   */
  applyWeaponPose(input: PoseInput, dt: number): void {
    this.pose?.apply(input, dt);
  }

  /**
   * The player's own capsule.
   *
   * Exposed so the camera can exclude it from its collision sweep — the sweep
   * starts inside the character, so without this it collides with the player.
   */
  get characterCollider(): RAPIER.Collider {
    return this.motor.collider;
  }

  get position(): Readonly<Vec3> {
    return this.state.position;
  }

  get velocity(): Readonly<Vec3> {
    return this.state.velocity;
  }

  get movementState(): MovementState {
    return this.state.movementState;
  }

  get grounded(): boolean {
    return this.state.grounded;
  }

  get isCrouching(): boolean {
    return this.state.crouching;
  }

  /** Speed actually achieved last tick — drives animation, not commanded speed. */
  get horizontalSpeed(): number {
    return this.state.measuredSpeed;
  }

  /** Camera pivot height, following the crouch blend rather than snapping. */
  pivotHeight(standing: number, crouched: number): number {
    return standing + (crouched - standing) * this.visualCrouchBlend;
  }

  /**
   * Advances one fixed simulation tick through the shared character tick.
   * Crouch, integration, collision and placement happen there, in that order.
   */
  fixedUpdate(intent: MoveIntent, dt: number): void {
    this.previousPosition.x = this.state.position.x;
    this.previousPosition.y = this.state.position.y;
    this.previousPosition.z = this.state.position.z;
    this.previousYaw = this.state.yaw;
    this.motor.advance(intent, dt);
  }

  /**
   * Called after reconciliation has rewound and replayed the simulation, with
   * where the character was simulated before. The drawn character is carried
   * across the jump and then eased onto the new path; a jump too large to
   * glide across is drawn as one.
   */
  smoothCorrection(before: Readonly<Vec3>, beforeYaw: number): void {
    const dx = this.state.position.x - before.x;
    const dy = this.state.position.y - before.y;
    const dz = this.state.position.z - before.z;
    this.previousYaw = wrapAngle(this.previousYaw + angleDelta(beforeYaw, this.state.yaw));
    if (Math.hypot(dx, dy, dz) > CORRECTION_SNAP_DISTANCE) {
      this.previousPosition.x = this.state.position.x;
      this.previousPosition.y = this.state.position.y;
      this.previousPosition.z = this.state.position.z;
      this.correctionOffset.x = 0;
      this.correctionOffset.y = 0;
      this.correctionOffset.z = 0;
      return;
    }
    this.previousPosition.x += dx;
    this.previousPosition.y += dy;
    this.previousPosition.z += dz;
    this.correctionOffset.x -= dx;
    this.correctionOffset.y -= dy;
    this.correctionOffset.z -= dz;
  }

  /** Places the character with no history: spawn, or a reset by the server. */
  snapTo(): void {
    this.previousPosition.x = this.state.position.x;
    this.previousPosition.y = this.state.position.y;
    this.previousPosition.z = this.state.position.z;
    this.previousYaw = this.state.yaw;
    this.correctionOffset.x = 0;
    this.correctionOffset.y = 0;
    this.correctionOffset.z = 0;
  }

  /** Distance between the drawn and simulated character, metres. Development hook. */
  get correctionOffsetLength(): number {
    return Math.hypot(this.correctionOffset.x, this.correctionOffset.y, this.correctionOffset.z);
  }

  /** The death topple drawn, 0 standing to 1 on its back. Development hook. */
  get deathFall(): number {
    return this.fall;
  }

  /**
   * Updates the visual transform between fixed ticks.
   *
   * @param alpha Fraction through the current tick, 0..1.
   * @param dt    Real frame delta, seconds.
   * @param dead  Drawn toppled, as every other client draws this player.
   */
  render(alpha: number, dt: number, dead = false): void {
    const decay = Math.exp(-CORRECTION_SMOOTHING_RATE * dt);
    this.correctionOffset.x *= decay;
    this.correctionOffset.y *= decay;
    this.correctionOffset.z *= decay;
    this.object.position.set(
      this.previousPosition.x + (this.state.position.x - this.previousPosition.x) * alpha + this.correctionOffset.x,
      this.previousPosition.y + (this.state.position.y - this.previousPosition.y) * alpha + this.correctionOffset.y,
      this.previousPosition.z + (this.state.position.z - this.previousPosition.z) * alpha + this.correctionOffset.z,
    );

    // Interpolating yaw needs the short-way-around form, or the character
    // spins the wrong way through the ±π seam.
    const delta = wrapAngle(this.state.yaw - this.previousYaw);
    this.renderYaw = wrapAngle(this.previousYaw + delta * alpha);
    this.object.rotation.y = this.renderYaw;
    this.fall = nextFall(this.fall, dead, dt);
    this.object.rotation.x = toppleAngle(this.fall);

    this.visualCrouchBlend = damp(this.visualCrouchBlend, this.state.crouching ? 1 : 0, config.crouchDamp, dt);

    this.animation.update(this.state.movementState, this.horizontalSpeed, dt);
    // After the mixer, before the weapon pose: the arms are then solved against
    // the body height the character actually ends up at. A toppling body has
    // no feet on the floor to plant.
    this.grounding?.update(this.state.grounded && this.fall === 0, dt);
  }

  dispose(): void {
    this.animation.dispose();
    this.asset.dispose();
    this.motor.dispose();
  }
}
