import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { before, describe, it } from "node:test";

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

import { IRON_VEIL, MAP01 } from "../../packages/client/src/map/index.ts";
import { PhysicsWorld } from "../../packages/client/src/physics/PhysicsWorld.ts";
import { ModelTriangles } from "../../packages/client/src/world/ModelTriangles.ts";
import { SurfaceMap, type StruckSurface } from "../../packages/client/src/world/SurfaceMap.ts";
import { addMapColliders } from "../../packages/client/src/world/mapColliders.ts";
import { createRandom } from "../../packages/shared/src/index.ts";
import { parseAssetSpec } from "../../tools/asset-pipeline/assetSpec.ts";
import { processModel } from "../../tools/asset-pipeline/processModel.ts";

/** Finding what is drawn where a shot stopped, on the maps as they are. */

const MODELS = new URL("../../assets/source/models/", import.meta.url);
const models = new Map<string, THREE.Object3D>();

before(async () => {
  for (const entry of await readdir(MODELS, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const folder = new URL(`${entry.name}/`, MODELS);
    const spec = parseAssetSpec(await readFile(new URL("asset.json", folder), "utf8"));
    const { glb } = await processModel(await readFile(new URL("model.glb", folder)), spec);
    models.set(entry.name, (await new GLTFLoader().parseAsync(new Uint8Array(glb).buffer, "")).scene);
  }
});

interface Shot {
  readonly end: THREE.Vector3;
  readonly heading: THREE.Vector3;
  readonly surface: StruckSurface | null;
  readonly faces: THREE.Vector3;
}

/** Rounds fired every way from all over the map, stopped by its collision. */
async function fire(map: typeof IRON_VEIL, count: number): Promise<Shot[]> {
  const physics = await PhysicsWorld.create();
  addMapColliders(physics, map.geometry);
  const surfaces = new SurfaceMap(map, models);
  const random = createRandom(7);
  const hit = PhysicsWorld.createRayHit();
  const shots: Shot[] = [];
  while (shots.length < count) {
    const from = new THREE.Vector3(...([map.bounds.x, map.bounds.z] as const).map(([a, b]) => a + (b - a) * random()));
    from.set(from.x, 0.3 + 2.5 * random(), from.y);
    const heading = new THREE.Vector3(random() - 0.5, (random() - 0.5) * 0.7, random() - 0.5).normalize();
    // From inside a box: nobody can stand there.
    if (physics.castRay(from, heading, 100, hit) === null || hit.distance < 0.2) continue;
    const end = new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z);
    shots.push({ end, heading, surface: surfaces.at(end, heading), faces: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z) });
  }
  physics.dispose();
  return shots;
}

describe("a model's triangles", () => {
  it("are found by a short ray as three's own raycaster finds them, and of two back to back the one it meets from the front", () => {
    const random = createRandom(11);
    let hits = 0;
    for (const [name, model] of models) {
      const triangles = new ModelTriangles(model);
      const bounds = new THREE.Box3().setFromObject(model).expandByScalar(0.2);
      const size = bounds.getSize(new THREE.Vector3());
      const caster = new THREE.Raycaster();
      caster.far = 0.6;
      for (let i = 0; i < 400; i++) {
        caster.ray.origin.set(random(), random(), random()).multiply(size).add(bounds.min);
        // Every fifth along an axis, where a ray runs down the edges of cells.
        caster.ray.direction.set(random() - 0.5, random() - 0.5, random() - 0.5).normalize();
        if (i % 5 === 0) caster.ray.direction.set(0, 0, 0).setComponent(i % 3, random() < 0.5 ? -1 : 1);
        const all = caster.intersectObject(model, true);
        const nearest = all.filter(({ distance }) => distance < (all[0]?.distance ?? 0) + 1e-6);
        const facing = nearest.find(({ face, object }) => {
          const normal = face?.normal.clone().transformDirection(object.matrixWorld);
          return normal !== undefined && normal.dot(caster.ray.direction) < 0;
        });
        const expected = facing ?? nearest[0];
        const found = triangles.nearest(caster.ray, caster.far);
        if (expected === undefined || expected.face == null) {
          assert.equal(found, null, `${name}: something where there is nothing`);
          continue;
        }
        hits += 1;
        assert.ok(found !== null, `${name}: nothing at ${expected.distance} m`);
        assert.ok(Math.abs(found.distance - expected.distance) < 1e-5, `${name}: ${found.distance} m, not ${expected.distance}`);
        assert.equal((found.mesh.material as THREE.Material).name, ((expected.object as THREE.Mesh).material as THREE.Material).name, name);
        const normal = expected.face.normal.clone().transformDirection(expected.object.matrixWorld);
        assert.ok(found.normal.angleTo(normal) < 0.01, `${name}: faces ${found.normal.toArray()}, not ${normal.toArray()}`);
      }
    }
    assert.ok(hits > 1000, `only ${hits} rays struck anything`);
  });
});

describe("what a round struck", () => {
  it("is found for every round the map stops", async () => {
    for (const map of [IRON_VEIL, MAP01]) {
      for (const { end, surface } of await fire(map, 1500)) assert.ok(surface !== null, `nothing at ${end.toArray().join(", ")} on ${map.id}`);
    }
  });

  it("has the collision's own point and facing where a box is drawn as it is", async () => {
    for (const { end, faces, surface } of await fire(MAP01, 1500)) {
      assert.ok(surface !== null && surface.solid);
      assert.equal(surface.kind, "concrete");
      assert.ok(end.distanceTo(surface.point as THREE.Vector3) < 1e-6);
      assert.ok(faces.angleTo(new THREE.Vector3().copy(surface.normal as THREE.Vector3)) < 0.01, `at ${end.toArray().join(", ")}: ${JSON.stringify(faces)} but ${JSON.stringify(surface.normal)}`);
    }
  });

  it("is on what is drawn, near where the round stopped, and faces the shooter", async () => {
    const shots = await fire(IRON_VEIL, 1500);
    const off: number[] = [];
    for (const { end, heading, surface } of shots) {
      if (surface === null || !surface.solid) continue;
      const normal = new THREE.Vector3().copy(surface.normal as THREE.Vector3);
      assert.ok(Math.abs(normal.length() - 1) < 1e-4);
      assert.ok(normal.dot(heading) < 1e-3, "marked from behind");
      off.push(end.distanceTo(surface.point as THREE.Vector3));
    }
    off.sort((a, b) => a - b);
    assert.ok(Math.max(...off) <= 0.301);
    assert.ok((off[Math.floor(off.length * 0.95)] ?? 1) < 0.12, `95 % within ${off[Math.floor(off.length * 0.95)]} m`);
    const gaps = shots.filter(({ surface }) => surface?.solid === false).length;
    assert.ok(gaps < shots.length * 0.05, `${gaps} of ${shots.length} marked nothing`);
  });

  it("is what it looks to be made of", () => {
    const surfaces = new SurfaceMap(IRON_VEIL, models);
    const top = (name: string): string | undefined => {
      const box = IRON_VEIL.geometry.find((candidate) => candidate.name === name);
      assert.ok(box !== undefined, name);
      const [x, y, z] = box.position;
      return surfaces.at({ x: x + 0.05, y: y + box.size[1] / 2, z: z + 0.05 }, { x: 0, y: -1, z: 0 })?.kind;
    };
    assert.equal(top("iv-container-low"), "metal");
    assert.equal(top("iv-generator"), "metal");
    assert.equal(top("iv-block-lane"), "concrete");
    assert.equal(top("iv-dock"), "concrete");
    const crate = IRON_VEIL.geometry.find(({ name }) => name.startsWith("iv-crate"));
    assert.equal(top(crate?.name ?? ""), "wood");
  });

  it("follows a ribbed wall, which its box does not", () => {
    const surfaces = new SurfaceMap(IRON_VEIL, models);
    const box = IRON_VEIL.geometry.find(({ name }) => name === "iv-container-low");
    assert.ok(box !== undefined);
    const [x, y, z] = box.position;
    const depths = Array.from({ length: 60 }, (_, i) => {
      const at = surfaces.at({ x: x - 1.5 + i * 0.05, y, z: z + box.size[2] / 2 }, { x: 0, y: 0, z: -1 });
      assert.ok(at !== null && at.solid);
      return at.point.z;
    });
    assert.ok(Math.max(...depths) - Math.min(...depths) > 0.01);
  });
});
