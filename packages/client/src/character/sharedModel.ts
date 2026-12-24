import * as THREE from "three";
import { clone } from "three/addons/utils/SkeletonUtils.js";

/**
 * One loaded model, drawn as many characters.
 *
 * The geometry and the textures are the model's: one copy on the GPU however
 * many characters there are. A character has its own bones, because each is
 * posed differently, and its own materials, because the local player's fade
 * (`CharacterFade`) and nobody else's does.
 */

/**
 * How far a character's body may be from where it stands at rest, in heights of
 * it, measured from its middle: enough for lying at full length from the feet,
 * arms out. A sphere, because it holds whichever way the body faces.
 */
const REACH = 1.3;
/** Parts lower than this, in heights of the body, are features of the face, whose shadow the head's covers. */
const FEATURE = 0.05;

/**
 * Sets a model up to be drawn, once, as it was loaded and before it is copied.
 *
 * Its meshes are culled by one sphere that holds the body in any pose: the
 * bounds three.js would measure are those of the pose they were measured in. And
 * they have a shadow material of their own: the renderer's is shared with
 * everything else that casts a shadow, and is set up anew at every change
 * between a body and something without bones, several times a character.
 */
export function prepareModel(model: THREE.Object3D): void {
  model.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(model, true);
  const height = bounds.max.y - bounds.min.y;
  const body = new THREE.Sphere(new THREE.Vector3(0, bounds.min.y + height / 2, 0), REACH * height);
  const shadow = new THREE.MeshDepthMaterial();
  for (const mesh of meshes(model)) {
    const part = new THREE.Box3().setFromObject(mesh, true);
    mesh.castShadow = part.max.y - part.min.y > FEATURE * height;
    mesh.receiveShadow = true;
    if (!(mesh instanceof THREE.SkinnedMesh)) continue;
    mesh.boundingSphere = body.clone().applyMatrix4(mesh.matrixWorld.clone().invert());
    mesh.customDepthMaterial = shadow;
  }
}

/** A character's own copy of `model`, sharing its geometry and textures. */
export function copyModel(model: THREE.Object3D): THREE.Object3D {
  const copy = clone(model);

  // `clone` gives every mesh a skeleton of its own. Where the model's meshes
  // share one, so do the copy's: the bone matrices are then worked out and
  // uploaded once a character, not once a mesh.
  const originals = skinnedMeshes(model);
  const skeletons = new Map<THREE.Skeleton, THREE.Skeleton>();
  for (const [i, mesh] of skinnedMeshes(copy).entries()) {
    const original = originals[i];
    if (original === undefined) continue;
    // The one thing about a mesh that three.js does not copy.
    mesh.customDepthMaterial = original.customDepthMaterial;
    const shared = skeletons.get(original.skeleton);
    if (shared === undefined) skeletons.set(original.skeleton, mesh.skeleton);
    else mesh.bind(shared, mesh.bindMatrix);
  }

  const materials = new Map<THREE.Material, THREE.Material>();
  const own = (material: THREE.Material): THREE.Material => {
    const existing = materials.get(material);
    if (existing !== undefined) return existing;
    const created = material.clone();
    materials.set(material, created);
    return created;
  };
  for (const mesh of meshes(copy)) {
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(own) : own(mesh.material);
  }
  return copy;
}

/** Frees what is a character's own, and leaves the model to the others. */
export function disposeCopy(copy: THREE.Object3D): void {
  for (const mesh of meshes(copy)) {
    for (const material of materialsOf(mesh)) material.dispose();
    if (mesh instanceof THREE.SkinnedMesh) mesh.skeleton.dispose();
  }
}

/** Frees the model itself. Only once no copy of it is drawn any more. */
export function disposeModel(model: THREE.Object3D): void {
  for (const mesh of meshes(model)) {
    mesh.geometry.dispose();
    mesh.customDepthMaterial?.dispose();
    for (const material of materialsOf(mesh)) {
      // Disposing a material leaves its textures on the GPU.
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose();
      material.dispose();
    }
  }
}

function meshes(root: THREE.Object3D): THREE.Mesh[] {
  const found: THREE.Mesh[] = [];
  root.traverse((node) => {
    if (node instanceof THREE.Mesh) found.push(node);
  });
  return found;
}

function skinnedMeshes(root: THREE.Object3D): THREE.SkinnedMesh[] {
  return meshes(root).filter((mesh) => mesh instanceof THREE.SkinnedMesh);
}

function materialsOf(mesh: THREE.Mesh): THREE.Material[] {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material];
}
