import * as THREE from "three";

import { createLogger } from "@nullpoint/shared";

import type { PhysicsWorld } from "../physics/PhysicsWorld.ts";
import type { DamageableRegistry } from "../combat/DamageableRegistry.ts";
import { SURFACE_COLOURS, type ArenaBox } from "./arenaLayout.ts";
import { addMapColliders } from "./mapColliders.ts";
import { mergeStatic, type StaticPart } from "./mergeStatic.ts";
import { MapDressing } from "./MapDressing.ts";
import { SurfaceMap } from "./SurfaceMap.ts";
import { MaterialLibrary } from "./MaterialLibrary.ts";
import { TrainingTarget } from "./TrainingTarget.ts";
import type { DecorBox, MapDefinition } from "../map/types.ts";

const log = createLogger("arena");

/**
 * Builds a map's render meshes and physics colliders from its description.
 *
 * Gameplay geometry comes out of one loop, so a piece of it cannot end up
 * visible-but-not-solid. Decoration comes out of a separate loop that never
 * touches the physics world, so it cannot accidentally become collision either
 * (`map/types.ts`).
 */
export class Arena {
  readonly group = new THREE.Group();
  readonly targets: readonly TrainingTarget[];
  /** What is drawn where a shot stops. */
  readonly surfaces: SurfaceMap;
  private readonly materials = new Map<number, THREE.MeshStandardMaterial>();
  private readonly geometry = new Map<string, THREE.BufferGeometry>();

  private readonly dressing: MapDressing;
  private readonly library: MaterialLibrary;

  readonly map: MapDefinition;

  /**
   * @param models The map's loaded models, by slug (`mapModels.ts`).
   * @param library The materials of its models and finished boxes. Disposed of with the arena.
   */
  constructor(
    physics: PhysicsWorld,
    damageables: DamageableRegistry,
    map: MapDefinition,
    models: ReadonlyMap<string, THREE.Object3D>,
    library: MaterialLibrary = new MaterialLibrary(),
  ) {
    this.library = library;
    this.group.name = `map-${map.id}`;
    this.map = map;

    // Meshes and colliders from the same list, so nothing solid is invisible
    // and nothing visible is not solid. A box a model stands for is solid all
    // the same, and seen as the model.
    const boxes = map.geometry;
    this.dressing = new MapDressing(map.placements, models, library);
    this.group.add(this.dressing.group);
    this.surfaces = new SurfaceMap(map, models);
    for (const box of boxes) if (!this.dressing.covers(box.name)) this.group.add(this.createMesh(box));
    addMapColliders(physics, boxes);

    this.addDecor(map.decor);

    const targets: TrainingTarget[] = [];
    for (const options of map.targets) {
      const target = new TrainingTarget(physics, options);
      // Registered by collider handle so hitscan can resolve a raycast result
      // back to the thing it hit without the physics layer knowing about targets.
      damageables.register(target.colliderId, target);
      this.group.add(target.group);
      targets.push(target);
    }
    this.targets = targets;

    log.info(
      `map ${map.id}: ${boxes.length} solid boxes, ${map.decor.length} decorative, ` +
        `${targets.length} targets, ${map.spawns.length} spawns`,
    );
  }

  /** The boxes drawn as a model instead. */
  get dressedBoxes(): readonly string[] {
    return this.map.geometry.map((box) => box.name).filter((name) => this.dressing.covers(name));
  }

  /** @param dt Real frame delta, seconds. */
  update(dt: number): void {
    for (const target of this.targets) target.update(dt);
  }

  /** Restores every target to full health. Development hook. */
  resetTargets(): void {
    for (const target of this.targets) target.reset();
  }

  /** A box with its texture coordinates in metres, so that a texture is the same size on every box. */
  private finishedGeometry(name: string, [width, height, depth]: readonly [number, number, number]): THREE.BufferGeometry {
    const geometry = new THREE.BoxGeometry(width, height, depth);
    const uv = geometry.getAttribute("uv");
    // three.js builds a box side by side: ±X, ±Y, ±Z, four corners each.
    const sides = [[depth, height], [width, depth], [width, height]] as const;
    for (let i = 0; i < uv.count; i++) {
      const [across, up] = sides[Math.floor(i / 8) as 0 | 1 | 2];
      uv.setXY(i, uv.getX(i) * across, uv.getY(i) * up);
    }
    this.geometry.set(`finished ${name}`, geometry);
    return geometry;
  }

  private materialFor(colour: number): THREE.MeshStandardMaterial {
    let material = this.materials.get(colour);
    if (material === undefined) {
      material = new THREE.MeshStandardMaterial({ color: colour, roughness: 0.92, metalness: 0.0 });
      this.materials.set(colour, material);
    }
    return material;
  }

  private geometryFor(size: readonly [number, number, number]): THREE.BufferGeometry {
    // Boxes repeat a lot (stairs, pillars, crates); sharing geometry keeps the
    // draw-call and memory cost of the grey-box down.
    const key = size.join(",");
    let geometry = this.geometry.get(key);
    if (geometry === undefined) {
      geometry = new THREE.BoxGeometry(size[0], size[1], size[2]);
      this.geometry.set(key, geometry);
    }
    return geometry;
  }

  /**
   * Builds the visual-only boxes, all of one material as one mesh: they are
   * many and tiny, and script time follows the number of draw calls.
   *
   * Never given a collider, and never shadow-casting onto gameplay space in a
   * way that could be mistaken for cover: decoration must not change how the map
   * reads as a place to fight.
   */
  private addDecor(boxes: readonly DecorBox[]): void {
    const batches = new Map<THREE.MeshStandardMaterial, StaticPart[]>();
    for (const box of boxes) {
      const [turnX, turnY] = box.rotation ?? [0, 0];
      const matrix = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(turnX, turnY, 0)).setPosition(...box.position);
      const material = this.decorMaterialFor(box.colour, box.glow ?? 0);
      const parts = batches.get(material) ?? [];
      parts.push({ geometry: this.geometryFor(box.size), matrix });
      batches.set(material, parts);
    }
    for (const [material, parts] of batches) {
      const geometry = mergeStatic(parts);
      this.geometry.set(`decor ${material.uuid}`, geometry);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = "decor";
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
    }
  }

  private decorMaterialFor(colour: number, glow: number): THREE.MeshStandardMaterial {
    const key = colour * 8 + Math.round(glow * 4);
    let material = this.materials.get(key);
    if (material === undefined) {
      material = new THREE.MeshStandardMaterial({
        color: colour,
        roughness: 0.85,
        metalness: 0.05,
        emissive: new THREE.Color(colour).multiplyScalar(glow),
      });
      this.materials.set(key, material);
    }
    return material;
  }

  private createMesh(box: ArenaBox): THREE.Mesh {
    const finish = this.map.finishes?.[box.name];
    const mesh =
      finish === undefined
        ? new THREE.Mesh(this.geometryFor(box.size), this.materialFor(SURFACE_COLOURS[box.surface]))
        : new THREE.Mesh(this.finishedGeometry(box.name, box.size), this.library.get(finish));
    mesh.name = box.name;
    mesh.position.set(box.position[0], box.position[1], box.position[2]);
    if (box.rotation !== undefined) {
      mesh.rotation.set(box.rotation[0], box.rotation[1], 0);
    }
    mesh.castShadow = box.surface !== "floor";
    mesh.receiveShadow = true;
    return mesh;
  }

  dispose(): void {
    for (const target of this.targets) target.dispose();
    this.dressing.dispose();
    this.library.dispose();
    for (const geometry of this.geometry.values()) geometry.dispose();
    for (const material of this.materials.values()) material.dispose();
    this.geometry.clear();
    this.materials.clear();
  }
}
