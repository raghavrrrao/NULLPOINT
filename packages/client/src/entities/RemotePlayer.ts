import {
  MovementState,
  PLAYER_CONFIG,
  StateFlag,
  damp,
  resolveMovementState,
  vec3,
  type Vec3,
} from "@nullpoint/shared";
import * as THREE from "three";

import { AnimationController } from "../character/AnimationController.ts";
import type { CharacterAsset } from "../character/CharacterAsset.ts";
import { BoneName } from "../character/rig.ts";
import { createRemotePose, type EntityInterpolator, type PlaybackMode } from "../net/Interpolator.ts";
import { NameTag } from "../ui/NameTag.ts";

/** How quickly the measured speed that drives animation follows the motion. */
const SPEED_SMOOTHING = 12;
/** Height of the name tag above the feet, metres. */
const TAG_HEIGHT = PLAYER_CONFIG.standHeight + 0.35;

const DOWN = new THREE.Vector3(0, -1, 0);
const scratchShoulder = new THREE.Vector3();
const scratchElbow = new THREE.Vector3();
const scratchRoot = new THREE.Quaternion();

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

  constructor(playerId: number, displayName: string) {
    this.playerId = playerId;
    this.object.name = `remote-player-${playerId}`;
    this.object.visible = false;

    this.tag = new NameTag(displayName);
    this.tag.sprite.position.y = TAG_HEIGHT;
    this.object.add(this.tag.sprite);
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

  /**
   * Each upper arm's angle from straight down, in the character's own frame,
   * degrees: about 90 in a T-pose, near 0 hanging. Development hook.
   */
  armAnglesFromDown(): { left: number; right: number } | null {
    const rig = this.asset?.rig;
    if (rig === undefined || rig === null) return null;
    rig.root.updateWorldMatrix(true, true);
    rig.root.getWorldQuaternion(scratchRoot).invert();
    const angle = (upper: BoneName, lower: BoneName): number => {
      rig.bones[upper].getWorldPosition(scratchShoulder);
      rig.bones[lower].getWorldPosition(scratchElbow);
      const direction = scratchElbow.sub(scratchShoulder).applyQuaternion(scratchRoot).normalize();
      return THREE.MathUtils.radToDeg(direction.angleTo(DOWN));
    };
    return { left: angle(BoneName.ArmL, BoneName.ForearmL), right: angle(BoneName.ArmR, BoneName.ForearmR) };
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

    this.object.position.set(pose.position.x, pose.position.y, pose.position.z);
    this.object.rotation.y = pose.yaw;
    this.object.visible = true;

    this.state = resolveMovementState(this.speed, pose.velocity.y, grounded, crouched, PLAYER_CONFIG);
    this.animation?.update(this.state, this.speed, dt);
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.object.removeFromParent();
    this.animation?.dispose();
    this.asset?.dispose();
    this.tag.dispose();
  }
}
