import * as THREE from "three";

import { createRandom, type Vec3 } from "@nullpoint/shared";

/**
 * The blood a round that struck a player throws up: a few drops and a small
 * puff of mist, gone in under half a second; more of both when it killed.
 *
 * Everything comes from two pools allocated once and recycled oldest-first, so
 * a firefight costs what one hit does: one draw call for all the drops, and one
 * for each puff in the air. The drops shrink away instead of fading, which
 * needs no sorting, and nothing is left on the floor or the walls.
 */

const DROP_POOL = 160;
const PUFF_POOL = 8;

interface Splash {
  readonly drops: number;
  /** Fastest drop, m/s. */
  readonly speed: number;
  /** Longest-lived drop, s. */
  readonly seconds: number;
  /** Half the width of the largest drop, m. */
  readonly size: number;
  readonly mistWidth: number;
  readonly mistSeconds: number;
}

const HIT: Splash = { drops: 9, speed: 2.6, seconds: 0.38, size: 0.017, mistWidth: 0.28, mistSeconds: 0.18 };
const KILL: Splash = { drops: 26, speed: 3.8, seconds: 0.65, size: 0.024, mistWidth: 0.6, mistSeconds: 0.32 };

const COLOUR = 0x8f0d0d;
const MIST_OPACITY = 0.55;
const GRAVITY = 9.81;
/** Back out of the body, toward the shooter, so that it is seen from where they stand, m. */
const CLEAR = 0.05;
/** How many of the drops come back out of the wound; the rest go on with the round. */
const BACK_SHARE = 0.6;
/** How long a drop is drawn for its width, per m/s. */
const STRETCH = 0.5;

interface Drop {
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  size: number;
  life: number;
  remaining: number;
}

interface Puff {
  readonly sprite: THREE.Sprite;
  readonly material: THREE.SpriteMaterial;
  width: number;
  life: number;
  remaining: number;
}

export class BloodEffects {
  readonly group = new THREE.Group();

  private readonly drops: readonly Drop[];
  private readonly puffs: readonly Puff[];
  private nextDrop = 0;
  private nextPuff = 0;
  private hitCount = 0;
  private killCount = 0;

  private readonly mesh: THREE.InstancedMesh<THREE.IcosahedronGeometry, THREE.MeshLambertMaterial>;
  private readonly texture = mistTexture();
  // Looks only: seeded, so that a run can be repeated.
  private readonly random = createRandom(0x0b100d);

  private readonly along = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();
  private readonly turn = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly heading = new THREE.Vector3();

  constructor() {
    this.group.name = "blood-effects";
    this.mesh = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 0),
      new THREE.MeshLambertMaterial({ color: COLOUR }),
      DROP_POOL,
    );
    // The drops are wherever the last hit was, not where the first one's bounds say.
    this.mesh.frustumCulled = false;
    this.group.add(this.mesh);
    this.drops = Array.from({ length: DROP_POOL }, () => ({
      position: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      size: 0,
      life: 1,
      remaining: 0,
    }));
    this.puffs = Array.from({ length: PUFF_POOL }, () => {
      const material = new THREE.SpriteMaterial({
        map: this.texture,
        color: COLOUR,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(material);
      sprite.scale.setScalar(0);
      sprite.visible = false;
      this.group.add(sprite);
      return { sprite, material, width: 0, life: 1, remaining: 0 };
    });
    this.write();
  }

  /**
   * @param point     Where the round struck, as the server says.
   * @param direction The way it was going. Any length.
   */
  splash(point: Readonly<Vec3>, direction: Readonly<Vec3>, lethal: boolean): void {
    if (lethal) this.killCount += 1;
    else this.hitCount += 1;
    const kind = lethal ? KILL : HIT;
    const along = this.along.set(direction.x, direction.y, direction.z).normalize();

    for (let i = 0; i < kind.drops; i++) {
      const drop = this.drops[this.nextDrop];
      if (drop === undefined) return;
      this.nextDrop = (this.nextDrop + 1) % this.drops.length;
      const forward = i < kind.drops * BACK_SHARE ? -1 : 1;
      const speed = kind.speed * (0.35 + 0.65 * this.random());
      drop.position.set(point.x, point.y, point.z).addScaledVector(along, -CLEAR);
      drop.velocity
        .set(this.random() - 0.5, this.random() - 0.2, this.random() - 0.5)
        .multiplyScalar(1.4)
        .addScaledVector(along, forward * 0.7)
        .normalize()
        .multiplyScalar(speed);
      drop.size = kind.size * (0.45 + 0.55 * this.random());
      drop.life = kind.seconds * (0.6 + 0.4 * this.random());
      drop.remaining = drop.life;
    }

    const puff = this.puffs[this.nextPuff];
    if (puff !== undefined) {
      this.nextPuff = (this.nextPuff + 1) % this.puffs.length;
      puff.sprite.position.set(point.x, point.y, point.z).addScaledVector(along, -CLEAR);
      puff.material.rotation = this.random() * 2 * Math.PI;
      puff.width = kind.mistWidth;
      puff.life = kind.mistSeconds;
      puff.remaining = puff.life;
    }
    this.write();
  }

  /** @param dt Real frame delta, seconds. */
  update(dt: number): void {
    if (this.activeCount === 0) return;
    for (const drop of this.drops) {
      if (drop.remaining <= 0) continue;
      drop.remaining = Math.max(0, drop.remaining - dt);
      drop.velocity.y -= GRAVITY * dt;
      drop.position.addScaledVector(drop.velocity, dt);
    }
    for (const puff of this.puffs) puff.remaining = Math.max(0, puff.remaining - dt);
    this.write();
  }

  /** Drops and puffs in the air. */
  get activeCount(): number {
    let count = 0;
    for (const { remaining } of this.drops) if (remaining > 0) count += 1;
    for (const { remaining } of this.puffs) if (remaining > 0) count += 1;
    return count;
  }

  /** Splashes shown so far. Development hook. */
  get shown(): { readonly hits: number; readonly kills: number } {
    return { hits: this.hitCount, kills: this.killCount };
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
    for (const { material } of this.puffs) material.dispose();
    this.texture.dispose();
  }

  private write(): void {
    let count = 0;
    for (const { position, velocity, size, life, remaining } of this.drops) {
      if (remaining <= 0) continue;
      const speed = velocity.length();
      const width = size * Math.sqrt(remaining / life);
      this.scale.set(width, width, width * (1 + speed * STRETCH));
      this.turn.setFromUnitVectors(FORWARD, this.heading.copy(velocity).divideScalar(speed || 1));
      this.mesh.setMatrixAt(count, this.matrix.compose(position, this.turn, this.scale));
      count += 1;
    }
    // One of each is always drawn, at no size: the first hit of a match must not
    // be the frame that compiles their shaders.
    if (count === 0) this.mesh.setMatrixAt(count++, this.matrix.makeScale(0, 0, 0));
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;

    this.puffs.forEach(({ sprite, material, width, life, remaining }, i) => {
      const age = 1 - remaining / life;
      sprite.visible = remaining > 0 || i === 0;
      sprite.scale.setScalar(remaining > 0 ? width * (0.5 + 0.5 * Math.sqrt(age)) : 0);
      material.opacity = remaining > 0 ? MIST_OPACITY * (1 - age) : 0;
    });
  }
}

const FORWARD = new THREE.Vector3(0, 0, 1);

/** A soft round spot, white: the material colours it. */
function mistTexture(): THREE.DataTexture {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const x = ((i % size) + 0.5) / size - 0.5;
    const y = (Math.floor(i / size) + 0.5) / size - 0.5;
    const edge = Math.max(0, 1 - 2 * Math.hypot(x, y));
    data.set([255, 255, 255, Math.round(255 * edge ** 1.5)], i * 4);
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
