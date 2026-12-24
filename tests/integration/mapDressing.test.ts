import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { before, describe, it } from "node:test";

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

import { IRON_VEIL, MAP01, TRAINING_MAP, type MapDefinition } from "../../packages/client/src/map/index.ts";
import type { Placement } from "../../packages/client/src/map/types.ts";
import { PhysicsWorld } from "../../packages/client/src/physics/PhysicsWorld.ts";
import { DamageableRegistry } from "../../packages/client/src/combat/DamageableRegistry.ts";
import { Arena } from "../../packages/client/src/world/Arena.ts";
import { MapDressing } from "../../packages/client/src/world/MapDressing.ts";
import { addMapColliders } from "../../packages/client/src/world/mapColliders.ts";
import { MAP_MATERIALS } from "../../packages/client/src/world/mapMaterials.ts";
import { PLAYER_CONFIG, type ArenaBox } from "../../packages/shared/src/index.ts";
import { parseAssetSpec } from "../../tools/asset-pipeline/assetSpec.ts";
import { processModel, type AssetManifest } from "../../tools/asset-pipeline/processModel.ts";

/**
 * What is drawn against what is solid.
 *
 * The models are only looks and the boxes only collision, so nothing but these
 * tests holds one to the other.
 */

const ASSETS = new URL("../../assets/", import.meta.url);
/** How far what is seen may be from what stops a player or a round, m. */
const FIT = 0.05;
const MAPS: readonly MapDefinition[] = [MAP01, TRAINING_MAP, IRON_VEIL];

interface Built {
  readonly manifest: AssetManifest;
  readonly scene: THREE.Object3D;
}
const built = new Map<string, Built>();

/** The committed model as the game gets it, made here so the test needs no build first. */
async function build(slug: string): Promise<Built> {
  const folder = new URL(`source/models/${slug}/`, ASSETS);
  const spec = parseAssetSpec(await readFile(new URL("asset.json", folder), "utf8"));
  const { glb, manifest } = await processModel(await readFile(new URL("model.glb", folder)), spec);
  const bytes = new Uint8Array(glb).buffer;
  return { manifest, scene: (await new GLTFLoader().parseAsync(bytes, "")).scene };
}

const scenes = (): Map<string, THREE.Object3D> => new Map([...built].map(([slug, { scene }]) => [slug, scene]));

function coveredBoxes(map: MapDefinition, placement: Placement): ArenaBox[] {
  return placement.covers.map((name) => {
    const box = map.geometry.find((candidate) => candidate.name === name);
    assert.ok(box !== undefined, `${placement.model} covers "${name}", which ${map.id} does not have`);
    assert.equal(box.rotation, undefined, `${name} is turned; nothing can cover it yet`);
    return box;
  });
}

before(async () => {
  for (const entry of await readdir(new URL("source/models/", ASSETS), { withFileTypes: true })) {
    if (entry.isDirectory()) built.set(entry.name, await build(entry.name));
  }
});

describe("the models", () => {
  it("have their manifests up to date", async () => {
    assert.ok(built.size > 0);
    for (const [slug, { manifest }] of built) {
      const recorded: unknown = JSON.parse(await readFile(new URL(`manifest/${slug}.json`, ASSETS), "utf8"));
      assert.deepEqual(recorded, manifest, `${slug}: run npm run assets`);
    }
  });

  it("load in three.js at the size on record", () => {
    for (const [slug, { manifest, scene }] of built) {
      const { min, max } = new THREE.Box3().setFromObject(scene, true);
      for (const [axis, value] of [...min.toArray(), ...max.toArray()].entries()) {
        const wanted = [...manifest.min, ...manifest.max][axis] ?? Number.NaN;
        assert.ok(Math.abs(value - wanted) < 0.001, `${slug}: ${value} for ${wanted}`);
      }
    }
  });
});

for (const map of MAPS) {
  describe(`the models of ${map.id}`, () => {
    it("are solid exactly where they stand for something solid", () => {
      for (const placement of map.placements) {
        const model = built.get(placement.model);
        assert.ok(model !== undefined, `no model "${placement.model}"`);
        assert.equal(placement.covers.length > 0, model.manifest.solid, `${placement.model} at ${placement.position.join(", ")}`);
      }
      const covered = map.placements.flatMap((placement) => placement.covers);
      assert.equal(new Set(covered).size, covered.length, "a box is covered twice");
    });

    it("add nothing solid", async () => {
      const colliders = async (placements: readonly Placement[]): Promise<number> => {
        const physics = await PhysicsWorld.create();
        const arena = new Arena(physics, new DamageableRegistry(), { ...map, placements }, scenes());
        const count = physics.world.colliders.len();
        arena.dispose();
        physics.dispose();
        return count;
      };
      const bare = await colliders([]);
      assert.ok(bare >= map.geometry.length);
      assert.equal(await colliders(map.placements), bare);
      const more = { model: "crate", position: [0, 0, 0], yaw: 0, covers: [] } as const;
      assert.equal(await colliders([...map.placements, more]), bare);
    });

    it("fill the boxes they cover, to 5 cm", () => {
      for (const placement of map.placements) {
        const boxes = coveredBoxes(map, placement);
        if (boxes.length === 0) continue;
        const solid = new THREE.Box3();
        for (const { position, size } of boxes) {
          solid.union(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...position), new THREE.Vector3(...size)));
        }
        const drawn = new THREE.Box3().setFromObject(new MapDressing([placement], scenes()).group, true);
        for (const side of ["min", "max"] as const) {
          for (const axis of ["x", "y", "z"] as const) {
            const gap = Math.abs(drawn[side][axis] - solid[side][axis]);
            assert.ok(gap <= FIT, `${placement.covers.join(", ")}: ${side} ${axis} is ${(gap * 100).toFixed(1)} cm out`);
          }
        }
      }
    });

    it("are seen where a round stops, from every side", async () => {
      const physics = await PhysicsWorld.create();
      addMapColliders(physics, map.geometry);
      physics.syncColliders();
      for (const placement of map.placements) {
        for (const { name, position, size } of coveredBoxes(map, placement)) {
          const dressing = new MapDressing([placement], scenes());
          dressing.group.updateMatrixWorld(true);
          let rays = 0;
          // Some boxes are half hidden by others, as a step is, and take longer to be reached a hundred times.
          for (let i = 0; i < 400 || (rays <= 100 && i < 2000); i++) {
            // Level rounds from all round the box, over its whole height and most of its width.
            const angle = i * 2.399963;
            const [along, up] = [((i * 0.618034) % 1) - 0.5, ((i * 0.7548777) % 1) - 0.5];
            const reach = Math.max(size[0], size[2]);
            const direction = new THREE.Vector3(-Math.cos(angle), 0, -Math.sin(angle));
            const origin = new THREE.Vector3(...position)
              .addScaledVector(direction, -reach)
              .add(new THREE.Vector3(-direction.z, 0, direction.x).multiplyScalar(along * reach * 0.9));
            origin.y += up * size[1] * 0.96;
            const stop = physics.castRay(origin, direction, reach, PhysicsWorld.createRayHit());
            // Looked for further on too: a round that grazes a wall is a long way along it before it is 5 cm deep.
            const seen = new THREE.Raycaster(origin, direction, 0, 2 * reach).intersectObject(dressing.group)[0];
            // Another of the map's boxes may be nearer than this one.
            if (stop === null || !onBox(stop.point, position, size)) continue;
            rays += 1;
            assert.ok(seen !== undefined, `${name}: a round stops in the air`);
            // Across the surface: a slanting ray runs further inside a groove than the groove is deep.
            const depth = Math.abs(new THREE.Vector3(stop.normal.x, stop.normal.y, stop.normal.z).dot(direction)) * (seen.distance - stop.distance);
            assert.ok(Math.abs(depth) <= FIT, `${name}: a round stops ${(depth * 100).toFixed(1)} cm from what is seen`);
          }
          assert.ok(rays > 100, `${name}: only ${rays} rounds reached it`);
          dressing.dispose();
        }
      }
      physics.dispose();
    });
  });
}

function onBox(point: Readonly<{ x: number; y: number; z: number }>, at: ArenaBox["position"], size: ArenaBox["size"]): boolean {
  return [point.x, point.y, point.z].every((value, axis) => Math.abs(value - (at[axis] ?? 0)) <= (size[axis] ?? 0) / 2 + 0.001);
}

describe("IRON VEIL's looks", () => {
  it("leave no box in flat grey", () => {
    const covered = new Set(IRON_VEIL.placements.flatMap(({ covers }) => covers));
    const finishes = IRON_VEIL.finishes ?? {};
    assert.deepEqual(IRON_VEIL.geometry.map(({ name }) => name).filter((name) => !covered.has(name) && !(name in finishes)), []);
    for (const [name, material] of Object.entries(finishes)) {
      assert.ok(IRON_VEIL.geometry.some((box) => box.name === name) && !covered.has(name), `${name} is no box to finish`);
      // A box has no vertex colours, and would be drawn black by a material that wants them.
      assert.equal(MAP_MATERIALS[material]?.vertexColours, false, `${name}: ${material}`);
    }
  });

  it("have nothing within a player's reach that is not solid", () => {
    const reach = PLAYER_CONFIG.standHeight + 1.27;
    const { x: [west, east], z: [north, south] } = IRON_VEIL.bounds;
    const floors = IRON_VEIL.geometry.filter((box) => box.surface === "floor");
    for (const placement of IRON_VEIL.placements.filter(({ covers }) => covers.length === 0)) {
      const { min, max } = new THREE.Box3().setFromObject(new MapDressing([placement], scenes()).group, true);
      if (max.x <= west || min.x >= east || max.z <= north || min.z >= south) continue;
      const under = floors.filter(({ position, size }) => [0, 2].every((axis) => {
        const [low, high] = axis === 0 ? [min.x, max.x] : [min.z, max.z];
        return low < (position[axis] ?? 0) + (size[axis] ?? 0) / 2 && high > (position[axis] ?? 0) - (size[axis] ?? 0) / 2;
      }));
      const floor = Math.max(...under.map(({ position, size }) => position[1] + size[1] / 2));
      assert.ok(min.y - floor >= reach, `${placement.model} at ${placement.position.join(", ")} hangs ${(min.y - floor).toFixed(2)} m up`);
    }
    for (const { name, position, size } of IRON_VEIL.decor) assert.ok(size[1] <= 0.02 || position[1] + size[1] / 2 < 0, name);
  });

  it("give each copy the colour it asks for, and the others none", () => {
    const plain = { model: "crate", position: [1, 0, 1], yaw: 0, covers: ["a"] } as const;
    const own = colours(new MapDressing([plain], scenes()));
    const both = colours(new MapDressing([plain, { ...plain, position: [4, 0, 1], covers: ["b"], tint: 0xff8000 }], scenes()));
    const tint = new THREE.Color(0xff8000);
    assert.deepEqual(both.slice(0, own.length), own);
    assert.equal(both.length, 2 * own.length);
    for (const [i, channel] of own.entries()) {
      const wanted = channel * ([tint.r, tint.g, tint.b][i % 3] ?? 0);
      assert.ok(Math.abs((both[own.length + i] ?? Number.NaN) - wanted) < 1e-6);
    }
  });
});

/** The vertex colours of a dressing of one mesh. */
function colours(dressing: MapDressing): number[] {
  const [mesh] = dressing.group.children;
  assert.ok(mesh instanceof THREE.Mesh);
  return [...(mesh.geometry as THREE.BufferGeometry).getAttribute("color").array];
}

describe("a map's dressing", () => {
  const crate = (x: number, z: number, covers: readonly string[] = [`box ${x} ${z}`]): Placement => ({
    model: "crate",
    position: [x, 0, z],
    yaw: 0,
    covers,
  });

  it("draws all the copies in a zone at once, and other zones apart", () => {
    const dressing = new MapDressing([crate(1, 1), crate(5, 5), crate(9, 1), crate(-25, 1)], scenes());
    const one = new MapDressing([crate(1, 1)], scenes());
    const vertices = ({ group }: MapDressing): number[] =>
      group.children.map((mesh) => (mesh instanceof THREE.Mesh ? (mesh.geometry as THREE.BufferGeometry).getAttribute("position").count : 0));
    const [single = Number.NaN] = vertices(one);
    assert.deepEqual(vertices(dressing).sort((a, b) => a - b), [single, 3 * single]);
    const materials = new Set(dressing.group.children.map((mesh) => (mesh instanceof THREE.Mesh ? mesh.material : null)));
    assert.equal(materials.size, 1);
  });

  it("draws different models of one material at once", () => {
    const near = [crate(1, 1), { ...crate(5, 5), model: "pallet-stack" }, { ...crate(9, 9), model: "container" }];
    // The first two are "painted", the third "painted-steel".
    assert.equal(new MapDressing(near, scenes()).group.children.length, 2);
  });

  it("puts every triangle where the model has it, turned and moved", () => {
    for (const map of MAPS) {
      const drawn = new MapDressing(map.placements, scenes()).group;
      const wanted: string[] = [];
      for (const { model, position, yaw } of map.placements) {
        const copy = built.get(model)?.scene.clone();
        assert.ok(copy !== undefined);
        const stand = new THREE.Group().add(copy);
        stand.position.set(...position);
        stand.rotation.y = yaw + Math.PI;
        stand.updateMatrixWorld(true);
        wanted.push(...surface(stand));
      }
      assert.deepEqual(surface(drawn).sort(), wanted.sort(), map.id);
    }
  });

  it("leaves a box to be drawn if its model did not load", () => {
    const dressing = new MapDressing([crate(1, 1, ["here"]), { ...crate(5, 5, ["there"]), model: "missing" }], scenes());
    assert.equal(dressing.covers("here"), true);
    assert.equal(dressing.covers("there"), false);
    assert.equal(dressing.group.children.length, 1);
  });
});

/** Every triangle's middle and facing under `root`, to the centimetre and the tenth, in world coordinates. */
function surface(root: THREE.Object3D): string[] {
  const found: string[] = [];
  root.updateMatrixWorld(true);
  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const geometry = node.geometry as THREE.BufferGeometry;
    const [position, normal] = [geometry.getAttribute("position"), geometry.getAttribute("normal")];
    const turn = new THREE.Matrix3().getNormalMatrix(node.matrixWorld);
    const count = geometry.index?.count ?? position.count;
    for (let i = 0; i < count; i += 3) {
      const [middle, facing] = [new THREE.Vector3(), new THREE.Vector3()];
      for (let corner = i; corner < i + 3; corner++) {
        const at = geometry.index?.getX(corner) ?? corner;
        middle.add(new THREE.Vector3().fromBufferAttribute(position, at).applyMatrix4(node.matrixWorld).divideScalar(3));
        facing.add(new THREE.Vector3().fromBufferAttribute(normal, at).applyMatrix3(turn).normalize().divideScalar(3));
      }
      found.push([...middle.toArray().map((v) => Math.round(v * 100)), ...facing.toArray().map((v) => Math.round(v * 10))].map((v) => v + 0).join(" "));
    }
  });
  return found;
}
