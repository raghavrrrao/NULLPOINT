import * as THREE from "three";

import { clamp } from "@nullpoint/shared";

import type { Lean, TorsoRig, TurnedBone } from "./rig.ts";

/**
 * Where the upper body leans, twists and looks.
 *
 * Every angle here is about the **character's** axes and tips back when
 * positive; the rig turns it into a bone's own. Writing a bone's `rotation.x`
 * directly is what drew players who looked up with their faces to the floor:
 * the placeholder's bones face −Z and the Quaternius skeleton's face +Z, so the
 * same number leaned one back and the other forward. It also threw away the
 * rest pose of the bones it wrote, which is not zero on an authored skeleton.
 */

/** How far aim and recoil together may tip the torso, radians. */
const MAX_LEAN_BACK = (35 * Math.PI) / 180;
const MAX_LEAN_FORWARD = (45 * Math.PI) / 180;
/** Share of the recoil that throws the shoulders back. */
const RECOIL_SHARE = 0.6;
/** How far the head may turn on top of the torso, radians. */
const MAX_HEAD_TURN = 0.7;
/** How far the aim may tip the head on top of the torso, radians. */
const MAX_HEAD_TILT = 0.5;

/** Spine, neck and head run along their bones' own +Y on every skeleton here, and twist about it. */
const ALONG = new THREE.Vector3(0, 1, 0);

/** What the upper body needs to know this frame, radians. */
export interface TorsoInput {
  /** Aim pitch. Positive looks down, as everywhere outside this module. */
  readonly aimPitch: number;
  /** Twist of the chest away from the hips, and of the head on top of that. */
  readonly twist: number;
  readonly headTurn: number;
  /** How much of the aim the torso takes in this stance, 0..1. */
  readonly follow: number;
  readonly recoilPitch: number;
  /** 0 = standing, 1 = fully crouched. */
  readonly crouchBlend: number;
}

export class TorsoPose {
  private readonly torso: TorsoRig;

  /** What the chest's lean would be with the aim level, for {@link aimLean}. */
  private levelLean = 0;
  private twist = 0;

  private readonly turn = new THREE.Quaternion();
  private readonly scratch = new THREE.Quaternion();
  private readonly facing = new THREE.Vector3();

  constructor(torso: TorsoRig) {
    this.torso = torso;
  }

  apply(input: TorsoInput): void {
    const { chest, neck, head, posture } = this.torso;
    const rise = -input.aimPitch;
    const at = (lean: Lean): number => lean.level + lean.crouch * input.crouchBlend;

    this.levelLean = at(posture.chest);
    this.twist = input.twist;
    const lean = clamp(
      rise * posture.chest.follow * input.follow + input.recoilPitch * RECOIL_SHARE,
      -MAX_LEAN_FORWARD,
      MAX_LEAN_BACK,
    );
    this.pose(chest.bone.quaternion, chest, this.levelLean + lean, input.twist);
    if (neck !== null) this.pose(neck.bone.quaternion, neck, at(posture.neck) + rise * posture.neck.follow, 0);
    // The head keeps looking along the aim even when the torso has run out of
    // twist, which is what sells "the character is watching that".
    this.pose(
      head.bone.quaternion,
      head,
      at(posture.head) + clamp(rise * posture.head.follow, -MAX_HEAD_TILT, MAX_HEAD_TILT),
      clamp(input.headTurn, -MAX_HEAD_TURN, MAX_HEAD_TURN),
    );
  }

  /**
   * How far the chest is drawn from where a level aim has it, radians, positive
   * leaning back. Development hook.
   *
   * Measured as the way the chest *faces*, in character space, and not read off
   * the bone: its own numbers mean opposite things on different skeletons.
   */
  aimLean(root: THREE.Object3D): number {
    const { chest } = this.torso;
    const level = this.pose(new THREE.Quaternion(), chest, this.levelLean, this.twist);
    return this.elevation(root, chest, chest.bone.quaternion) - this.elevation(root, chest, level);
  }

  /** How far above the horizon the face points, radians. Development hook. */
  gaze(root: THREE.Object3D): number {
    const { head } = this.torso;
    return this.elevation(root, head, head.bone.quaternion);
  }

  private pose(out: THREE.Quaternion, { rest, right }: TurnedBone, lean: number, twist: number): THREE.Quaternion {
    return out
      .copy(rest)
      .multiply(this.turn.setFromAxisAngle(right, lean))
      .multiply(this.turn.setFromAxisAngle(ALONG, twist));
  }

  /** How far above the horizon `turned` faces when its bone's rotation is `local`. */
  private elevation(root: THREE.Object3D, { bone, front }: TurnedBone, local: THREE.Quaternion): number {
    root.updateWorldMatrix(true, true);
    this.facing.copy(front).applyQuaternion(local);
    if (bone.parent !== null) this.facing.applyQuaternion(bone.parent.getWorldQuaternion(this.scratch));
    return Math.asin(clamp(this.facing.y, -1, 1));
  }
}
