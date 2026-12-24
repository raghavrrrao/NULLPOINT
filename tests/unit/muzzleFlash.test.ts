import assert from "node:assert/strict";
import { before, after, describe, it } from "node:test";

import * as THREE from "three";

import { MuzzleFlashes } from "../../packages/client/src/combat/MuzzleFlash.ts";

const FLASH = 0.045;

/** The glow's picture is drawn on a canvas, which Node has none of; without a context it stays blank. */
before(() => {
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: () => ({ width: 0, height: 0, getContext: () => null }) },
  });
});
after(() => {
  Reflect.deleteProperty(globalThis, "document");
});

function rifle(at: THREE.Vector3): { body: THREE.Group; muzzle: THREE.Object3D } {
  const body = new THREE.Group();
  const muzzle = new THREE.Object3D();
  body.position.copy(at);
  body.rotation.y = 0.7;
  muzzle.position.set(0, 0, -0.5);
  body.add(muzzle);
  return { body, muzzle };
}

function meshes(flashes: MuzzleFlashes): THREE.InstancedMesh[] {
  return flashes.group.children.filter((child): child is THREE.InstancedMesh => child instanceof THREE.InstancedMesh);
}

function at(mesh: THREE.InstancedMesh, index: number): THREE.Vector3 {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(index, matrix);
  return new THREE.Vector3().setFromMatrixPosition(matrix);
}

describe("muzzle flashes", () => {
  it("are two draws however many fire, and none when nobody does", () => {
    const flashes = new MuzzleFlashes();
    const all = Array.from({ length: 8 }, (_, i) => flashes.add(rifle(new THREE.Vector3(i, 1, 0)).muzzle));
    flashes.place();
    assert.ok(meshes(flashes).every(({ visible, count }) => !visible && count === 1), "hidden, with one to draw ahead of time");
    for (const flash of all) flash.trigger(FLASH);
    flashes.place();
    assert.equal(meshes(flashes).length, 2);
    assert.ok(meshes(flashes).every(({ visible, count }) => visible && count === 8));
    for (const flash of all) flash.update(FLASH);
    flashes.place();
    assert.ok(meshes(flashes).every(({ visible }) => !visible));
    assert.ok(all.every(({ isVisible, triggerCount }) => !isVisible && triggerCount === 1));
  });

  it("are where the rifle is now, not where it was when it fired", () => {
    const flashes = new MuzzleFlashes();
    const { body, muzzle } = rifle(new THREE.Vector3(3, 1, 2));
    const flash = flashes.add(muzzle);
    flash.trigger(FLASH);
    body.position.x += 5;
    flashes.place();
    const tip = muzzle.getWorldPosition(new THREE.Vector3());
    const [cone, glow] = meshes(flashes);
    assert.ok(cone !== undefined && glow !== undefined);
    assert.ok(at(glow, 0).distanceTo(tip) < 1e-5);
    // Ahead of the tip, along the barrel.
    const ahead = new THREE.Vector3(0, 0, -0.11).applyQuaternion(body.quaternion).add(tip);
    assert.ok(at(cone, 0).distanceTo(ahead) < 1e-5);
  });

  it("fade over their time, each its own", () => {
    const flashes = new MuzzleFlashes();
    const [first, second] = [flashes.add(rifle(new THREE.Vector3()).muzzle), flashes.add(rifle(new THREE.Vector3(1, 0, 0)).muzzle)];
    first.trigger(FLASH);
    first.update(FLASH / 2);
    second.trigger(FLASH);
    flashes.place();
    const strength = meshes(flashes)[0]?.geometry.getAttribute("strength");
    assert.ok(Math.abs((strength?.getX(0) ?? 0) - 0.5) < 1e-6);
    assert.equal(strength?.getX(1), 1);
  });

  it("are not drawn for a rifle that is hidden, or gone", () => {
    const flashes = new MuzzleFlashes();
    const [hidden, gone] = [rifle(new THREE.Vector3()), rifle(new THREE.Vector3())];
    const [a, b] = [flashes.add(hidden.muzzle), flashes.add(gone.muzzle)];
    a.trigger(FLASH);
    b.trigger(FLASH);
    hidden.body.visible = false;
    flashes.remove(b);
    flashes.place();
    assert.ok(meshes(flashes).every(({ visible }) => !visible));
  });
});
