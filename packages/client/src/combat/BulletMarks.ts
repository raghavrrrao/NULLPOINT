import * as THREE from "three";

import { createRandom, type Vec3 } from "@nullpoint/shared";

import type { SurfaceKind } from "../world/mapMaterials.ts";
import type { StruckSurface } from "../world/SurfaceMap.ts";
import { MARK_ROWS, MARK_SHAPES, createMarkTexture } from "./markTexture.ts";

export interface MarkLimits {
  /** How long a mark stays, s. The last part of it fades. */
  readonly seconds: number;
  /** At most so many at once; beyond it the oldest goes. */
  readonly most: number;
}

export const MARK_LIMITS: MarkLimits = { seconds: 45, most: 512 };

const FADE_SECONDS = 3;
/** Width of the whole mark, soot and dust included, m. The hole is about a fifth of it. */
const WIDTH: Readonly<Record<SurfaceKind, number>> = { metal: 0.13, concrete: 0.19, wood: 0.15 };
/** Off the surface, m. The polygon offset does the rest from far away. */
const LIFT = 0.004;
/** A round that comes in flat leaves a mark this many times as long as it is wide, at most. */
const LONGEST = 1.7;

/**
 * The marks rounds leave on the map.
 *
 * One draw call, whatever their number, and nothing at all to do for one that
 * is there already: the graphics card fades it by its age. Lit as the wall is,
 * so that a mark in the shade is not brighter than what it is on.
 */
export class BulletMarks {
  readonly mesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.MeshLambertMaterial>;
  readonly limits: MarkLimits;
  private readonly texture = createMarkTexture();
  /** For each: column, row, and when it was made. */
  private readonly made: THREE.InstancedBufferAttribute;
  private readonly clock = { value: 0 };
  private readonly expires: Float64Array;
  private next = 0;
  private latest = 0;
  // Looks only: seeded, so that a run can be repeated.
  private readonly random = createRandom(0x6d61);

  private readonly matrix = new THREE.Matrix4();
  private readonly right = new THREE.Vector3();
  private readonly along = new THREE.Vector3();
  private readonly out = new THREE.Vector3();

  constructor(limits: MarkLimits = MARK_LIMITS) {
    this.limits = limits;
    this.expires = new Float64Array(limits.most);
    const geometry = new THREE.PlaneGeometry(1, 1);
    this.made = new THREE.InstancedBufferAttribute(new Float32Array(limits.most * 3), 3);
    this.made.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("made", this.made);
    const material = new THREE.MeshLambertMaterial({
      map: this.texture,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    material.onBeforeCompile = (shader) => {
      shader.uniforms["now"] = this.clock;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec3 made;\nuniform float now;\nvarying float vStrength;")
        .replace(
          "#include <uv_vertex>",
          `#include <uv_vertex>
          vMapUv = (uv + made.xy) / vec2(${MARK_SHAPES.toFixed(1)}, ${MARK_ROWS.length.toFixed(1)});
          vStrength = clamp((${limits.seconds.toFixed(3)} - (now - made.z)) / ${Math.min(FADE_SECONDS, limits.seconds).toFixed(3)}, 0.0, 1.0);`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vStrength;")
        .replace("#include <map_fragment>", "#include <map_fragment>\ndiffuseColor.a *= vStrength;");
    };
    this.mesh = new THREE.InstancedMesh(geometry, material, limits.most);
    this.mesh.name = "bullet-marks";
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.setMatrixAt(0, this.matrix.makeScale(0, 0, 0));
    this.mesh.count = 1;
    this.mesh.visible = false;
  }

  /** @param heading The way the round was going. Unit length. */
  add({ kind, point, normal, room }: StruckSurface, heading: Readonly<Vec3>): void {
    const index = this.next;
    this.next = (this.next + 1) % this.limits.most;

    const out = this.out.set(normal.x, normal.y, normal.z);
    const into = Math.min(1, Math.abs(out.dot(heading)));
    // Along the wall, the way the round went on; any way if it came straight in.
    const along = this.along.set(heading.x, heading.y, heading.z).addScaledVector(out, -out.dot(heading));
    if (kind === "wood" || along.lengthSq() < 0.01) {
      // Wood tears along its grain, taken to run upright, whichever way the round came.
      along.set(0, 1, 0).addScaledVector(out, -out.y);
      if (along.lengthSq() < 0.01) along.set(1, 0, 0);
      along.normalize();
      const roll = kind === "wood" ? (this.random() - 0.5) * 0.3 : this.random() * 2 * Math.PI;
      along.applyAxisAngle(out, roll);
    }
    along.normalize();
    const width = Math.min(WIDTH[kind] * (0.8 + 0.4 * this.random()), Math.max(0.04, 2 * room));
    const length = Math.min(width * (kind === "wood" ? 1.1 : Math.min(LONGEST, 0.7 + 0.35 / Math.max(0.2, into))), Math.max(0.04, 2 * room));
    const right = this.right.crossVectors(along, out);
    this.matrix.makeBasis(right.multiplyScalar(width), along.multiplyScalar(length), out);
    this.matrix.setPosition(point.x + normal.x * LIFT, point.y + normal.y * LIFT, point.z + normal.z * LIFT);

    this.mesh.setMatrixAt(index, this.matrix);
    this.made.setXYZ(index, Math.floor(this.random() * MARK_SHAPES), MARK_ROWS.indexOf(kind), this.clock.value);
    this.mesh.instanceMatrix.addUpdateRange(index * 16, 16);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.made.addUpdateRange(index * 3, 3);
    this.made.needsUpdate = true;
    this.mesh.count = Math.max(this.mesh.count, index + 1);
    this.mesh.visible = true;
    this.latest = this.clock.value + this.limits.seconds;
    this.expires[index] = this.latest;
  }

  /** @param dt Real frame delta, seconds. */
  update(dt: number): void {
    this.clock.value += dt;
    if (!this.mesh.visible || this.clock.value < this.latest) return;
    // All gone. From the start again, so that few marks cost what few do.
    this.mesh.visible = false;
    this.next = 0;
    this.mesh.count = 1;
  }

  get count(): number {
    let count = 0;
    for (const expiry of this.expires) if (expiry > this.clock.value) count += 1;
    return count;
  }

  /** The newest mark's place and facing. Development hook. */
  get last(): { readonly point: readonly number[]; readonly normal: readonly number[] } | null {
    if (this.latest === 0) return null;
    this.mesh.getMatrixAt((this.next + this.limits.most - 1) % this.limits.most, this.matrix);
    const { elements } = this.matrix;
    return { point: elements.slice(12, 15), normal: elements.slice(8, 11) };
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
    this.texture.dispose();
  }
}
