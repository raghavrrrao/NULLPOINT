import {
  ASSAULT_RIFLE,
  MovementState,
  PLAYER_CONFIG,
  StateFlag,
  damp,
  hitboxGait,
  resolveMovementState,
  type HitboxGait,
  vec3,
  type Vec3,
} from "@nullpoint/shared";
import * as THREE from "three";

import { AnimationController } from "../character/AnimationController.ts";
import type { CharacterAsset } from "../character/CharacterAsset.ts";
import { armAnglesFromDown } from "../character/bodyLandmarks.ts";
import { nextFall, toppleAngle } from "../character/deathPose.ts";
import { WeaponPose } from "../character/weaponPose.ts";
import type { ImpactEffects } from "../combat/ImpactEffects.ts";
import { MuzzleFlash } from "../combat/MuzzleFlash.ts";
import { createRifleModel, type RifleModel } from "../combat/RifleModel.ts";
import { createRemotePose, type EntityInterpolator, type PlaybackMode } from "../net/Interpolator.ts";
import { NameTag } from "../ui/NameTag.ts";

/** How quickly the measured speed that drives animation follows the motion. */
const SPEED_SMOOTHING = 12;
/** Height of the name tag above the feet, metres. */
const TAG_HEIGHT = PLAYER_CONFIG.standHeight + 0.35;
/** How quickly the crouch pose follows its flag. */
const CROUCH_RATE = 10;
/** A shot's visual kick, radians of weapon pitch at its peak. */
const SHOT_KICK = 0.06;

/**
 * Another player, as this client draws them.
 *
 * Pure presentation: placed each frame at the pose the interpolator gives for
 * the playback time, animated from that pose's replicated state — never
 * simulated here, and with no collider. Players do not collide with each
 * other (`PROJECT.md` §6, Assumption A-1), and a collider in the local physics
 * world would change the local player's prediction even where nobody touches
 * (`PhysicsWorld.syncColliders`).
 *
 * The character model arrives asynchronously; until it does the player is a
 * name tag.
 */
export class RemotePlayer {
  readonly playerId: number;
  readonly object = new THREE.Object3D();
  private readonly tag: NameTag;

  private asset: CharacterAsset | null = null;
  private animation: AnimationController | null = null;
  private readonly pose = createRemotePose();
  private readonly lastPosition: Vec3 = vec3();
  private hasPose = false;
  private speed = 0;
  private state: MovementState = MovementState.Idle;
  private disposed = false;

  private rifle: RifleModel | null = null;
  private weaponPose: WeaponPose | null = null;
  private readonly flash = new MuzzleFlash();
  private readonly muzzleWorld = new THREE.Vector3();
  private crouchBlend = 0;
  private fall = 0;
  private kick = 0;
  private shots = 0;

  constructor(playerId: number, displayName: string) {
    this.playerId = playerId;
    this.object.name = `remote-player-${playerId}`;
    this.object.visible = false;

    this.tag = new NameTag(displayName);
    this.tag.sprite.position.y = TAG_HEIGHT;
    this.object.add(this.tag.sprite);
    // Yaw first, then the topple about the character's own right axis.
    this.object.rotation.order = "YXZ";
  }

  get displayName(): string {
    return this.tag.text;
  }

  get position(): Readonly<Vec3> {
    return this.pose.position;
  }

  get playbackMode(): PlaybackMode {
    return this.pose.mode;
  }

  get movementState(): MovementState {
    return this.state;
  }

  get hasModel(): boolean {
    return this.asset !== null;
  }

  get animationClip(): string {
    return this.animation?.currentClip ?? "NONE";
  }

  /** Dead in the state being drawn. */
  get dead(): boolean {
    return this.pose.health <= 0;
  }

  get health(): number {
    return this.pose.health;
  }

  get crouched(): boolean {
    return (this.pose.stateFlags & StateFlag.Crouched) !== 0;
  }

  /** The body's facing as drawn, radians. */
  get yaw(): number {
    return this.pose.yaw;
  }

  /** The gait the hit volumes take, from the state drawn — as the server's rewind takes it. */
  get gait(): HitboxGait {
    return hitboxGait(this.pose.travelSpeed, this.pose.stateFlags);
  }

  get aiming(): boolean {
    return (this.pose.stateFlags & StateFlag.Aiming) !== 0;
  }

  get reloading(): boolean {
    return (this.pose.stateFlags & StateFlag.Reloading) !== 0;
  }

  /** Shots drawn for this player since they joined. Development hook. */
  get shotsShown(): number {
    return this.shots;
  }

  get hasRifle(): boolean {
    return this.rifle !== null;
  }

  /**
   * Each upper arm's angle from straight down, in the character's own frame,
   * degrees: about 90 in a T-pose, near 0 hanging. Development hook.
   */
  armAnglesFromDown(): { left: number; right: number } | null {
    const rig = this.asset?.rig;
    return rig === undefined || rig === null ? null : armAnglesFromDown(rig);
  }

  /** Gives the player their character model. Disposes it if they already left. */
  attachAsset(asset: CharacterAsset): void {
    if (this.disposed || this.asset !== null) {
      asset.dispose();
      return;
    }
    this.asset = asset;
    this.object.add(asset.root);
    this.animation = new AnimationController(asset);

    // The same rifle, socket and arm solve as the local player's.
    const rifle = createRifleModel();
    (asset.rig?.weaponSocket ?? asset.root).add(rifle.root);
    rifle.muzzle.add(this.flash.object);
    this.rifle = rifle;
    if (asset.rig !== null) {
      this.weaponPose = new WeaponPose(asset.rig);
      this.weaponPose.setGrips({ right: rifle.gripRight, left: rifle.gripLeft });
    }
  }

  /**
   * Draws a shot this player fired (`S_COMBAT` SHOT): flash, kick and a tracer
   * from their rifle to where the server says it stopped.
   */
  showShot(end: Readonly<Vec3>, effects: ImpactEffects, impactNormal: Readonly<Vec3> | null): void {
    this.shots += 1;
    this.flash.trigger(ASSAULT_RIFLE.muzzleFlashSeconds);
    this.kick = 1;
    if (this.rifle !== null) {
      this.object.updateWorldMatrix(true, true);
      this.rifle.muzzle.getWorldPosition(this.muzzleWorld);
    } else {
      this.muzzleWorld.set(this.pose.position.x, this.pose.position.y + PLAYER_CONFIG.standHeight * 0.8, this.pose.position.z);
    }
    effects.spawnTracer(this.muzzleWorld, end);
    if (impactNormal !== null) effects.spawnImpact(end, impactNormal, false);
  }

  /**
   * Places the player at the playback time. Returns false while no state has
   * arrived, and the player stays hidden.
   */
  update(interpolator: EntityInterpolator, playbackTimeMs: number, dt: number): boolean {
    if (!interpolator.sample(playbackTimeMs, this.pose)) return false;
    const pose = this.pose;
    const grounded = (pose.stateFlags & StateFlag.Grounded) !== 0;
    const crouched = (pose.stateFlags & StateFlag.Crouched) !== 0;

    // Speed from what is drawn, not from the replicated velocity: a player
    // pressed against a wall has a full velocity and no motion, and animating
    // the velocity would run them on the spot.
    if (this.hasPose && dt > 0) {
      const moved = Math.hypot(pose.position.x - this.lastPosition.x, pose.position.z - this.lastPosition.z);
      this.speed = damp(this.speed, moved / dt, SPEED_SMOOTHING, dt);
    }
    this.lastPosition.x = pose.position.x;
    this.lastPosition.y = pose.position.y;
    this.lastPosition.z = pose.position.z;
    this.hasPose = true;

    // Dead: toppled backward where they fell, rifle down, no name over them
    // (`deathPose.ts`, as the local player is drawn).
    const dead = pose.health <= 0;
    this.fall = nextFall(this.fall, dead, dt);
    this.crouchBlend = damp(this.crouchBlend, crouched ? 1 : 0, CROUCH_RATE, dt);
    this.kick = Math.max(0, this.kick - dt * 6);

    this.object.position.set(pose.position.x, pose.position.y, pose.position.z);
    this.object.rotation.set(toppleAngle(this.fall), pose.yaw, 0);
    this.object.visible = true;
    this.tag.sprite.visible = !dead;

    this.state = resolveMovementState(this.speed, pose.velocity.y, grounded, crouched, PLAYER_CONFIG);
    this.animation?.update(this.state, this.speed, dt);
    const aiming = (pose.stateFlags & StateFlag.Aiming) !== 0;
    // A reload, or death, lowers the rifle as a sprint does: the interim
    // reload pose, until there are clips for it.
    const lowered = dead || (pose.stateFlags & StateFlag.Reloading) !== 0;
    this.weaponPose?.apply(
      {
        aiming: aiming && !lowered,
        sprinting: lowered || (this.state === MovementState.Sprint && !aiming),
        aimYaw: pose.yaw,
        aimPitch: pose.pitch,
        bodyYaw: pose.yaw,
        recoilPitch: this.kick * SHOT_KICK,
        crouchBlend: this.crouchBlend,
      },
      dt,
    );
    this.flash.update(dt);
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.object.removeFromParent();
    this.animation?.dispose();
    this.rifle?.dispose();
    this.flash.dispose();
    this.asset?.dispose();
    this.tag.dispose();
  }
}
