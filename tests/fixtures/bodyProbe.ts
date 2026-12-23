import * as THREE from "three";

import { BoneName } from "../../packages/client/src/character/rig.ts";
import type { Figure } from "./characterModel.ts";

/**
 * Where a drawn body lies, read off its skin and its joints in the world.
 *
 * Nothing here knows how the game poses a death: it only looks at the result.
 */

/** Every how many vertices the skin is sampled. The lowest point moves by under 2 mm for it. */
const STRIDE = 5;

export interface BodyExtent {
  /** Lowest and highest skin, m. */
  readonly bottom: number;
  readonly top: number;
}

/** The skin's extent, m above the world's floor. */
export function skinExtent({ rig }: Figure): BodyExtent {
  let bottom = Number.POSITIVE_INFINITY;
  let top = Number.NEGATIVE_INFINITY;
  const vertex = new THREE.Vector3();
  rig.root.traverse((object) => {
    if (!(object instanceof THREE.SkinnedMesh)) return;
    const mesh: THREE.SkinnedMesh = object;
    const count = mesh.geometry.getAttribute("position").count;
    for (let i = 0; i < count; i += STRIDE) {
      const { y } = mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld);
      bottom = Math.min(bottom, y);
      top = Math.max(top, y);
    }
  });
  return { bottom, top };
}

/** The lowest corner of the rifle, m above the world's floor. */
export function rifleBottom({ rifle }: Figure): number {
  return new THREE.Box3().setFromObject(rifle.root, true).min.y;
}

/** Every joint in the world: two bodies in the same pose have the same. */
export function joints(figure: Figure): Map<BoneName, THREE.Vector3> {
  return new Map(Object.values(BoneName).map((name) => [name, figure.joint(name)]));
}

/** The furthest any joint is from the other body's, m. */
export function apart(a: ReadonlyMap<BoneName, THREE.Vector3>, b: ReadonlyMap<BoneName, THREE.Vector3>): number {
  let most = 0;
  for (const [name, at] of a) most = Math.max(most, at.distanceTo(b.get(name) ?? at));
  return most;
}

/** The most any of `names` is turned from the other body's within its own limb, degrees. Joints alone miss a bent foot. */
export function twisted(a: Figure, b: Figure, names: readonly BoneName[] = Object.values(BoneName)): number {
  return Math.max(...names.map((name) => THREE.MathUtils.radToDeg(a.rig.bones[name].quaternion.angleTo(b.rig.bones[name].quaternion))));
}

/** From the pelvis to the head: which way a body lies, or stands. */
export function spine(figure: Figure): THREE.Vector3 {
  return figure.joint(BoneName.Head).sub(figure.joint(BoneName.Hips)).normalize();
}
