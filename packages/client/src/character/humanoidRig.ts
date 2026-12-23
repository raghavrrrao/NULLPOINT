import * as THREE from "three";

import { PLAYER_CONFIG, createLogger } from "@nullpoint/shared";

import {
  AttachmentPoint,
  BoneName,
  turnedBone,
  type ArmMetrics,
  type ArmRig,
  type Finger,
  type FingerJoint,
  type HumanoidRig,
  type Posture,
} from "./rig.ts";

const log = createLogger("humanoid-rig");

/**
 * Adapts a rigged glTF skeleton to NULLPOINT's semantic rig.
 *
 * Gameplay code addresses bones by role — chest, right hand, weapon socket — and
 * never by the name a particular artist happened to use. A real skeleton's bone
 * names appear only in the file that describes it (`quaterniusSkeleton.ts`), so
 * swapping in a different character means writing another and nothing else.
 *
 * The source asset is never modified: no bones are renamed and no nodes are
 * removed. Everything is resolved by lookup.
 */

/** Semantic humanoid joints, the vocabulary the rest of the game uses. */
export const HumanoidBone = {
  Root: "root",
  Pelvis: "pelvis",
  Spine: "spine",
  Chest: "chest",
  Neck: "neck",
  Head: "head",
  LeftUpperArm: "leftUpperArm",
  LeftForearm: "leftForearm",
  LeftHand: "leftHand",
  RightUpperArm: "rightUpperArm",
  RightForearm: "rightForearm",
  RightHand: "rightHand",
  LeftThigh: "leftThigh",
  LeftShin: "leftShin",
  LeftFoot: "leftFoot",
  RightThigh: "rightThigh",
  RightShin: "rightShin",
  RightFoot: "rightFoot",
} as const;

export type HumanoidBone = (typeof HumanoidBone)[keyof typeof HumanoidBone];

/** Bone names in the source skeleton, keyed by the role each one plays. */
export type HumanoidBoneMap = Readonly<Record<HumanoidBone, string>>;

/** What a skeleton's arm has beyond the gameplay joints: how its hand closes round a grip. */
export interface HumanoidArmMap {
  readonly clavicle: string;
  /** Joint names of each finger, knuckle first. */
  readonly fingers: Readonly<Record<Finger, readonly string[]>>;
  /** The axis every finger joint closes about, in its own space. */
  readonly fingerAxis: readonly [number, number, number];
  /** Middle of the palm's skin, in the hand bone's own space. */
  readonly palm: readonly [number, number, number];
  /** Which way the thumb side of the hand faces, in the hand bone's own space. */
  readonly thumbSide: readonly [number, number, number];
}

/** How the semantic joints map onto the gameplay rig's bone slots. */
const GAMEPLAY_SLOTS: Readonly<Record<BoneName, HumanoidBone>> = {
  [BoneName.Hips]: HumanoidBone.Pelvis,
  [BoneName.Spine]: HumanoidBone.Spine,
  [BoneName.Chest]: HumanoidBone.Chest,
  [BoneName.Head]: HumanoidBone.Head,
  [BoneName.ArmL]: HumanoidBone.LeftUpperArm,
  [BoneName.ForearmL]: HumanoidBone.LeftForearm,
  [BoneName.HandL]: HumanoidBone.LeftHand,
  [BoneName.ArmR]: HumanoidBone.RightUpperArm,
  [BoneName.ForearmR]: HumanoidBone.RightForearm,
  [BoneName.HandR]: HumanoidBone.RightHand,
  [BoneName.ThighL]: HumanoidBone.LeftThigh,
  [BoneName.ShinL]: HumanoidBone.LeftShin,
  [BoneName.FootL]: HumanoidBone.LeftFoot,
  [BoneName.ThighR]: HumanoidBone.RightThigh,
  [BoneName.ShinR]: HumanoidBone.RightShin,
  [BoneName.FootR]: HumanoidBone.RightFoot,
};

export interface HumanoidRigOptions {
  /**
   * Yaw applied to the model so its forward axis meets NULLPOINT's.
   *
   * The glTF specification puts an asset's front on **+Z**; this project uses
   * **−Z** throughout (`CLAUDE.md` §5), so a spec-conforming asset needs half a
   * turn. Applied once at the model root — never to individual bones, which
   * would corrupt the skeleton's bind pose.
   */
  readonly forwardCorrectionYaw: number;
  /** Direction a limb bone points at rest, in its own local space. */
  readonly restDirection: THREE.Vector3;
  /** Height the character is normalised to, metres. */
  readonly targetHeight?: number;
  readonly arms: { readonly right: HumanoidArmMap; readonly left: HumanoidArmMap };
  readonly posture: Posture;
}

export interface HumanoidRigResult {
  readonly rig: HumanoidRig;
  /** Bone roles the skeleton did not provide. Empty when fully mapped. */
  readonly missing: readonly HumanoidBone[];
  readonly appliedScale: number;
  /** Height of the model before normalisation, metres. */
  readonly sourceHeight: number;
  /** Vertical shift applied so the lowest vertex sits on the origin plane. */
  readonly groundOffset: number;
}

/**
 * Builds a gameplay rig from a loaded glTF scene.
 *
 * Returns `null` when a required bone is missing rather than substituting a
 * plausible-looking neighbour: a silently mis-mapped shoulder produces a
 * character that is subtly wrong everywhere and very hard to diagnose.
 */
export function buildHumanoidRig(
  gltfScene: THREE.Object3D,
  boneMap: HumanoidBoneMap,
  options: HumanoidRigOptions,
): HumanoidRigResult | null {
  const found = new Map<HumanoidBone, THREE.Object3D>();
  const missing: HumanoidBone[] = [];

  for (const role of Object.values(HumanoidBone)) {
    const sourceName = boneMap[role];
    const bone = gltfScene.getObjectByName(sourceName);
    if (bone === undefined) missing.push(role);
    else found.set(role, bone);
  }

  // Only the joints gameplay cannot do without are fatal. `root` is mapped for
  // completeness; a missing `neck` only costs its share of the posture.
  const requiredSlots = Object.values(GAMEPLAY_SLOTS);
  const fatal = missing.filter((role) => requiredSlots.includes(role));
  if (fatal.length > 0) {
    log.error(`skeleton is missing required joints: ${fatal.join(", ")}`);
    return null;
  }
  if (missing.length > 0) {
    log.warn(`skeleton has no ${missing.join(", ")}; not used by gameplay`);
  }

  // Character space: forward −Z, no rotation. Everything gameplay positions —
  // the player object, the camera pivot — works in this frame.
  const root = new THREE.Group();
  root.name = "character-root";

  // Model space: carries the forward correction and the scale, so the skeleton
  // below is left exactly as authored.
  const modelRoot = new THREE.Group();
  modelRoot.name = "character-model";
  modelRoot.rotation.y = options.forwardCorrectionYaw;
  modelRoot.add(gltfScene);
  root.add(modelRoot);

  const targetHeight = options.targetHeight ?? PLAYER_CONFIG.standHeight;
  const box = new THREE.Box3();
  modelRoot.updateWorldMatrix(true, true);
  box.setFromObject(modelRoot);
  const sourceHeight = box.max.y - box.min.y;

  let appliedScale = 1;
  if (Number.isFinite(sourceHeight) && sourceHeight > 1e-4) {
    appliedScale = targetHeight / sourceHeight;
    modelRoot.scale.setScalar(appliedScale);
  }

  // Sit the lowest vertex exactly on the origin plane. The gameplay character's
  // position is its feet, so an asset modelled a few millimetres below zero
  // would otherwise sink into the floor.
  modelRoot.updateWorldMatrix(true, true);
  box.setFromObject(modelRoot);
  const groundOffset = -box.min.y;
  modelRoot.position.y = groundOffset;

  const bones = {} as Record<BoneName, THREE.Object3D>;
  for (const [slot, role] of Object.entries(GAMEPLAY_SLOTS) as [BoneName, HumanoidBone][]) {
    const bone = found.get(role);
    if (bone === undefined) return null;
    bones[slot] = bone;
  }

  // The socket's frame cancels the model's forward correction, so weapon stance
  // offsets stay written in character space regardless of how the asset was
  // authored.
  const socketFrame = new THREE.Object3D();
  socketFrame.name = "weapon-socket-frame";
  socketFrame.rotation.y = -options.forwardCorrectionYaw;
  bones[BoneName.Chest].add(socketFrame);

  const weaponSocket = new THREE.Object3D();
  weaponSocket.name = "weapon-socket";
  socketFrame.add(weaponSocket);

  const armMetrics = measureArm(bones[BoneName.ForearmR], bones[BoneName.HandR]);
  const restDirection = options.restDirection.clone().normalize();
  const arms = {
    right: mapArm(gltfScene, options.arms.right, bones[BoneName.ArmR], restDirection),
    left: mapArm(gltfScene, options.arms.left, bones[BoneName.ArmL], restDirection),
  };

  const neck = found.get(HumanoidBone.Neck);
  const torso = {
    chest: turnedBone(bones[BoneName.Chest]),
    neck: neck === undefined ? null : turnedBone(neck),
    head: turnedBone(bones[BoneName.Head]),
    posture: options.posture,
  };

  const attachments: Readonly<Record<AttachmentPoint, THREE.Object3D>> = {
    [AttachmentPoint.RightHand]: bones[BoneName.HandR],
    [AttachmentPoint.LeftHand]: bones[BoneName.HandL],
    [AttachmentPoint.WeaponSocket]: weaponSocket,
    [AttachmentPoint.Head]: bones[BoneName.Head],
  };

  const rig: HumanoidRig = {
    root,
    bones,
    weaponSocket,
    attachment: (point) => attachments[point],
    armMetrics,
    restDirection,
    arms,
    torso,
    dispose(): void {
      gltfScene.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          for (const material of materials) material.dispose();
        }
      });
    },
  };

  log.info(
    `mapped ${Object.keys(bones).length} gameplay joints; height ${sourceHeight.toFixed(3)} m ` +
      `→ ${targetHeight.toFixed(2)} m (×${appliedScale.toFixed(4)}), ground offset ${groundOffset.toFixed(4)} m`,
  );

  return { rig, missing, appliedScale, sourceHeight, groundOffset };
}

/**
 * Measures arm segment lengths from the skeleton's own bind pose.
 *
 * Read from the asset rather than configured, so a different character with
 * different proportions needs no retuning of the IK.
 */
function measureArm(lower: THREE.Object3D, hand: THREE.Object3D): ArmMetrics {
  // Each child's local translation is the length of the bone above it.
  return {
    upperLength: lower.position.length(),
    lowerLength: hand.position.length(),
  };
}

/** Resolves an arm beyond its gameplay joints. Whatever the skeleton lacks is left out. */
function mapArm(
  scene: THREE.Object3D,
  map: HumanoidArmMap,
  upper: THREE.Object3D,
  restDirection: THREE.Vector3,
): ArmRig {
  // At rest, arms out or hanging, a forearm folds toward the character's front.
  const world = upper.getWorldQuaternion(new THREE.Quaternion());
  const hinge = restDirection.clone().applyQuaternion(world).cross(new THREE.Vector3(0, 0, -1)).normalize();

  const fingers: FingerJoint[] = [];
  for (const [finger, names] of Object.entries(map.fingers) as [Finger, readonly string[]][]) {
    names.forEach((name, index) => {
      const bone = scene.getObjectByName(name);
      if (bone !== undefined) fingers.push({ bone, rest: bone.quaternion.clone(), finger, index });
    });
  }

  // Along the fingers to −Z, toward the thumb to +Y.
  const thumb = new THREE.Vector3(...map.thumbSide);
  const back = restDirection.clone().negate();
  const axes = new THREE.Matrix4().makeBasis(thumb.clone().cross(back), thumb, back);
  return {
    clavicle: scene.getObjectByName(map.clavicle) ?? null,
    hinge: hinge.applyQuaternion(world.invert()),
    palm: new THREE.Vector3(...map.palm),
    toGrip: new THREE.Quaternion().setFromRotationMatrix(axes).invert(),
    fingers,
    fingerAxis: new THREE.Vector3(...map.fingerAxis),
  };
}
