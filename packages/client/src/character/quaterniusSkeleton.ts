import * as THREE from "three";

import type { HumanoidArmMap, HumanoidBoneMap, HumanoidRigOptions } from "./humanoidRig.ts";
import type { Posture } from "./rig.ts";

/**
 * The shipped character's skeleton, in the terms `buildHumanoidRig` asks for.
 *
 * Everything that was read or measured off this one asset is here, so another
 * character needs its own file like this and nothing else.
 */

/**
 * Quaternius "Universal Base Characters" skeleton.
 *
 * An Unreal-style naming scheme. `spine_03` is the upper chest and is what the
 * weapon and aim pose hang from; `spine_01` is the lower spine, which the
 * locomotion lean uses.
 */
export const QUATERNIUS_BONE_MAP: HumanoidBoneMap = {
  root: "root",
  pelvis: "pelvis",
  spine: "spine_01",
  chest: "spine_03",
  neck: "neck_01",
  head: "Head",
  leftUpperArm: "upperarm_l",
  leftForearm: "lowerarm_l",
  leftHand: "hand_l",
  rightUpperArm: "upperarm_r",
  rightForearm: "lowerarm_r",
  rightHand: "hand_r",
  leftThigh: "thigh_l",
  leftShin: "calf_l",
  leftFoot: "foot_l",
  rightThigh: "thigh_r",
  rightShin: "calf_r",
  rightFoot: "foot_r",
};

function quaterniusArm(side: "l" | "r"): HumanoidArmMap {
  const joints = (finger: string): string[] => [1, 2, 3].map((n) => `${finger}_0${n}_${side}`);
  return {
    clavicle: `clavicle_${side}`,
    fingers: { thumb: joints("thumb"), index: joints("index"), middle: joints("middle"), ring: joints("ring"), pinky: joints("pinky") },
    fingerAxis: [1, 0, 0],
    // Measured off the skin that follows the hand bone. The skeleton is
    // mirrored, so the left palm faces its bone's +X and the right one −X.
    palm: [side === "l" ? 0.03 : -0.03, 0.075, 0.003],
    thumbSide: [0, 0, 1],
  };
}

/**
 * How the Quaternius skeleton stands behind a rifle: chest and neck forward,
 * head up to look over the sights.
 *
 * Fitted, not chosen by eye: it keeps the drawn head on the head's hit volume
 * (`HITBOX_CONFIG`, `PROJECT.md` A-16) in every gait and at every pitch. The
 * volumes do not tilt with the aim, so the neck gives way as the head turns.
 */
const QUATERNIUS_POSTURE: Posture = {
  chest: { level: -0.45, follow: 0.11, crouch: 0 },
  neck: { level: 0.02, follow: -0.16, crouch: -0.38 },
  head: { level: 0.385, follow: 0.35, crouch: 0.55 },
};

/** How to read the skeleton that {@link QUATERNIUS_BONE_MAP} names. */
export const QUATERNIUS_RIG: HumanoidRigOptions = {
  // The glTF specification puts an asset's front on +Z; NULLPOINT uses −Z
  // throughout (`CLAUDE.md` §5). A conforming asset needs half a turn, applied
  // once at the model root.
  forwardCorrectionYaw: Math.PI,
  // Bones run along +Y toward their child, unlike the placeholder's −Y.
  restDirection: new THREE.Vector3(0, 1, 0),
  arms: { right: quaterniusArm("r"), left: quaterniusArm("l") },
  posture: QUATERNIUS_POSTURE,
};
