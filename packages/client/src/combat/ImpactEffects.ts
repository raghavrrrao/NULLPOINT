import * as THREE from "three";

import type { Vec3 } from "@nullpoint/shared";

import type { StruckSurface, SurfaceMap } from "../world/SurfaceMap.ts";
import { BulletMarks, type MarkLimits } from "./BulletMarks.ts";
import { ImpactDebris } from "./ImpactDebris.ts";

const TRACER_POOL_SIZE = 12;
const TRACER_LIFETIME = 0.055;
const NOTHING = new THREE.Matrix4().makeScale(0, 0, 0);

interface PooledTracer {
  readonly matrix: THREE.Matrix4;
  remaining: number;
}

/**
 * Tracers, and what a round does where it stops: the mark it leaves and what
 * it throws up, by what it struck.
 *
 * One for everyone's shots, so that the limits hold for all of them together.
 * Every pool is allocated once and recycled oldest first, which caps the cost
 * however long the triggers are held.
 */
export class ImpactEffects {
  readonly group = new THREE.Group();

  private readonly surfaces: Pick<SurfaceMap, "at"> | null;
  private readonly marks: BulletMarks;
  private readonly debris = new ImpactDebris();
  private readonly tracers: PooledTracer[] = [];
  private nextTracer = 0;
  private struck: StruckSurface | null = null;

  /** All of them in one draw call. */
  private readonly tracerMesh: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
  private readonly heading = new THREE.Vector3();
  private readonly line = new THREE.Object3D();

  /** @param surfaces The map's. Without it nothing is known of what is struck, and nothing is marked. */
  constructor(surfaces: Pick<SurfaceMap, "at"> | null = null, limits?: MarkLimits) {
    this.surfaces = surfaces;
    this.marks = new BulletMarks(limits);
    this.group.name = "impact-effects";
    this.group.add(this.marks.mesh, this.debris.group);

    const material = new THREE.MeshBasicMaterial({
      color: 0xffe0a8,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.tracerMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.018, 0.018, 1), material, TRACER_POOL_SIZE);
    this.tracerMesh.name = "tracers";
    this.tracerMesh.frustumCulled = false;
    this.group.add(this.tracerMesh);
    for (let i = 0; i < TRACER_POOL_SIZE; i++) this.tracers.push({ matrix: new THREE.Matrix4(), remaining: 0 });
    this.writeTracers();
  }

  /**
   * Shows a round striking the map, and marks it: for one that is known to have.
   *
   * @param end  Where it stopped, as the shared shot code says.
   * @param from Anywhere back along the way it came.
   */
  strikeMap(end: Readonly<Vec3>, from: Readonly<Vec3>): void {
    const surface = this.find(end, from);
    if (surface === null) return;
    this.throwUp(surface);
    this.leaveMark(surface);
  }

  /** Only what a round throws up where it strikes the map, over in half a second: for one that is predicted to. */
  showImpact(end: Readonly<Vec3>, from: Readonly<Vec3>): void {
    const surface = this.find(end, from);
    if (surface !== null) this.throwUp(surface);
  }

  /** Only the mark, which lasts: for a round whose impact was shown when it was predicted. */
  mark(end: Readonly<Vec3>, from: Readonly<Vec3>): void {
    const surface = this.find(end, from);
    if (surface !== null) this.leaveMark(surface);
  }

  /** What is drawn where a round stopped. Leaves the way it was going in `heading`. */
  private find(end: Readonly<Vec3>, from: Readonly<Vec3>): StruckSurface | null {
    this.heading.set(end.x - from.x, end.y - from.y, end.z - from.z).normalize();
    return this.surfaces?.at(end, this.heading) ?? null;
  }

  private throwUp(surface: StruckSurface): void {
    this.struck = surface;
    this.debris.burst(surface.kind, surface.point, surface.normal, this.heading);
  }

  private leaveMark(surface: StruckSurface): void {
    if (surface.solid) this.marks.add(surface, this.heading);
  }

  /** Shows a round striking something that can be hurt, which a mark would not move with. */
  strikeTarget(point: Readonly<Vec3>, normal: Readonly<Vec3>): void {
    this.debris.flash(point, normal);
  }

  /** Draws a brief streak from the muzzle to the impact point. */
  spawnTracer(from: Readonly<Vec3>, to: Readonly<Vec3>): void {
    const slot = this.tracers[this.nextTracer];
    if (slot === undefined) return;
    this.nextTracer = (this.nextTracer + 1) % this.tracers.length;

    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dz = to.z - from.z;
    const length = Math.hypot(dx, dy, dz);
    if (length < 0.05) return;

    const { line } = this;
    line.position.set(from.x + dx * 0.5, from.y + dy * 0.5, from.z + dz * 0.5);
    line.lookAt(to.x, to.y, to.z);
    // The box is a unit length along Z; scaling it is cheaper than rebuilding it.
    line.scale.set(1, 1, length);
    line.updateMatrix();
    slot.matrix.copy(line.matrix);
    slot.remaining = TRACER_LIFETIME;
    this.writeTracers();
  }

  /** @param dt Real frame delta, seconds. */
  update(dt: number): void {
    this.marks.update(dt);
    this.debris.update(dt);
    if (!this.tracerMesh.visible) return;
    for (const slot of this.tracers) slot.remaining = Math.max(0, slot.remaining - dt);
    this.writeTracers();
  }

  private writeTracers(): void {
    let count = 0;
    for (const { matrix, remaining } of this.tracers) if (remaining > 0) this.tracerMesh.setMatrixAt(count++, matrix);
    this.tracerMesh.visible = count > 0;
    // Never none: `Renderer.prepare` draws what is hidden, to have its shader ready.
    if (count === 0) this.tracerMesh.setMatrixAt(count++, NOTHING);
    this.tracerMesh.count = count;
    this.tracerMesh.instanceMatrix.needsUpdate = true;
  }

  /** Tracers, flashes and puffs now to be seen. Marks stay, and are counted apart. Development hook. */
  get activeCount(): number {
    return this.debris.puffCount + this.tracers.reduce((count, { remaining }) => count + (remaining > 0 ? 1 : 0), 0);
  }

  /** Development hook. */
  inspect() {
    return {
      marks: this.marks.count,
      mostMarks: this.marks.limits.most,
      sparks: this.debris.sparkCount,
      chips: this.debris.chipCount,
      puffs: this.debris.puffCount,
      lastMark: this.marks.last,
      lastKind: this.struck?.kind ?? null,
    };
  }

  dispose(): void {
    this.marks.dispose();
    this.debris.dispose();
    this.tracerMesh.geometry.dispose();
    this.tracerMesh.material.dispose();
    this.tracerMesh.dispose();
  }
}
