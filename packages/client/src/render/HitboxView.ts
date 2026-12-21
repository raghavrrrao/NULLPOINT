import { HITBOX_CONFIG, bodyCapsuleTop, headCentre, type HitboxGait, type HitboxPose, type Vec3 } from "@nullpoint/shared";
import * as THREE from "three";

/** One drawn player's volumes: where they stand and how. Development hook. */
export interface HitboxVolume {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly crouched: boolean;
  /** The body's facing, radians. */
  readonly yaw: number;
  readonly gait: HitboxGait;
  /** The head sphere's centre and the capsule's upper end, as drawn, world space. */
  readonly head: Vec3;
  readonly bodyTop: number;
}

interface VolumeSet {
  readonly group: THREE.Group;
  readonly head: THREE.LineSegments;
  readonly body: THREE.LineSegments;
}

const config = HITBOX_CONFIG;

/**
 * The Shift+F3 view: every hittable player's hit volumes as wireframes, drawn
 * over the scene. Each is placed by the same functions the server's
 * `ShotResolver` tests against (`headCentre`, `bodyCapsuleTop`), so what is
 * shown is what can be hit (assumption A-16).
 *
 * Only draws. Off by default; while off, nothing is placed or rendered. Sets
 * are pooled, and each capsule length is built once, so a frame allocates
 * nothing once every stance has been seen.
 */
export class HitboxView {
  readonly group = new THREE.Group();

  private readonly material = new THREE.LineBasicMaterial({ color: 0xff5d5d, depthTest: false, transparent: true });
  private readonly headGeometry = new THREE.WireframeGeometry(new THREE.SphereGeometry(config.headRadius, 12, 8));
  /** Capsules by the length of their centre line, mm. */
  private readonly capsules = new Map<number, THREE.WireframeGeometry>();
  private readonly sets: VolumeSet[] = [];
  private readonly placed: HitboxVolume[] = [];
  private readonly scratch: Vec3 = { x: 0, y: 0, z: 0 };

  constructor() {
    this.group.name = "hitboxes";
    this.group.visible = false;
  }

  get visible(): boolean {
    return this.group.visible;
  }

  set visible(on: boolean) {
    this.group.visible = on;
    if (!on) this.begin();
  }

  /** Starts a frame: nothing is drawn until {@link add} places it. */
  begin(): void {
    this.placed.length = 0;
    for (const set of this.sets) set.group.visible = false;
  }

  /** Draws one player's volumes. */
  add(pose: HitboxPose): void {
    const set = this.sets[this.placed.length] ?? this.createSet();
    set.group.visible = true;

    const head = headCentre(pose, this.scratch);
    set.head.position.set(head.x, head.y, head.z);
    const bottom = pose.feet.y + config.bodyBottom;
    const top = bodyCapsuleTop(pose);
    set.body.geometry = this.capsule(top - bottom);
    set.body.position.set(pose.feet.x, (bottom + top) / 2, pose.feet.z);

    this.placed.push({
      x: pose.feet.x,
      y: pose.feet.y,
      z: pose.feet.z,
      crouched: pose.crouched,
      yaw: pose.yaw,
      gait: pose.gait,
      head: { ...head },
      bodyTop: top,
    });
  }

  /** How many players' volumes are drawn. */
  get shown(): number {
    return this.visible ? this.placed.length : 0;
  }

  /** Where each drawn set stands. Development hook. */
  volumes(): HitboxVolume[] {
    return this.visible ? this.placed.map((volume) => ({ ...volume, head: { ...volume.head } })) : [];
  }

  dispose(): void {
    this.group.removeFromParent();
    this.material.dispose();
    this.headGeometry.dispose();
    for (const geometry of this.capsules.values()) geometry.dispose();
    this.capsules.clear();
  }

  private createSet(): VolumeSet {
    const group = new THREE.Group();
    const head = this.lines(this.headGeometry);
    const body = this.lines(this.capsule(config.bodyTop - config.bodyBottom));
    group.add(head, body);
    this.group.add(group);
    const set = { group, head, body };
    this.sets.push(set);
    return set;
  }

  /** A capsule whose centre line is `length` long. Three's `length` is that segment, without the caps. */
  private capsule(length: number): THREE.WireframeGeometry {
    const key = Math.round(length * 1000);
    let geometry = this.capsules.get(key);
    if (geometry === undefined) {
      geometry = new THREE.WireframeGeometry(new THREE.CapsuleGeometry(config.bodyRadius, key / 1000, 4, 12));
      this.capsules.set(key, geometry);
    }
    return geometry;
  }

  private lines(geometry: THREE.BufferGeometry): THREE.LineSegments {
    const lines = new THREE.LineSegments(geometry, this.material);
    // Drawn over everything, so a volume inside a wall or the character still shows.
    lines.renderOrder = 999;
    lines.frustumCulled = false;
    return lines;
  }
}
