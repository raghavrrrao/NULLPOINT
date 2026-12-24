import * as THREE from "three";

import { createRandom, type Vec3 } from "@nullpoint/shared";

import type { SurfaceKind } from "../world/mapMaterials.ts";

/** Sparks, and chips and splinters, in the air at once. The oldest make way. */
export const SPARK_POOL = 192;
export const CHIP_POOL = 128;
export const PUFF_POOL = 24;

interface Throw {
  readonly bits: number;
  /** Fastest, m/s. */
  readonly speed: number;
  /** Longest-lived, s. */
  readonly seconds: number;
  /** Half the width of the largest, m. */
  readonly size: number;
  /** Length for its width; for sparks also longer the faster it flies. */
  readonly length: number;
  /** How much they keep to the way the round glances off. */
  readonly aim: number;
  readonly gravity: number;
  readonly colours: readonly number[];
}

const THROWS: Readonly<Record<SurfaceKind, Throw>> = {
  metal: { bits: 12, speed: 9, seconds: 0.36, size: 0.0085, length: 3, aim: 1.3, gravity: 9.81, colours: [0xfff1c0, 0xffc860, 0xff9a35] },
  concrete: { bits: 6, speed: 3.2, seconds: 0.45, size: 0.013, length: 1.3, aim: 0.5, gravity: 9.81, colours: [0x9a968c, 0x7d7a73, 0xb3aea2] },
  wood: { bits: 7, speed: 3.4, seconds: 0.5, size: 0.007, length: 6, aim: 0.5, gravity: 9.81, colours: [0xb98d56, 0x94693a, 0xd2ac74] },
};

interface Puffing {
  readonly colour: number;
  readonly opacity: number;
  readonly width: number;
  readonly seconds: number;
  /** Light, which is added, rather than dust, which hides. */
  readonly glows: boolean;
}

const PUFFS: Readonly<Record<SurfaceKind | "target", Puffing>> = {
  metal: { colour: 0xffd08a, opacity: 1, width: 0.42, seconds: 0.08, glows: true },
  concrete: { colour: 0xa09c92, opacity: 0.45, width: 0.5, seconds: 0.45, glows: false },
  wood: { colour: 0xa8875c, opacity: 0.25, width: 0.28, seconds: 0.3, glows: false },
  target: { colour: 0xffd08a, opacity: 1, width: 0.32, seconds: 0.16, glows: true },
};

interface Bit {
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  size: number;
  length: number;
  gravity: number;
  life: number;
  remaining: number;
}

/** Bits of one sort, drawn together: small boxes, each along its flight. */
class Bits {
  readonly mesh: THREE.InstancedMesh<THREE.BoxGeometry, THREE.Material>;
  private readonly bits: readonly Bit[];
  private readonly colours: readonly THREE.Color[];
  private readonly streak: number;
  private next = 0;
  private readonly matrix = new THREE.Matrix4();
  private readonly turn = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly heading = new THREE.Vector3();

  /** @param streak How much longer one is drawn, per m/s. */
  constructor(name: string, material: THREE.Material, most: number, streak: number) {
    this.streak = streak;
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(2, 2, 2), material, most);
    this.mesh.name = name;
    this.mesh.frustumCulled = false;
    this.colours = Array.from({ length: most }, () => new THREE.Color());
    this.bits = this.colours.map(() => ({
      position: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      size: 0,
      length: 1,
      gravity: 0,
      life: 1,
      remaining: 0,
    }));
    this.mesh.setColorAt(0, new THREE.Color());
    this.write();
  }

  take(colour: number): Bit | undefined {
    // Written with the next update, once for all that is thrown in a frame.
    this.mesh.visible = true;
    this.colours[this.next]?.set(colour);
    const bit = this.bits[this.next];
    this.next = (this.next + 1) % this.bits.length;
    return bit;
  }

  update(dt: number): void {
    if (!this.mesh.visible) return;
    for (const bit of this.bits) {
      if (bit.remaining <= 0) continue;
      bit.remaining = Math.max(0, bit.remaining - dt);
      bit.velocity.y -= bit.gravity * dt;
      bit.position.addScaledVector(bit.velocity, dt);
    }
    this.write();
  }

  private write(): void {
    let count = 0;
    this.bits.forEach(({ position, velocity, size, length, life, remaining }, i) => {
      if (remaining <= 0) return;
      const speed = velocity.length();
      const width = size * Math.sqrt(remaining / life);
      this.scale.set(width, width, width * (length + speed * this.streak));
      this.turn.setFromUnitVectors(FORWARD, this.heading.copy(velocity).divideScalar(speed || 1));
      this.mesh.setMatrixAt(count, this.matrix.compose(position, this.turn, this.scale));
      const colour = this.colours[i];
      if (colour !== undefined) this.mesh.setColorAt(count, colour);
      count += 1;
    });
    this.mesh.visible = count > 0;
    // Never none: `Renderer.prepare` draws what is hidden, to have its shader ready.
    if (count === 0) this.mesh.setMatrixAt(count++, this.matrix.makeScale(0, 0, 0));
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor !== null) this.mesh.instanceColor.needsUpdate = true;
  }

  get count(): number {
    return this.bits.reduce((count, { remaining }) => count + (remaining > 0 ? 1 : 0), 0);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}

/**
 * What a round throws off the map: sparks from metal, chips and dust from
 * concrete, splinters from wood, and a flash.
 *
 * Fixed pools, recycled oldest first, in three draw calls while any of it is in
 * the air and none otherwise, however many players are firing.
 */
export class ImpactDebris {
  readonly group = new THREE.Group();
  private readonly sparks = new Bits("sparks", new THREE.MeshBasicMaterial({ toneMapped: false }), SPARK_POOL, 0.9);
  private readonly chips = new Bits("chips", new THREE.MeshLambertMaterial(), CHIP_POOL, 0);
  private readonly puffMesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly puffs = Array.from({ length: PUFF_POOL }, () => ({ position: new THREE.Vector3(), kind: PUFFS.metal, remaining: 0 }));
  /** For each puff: opacity, and whether it hides what is behind it. */
  private readonly strength = new THREE.InstancedBufferAttribute(new Float32Array(PUFF_POOL * 2), 2);
  private nextPuff = 0;
  // Looks only: seeded, so that a run can be repeated.
  private readonly random = createRandom(0x59a2);

  private readonly matrix = new THREE.Matrix4();
  private readonly colour = new THREE.Color();
  private readonly out = new THREE.Vector3();
  private readonly glance = new THREE.Vector3();

  constructor() {
    this.group.name = "impact-debris";
    this.puffMesh = createPuffMesh(this.strength);
    this.group.add(this.sparks.mesh, this.chips.mesh, this.puffMesh);
    this.writePuffs();
  }

  /** @param heading The way the round was going. Unit length. */
  burst(kind: SurfaceKind, point: Readonly<Vec3>, normal: Readonly<Vec3>, heading: Readonly<Vec3>): void {
    const spec = THROWS[kind];
    const bits = kind === "metal" ? this.sparks : this.chips;
    const out = this.out.set(normal.x, normal.y, normal.z);
    const glance = this.glance.set(heading.x, heading.y, heading.z).reflect(out);
    for (let i = 0; i < spec.bits; i++) {
      const bit = bits.take(spec.colours[Math.floor(this.random() * spec.colours.length)] ?? 0xffffff);
      if (bit === undefined) return;
      bit.position.copy(out).multiplyScalar(0.015).add(point);
      bit.velocity
        .set(this.random() - 0.5, this.random() - 0.5, this.random() - 0.5)
        .multiplyScalar(1.6)
        .addScaledVector(glance, spec.aim)
        .addScaledVector(out, 0.6);
      // None into the wall.
      const inward = bit.velocity.dot(out);
      if (inward < 0.1) bit.velocity.addScaledVector(out, 0.1 - inward);
      bit.velocity.normalize().multiplyScalar(spec.speed * (0.3 + 0.7 * this.random()));
      bit.size = spec.size * (0.5 + 0.5 * this.random());
      bit.length = spec.length;
      bit.gravity = spec.gravity;
      bit.life = spec.seconds * (0.4 + 0.6 * this.random());
      bit.remaining = bit.life;
    }
    this.puff(PUFFS[kind], point, normal);
  }

  /** A hit on something that is not the map: a flash, and nothing left on what moves on. */
  flash(point: Readonly<Vec3>, normal: Readonly<Vec3>): void {
    this.puff(PUFFS.target, point, normal);
  }

  /** @param dt Real frame delta, seconds. */
  update(dt: number): void {
    this.sparks.update(dt);
    this.chips.update(dt);
    if (!this.puffMesh.visible) return;
    for (const puff of this.puffs) puff.remaining = Math.max(0, puff.remaining - dt);
    this.writePuffs();
  }

  /** Flashes and puffs of dust. */
  get puffCount(): number {
    return this.puffs.reduce((count, { remaining }) => count + (remaining > 0 ? 1 : 0), 0);
  }

  get sparkCount(): number {
    return this.sparks.count;
  }

  get chipCount(): number {
    return this.chips.count;
  }

  dispose(): void {
    this.sparks.dispose();
    this.chips.dispose();
    this.puffMesh.geometry.dispose();
    this.puffMesh.material.dispose();
    this.puffMesh.dispose();
  }

  private puff(kind: Puffing, point: Readonly<Vec3>, normal: Readonly<Vec3>): void {
    const puff = this.puffs[this.nextPuff];
    if (puff === undefined) return;
    this.nextPuff = (this.nextPuff + 1) % this.puffs.length;
    // Half its width out, or the wall would cut it in two.
    puff.position.set(normal.x, normal.y, normal.z).multiplyScalar(kind.width * 0.35).add(point);
    puff.kind = kind;
    puff.remaining = kind.seconds;
    this.puffMesh.visible = true;
  }

  private writePuffs(): void {
    let count = 0;
    for (const { position, kind, remaining } of this.puffs) {
      if (remaining <= 0) continue;
      const age = 1 - remaining / kind.seconds;
      const width = kind.width * (kind.glows ? 1 - 0.4 * age : 0.35 + 0.65 * Math.sqrt(age));
      this.puffMesh.setMatrixAt(count, this.matrix.makeScale(width, width, width).setPosition(position));
      this.puffMesh.setColorAt(count, this.colour.set(kind.colour));
      this.strength.setXY(count, kind.opacity * (1 - age), kind.glows ? 0 : 1);
      count += 1;
    }
    this.puffMesh.visible = count > 0;
    if (count === 0) this.puffMesh.setMatrixAt(count++, this.matrix.makeScale(0, 0, 0));
    this.puffMesh.count = count;
    this.puffMesh.instanceMatrix.needsUpdate = true;
    this.strength.needsUpdate = true;
    if (this.puffMesh.instanceColor !== null) this.puffMesh.instanceColor.needsUpdate = true;
  }
}

const FORWARD = new THREE.Vector3(0, 0, 1);

/**
 * Soft round spots that face the camera, light and dust in one draw call: the
 * colour is multiplied by the opacity here, and what is behind is hidden only
 * as far as the spot is dust.
 */
function createPuffMesh(strength: THREE.InstancedBufferAttribute): THREE.InstancedMesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> {
  const geometry = new THREE.PlaneGeometry(1, 1);
  geometry.setAttribute("strength", strength);
  const material = new THREE.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    premultipliedAlpha: true,
    blending: THREE.NormalBlending,
  });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 strength;\nvarying vec2 vStrength;\nvarying vec2 vSpot;")
      .replace(
        "#include <project_vertex>",
        `vStrength = strength;
        vSpot = position.xy * 2.0;
        vec4 mvPosition = modelViewMatrix * vec4(instanceMatrix[3].xyz, 1.0);
        mvPosition.xy += position.xy * instanceMatrix[0].x;
        gl_Position = projectionMatrix * mvPosition;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vStrength;\nvarying vec2 vSpot;")
      .replace("#include <map_fragment>", "diffuseColor.a *= vStrength.x * pow(max(0.0, 1.0 - length(vSpot)), 1.5);")
      .replace("#include <premultiplied_alpha_fragment>", "#include <premultiplied_alpha_fragment>\ngl_FragColor.a *= vStrength.y;");
  };
  const mesh = new THREE.InstancedMesh(geometry, material, PUFF_POOL);
  mesh.name = "impact-puffs";
  mesh.frustumCulled = false;
  mesh.setColorAt(0, new THREE.Color());
  return mesh;
}
