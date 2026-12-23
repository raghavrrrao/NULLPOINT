import * as THREE from "three";

import { solveArmIK, type ArmChain } from "./armIK.ts";
import { BoneName, type ArmRig, type Finger, type HumanoidRig } from "./rig.ts";

/**
 * Two hands on a weapon: shoulder blades, arms, wrists and fingers.
 *
 * A grip is where the middle of a palm goes and how the hand lies around it, so
 * the wrist follows from it: a palm's length behind, wherever the fingers and
 * thumb have to point. Putting the *wrist* on the grip, at the weapon's own
 * angle, is what had both hands standing flat against the rifle.
 *
 * Nothing here moves the torso or the head: those are `TorsoPose`'s, and the hit
 * volumes are fitted to them (`PROJECT.md` A-16).
 */

/**
 * Where a hand goes on a weapon. The object's origin is where the middle of the
 * palm rests; its −Z points along the fingers and its +Y toward the thumb.
 */
export interface WeaponGrips {
  /** Trigger hand. */
  readonly right: THREE.Object3D;
  /** Support hand. */
  readonly left: THREE.Object3D;
}

/** How far each finger closes at its joints, radians, knuckle first. */
type Curl = Readonly<Record<Finger, readonly [number, number, number]>>;

/** Round a pistol grip, with the forefinger along the trigger. */
const TRIGGER_CURL: Curl = {
  thumb: [0.9, 0.9, 0.9],
  index: [0.3, 0.5, 0.35],
  middle: [0.6, 1, 0.1],
  ring: [0.5, 1.05, 0.1],
  pinky: [0.35, 1.1, 0.1],
};

/** Under a handguard and up its far side, with the thumb along the near one. */
const SUPPORT_CURL: Curl = {
  thumb: [0.1, -0.3, -0.15],
  index: [0.5, 0.15, 0.2],
  middle: [0.6, 0.65, 0.6],
  ring: [0.45, 1.3, 0.3],
  pinky: [0.55, 1.5, 0.2],
};

/**
 * Where each elbow is pulled, as an offset from its own shoulder in **character
 * space** (+X right, +Y up, −Z forward): down, outboard and slightly behind, so
 * the elbows tuck rather than splay.
 *
 * Character space rather than a bone's local space on purpose — a bone's axes
 * depend on how the asset was authored, so a pole written in chest space lands
 * on the wrong side the moment a model with a different forward axis is loaded.
 */
const RIGHT_ELBOW_POLE = new THREE.Vector3(0.25, -0.97, 0).normalize();
/** Lying down, where the floor is behind or in front of it: straight out from the side. */
const FALLEN_ELBOW_POLE = new THREE.Vector3(1, -0.1, 0).normalize();
const LEFT_ELBOW_POLE = new THREE.Vector3(-0.2, -0.45, 0.87).normalize();

/** An arm bent less than this strains, so the shoulder blade comes forward to help: share of its length. */
const EASY_REACH = 0.93;
/** As far as a shoulder blade swings, radians. */
const MAX_SHOULDER_SWING = (28 * Math.PI) / 180;
/** Past this share of its length an arm is out of reach, and the weapon comes to it instead. */
const FULL_REACH = 0.985;
/**
 * How far each elbow is drawn from its own resting place toward the line of the
 * hand, 0..1: aiming steeply up or down lifts it, rather than folding the wrist.
 */
const ELBOW_FOLLOWS_HAND = 0.5;

interface Arm {
  readonly chain: ArmChain;
  readonly rig: ArmRig;
  /** The palm in the hand bone's axes, m. */
  readonly palm: THREE.Vector3;
  /** Elbow to wrist, and shoulder to wrist held straight, m. */
  readonly forearm: number;
  readonly armLength: number;
  readonly clavicleRest: THREE.Quaternion | null;
  readonly pole: THREE.Vector3;
  readonly curl: Curl;
}

export class WeaponHold {
  private readonly rig: HumanoidRig;
  private readonly right: Arm;
  private readonly left: Arm;
  private grips: WeaponGrips | null = null;

  // Scratch. This runs every frame for two arms and must not allocate.
  private readonly rootQuaternion = new THREE.Quaternion();
  private readonly handQuaternion = new THREE.Quaternion();
  private readonly swing = new THREE.Quaternion();
  private readonly wrist = new THREE.Vector3();
  private readonly shoulder = new THREE.Vector3();
  private readonly pole = new THREE.Vector3();
  private readonly elbow = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();
  private readonly toShoulder = new THREE.Vector3();
  private readonly toWrist = new THREE.Vector3();

  constructor(rig: HumanoidRig) {
    this.rig = rig;
    const { bones, arms } = rig;
    this.right = createArm(rig, arms.right, bones[BoneName.ArmR], bones[BoneName.ForearmR], bones[BoneName.HandR], RIGHT_ELBOW_POLE, TRIGGER_CURL);
    this.left = createArm(rig, arms.left, bones[BoneName.ArmL], bones[BoneName.ForearmL], bones[BoneName.HandL], LEFT_ELBOW_POLE, SUPPORT_CURL);
  }

  /** Supplies the weapon's grips and closes the hands, or opens them for `null`. */
  setGrips(grips: WeaponGrips | null): void {
    this.grips = grips;
    // Once: nothing else moves the fingers.
    closeHand(this.right, grips !== null);
    closeHand(this.left, grips !== null);
  }

  /** Solves both arms onto the grips, where the weapon is now. */
  solve(): void {
    const { grips, rig } = this;
    if (grips === null) return;
    // The weapon's world transform is only up to date after the chest has been
    // rotated, so this must run last.
    rig.weaponSocket.updateWorldMatrix(true, true);
    // Poles are built from the character root's orientation, so they land on the
    // correct side for any rig regardless of the asset's authored axes.
    rig.root.getWorldQuaternion(this.rootQuaternion);
    this.aimHand(this.left, grips.left);
    this.reach(this.left);
    if (this.bringWeapon(this.left)) rig.weaponSocket.updateWorldMatrix(false, true);
    this.solveArm(this.left, grips.left);
    this.solveArm(this.right, grips.right);
  }

  /**
   * Keeps only the right hand on the weapon, as a dead player's.
   *
   * @param fallen 0 with the elbow where a standing player's is, 1 lying down.
   */
  trail(fallen: number): void {
    const { grips, rig, right } = this;
    if (grips === null) return;
    rig.weaponSocket.updateWorldMatrix(true, true);
    rig.root.getWorldQuaternion(this.rootQuaternion);
    this.aimHand(right, grips.right);
    this.reach(right);
    if (this.bringWeapon(right)) rig.weaponSocket.updateWorldMatrix(false, true);
    this.elbow.lerpVectors(RIGHT_ELBOW_POLE, FALLEN_ELBOW_POLE, fallen);
    this.solveArm(right, grips.right, this.elbow);
  }

  /**
   * How far the middle of each palm ended up from its grip, metres.
   *
   * Non-zero means the arm could not reach — it is too short for where the
   * weapon was placed, which is a stance-tuning problem, not a solver bug.
   */
  error(): { right: number; left: number } {
    const { grips } = this;
    if (grips === null) return { right: -1, left: -1 };
    this.rig.root.updateWorldMatrix(true, true);
    const gap = (arm: Arm, grip: THREE.Object3D): number =>
      arm.chain.hand.localToWorld(this.wrist.copy(arm.rig.palm)).distanceTo(grip.getWorldPosition(this.pole));
    return { right: gap(this.right, grips.right), left: gap(this.left, grips.left) };
  }

  private solveArm(arm: Arm, grip: THREE.Object3D, pole = arm.pole): void {
    const { chain } = arm;
    this.aimHand(arm, grip);
    this.reach(arm);
    chain.upper.getWorldPosition(this.shoulder);
    // Where the elbow would be with the forearm straight behind the hand.
    this.offset
      .copy(chain.restDirection)
      .applyQuaternion(this.handQuaternion)
      .multiplyScalar(-arm.forearm)
      .add(this.wrist)
      .sub(this.shoulder)
      .normalize();
    this.pole
      .copy(pole)
      .applyQuaternion(this.rootQuaternion)
      .lerp(this.offset, ELBOW_FOLLOWS_HAND)
      .add(this.shoulder);
    solveArmIK(chain, this.wrist, this.pole, this.handQuaternion);
  }

  /** Works out how the hand lies on a grip, and so where its wrist goes. */
  private aimHand({ rig, palm }: Arm, grip: THREE.Object3D): void {
    grip.getWorldQuaternion(this.handQuaternion).multiply(rig.toGrip);
    grip.getWorldPosition(this.wrist).sub(this.offset.copy(palm).applyQuaternion(this.handQuaternion));
  }

  /**
   * Moves the weapon toward a hand that cannot get to it, by what is missing.
   * The other arm has bend to spare, and the barrel keeps its direction.
   */
  private bringWeapon({ chain, armLength }: Arm): boolean {
    const { weaponSocket } = this.rig;
    if (weaponSocket.parent === null) return false;
    chain.upper.updateWorldMatrix(true, false);
    const missing = chain.upper.getWorldPosition(this.shoulder).sub(this.wrist);
    const distance = missing.length();
    const beyond = distance - FULL_REACH * armLength;
    if (beyond <= 0) return false;
    weaponSocket.getWorldPosition(this.offset).addScaledVector(missing, beyond / distance);
    weaponSocket.position.copy(weaponSocket.parent.worldToLocal(this.offset));
    return true;
  }

  /** Swings the shoulder toward a grip the arm would have to strain for, as far as it takes. */
  private reach({ chain, rig: { clavicle }, clavicleRest }: Arm): void {
    if (clavicle === null || clavicleRest === null || clavicle.parent === null) return;
    clavicle.quaternion.copy(clavicleRest);
    const { toShoulder, toWrist } = this;
    toShoulder.copy(chain.upper.position).applyQuaternion(clavicleRest);
    clavicle.parent.worldToLocal(toWrist.copy(this.wrist)).sub(clavicle.position);
    const near = toShoulder.length();
    const far = toWrist.length();
    const easy = EASY_REACH * (chain.upperLength + chain.lowerLength);
    if (toShoulder.distanceTo(toWrist) <= easy) return;
    // The angle between the two at which the arm just reaches easily.
    const cosine = (near * near + far * far - easy * easy) / (2 * near * far);
    const enough = cosine >= 1 ? 0 : Math.acos(cosine);
    const angle = Math.min(toShoulder.angleTo(toWrist) - enough, MAX_SHOULDER_SWING);
    this.swing.setFromAxisAngle(toShoulder.cross(toWrist).normalize(), angle);
    clavicle.quaternion.premultiply(this.swing);
  }
}

function createArm(
  rig: HumanoidRig,
  arm: ArmRig,
  upper: THREE.Object3D,
  lower: THREE.Object3D,
  hand: THREE.Object3D,
  pole: THREE.Vector3,
  curl: Curl,
): Arm {
  hand.updateWorldMatrix(true, false);
  const scale = hand.getWorldScale(new THREE.Vector3());
  const { upperLength, lowerLength } = rig.armMetrics;
  return {
    chain: {
      upper,
      lower,
      hand,
      upperLength,
      lowerLength,
      restDirection: rig.restDirection,
      hinge: arm.hinge,
    },
    rig: arm,
    palm: scale.clone().multiply(arm.palm),
    forearm: lowerLength * scale.y,
    armLength: (upperLength + lowerLength) * scale.y,
    clavicleRest: arm.clavicle?.quaternion.clone() ?? null,
    pole,
    curl,
  };
}

function closeHand({ rig, curl }: Arm, closed: boolean): void {
  const turn = new THREE.Quaternion();
  for (const { bone, rest, finger, index } of rig.fingers) {
    bone.quaternion.copy(rest);
    if (closed) bone.quaternion.multiply(turn.setFromAxisAngle(rig.fingerAxis, curl[finger][index] ?? 0));
  }
}
