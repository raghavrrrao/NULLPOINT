import * as THREE from "three";

/**
 * Two-bone inverse kinematics for an arm.
 *
 * The weapon's transform is decided first, and the arms are then solved onto
 * grip points on it. That is the only way to guarantee the hands actually meet
 * the rifle: posing arms by hand-authored angles and hoping the weapon lines up
 * produces exactly the "gun floating near the torso" look this replaces.
 *
 * The elbow position is constructed directly from the triangle rather than from
 * accumulated joint angles, which avoids the sign and gimbal ambiguities that
 * make angle-based solvers flip when the target crosses behind the shoulder.
 *
 * Which way a bone points at rest, and which way its elbow bends, are properties
 * of the rig, not of the solver, so each chain carries its own. The second is as
 * much a part of the pose as the first: aiming a bone alone leaves its roll to
 * chance, and an upper arm rolled a quarter turn from its bind pose wrings the
 * skin of the shoulder and folds the elbow sideways.
 */

/** Share of the hand's twist that the forearm takes, so that it is not all wrung out of the wrist. */
const FOREARM_TWIST = 0.6;

/** Scratch, module-level: this runs twice a frame and must not allocate. */
const targetLocal = new THREE.Vector3();
const poleLocal = new THREE.Vector3();
const alongAxis = new THREE.Vector3();
const poleComponent = new THREE.Vector3();
const bendAxis = new THREE.Vector3();
const elbowLocal = new THREE.Vector3();
const upperDirection = new THREE.Vector3();
const lowerDirection = new THREE.Vector3();
const third = new THREE.Vector3();
const basis = new THREE.Matrix4();
const toParent = new THREE.Matrix4();
/** What a decomposition gives that nobody asked for. */
const unused = new THREE.Vector3();
const scratchQuaternion = new THREE.Quaternion();
const twist = new THREE.Quaternion();

export interface ArmChain {
  /** Shoulder joint. Its rotation is set in its parent's space. */
  readonly upper: THREE.Object3D;
  /** Elbow joint, a child of `upper`. */
  readonly lower: THREE.Object3D;
  /** Wrist joint, a child of `lower`. */
  readonly hand: THREE.Object3D;
  readonly upperLength: number;
  readonly lowerLength: number;
  /** Unit direction a bone points at rest, in its own local space. */
  readonly restDirection: THREE.Vector3;
  /**
   * The elbow's axis in the upper arm's own space, unit length and square to
   * `restDirection`: a positive turn about it folds the forearm.
   */
  readonly hinge: THREE.Vector3;
}

/** The rotation whose first two axes are `a` and `b`, unit length and square to each other. */
function frame(out: THREE.Quaternion, a: THREE.Vector3, b: THREE.Vector3): THREE.Quaternion {
  return out.setFromRotationMatrix(basis.makeBasis(a, b, third.crossVectors(a, b)));
}

/**
 * Points `chain` so its wrist lands on `wristWorld`.
 *
 * The world matrix of what the shoulder hangs from must be up to date: the
 * caller solves two arms on one chest, and works it out once for both.
 *
 * @param poleWorld A world-space point the elbow should bend toward. For a rifle
 *                  stance this is below and outside the shoulder, which is what
 *                  keeps the elbows down instead of splayed like a chicken.
 * @param handWorldQuaternion Orientation of the hand bone. The forearm turns
 *                  part of the way with it, as a forearm does.
 */
export function solveArmIK(
  chain: ArmChain,
  wristWorld: THREE.Vector3,
  poleWorld: THREE.Vector3,
  handWorldQuaternion: THREE.Quaternion,
): void {
  const parent = chain.upper.parent;
  if (parent === null) return;

  // Everything is solved in the shoulder's parent space, where the shoulder is
  // simply at `upper.position` and no world transforms confuse the geometry.
  toParent.copy(parent.matrixWorld).invert();
  targetLocal.copy(wristWorld).applyMatrix4(toParent).sub(chain.upper.position);
  poleLocal.copy(poleWorld).applyMatrix4(toParent).sub(chain.upper.position);

  const upperLength = chain.upperLength;
  const lowerLength = chain.lowerLength;
  const maxReach = (upperLength + lowerLength) * 0.999;
  const minReach = Math.abs(upperLength - lowerLength) * 1.001 + 1e-4;

  let distance = targetLocal.length();
  if (distance < 1e-5) {
    // Degenerate: the target is on the shoulder. Leave the arm as it is rather
    // than dividing by zero.
    return;
  }
  alongAxis.copy(targetLocal).divideScalar(distance);
  // Clamped rather than left unreachable: an over-extended arm should stretch
  // toward the target, not snap to some fallback pose.
  distance = THREE.MathUtils.clamp(distance, minReach, maxReach);

  // Distance from the shoulder to the elbow's projection on the shoulder→target
  // line, from the standard two-triangle construction.
  const projection =
    (upperLength * upperLength - lowerLength * lowerLength + distance * distance) /
    (2 * distance);
  const heightSquared = upperLength * upperLength - projection * projection;
  const height = heightSquared > 0 ? Math.sqrt(heightSquared) : 0;

  // The elbow is displaced off that line toward the pole.
  poleComponent.copy(poleLocal).addScaledVector(alongAxis, -poleLocal.dot(alongAxis));
  if (poleComponent.lengthSq() < 1e-8) {
    // Pole is parallel to the limb; pick any perpendicular so the bend plane is
    // still defined.
    poleComponent.set(alongAxis.y, -alongAxis.x, 0);
    if (poleComponent.lengthSq() < 1e-8) poleComponent.set(0, 0, 1);
  }
  poleComponent.normalize();
  // Square to the arm's plane, the way round that folds the forearm.
  bendAxis.crossVectors(poleComponent, alongAxis);

  elbowLocal.copy(alongAxis).multiplyScalar(projection).addScaledVector(poleComponent, height);
  upperDirection.copy(elbowLocal).normalize();
  lowerDirection.copy(alongAxis).multiplyScalar(distance).sub(elbowLocal).normalize();

  // The upper arm: its own direction and its elbow's axis, both at once.
  const { restDirection, hinge } = chain;
  frame(chain.upper.quaternion, upperDirection, bendAxis);
  chain.upper.quaternion.multiply(frame(scratchQuaternion, restDirection, hinge).invert());

  // The forearm only folds, as an elbow does.
  chain.lower.quaternion.setFromAxisAngle(hinge, upperDirection.angleTo(lowerDirection));

  // What the hand still has to turn from there, and how much of that is twist
  // about the forearm.
  chain.upper.updateWorldMatrix(false, false);
  chain.lower.updateWorldMatrix(false, false);
  chain.lower.matrixWorld.decompose(unused, scratchQuaternion, unused);
  chain.hand.quaternion.copy(scratchQuaternion.invert()).multiply(handWorldQuaternion);
  const { x, y, z, w } = chain.hand.quaternion;
  const about = x * restDirection.x + y * restDirection.y + z * restDirection.z;
  let angle = 2 * Math.atan2(about, w);
  if (angle > Math.PI) angle -= 2 * Math.PI;
  else if (angle < -Math.PI) angle += 2 * Math.PI;
  twist.setFromAxisAngle(restDirection, angle * FOREARM_TWIST);
  chain.lower.quaternion.multiply(twist);
  chain.hand.quaternion.premultiply(twist.invert());
}
