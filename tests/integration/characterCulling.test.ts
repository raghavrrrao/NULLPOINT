import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as THREE from "three";

import { loadShippedFigure } from "../fixtures/characterModel.ts";
import { SCENARIOS } from "../fixtures/poseScenarios.ts";

/**
 * A character out of view is not drawn, so what decides that must hold all of
 * the body in every pose: standing, jumping, falling dead and lying.
 */
describe("the sphere a character is culled by", () => {
  for (const [name, run] of SCENARIOS) {
    if (name.includes("placeholder")) continue;
    it(`holds the whole body: ${name}`, async () => {
      let poses = 0;
      let furthest = 0;
      await run((_, character) => {
        poses += 1;
        if (poses % 6 !== 0) return;
        character.updateMatrixWorld(true);
        character.traverse((node) => {
          if (!(node instanceof THREE.SkinnedMesh)) return;
          assert.ok(node.boundingSphere !== null && node.frustumCulled);
          const point = new THREE.Vector3();
          const count = (node.geometry as THREE.BufferGeometry).getAttribute("position").count;
          for (let i = 0; i < count; i += 25) {
            node.getVertexPosition(i, point);
            furthest = Math.max(furthest, point.distanceTo(node.boundingSphere.center) / node.boundingSphere.radius);
          }
        });
      });
      assert.ok(poses > 200);
      assert.ok(furthest > 0.3 && furthest < 0.95, `a vertex at ${furthest.toFixed(2)} of the radius`);
    });
  }
});

describe("the shadow of a character", () => {
  it("is the body's: not drawn again for the eyes and eyebrows", async () => {
    const casting: string[] = [];
    const all: string[] = [];
    (await loadShippedFigure()).rig.root.traverse((node: THREE.Object3D) => {
      if (!(node instanceof THREE.SkinnedMesh)) return;
      all.push(node.name);
      if (node.castShadow) casting.push(node.name);
    });
    assert.deepEqual(casting, ["SuperHero_Male"]);
    assert.deepEqual(all.sort(), ["Eyebrows", "Eyes", "SuperHero_Male"]);
  });
});
