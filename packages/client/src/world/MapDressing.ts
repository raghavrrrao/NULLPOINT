import * as THREE from "three";

import type { Placement } from "../map/types.ts";
import { MaterialLibrary } from "./MaterialLibrary.ts";
import { mergeStatic, type StaticPart } from "./mergeStatic.ts";

/** Side of the squares a map is drawn in, m. Whole meshes are culled, so one must not span the map. */
const ZONE = 20;

/** Everything of one material in one zone, which is drawn together. */
interface Batch {
  readonly material: string;
  readonly solid: boolean;
  readonly parts: StaticPart[];
}

/**
 * A map's placed models.
 *
 * Only looks: collision stays with the map's boxes, and nothing here is ever
 * given the physics world. Nothing in it moves, so all of one material in one
 * zone is one mesh and one draw call, however many models and copies stand
 * there. Script time follows the number of draw calls, and is what is short.
 */
export class MapDressing {
  readonly group = new THREE.Group();
  private readonly covered = new Set<string>();
  private readonly materials: MaterialLibrary;
  private readonly geometries: THREE.BufferGeometry[] = [];

  /**
   * @param models The loaded models by slug. A placement whose model is not among them is not drawn and covers nothing.
   * @param materials The map's, and its owner's to dispose of.
   */
  constructor(
    placements: readonly Placement[],
    models: ReadonlyMap<string, THREE.Object3D>,
    materials: MaterialLibrary = new MaterialLibrary(),
  ) {
    this.materials = materials;
    this.group.name = "dressing";
    const batches = new Map<string, Batch>();
    for (const placement of placements) {
      const model = models.get(placement.model);
      if (model === undefined) continue;
      for (const name of placement.covers) this.covered.add(name);
      const solid = placement.covers.length > 0;
      const [x, , z] = placement.position;
      const zone = `${Math.floor(x / ZONE)} ${Math.floor(z / ZONE)}`;
      const at = placementMatrix(placement);
      model.updateMatrixWorld(true);
      model.traverse((node) => {
        if (!(node instanceof THREE.Mesh)) return;
        // The game's own material of that name; the file's is only the name.
        const material = (node.material as THREE.Material).name;
        const key = `${material} ${solid} ${zone}`;
        const batch = batches.get(key) ?? { material, solid, parts: [] };
        batch.parts.push({
          geometry: node.geometry as THREE.BufferGeometry,
          matrix: at.clone().multiply(node.matrixWorld),
          ...(placement.tint === undefined ? {} : { tint: placement.tint }),
        });
        batches.set(key, batch);
      });
    }
    for (const batch of batches.values()) this.addBatch(batch);
  }

  /** True if a model stands where this box is, so the box itself is not drawn. */
  covers(boxName: string): boolean {
    return this.covered.has(boxName);
  }

  private addBatch({ material, solid, parts }: Batch): void {
    const geometry = mergeStatic(parts);
    const mesh = new THREE.Mesh(geometry, this.materials.get(material));
    mesh.name = `dressing ${material}`;
    // As a box is: what players take cover behind has a shadow, decoration none.
    mesh.castShadow = solid;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    this.geometries.push(geometry);
    this.group.add(mesh);
  }

  dispose(): void {
    for (const geometry of this.geometries) geometry.dispose();
  }
}

const UP = new THREE.Vector3(0, 1, 0);
const UNSCALED = new THREE.Vector3(1, 1, 1);

/** Where a model goes. A glTF model faces +Z and the game's forward is −Z, hence the half turn. */
export function placementMatrix({ position, yaw }: Placement): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(...position),
    new THREE.Quaternion().setFromAxisAngle(UP, yaw + Math.PI),
    UNSCALED,
  );
}
