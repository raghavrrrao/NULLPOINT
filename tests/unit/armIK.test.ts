import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as THREE from "three";

import { createRandom } from "../../packages/shared/src/index.ts";
import { solveArmIK, type ArmChain } from "../../packages/client/src/character/armIK.ts";

/**
 * The two-bone arm solver on its own, over arms bound every way an artist might
 * bind one: whatever the skeleton, the hand arrives where and how it was asked
 * to, and the elbow stays an elbow.
 */

const UPPER = 0.28;
const LOWER = 0.25;
const CASES = 400;

interface Case {
  readonly chain: ArmChain;
  readonly target: THREE.Vector3;
  readonly pole: THREE.Vector3;
  readonly hand: THREE.Quaternion;
  readonly shoulder: THREE.Vector3;
}

function cases(seed: number, reach: (random: () => number) => number): Case[] {
  const random = createRandom(seed);
  const direction = (): THREE.Vector3 => {
    const y = random() * 2 - 1;
    const turn = random() * 2 * Math.PI;
    return new THREE.Vector3(Math.sqrt(1 - y * y) * Math.cos(turn), y, Math.sqrt(1 - y * y) * Math.sin(turn));
  };
  const rotation = (): THREE.Quaternion => new THREE.Quaternion().setFromAxisAngle(direction(), random() * 2 * Math.PI);

  return Array.from({ length: CASES }, () => {
    const restDirection = direction();
    const hinge = direction().cross(restDirection).normalize();
    const chest = new THREE.Object3D();
    chest.position.copy(direction());
    chest.quaternion.copy(rotation());
    const upper = new THREE.Object3D();
    upper.position.copy(direction().multiplyScalar(0.2));
    const lower = new THREE.Object3D();
    lower.position.copy(restDirection).multiplyScalar(UPPER);
    const hand = new THREE.Object3D();
    hand.position.copy(restDirection).multiplyScalar(LOWER);
    chest.add(upper.add(lower.add(hand)));
    chest.updateMatrixWorld(true);
    const shoulder = upper.getWorldPosition(new THREE.Vector3());
    return {
      chain: { upper, lower, hand, upperLength: UPPER, lowerLength: LOWER, restDirection, hinge },
      target: direction().multiplyScalar(reach(random)).add(shoulder),
      pole: direction().add(shoulder),
      hand: rotation(),
      shoulder,
    };
  });
}

function solve({ chain, target, pole, hand }: Case): { elbow: THREE.Vector3; wrist: THREE.Vector3 } {
  solveArmIK(chain, target, pole, hand);
  chain.upper.parent?.updateMatrixWorld(true);
  return { elbow: chain.lower.getWorldPosition(new THREE.Vector3()), wrist: chain.hand.getWorldPosition(new THREE.Vector3()) };
}

const within = (random: () => number): number => 0.05 + random() * (UPPER + LOWER - 0.06);
const beyond = (random: () => number): number => UPPER + LOWER + 0.01 + random();

describe("solveArmIK", () => {
  it("puts the hand where it was asked for, turned the way it was asked for", () => {
    for (const [i, one] of cases(1, within).entries()) {
      const { wrist } = solve(one);
      assert.ok(wrist.distanceTo(one.target) < 1e-6, `case ${i}: ${wrist.distanceTo(one.target)} m off`);
      const turned = one.chain.hand.getWorldQuaternion(new THREE.Quaternion()).angleTo(one.hand);
      assert.ok(turned < 1e-6, `case ${i}: ${turned} rad off`);
    }
  });

  it("folds the elbow about its own axis, one way only, toward the pole", () => {
    for (const [i, one] of cases(2, within).entries()) {
      const { elbow, wrist } = solve(one);
      const { upper, restDirection, hinge } = one.chain;
      const toUpper = upper.getWorldQuaternion(new THREE.Quaternion()).invert();
      const forearm = wrist.clone().sub(elbow).normalize().applyQuaternion(toUpper);
      assert.ok(Math.abs(forearm.dot(hinge)) < 1e-6, `case ${i}: bent ${forearm.dot(hinge)} sideways`);
      assert.ok(restDirection.clone().cross(forearm).dot(hinge) > -1e-9, `case ${i}: bent backwards`);

      const along = one.target.clone().sub(one.shoulder).normalize();
      const aside = one.pole.clone().sub(one.shoulder);
      aside.addScaledVector(along, -aside.dot(along));
      assert.ok(elbow.sub(one.shoulder).dot(aside) > -1e-9, `case ${i}: away from the pole`);
    }
  });

  it("shares the hand's twist with the forearm, rather than wringing it all out of the wrist", () => {
    for (const [i, one] of cases(4, within).entries()) {
      solve(one);
      const { hand, restDirection } = one.chain;
      const { x, y, z, w } = hand.quaternion;
      const twist = 2 * Math.atan2(Math.abs(new THREE.Vector3(x, y, z).dot(restDirection)), Math.abs(w));
      assert.ok(twist < (75 * Math.PI) / 180, `case ${i}: the wrist is twisted ${((twist * 180) / Math.PI).toFixed(0)}°`);
    }
  });

  it("stretches toward what it cannot reach", () => {
    for (const [i, one] of cases(3, beyond).entries()) {
      const { wrist } = solve(one);
      const arm = wrist.sub(one.shoulder);
      assert.ok(Math.abs(arm.length() - (UPPER + LOWER)) < 1e-3, `case ${i}: ${arm.length()} m long`);
      assert.ok(arm.angleTo(one.target.clone().sub(one.shoulder)) < 1e-6, `case ${i}: not toward it`);
    }
  });
});
