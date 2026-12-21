import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as THREE from "three";

import { createLocomotionClips, LocomotionClip } from "../../packages/client/src/character/clips.ts";
import { bakeClip, readBindPose } from "../../packages/client/src/character/retarget.ts";
import { BoneName, createHumanoidRig, type HumanoidRig } from "../../packages/client/src/character/rig.ts";

/**
 * Retargeting the generated locomotion onto skeletons bound in different poses.
 *
 * The clips are authored for arms that hang at the sides. The character asset
 * is bound in a T-pose — measured from its glTF, both upper arms are 90° from
 * straight down — so a clip baked as "this rotation on top of the bind pose"
 * holds a T-pose. These tests bind the procedural rig's arms the same way and
 * check where the baked clips actually put them.
 */

const DOWN = new THREE.Vector3(0, -1, 0);
const ARMS = [
  [BoneName.ArmL, BoneName.ForearmL],
  [BoneName.ArmR, BoneName.ForearmR],
] as const;
const HANDS = [
  [BoneName.ForearmL, BoneName.HandL],
  [BoneName.ForearmR, BoneName.HandR],
] as const;

/** Re-binds the upper arms straight out to the sides, as the character asset is. */
function bindInTPose(rig: HumanoidRig): void {
  rig.root.updateWorldMatrix(true, true);
  const rootInverse = rig.root.getWorldQuaternion(new THREE.Quaternion()).invert();
  for (const [bone, angle] of [
    [rig.bones[BoneName.ArmL], -Math.PI / 2],
    [rig.bones[BoneName.ArmR], Math.PI / 2],
  ] as const) {
    const parent = bone.parent;
    assert.ok(parent !== null);
    const parentInCharacter = rootInverse.clone().multiply(parent.getWorldQuaternion(new THREE.Quaternion()));
    const swing = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle);
    // Rotate about the character's axes, expressed in the parent's frame.
    bone.quaternion.premultiply(parentInCharacter.clone().invert().multiply(swing).multiply(parentInCharacter));
  }
  rig.root.updateWorldMatrix(true, true);
}

/** Angle of a limb segment from straight down, in character space, degrees. */
function angleFromDown(rig: HumanoidRig, from: BoneName, to: BoneName): number {
  rig.root.updateWorldMatrix(true, true);
  const rootInverse = rig.root.getWorldQuaternion(new THREE.Quaternion()).invert();
  const a = rig.bones[from].getWorldPosition(new THREE.Vector3());
  const b = rig.bones[to].getWorldPosition(new THREE.Vector3());
  const direction = b.sub(a).applyQuaternion(rootInverse).normalize();
  return THREE.MathUtils.radToDeg(direction.angleTo(DOWN));
}

/** Plays one clip on its own and samples the pose at `time`. */
function poseAt(rig: HumanoidRig, clip: THREE.AnimationClip, time: number): void {
  const mixer = new THREE.AnimationMixer(rig.root);
  mixer.clipAction(clip).play();
  mixer.setTime(time);
}

function clipsFor(rig: HumanoidRig): Map<LocomotionClip, THREE.AnimationClip> {
  return createLocomotionClips(rig);
}

describe("retargeting onto a T-pose skeleton", () => {
  it("measures the T-pose this suite sets up", () => {
    const rig = createHumanoidRig();
    bindInTPose(rig);
    assert.ok(Math.abs(angleFromDown(rig, BoneName.ArmL, BoneName.ForearmL) - 90) < 1);
    assert.ok(Math.abs(angleFromDown(rig, BoneName.ArmR, BoneName.ForearmR) - 90) < 1);
  });

  it("idles with the arms hanging at the sides, not out in a T", () => {
    const rig = createHumanoidRig();
    bindInTPose(rig);
    const idle = clipsFor(rig).get(LocomotionClip.Idle);
    assert.ok(idle !== undefined);
    for (const time of [0, idle.duration / 2]) {
      poseAt(rig, idle, time);
      for (const [upper, lower] of ARMS) {
        const angle = angleFromDown(rig, upper, lower);
        assert.ok(angle < 15, `idle at ${time} s: ${upper} is ${angle.toFixed(1)}° from down`);
      }
    }
  });

  for (const clip of Object.values(LocomotionClip)) {
    it(`${clip} poses a T-pose skeleton exactly as one bound with its arms down`, () => {
      const hanging = createHumanoidRig();
      const tPosed = createHumanoidRig();
      bindInTPose(tPosed);
      const a = clipsFor(hanging).get(clip);
      const b = clipsFor(tPosed).get(clip);
      assert.ok(a !== undefined && b !== undefined);
      // The start and the middle — for the landing, which keys no arm at all,
      // that is where a skeleton left in its bind pose would show.
      for (const time of [0, a.duration / 2]) {
        poseAt(hanging, a, time);
        poseAt(tPosed, b, time);
        for (const [upper, lower] of [...ARMS, ...HANDS]) {
          const expected = angleFromDown(hanging, upper, lower);
          const actual = angleFromDown(tPosed, upper, lower);
          assert.ok(
            Math.abs(expected - actual) < 0.5,
            `${clip} at ${time.toFixed(2)} s: ${upper} ${actual.toFixed(1)}° from down, ${expected.toFixed(1)}° on a rig bound hanging`,
          );
        }
      }
    });
  }
});

describe("retargeting onto a skeleton bound with its arms down", () => {
  it("bakes a zero rotation to the bind pose, unchanged", () => {
    const rig = createHumanoidRig();
    const bind = readBindPose(rig);
    const clip = bakeClip(bind, {
      name: "zero",
      duration: 1,
      times: [0, 1],
      rotations: { [BoneName.ArmL]: [[0, 0, 0], [0, 0, 0]], [BoneName.ThighR]: [[0, 0, 0], [0, 0, 0]] },
    });
    for (const [slot, track] of [
      [BoneName.ArmL, clip.tracks[0]],
      [BoneName.ThighR, clip.tracks[1]],
    ] as const) {
      assert.ok(track !== undefined);
      const local = rig.bones[slot].quaternion;
      const keyed = new THREE.Quaternion().fromArray(track.values, 0);
      assert.ok(keyed.angleTo(local) < 1e-6, `${slot} moved by ${keyed.angleTo(local)} rad`);
    }
  });
});
