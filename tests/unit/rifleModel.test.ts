import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as THREE from "three";

import { RIFLE_PARTS, createRifleModel } from "../../packages/client/src/combat/RifleModel.ts";
import { ASSAULT_RIFLE } from "../../packages/shared/src/index.ts";

function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const found: THREE.Mesh[] = [];
  root.traverse((node) => {
    if (node instanceof THREE.Mesh) found.push(node);
  });
  return found;
}

describe("the rifle", () => {
  it("is one mesh with one material, so one draw call and one for its shadow", () => {
    const [mesh, ...more] = meshesOf(createRifleModel().root);
    assert.ok(mesh !== undefined);
    assert.equal(more.length, 0);
    assert.equal(Array.isArray(mesh.material), false);
    assert.equal(mesh.castShadow, true);
  });

  it("has every part where it is laid out, and the muzzle where shots start", () => {
    const rifle = createRifleModel();
    const drawn = new THREE.Box3().setFromObject(rifle.root, true);
    const wanted = new THREE.Box3();
    for (const { position, size } of RIFLE_PARTS) {
      wanted.union(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...position), new THREE.Vector3(...size)));
    }
    assert.ok(drawn.min.distanceTo(wanted.min) < 1e-6 && drawn.max.distanceTo(wanted.max) < 1e-6);
    assert.deepEqual(rifle.muzzle.position.toArray(), [...ASSAULT_RIFLE.muzzleOffset]);
  });

  it("frees what it holds", () => {
    const rifle = createRifleModel();
    const [mesh] = meshesOf(rifle.root);
    assert.ok(mesh !== undefined && !Array.isArray(mesh.material));
    let freed = 0;
    mesh.geometry.addEventListener("dispose", () => (freed += 1));
    mesh.material.addEventListener("dispose", () => (freed += 1));
    rifle.dispose();
    assert.equal(freed, 2);
  });
});
