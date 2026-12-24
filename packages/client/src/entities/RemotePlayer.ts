import {
  ASSAULT_RIFLE,
  MovementState,
  PLAYER_CONFIG,
  StateFlag,
  damp,
  resolveMovementState,
  strideGait,
  type HitboxGait,
  vec3,
  type Vec3,
} from "@nullpoint/shared";
import * as THREE from "three";

import { AnimationController } from "../character/AnimationController.ts";
import type { CharacterAsset } from "../character/CharacterAsset.ts";
import { armAnglesFromDown } from "../character/bodyLandmarks.ts";
import { DeathPose, fallAfter, type FreeWay } from "../character/deathPose.ts";
import { FootGrounding } from "../character/footGrounding.ts";
import { FIRING_READY_SECONDS, WeaponPose } from "../character/weaponPose.ts";
import type { ImpactEffects } from "../combat/ImpactEffects.ts";
import type { MuzzleFlash, MuzzleFlashes } from "../combat/MuzzleFlash.ts";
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
  /** The model within {@link object}: what a death throws down. */
  private readonly body = new THREE.Object3D();
  private readonly freeWay: FreeWay;
  private readonly tag: NameTag;

  private asset: CharacterAsset | null = null;
  private animation: AnimationController | null = null;
  private grounding: FootGrounding | null = null;
  private readonly pose = createRemotePose();
  private readonly lastPosition: Vec3 = vec3();
  private hasPose = false;
  private speed = 0;
  private state: MovementState = MovementState.Idle;
  private disposed = false;

  private rifle: RifleModel | null = null;
  private weaponPose: WeaponPose | null = null;
  private readonly flashes: MuzzleFlashes;
  private flash: MuzzleFlash | null = null;
  private readonly muzzleWorld = new THREE.Vector3();
  private crouchBlend = 0;
  private death: DeathPose | null = null;
  /** Since the death being drawn, s; `null` alive. */
  private deadFor: number | null = null;
  /** Drawn alive, model and all: without that there is no pose to fall from. */
  private stood = false;
  private kick = 0;
  private sinceShot = Number.POSITIVE_INFINITY;
  private shots = 0;
  private deathYaw: number | null = null;

  /**
   * @param flashes What draws everyone's muzzle flashes.
   * @param freeWay How far the map lets a body fall. Open ground without it.
   */
  constructor(playerId: number, displayName: string, flashes: MuzzleFlashes, freeWay: FreeWay = (_from, _direction, distance) => distance) {
    this.playerId = playerId;
    this.flashes = flashes;
    this.freeWay = freeWay;
    this.object.name = `remote-player-${playerId}`;
    this.object.visible = false;

    this.tag = new NameTag(displayName);
    this.tag.sprite.position.y = TAG_HEIGHT;
    this.object.add(this.tag.sprite, this.body);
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

  /** How far the drawn character has fallen dead, 0 standing to 1 lying. Development hook. */
  get deathFall(): number {
    return this.deadFor === null ? 0 : fallAfter(this.deadFor);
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
    return strideGait(this.pose.strideSpeed, this.pose.stateFlags);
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
    this.body.add(asset.root);
    this.animation = new AnimationController(asset);

    // The same rifle, socket and arm solve as the local player's.
    const rifle = createRifleModel();
    (asset.rig?.weaponSocket ?? asset.root).add(rifle.root);
    this.flash = this.flashes.add(rifle.muzzle);
    this.rifle = rifle;
    if (asset.rig !== null) {
      this.grounding = new FootGrounding(asset.rig);
      this.weaponPose = new WeaponPose(asset.rig);
      this.weaponPose.setGrips({ right: rifle.gripRight, left: rifle.gripLeft });
      this.death = new DeathPose(this.body, asset.rig, this.weaponPose, this.freeWay);
    }
  }

  /**
   * Draws a shot this player fired (`S_COMBAT` SHOT): flash, kick and a tracer
   * from their rifle to where the server says it stopped, and what it did there
   * if that is the map.
   */
  showShot(end: Readonly<Vec3>, effects: ImpactEffects, struckMap: boolean): void {
    this.shots += 1;
    this.flash?.trigger(ASSAULT_RIFLE.muzzleFlashSeconds);
    this.kick = 1;
    this.sinceShot = 0;
    if (this.rifle !== null) {
      // Brings what it hangs from up to date with it, and none of the rest of the body.
      this.rifle.muzzle.getWorldPosition(this.muzzleWorld);
    } else {
      this.muzzleWorld.set(this.pose.position.x, this.pose.position.y + PLAYER_CONFIG.standHeight * 0.8, this.pose.position.z);
    }
    effects.spawnTracer(this.muzzleWorld, end);
    if (struckMap) effects.strikeMap(end, this.muzzleWorld);
  }

  /**
   * Tells the player which way the round that killed them was going (`S_COMBAT`
   * DEATH), for when their death is drawn: the playback time has yet to reach it.
   */
  showDeath(shotYaw: number): void {
    this.deathYaw = shotYaw;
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

    this.crouchBlend = damp(this.crouchBlend, crouched ? 1 : 0, CROUCH_RATE, dt);
    this.kick = Math.max(0, this.kick - dt * 6);
    this.sinceShot += dt;

    this.object.position.set(pose.position.x, pose.position.y, pose.position.z);
    this.object.rotation.y = pose.yaw;
    this.object.visible = true;
    this.flash?.update(dt);
    // Dead: thrown down where they stood, no name over them (`deathPose.ts`, as
    // the local player is drawn).
    const dead = pose.health <= 0;
    this.tag.sprite.visible = !dead;
    if (dead) {
      // Dead when first seen: whoever saw it happen sees them lying there.
      this.deadFor = !this.stood ? Number.POSITIVE_INFINITY : this.deadFor === null ? 0 : this.deadFor + dt;
      this.death?.update(this.deadFor, this.deathYaw);
      return true;
    }
    if (this.deadFor !== null) {
      this.deadFor = null;
      this.death?.end();
      this.deathYaw = null;
      this.speed = 0;
      this.crouchBlend = 0;
      this.kick = 0;
      this.animation?.reset();
      this.grounding?.reset();
      this.weaponPose?.reset();
    }
    this.stood = this.asset !== null;

    this.state = resolveMovementState(this.speed, pose.velocity.y, grounded, crouched, PLAYER_CONFIG);
    this.animation?.update(this.state, crouched, this.speed, dt);
    // As the local player's, after the clip and before the arms. The hit
    // volumes fit a character standing on its feet: left to the clips alone, a
    // crouch sinks through the floor and a sprint floats above it, and the head
    // on the shooter's screen is not where the server looks for it (A-16).
    this.grounding?.update(grounded || crouched, dt);
    const aiming = (pose.stateFlags & StateFlag.Aiming) !== 0;
    // A reload lowers the rifle as a sprint does: the interim
    // reload pose, until there are clips for it.
    const lowered = (pose.stateFlags & StateFlag.Reloading) !== 0;
    const firing = this.sinceShot < FIRING_READY_SECONDS;
    this.weaponPose?.apply(
      {
        aiming: aiming && !lowered,
        sprinting: lowered || (this.state === MovementState.Sprint && !aiming && !firing),
        aimYaw: pose.yaw,
        aimPitch: pose.pitch,
        bodyYaw: pose.yaw,
        recoilPitch: this.kick * SHOT_KICK,
        crouchBlend: this.crouchBlend,
      },
      dt,
    );
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.object.removeFromParent();
    this.animation?.dispose();
    this.rifle?.dispose();
    if (this.flash !== null) this.flashes.remove(this.flash);
    this.asset?.dispose();
    this.tag.dispose();
  }
}
