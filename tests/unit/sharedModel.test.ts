import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as THREE from "three";

import { copyModel, disposeCopy, disposeModel, prepareModel } from "../../packages/client/src/character/sharedModel.ts";

/** Two skinned meshes on one skeleton, one textured material each: the shape of the shipped character. */
function createModel() {
  const bones = [new THREE.Bone(), new THREE.Bone()] as const;
  bones[0].name = "hips";
  bones[1].name = "spine";
  bones[0].add(bones[1]);
  const skeleton = new THREE.Skeleton([...bones]);
  const scene = new THREE.Group();
  scene.add(bones[0]);
  const textures = [new THREE.Texture(), new THREE.Texture()] as const;
  const meshes = textures.map((map) => {
    const geometry = new THREE.BoxGeometry();
    const vertices = geometry.getAttribute("position").count;
    geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Uint16Array(4 * vertices), 4));
    geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(Array.from({ length: 4 * vertices }, (_, i) => (i % 4 === 0 ? 1 : 0)), 4));
    const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({ map }));
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    mesh.bind(skeleton);
    scene.add(mesh);
    return mesh;
  });
  return { scene, meshes, textures };
}

function skinned(root: THREE.Object3D) {
  const found: { mesh: THREE.SkinnedMesh; material: THREE.MeshStandardMaterial }[] = [];
  root.traverse((node) => {
    if (!(node instanceof THREE.SkinnedMesh)) return;
    assert.ok(node.material instanceof THREE.MeshStandardMaterial);
    found.push({ mesh: node, material: node.material });
  });
  return found;
}

/** Names of the resources freed while `act` runs. */
function freed(resources: Readonly<Record<string, THREE.EventDispatcher<{ dispose: object }>>>, act: () => void): string[] {
  const names: string[] = [];
  for (const [name, resource] of Object.entries(resources)) resource.addEventListener("dispose", () => names.push(name));
  act();
  return names.sort();
}

describe("characters made from one model", () => {
  it("share its geometry and textures", () => {
    const { scene, meshes, textures } = createModel();
    for (const copy of [copyModel(scene), copyModel(scene)]) {
      const parts = skinned(copy);
      assert.equal(parts.length, 2);
      for (const [i, { mesh, material }] of parts.entries()) {
        assert.equal(mesh.geometry, meshes[i]?.geometry);
        assert.equal(material.map, textures[i]);
        assert.ok(mesh.castShadow && !mesh.frustumCulled, "drawn as the model was set up to be");
      }
    }
  });

  it("share a shadow material that nothing else uses", () => {
    const { scene, meshes } = createModel();
    prepareModel(scene);
    const shadow = meshes[0]?.customDepthMaterial;
    assert.ok(shadow instanceof THREE.MeshDepthMaterial);
    for (const { mesh } of [...skinned(copyModel(scene)), ...skinned(copyModel(scene))]) assert.equal(mesh.customDepthMaterial, shadow);
    assert.deepEqual(freed({ shadow }, () => disposeModel(scene)), ["shadow", "shadow"]);
  });

  it("fade alone: each has its own materials", () => {
    const { scene, meshes } = createModel();
    const [mine, theirs] = [copyModel(scene), copyModel(scene)];
    for (const { material } of skinned(mine)) material.opacity = 0.2;
    for (const { material } of skinned(theirs)) assert.equal(material.opacity, 1);
    for (const mesh of meshes) assert.equal(mesh.material.opacity, 1);
  });

  it("move alone: each has its own bones, one skeleton for all its meshes", () => {
    const { scene } = createModel();
    const [mine, theirs] = [copyModel(scene), copyModel(scene)];
    const skeletons = new Set(skinned(mine).map(({ mesh }) => mesh.skeleton));
    assert.equal(skeletons.size, 1);
    const spine = mine.getObjectByName("spine");
    assert.ok(spine !== undefined);
    assert.ok([...skeletons].every(({ bones }) => bones.includes(spine as THREE.Bone)), "skinned to the copy's own bones");
    spine.position.y = 3;
    assert.equal(theirs.getObjectByName("spine")?.position.y, 0);
    assert.equal(scene.getObjectByName("spine")?.position.y, 0);
  });

  it("leave without taking the model with them", () => {
    const { scene, meshes, textures } = createModel();
    const copy = copyModel(scene);
    const [first, second] = skinned(copy);
    const [a, b] = meshes;
    assert.ok(first !== undefined && second !== undefined && a !== undefined && b !== undefined);
    const shared = { geometryA: a.geometry, geometryB: b.geometry, textureA: textures[0], textureB: textures[1] };
    const own = { materialA: first.material, materialB: second.material };
    assert.deepEqual(freed({ ...shared, ...own }, () => disposeCopy(copy)), ["materialA", "materialB"]);
    assert.deepEqual(new Set(freed(shared, () => disposeModel(scene))), new Set(Object.keys(shared)));
  });
});
