import * as THREE from "three";

import { BoneName, type HumanoidRig } from "./rig.ts";

/**
 * Where a drawn character's body is, measured off the posed mesh — what the
 * hit volumes are checked against (assumption A-16). Development measurement:
 * it walks every skinned vertex, so it is never called per frame.
 */

/** A point relative to the feet, in the body's frame: height, ahead of the facing, and to its right, m. */
export interface BodyPoint {
  readonly up: number;
  readonly forward: number;
  readonly right: number;
}

export interface BodyLandmarks {
  /** Centre of the head mesh's bounds. */
  readonly headCentre: BodyPoint;
  /** Top of the head mesh. */
  readonly headTop: number;
  /** The head mesh's world bounds: height, and the larger horizontal extent, m. */
  readonly headSize: { readonly height: number; readonly across: number };
  /** The neck: the head bone's joint, at the base of the skull. */
  readonly neck: BodyPoint;
  readonly chest: BodyPoint;
  readonly spine: BodyPoint;
  readonly hips: BodyPoint;
}

const scratch = {
  feet: new THREE.Vector3(),
  forward: new THREE.Vector3(),
  rightAxis: new THREE.Vector3(),
  quaternion: new THREE.Quaternion(),
  vertex: new THREE.Vector3(),
  point: new THREE.Vector3(),
};

/**
 * Measures `rig` as drawn under `frame`, whose origin is the feet and whose −Z
 * is the facing (`CLAUDE.md` §5). Returns `null` when no skinned vertex follows
 * the head bone — a character whose head cannot be found.
 */
export function measureBodyLandmarks(frame: THREE.Object3D, rig: HumanoidRig): BodyLandmarks | null {
  frame.updateWorldMatrix(true, true);
  const feet = frame.getWorldPosition(scratch.feet);
  const turn = frame.getWorldQuaternion(scratch.quaternion);
  const forward = scratch.forward.set(0, 0, -1).applyQuaternion(turn);
  const rightAxis = scratch.rightAxis.set(1, 0, 0).applyQuaternion(turn);
  const relative = (world: THREE.Vector3): BodyPoint => {
    const d = scratch.point.copy(world).sub(feet);
    return { up: d.y, forward: d.dot(forward), right: d.dot(rightAxis) };
  };
  const joint = (name: BoneName): BodyPoint => relative(rig.bones[name].getWorldPosition(new THREE.Vector3()));

  const head = headBounds(rig);
  if (head === null) return null;
  return {
    headCentre: relative(head.getCenter(new THREE.Vector3())),
    headTop: head.max.y - feet.y,
    headSize: { height: head.max.y - head.min.y, across: Math.max(head.max.x - head.min.x, head.max.z - head.min.z) },
    neck: joint(BoneName.Head),
    chest: joint(BoneName.Chest),
    spine: joint(BoneName.Spine),
    hips: joint(BoneName.Hips),
  };
}

const DOWN = new THREE.Vector3(0, -1, 0);
const scratchShoulder = new THREE.Vector3();
const scratchElbow = new THREE.Vector3();
const scratchRoot = new THREE.Quaternion();

/**
 * Each upper arm's angle from straight down, in the character's own frame,
 * degrees: about 90 in a T-pose, near 0 hanging, between for a rifle carry.
 * Development measurement, the same for the local player and a remote one.
 */
export function armAnglesFromDown(rig: HumanoidRig): { left: number; right: number } {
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

/** World bounds of every skinned vertex whose heaviest bone is the head or below it. */
function headBounds(rig: HumanoidRig): THREE.Box3 | null {
  const headBone = rig.bones[BoneName.Head];
  const bounds = new THREE.Box3();
  rig.root.traverse((object) => {
    if (!(object instanceof THREE.SkinnedMesh)) return;
    const mesh: THREE.SkinnedMesh = object;
    const headIndices = new Set<number>();
    mesh.skeleton.bones.forEach((bone, index) => {
      if (isWithin(bone, headBone)) headIndices.add(index);
    });
    if (headIndices.size === 0) return;
    const skinIndex = mesh.geometry.getAttribute("skinIndex");
    const skinWeight = mesh.geometry.getAttribute("skinWeight");
    const count = mesh.geometry.getAttribute("position").count;
    for (let i = 0; i < count; i++) {
      if (!headIndices.has(heaviestBone(skinIndex, skinWeight, i))) continue;
      mesh.getVertexPosition(i, scratch.vertex);
      bounds.expandByPoint(scratch.vertex.applyMatrix4(mesh.matrixWorld));
    }
  });
  return bounds.isEmpty() ? null : bounds;
}

function heaviestBone(
  skinIndex: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  skinWeight: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  vertex: number,
): number {
  let best = -1;
  let bestWeight = 0;
  for (let k = 0; k < 4; k++) {
    const weight = skinWeight.getComponent(vertex, k);
    if (weight > bestWeight) {
      bestWeight = weight;
      best = skinIndex.getComponent(vertex, k);
    }
  }
  return best;
}

function isWithin(object: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  for (let at: THREE.Object3D | null = object; at !== null; at = at.parent) {
    if (at === ancestor) return true;
  }
  return false;
}
