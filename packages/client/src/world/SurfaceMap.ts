import * as THREE from "three";

import { quaternionFromEulerXY, type ArenaBox, type Vec3 } from "@nullpoint/shared";

import type { MapDefinition } from "../map/types.ts";
import { placementMatrix } from "./MapDressing.ts";
import { MAP_MATERIALS, type SurfaceKind } from "./mapMaterials.ts";
import { ModelTriangles } from "./ModelTriangles.ts";

/** What a round struck, as it is seen. */
export interface StruckSurface {
  readonly kind: SurfaceKind;
  /** On the visible surface. */
  readonly point: Vec3;
  /** Of the visible surface, out of it. Unit length. */
  readonly normal: Vec3;
  /** To the nearest edge of the face, m: a mark any larger would hang in the air. */
  readonly room: number;
  /** False if there is only a hole there to see, a gap in a model's side: nothing for a mark to be on. */
  readonly solid: boolean;
}

/** How far from a box's face the end of a shot may be and still be on it, m. */
const ON_FACE = 0.03;
/** Faces this near alike to a point both have it, m: more than a point is rounded by on the wire. */
const TIE = 0.002;
/** How far from the box what is drawn is looked for, along the shot, m. */
const REACH = 0.3;

interface Box {
  readonly half: readonly [number, number, number];
  readonly centre: THREE.Vector3;
  /** Squared distance beyond which nothing is on it, m². */
  readonly reachSq: number;
  readonly turn: THREE.Quaternion;
  readonly back: THREE.Quaternion;
  readonly kind: SurfaceKind;
  /** The model drawn in its place. */
  readonly drawn: {
    readonly model: THREE.Object3D;
    readonly triangles: ModelTriangles;
    readonly toWorld: THREE.Matrix4;
    readonly toModel: THREE.Matrix4;
  } | null;
}

/**
 * Finds what is drawn where a shot stopped: which way the surface faces and
 * what it is made of. Looks only. Where a shot stops is decided by the shared
 * boxes alone, and the server says no more than that point.
 */
export class SurfaceMap {
  private readonly boxes: readonly Box[];
  private readonly ray = new THREE.Ray();
  private readonly local = new THREE.Vector3();
  private readonly heading = new THREE.Vector3();

  constructor(map: Pick<MapDefinition, "geometry" | "placements" | "finishes">, models: ReadonlyMap<string, THREE.Object3D>) {
    const drawn = new Map<string, NonNullable<Box["drawn"]>>();
    const indexed = new Map<THREE.Object3D, ModelTriangles>();
    for (const placement of map.placements) {
      const model = models.get(placement.model);
      if (model === undefined) continue;
      const toWorld = placementMatrix(placement);
      const triangles = indexed.get(model) ?? new ModelTriangles(model);
      indexed.set(model, triangles);
      const entry = { model, triangles, toWorld, toModel: toWorld.clone().invert() };
      for (const name of placement.covers) drawn.set(name, entry);
    }
    this.boxes = map.geometry.map((box) => {
      const turn = turnOf(box);
      return {
        half: [box.size[0] / 2, box.size[1] / 2, box.size[2] / 2],
        centre: new THREE.Vector3(...box.position),
        reachSq: (Math.hypot(...box.size) / 2 + ON_FACE) ** 2,
        turn,
        back: turn.clone().invert(),
        kind: kindOf(map.finishes?.[box.name]),
        drawn: drawn.get(box.name) ?? null,
      };
    });
  }

  /**
   * @param end       Where the shot stopped.
   * @param direction The way it was going. Any length.
   * @returns `null` if no part of the map is there.
   */
  at(end: Readonly<Vec3>, direction: Readonly<Vec3>): StruckSurface | null {
    const heading = this.heading.set(direction.x, direction.y, direction.z).normalize();
    let struck: Box | null = null;
    let facing = Infinity;
    let nearest = Infinity;
    let room = 0;
    const normal = new THREE.Vector3();
    const candidate = new THREE.Vector3();
    for (const box of this.boxes) {
      const local = this.local.set(end.x, end.y, end.z).sub(box.centre);
      if (local.lengthSq() > box.reachSq) continue;
      local.applyQuaternion(box.back);
      const outside = AXES.map((axis) => Math.abs(local.getComponent(axis)) - box.half[axis]);
      if (outside.some((distance) => distance > ON_FACE)) continue;
      for (const axis of AXES) {
        const distance = Math.abs(outside[axis] ?? Infinity);
        if (distance > ON_FACE || distance > nearest + TIE) continue;
        candidate.set(0, 0, 0).setComponent(axis, Math.sign(local.getComponent(axis))).applyQuaternion(box.turn);
        // At an edge, and where boxes meet, the nearest; of those alike, the face that most looks the round in the eye.
        const towards = candidate.dot(heading);
        if (distance > nearest - TIE && towards >= facing) continue;
        nearest = Math.min(nearest, distance);
        facing = towards;
        struck = box;
        normal.copy(candidate);
        room = Math.max(0, Math.min(...AXES.filter((other) => other !== axis).map((other) => -(outside[other] ?? 0))));
      }
    }
    if (struck === null) return null;
    const onBox: StruckSurface = { kind: struck.kind, point: plain(end), normal: plain(normal), room, solid: true };
    return struck.drawn === null ? onBox : this.onModel(struck.drawn, end, heading, onBox);
  }

  /** The model's own surface along the shot: ribs, frames and doors are not flat as the box is. */
  private onModel(
    { model, triangles, toWorld, toModel }: NonNullable<Box["drawn"]>,
    end: Readonly<Vec3>,
    heading: THREE.Vector3,
    onBox: StruckSurface,
  ): StruckSurface {
    const { ray } = this;
    ray.origin.set(end.x, end.y, end.z).addScaledVector(heading, -REACH).applyMatrix4(toModel);
    ray.direction.copy(heading).transformDirection(toModel);
    const hit = triangles.nearest(ray, 2 * REACH);
    if (hit === null) return { ...onBox, kind: materialKind(model), solid: false };
    const point = ray.at(hit.distance, new THREE.Vector3()).applyMatrix4(toWorld);
    return {
      kind: kindOf((hit.mesh.material as THREE.Material).name),
      point: plain(point),
      normal: plain(hit.normal.transformDirection(toWorld)),
      room: onBox.room,
      solid: true,
    };
  }
}

const AXES = [0, 1, 2] as const;

const plain = ({ x, y, z }: Readonly<Vec3>): Vec3 => ({ x, y, z });

function turnOf(box: ArenaBox): THREE.Quaternion {
  const { x, y, z, w } = quaternionFromEulerXY(...(box.rotation ?? ([0, 0] as const)));
  return new THREE.Quaternion(x, y, z, w);
}

/** A box in its flat colour, as all of MAP01's are, is taken for concrete. */
function kindOf(material: string | undefined): SurfaceKind {
  return (material !== undefined && Object.hasOwn(MAP_MATERIALS, material) ? MAP_MATERIALS[material]?.struck : undefined) ?? "concrete";
}

function materialKind(model: THREE.Object3D): SurfaceKind {
  const mesh = model.getObjectsByProperty("isMesh", true)[0];
  return kindOf(mesh instanceof THREE.Mesh ? (mesh.material as THREE.Material).name : undefined);
}
