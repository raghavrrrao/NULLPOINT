import * as THREE from "three";

import { clamp, damp, wrapAngle } from "@nullpoint/shared";

import { BoneName, type HumanoidRig } from "./rig.ts";
import { TorsoPose } from "./torsoPose.ts";
import { WeaponHold, type WeaponGrips } from "./weaponHold.ts";

/**
 * Upper-body combat pose: torso aim, weapon placement, two-handed grip.
 *
 * Applied **after** the `AnimationMixer` has written the locomotion pose, so it
 * overrides only the bones it touches and leaves hips and legs entirely to the
 * locomotion clips. Lower body walks, upper body aims — without a second
 * animation system.
 *
 * The order of operations is the whole design:
 *
 * ```
 *   aim direction  →  weapon transform  →  grip points  →  arm IK  →  hands
 * ```
 *
 * The weapon is placed first, from the aim direction, and the arms are solved
 * onto grip points on it. Posing the arms first and hoping the weapon lands
 * between them is what produced a rifle lying diagonally across the chest.
 */

/** Everything the pose needs to know about the player this frame. */
export interface PoseInput {
  readonly aiming: boolean;
  /** True while sprinting without firing — the weapon drops out of the ready position. */
  readonly sprinting: boolean;
  /** World-space aim yaw, radians. */
  readonly aimYaw: number;
  /** World-space aim pitch, radians. Positive looks down. */
  readonly aimPitch: number;
  /** The character's own facing, radians. */
  readonly bodyYaw: number;
  /** Accumulated recoil pitch, radians. */
  readonly recoilPitch: number;
  /** 0 = standing, 1 = fully crouched. */
  readonly crouchBlend: number;
}

/** A weapon stance: where the weapon sits relative to the shoulder. */
interface Stance {
  /** Socket offset from the chest, metres. */
  readonly offset: readonly [number, number, number];
  /** Extra pitch on the weapon beyond the aim pitch, radians. */
  readonly pitchBias: number;
  /** Extra yaw on the weapon beyond the aim yaw, radians. */
  readonly yawBias: number;
  /** How much of the aim pitch the weapon takes, 0..1. */
  readonly pitchFollow: number;
  /** How much of the aim yaw offset the torso twists to cover, 0..1. */
  readonly torsoFollow: number;
}

/**
 * Hip fire: weapon at the ready but below the sight line, muzzle low so it never
 * covers the centre of the screen. In line with the body rather than angled
 * outboard, which the support hand cannot follow.
 */
const HIP: Stance = {
  offset: [0.12, 0.02, -0.21],
  pitchBias: 0.2,
  yawBias: 0,
  pitchFollow: 0.55,
  torsoFollow: 0.55,
};

/** Shouldered: stock in to the shoulder, barrel on the aim line. */
const AIM: Stance = {
  // Close to the centreline on purpose: held out on the right shoulder the
  // support grip drifts beyond the left arm's reach and the hand comes off it.
  offset: [0.11, 0.13, -0.24],
  pitchBias: 0,
  yawBias: 0,
  pitchFollow: 1,
  torsoFollow: 0.9,
};

/** Sprinting: weapon dropped across the body, muzzle toward the support side as a slung carry is. */
const SPRINT: Stance = {
  offset: [0.13, -0.04, -0.21],
  pitchBias: 0.4,
  yawBias: 0.6,
  pitchFollow: 0.15,
  torsoFollow: 0.25,
};

/** Widest the torso may twist away from the character's facing, radians. */
const MAX_TORSO_TWIST = (55 * Math.PI) / 180;

/**
 * How long a round keeps the rifle up at a sprint, seconds. The sprint carry
 * points it across the body, so a round fired from there would be seen leaving
 * a barrel that points somewhere else.
 */
export const FIRING_READY_SECONDS = 0.5;

const AIM_BLEND_RATE = 12;
const SPRINT_BLEND_RATE = 9;

export class WeaponPose {
  private readonly rig: HumanoidRig;
  private readonly torso: TorsoPose;
  private readonly hold: WeaponHold;

  private aimBlendValue = 0;
  private sprintBlend = 0;

  // Scratch. This runs every frame for two arm chains and must not allocate.
  private readonly offset: [number, number, number] = [0, 0, 0];
  private pitchBias = 0;
  private yawBias = 0;
  private pitchFollow = 0;
  private torsoFollow = 0;

  private readonly weaponEuler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly weaponWorldQuaternion = new THREE.Quaternion();
  private readonly parentWorldQuaternion = new THREE.Quaternion();
  private readonly scratchVector = new THREE.Vector3();

  constructor(rig: HumanoidRig) {
    this.rig = rig;
    this.torso = new TorsoPose(rig.torso);
    this.hold = new WeaponHold(rig);
  }

  /** Supplies the weapon's grip anchors. Called when a weapon is equipped. */
  setGrips(grips: WeaponGrips | null): void {
    this.hold.setGrips(grips);
  }

  /** 0 = hip, 1 = fully aimed. */
  get aimBlend(): number {
    return this.aimBlendValue;
  }

  /**
   * Height of each foot above the character's own ground plane, metres.
   *
   * The exit criterion is that feet meet the floor, so it is measured rather
   * than eyeballed. Development hook.
   */
  footHeight(): { right: number; left: number } {
    const feet = this.footPositions();
    return { right: feet.right[1], left: feet.left[1] };
  }

  /**
   * Both feet in character space, metres.
   *
   * The y components answer "are the feet on the floor"; the z components answer
   * "are the legs actually striding", which is the only objective way to tell a
   * walk cycle from a bind pose sliding along the ground. Development hook.
   */
  footPositions(): { right: [number, number, number]; left: [number, number, number] } {
    this.rig.root.updateWorldMatrix(true, true);
    this.rig.bones[BoneName.FootR].getWorldPosition(this.scratchVector);
    this.rig.root.worldToLocal(this.scratchVector);
    const right: [number, number, number] = [this.scratchVector.x, this.scratchVector.y, this.scratchVector.z];
    this.rig.bones[BoneName.FootL].getWorldPosition(this.scratchVector);
    this.rig.root.worldToLocal(this.scratchVector);
    return { right, left: [this.scratchVector.x, this.scratchVector.y, this.scratchVector.z] };
  }

  /** How far the aim tips the chest back from a level one, radians, in character space. Development hook. */
  get torsoPitch(): number {
    return this.torso.aimLean(this.rig.root);
  }

  /** How far above the horizon the face points, radians, in character space. Development hook. */
  get headPitch(): number {
    return this.torso.gaze(this.rig.root);
  }

  /**
   * Lean of the lower spine in **character space**, radians. Negative is a
   * forward fold. Development hook.
   *
   * Measured as the direction from the spine joint to the chest joint rather
   * than read off the bone's local `rotation.x`. Locomotion clips are retargeted
   * onto each skeleton's bind pose, so a bone's local rotation is its bind
   * orientation composed with the authored one and means nothing on its own —
   * on the Quaternius rig a forward fold reads as a *positive* local x. The
   * vector between two joints is the same measurement on any rig.
   */
  get spinePitch(): number {
    this.rig.root.updateWorldMatrix(true, true);
    this.rig.bones[BoneName.Spine].getWorldPosition(this.scratchVector);
    this.rig.root.worldToLocal(this.scratchVector);
    const spineY = this.scratchVector.y;
    const spineZ = this.scratchVector.z;
    this.rig.bones[BoneName.Chest].getWorldPosition(this.scratchVector);
    this.rig.root.worldToLocal(this.scratchVector);
    return Math.atan2(this.scratchVector.z - spineZ, this.scratchVector.y - spineY);
  }

  /** How far the middle of each palm is from its grip on the weapon, metres. Development hook. */
  gripError(): { right: number; left: number } {
    return this.hold.error();
  }

  /** @param dt Real frame delta, seconds. */
  apply(input: PoseInput, dt: number): void {
    this.aimBlendValue = damp(this.aimBlendValue, input.aiming ? 1 : 0, AIM_BLEND_RATE, dt);
    // Sprint and aim are mutually exclusive, so aiming pulls the weapon out of
    // the sprint carry rather than waiting for the sprint to end.
    const wantSprint = input.sprinting && !input.aiming;
    this.sprintBlend = damp(this.sprintBlend, wantSprint ? 1 : 0, SPRINT_BLEND_RATE, dt);

    this.blendStance();
    // Torso first. `placeWeapon` writes the weapon's orientation in world space
    // by dividing out its parent's rotation, so the chest must already hold this
    // frame's value — otherwise the weapon is compensated against a stale chest
    // and keeps whatever pitch the torso added since.
    this.poseTorso(input);
    this.placeWeapon(input);
    this.hold.solve();
  }

  /** After the weapon has been placed for a dead player: their right hand goes with it (`deathPose.ts`). */
  trail(dropped: number): void {
    this.hold.trail(dropped);
  }

  /** Back to the hip, at once: a respawned player starts as a new one does. */
  reset(): void {
    this.aimBlendValue = 0;
    this.sprintBlend = 0;
  }

  /** HIP → AIM by the aim blend, then → SPRINT by the sprint blend. */
  private blendStance(): void {
    const a = this.aimBlendValue;
    const s = this.sprintBlend;
    const mix = (hip: number, aim: number, sprint: number): number => {
      const base = hip + (aim - hip) * a;
      return base + (sprint - base) * s;
    };

    for (let i = 0; i < 3; i++) {
      this.offset[i] = mix(HIP.offset[i] ?? 0, AIM.offset[i] ?? 0, SPRINT.offset[i] ?? 0);
    }
    this.pitchBias = mix(HIP.pitchBias, AIM.pitchBias, SPRINT.pitchBias);
    this.yawBias = mix(HIP.yawBias, AIM.yawBias, SPRINT.yawBias);
    this.pitchFollow = mix(HIP.pitchFollow, AIM.pitchFollow, SPRINT.pitchFollow);
    this.torsoFollow = mix(HIP.torsoFollow, AIM.torsoFollow, SPRINT.torsoFollow);
  }

  /**
   * Places the weapon from the aim direction.
   *
   * The socket hangs off the chest so it travels with the body, but its
   * orientation is written in **world** space with the chest's own rotation
   * divided out. Inheriting the chest's rotation would double-apply the torso
   * twist and swing the barrel off the aim line.
   */
  private placeWeapon(input: PoseInput): void {
    const socket = this.rig.weaponSocket;
    socket.position.set(
      this.offset[0],
      this.offset[1] - input.crouchBlend * 0.05,
      this.offset[2],
    );

    const pitch = input.aimPitch * this.pitchFollow + this.pitchBias - input.recoilPitch;
    const yaw = input.aimYaw + this.yawBias;

    this.weaponEuler.set(-pitch, yaw, 0);
    this.weaponWorldQuaternion.setFromEuler(this.weaponEuler);

    const parent = socket.parent;
    if (parent === null) return;
    parent.updateWorldMatrix(true, false);
    parent.getWorldQuaternion(this.parentWorldQuaternion);
    socket.quaternion
      .copy(this.parentWorldQuaternion.invert())
      .multiply(this.weaponWorldQuaternion);
  }

  /**
   * Twists and leans the torso toward the aim.
   *
   * The legs hold their own facing — `resolveFacing` in the shared simulation
   * only turns them once the aim leaves a deadzone — so this is what actually
   * communicates where the character is looking.
   */
  private poseTorso(input: PoseInput): void {
    const yawOffset = wrapAngle(input.aimYaw - input.bodyYaw);
    const twist = clamp(yawOffset * this.torsoFollow, -MAX_TORSO_TWIST, MAX_TORSO_TWIST);
    this.torso.apply({
      aimPitch: input.aimPitch,
      twist,
      headTurn: yawOffset - twist,
      follow: this.torsoFollow,
      recoilPitch: input.recoilPitch,
      crouchBlend: input.crouchBlend,
    });
  }
}
