import { readFileSync } from "node:fs";

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

import { LogLevel, setLogLevel, type HitboxGait } from "../../packages/shared/src/index.ts";
import { createLocomotionClips, LocomotionClip } from "../../packages/client/src/character/clips.ts";
import { FootGrounding } from "../../packages/client/src/character/footGrounding.ts";
import { buildHumanoidRig } from "../../packages/client/src/character/humanoidRig.ts";
import { QUATERNIUS_BONE_MAP, QUATERNIUS_RIG } from "../../packages/client/src/character/quaterniusSkeleton.ts";
import { BoneName, createHumanoidRig, normalizeToHeight, type HumanoidRig } from "../../packages/client/src/character/rig.ts";
import { prepareModel } from "../../packages/client/src/character/sharedModel.ts";
import { WeaponPose } from "../../packages/client/src/character/weaponPose.ts";
import { RIFLE_PARTS, createRifleModel, type RifleModel } from "../../packages/client/src/combat/RifleModel.ts";

/**
 * The game's characters holding the game's rifle, posed without a browser.
 *
 * The rig, the clips, the foot grounding and the pose are the client's own, run
 * in the order `Player.update` runs them. What is measured is not: every probe
 * here is fixed to the skeleton before anything has posed it, so a test says
 * what the *drawn* figure does and cannot share a mistaken sign with the code.
 */

/** How the figure stands and where it aims. Angles in degrees; `up` is positive above the horizon. */
export interface Stance {
  readonly clip?: LocomotionClip;
  readonly aiming?: boolean;
  readonly sprinting?: boolean;
  readonly crouched?: boolean;
  readonly gait?: HitboxGait;
  /** Aim above the horizon. */
  readonly up?: number;
  /** Aim to the left of the way the body faces. */
  readonly left?: number;
  /** Muzzle climb still to be recovered. */
  readonly recoil?: number;
}

const MODEL = new URL("../../assets/source/models/Superhero_Male_FullBody", import.meta.url);
/** Seconds a pose is given to settle: its blends are exponential. */
const SETTLE = 2;

export class Figure {
  readonly rig: HumanoidRig;
  readonly rifle: RifleModel = createRifleModel();
  readonly pose: WeaponPose;
  /** What the game moves and turns: the feet, facing −Z. */
  readonly actor = new THREE.Object3D();
  private readonly clips: ReadonlyMap<LocomotionClip, THREE.AnimationClip>;
  private readonly mixer: THREE.AnimationMixer;
  private readonly grounding: FootGrounding;
  private readonly fronts = new Map<BoneName, THREE.Vector3>();
  private readonly elbows = new Map<BoneName, THREE.Vector3>();

  constructor(rig: HumanoidRig) {
    this.rig = rig;
    this.actor.add(rig.root);
    this.actor.updateMatrixWorld(true);
    for (const name of [BoneName.Chest, BoneName.Head]) this.fronts.set(name, this.intoBone(name, FRONT));
    for (const [upper, lower] of [[BoneName.ArmL, BoneName.ForearmL], [BoneName.ArmR, BoneName.ForearmR]] as const) {
      // An arm at rest, held out or hanging, folds toward the front.
      const along = this.joint(lower).sub(this.joint(upper)).normalize();
      this.elbows.set(upper, this.intoBone(upper, along.cross(FRONT).normalize()));
    }

    this.clips = createLocomotionClips(rig);
    this.mixer = new THREE.AnimationMixer(rig.root);
    this.grounding = new FootGrounding(rig);
    this.pose = new WeaponPose(rig);
    rig.weaponSocket.add(this.rifle.root);
    this.pose.setGrips({ right: this.rifle.gripRight, left: this.rifle.gripLeft });
  }

  /** Settles into a stance, then hands over the figure as drawn: once, or at `samples` points of the clip. */
  hold(stance: Stance, see: () => void, samples = 1): void {
    const clip = this.clips.get(stance.clip ?? LocomotionClip.Idle);
    if (clip === undefined) throw new Error(`no ${stance.clip} clip`);
    this.mixer.stopAllAction();
    this.mixer.clipAction(clip).play();
    this.draw(stance, 0, SETTLE);
    for (let i = 0; i < samples; i++) {
      this.draw(stance, (i / samples) * clip.duration, i === 0 ? SETTLE : clip.duration / samples);
      see();
    }
  }

  private draw(stance: Stance, time: number, dt: number): void {
    this.mixer.setTime(time);
    this.grounding.update(true, dt);
    this.pose.apply(
      {
        aiming: stance.aiming === true,
        sprinting: stance.sprinting === true,
        aimYaw: THREE.MathUtils.degToRad(stance.left ?? 0),
        aimPitch: -THREE.MathUtils.degToRad(stance.up ?? 0),
        bodyYaw: 0,
        recoilPitch: THREE.MathUtils.degToRad(stance.recoil ?? 0),
        crouchBlend: stance.crouched === true ? 1 : 0,
      },
      dt,
    );
    this.actor.updateMatrixWorld(true);
  }

  /** How far above the horizon a bone faces that faced the front at rest, degrees. */
  facing(name: BoneName): number {
    const front = this.fronts.get(name);
    if (front === undefined) throw new Error(`${name} is not watched`);
    const world = front.clone().applyQuaternion(this.rig.bones[name].getWorldQuaternion(new THREE.Quaternion()));
    return THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(world.y, -1, 1)));
  }

  joint(name: BoneName): THREE.Vector3 {
    return this.rig.bones[name].getWorldPosition(new THREE.Vector3());
  }

  /** How far an elbow folds, and how far of that is sideways to the way it folds at rest, degrees. */
  elbow(side: Side): { fold: number; sideways: number } {
    const { upper, lower, hand } = ARMS[side];
    const hinge = this.elbows.get(upper);
    if (hinge === undefined) throw new Error("no elbow");
    const along = this.joint(lower).sub(this.joint(upper)).normalize();
    const forearm = this.joint(hand).sub(this.joint(lower)).normalize();
    const axis = hinge.clone().applyQuaternion(this.rig.bones[upper].getWorldQuaternion(new THREE.Quaternion()));
    return {
      fold: THREE.MathUtils.radToDeg(Math.atan2(along.clone().cross(forearm).dot(axis), along.dot(forearm))),
      sideways: THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(Math.abs(forearm.dot(axis)), 0, 1))),
    };
  }

  /** Where a joint of the skeleton is that the game has no name for: a knuckle, a fingertip. */
  point(name: string): THREE.Vector3 {
    const found = this.rig.root.getObjectByName(name);
    if (found === undefined) throw new Error(`the skeleton has no ${name}`);
    return found.getWorldPosition(new THREE.Vector3());
  }

  /** How far a hand is bent from its forearm, degrees. */
  wrist(side: Side): number {
    const { lower, hand } = ARMS[side];
    const wrist = this.joint(hand);
    const fingers = this.point(`middle_01_${side[0]}`).sub(wrist);
    return THREE.MathUtils.radToDeg(wrist.sub(this.joint(lower)).angleTo(fingers));
  }

  /** The middle of the skin that follows a hand but none of its fingers. */
  handMiddle(side: Side): THREE.Vector3 {
    const middle = new THREE.Vector3();
    let count = 0;
    this.rig.root.traverse((object) => {
      if (!(object instanceof THREE.SkinnedMesh)) return;
      const mesh: THREE.SkinnedMesh = object;
      const hand = mesh.skeleton.bones.indexOf(this.rig.bones[ARMS[side].hand] as THREE.Bone);
      const bones = mesh.geometry.getAttribute("skinIndex");
      const weights = mesh.geometry.getAttribute("skinWeight");
      const vertex = new THREE.Vector3();
      for (let i = 0; i < bones.count; i++) {
        let heaviest = 0;
        for (let k = 1; k < 4; k++) if (weights.getComponent(i, k) > weights.getComponent(i, heaviest)) heaviest = k;
        if (bones.getComponent(i, heaviest) !== hand) continue;
        middle.add(mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld));
        count += 1;
      }
    });
    return middle.divideScalar(count);
  }

  /** A part of the rifle, as a box in the rifle's frame, measured from the vertices drawn for it. */
  riflePart(name: string): RiflePart {
    const mesh = this.rifle.root.getObjectByName("rifle-body");
    const index = RIFLE_PARTS.findIndex((part) => part.name === name);
    if (!(mesh instanceof THREE.Mesh) || index < 0) throw new Error(`the rifle has no ${name}`);
    const position: THREE.BufferAttribute = mesh.geometry.getAttribute("position");
    const count = position.count / RIFLE_PARTS.length;
    const box = new THREE.Box3();
    for (let i = index * count; i < (index + 1) * count; i++) box.expandByPoint(new THREE.Vector3().fromBufferAttribute(position, i));
    return new RiflePart(box, mesh.matrixWorld);
  }

  private intoBone(name: BoneName, direction: THREE.Vector3): THREE.Vector3 {
    return direction.clone().applyQuaternion(this.rig.bones[name].getWorldQuaternion(new THREE.Quaternion()).invert());
  }
}

export class RiflePart {
  private readonly box: THREE.Box3;
  private readonly toPart: THREE.Matrix4;

  constructor(box: THREE.Box3, world: THREE.Matrix4) {
    this.box = box;
    this.toPart = world.clone().invert();
  }

  /** Distance from the part's surface: negative inside it, m. */
  distance(point: THREE.Vector3): number {
    const local = point.clone().applyMatrix4(this.toPart);
    const outside = this.box.distanceToPoint(local);
    if (outside > 0) return outside;
    const { min, max } = this.box;
    return -Math.min(local.x - min.x, max.x - local.x, local.y - min.y, max.y - local.y, local.z - min.z, max.z - local.z);
  }

  /** Whether the part stands between two points: a hand closed round it. */
  between(a: THREE.Vector3, b: THREE.Vector3): boolean {
    const from = a.clone().applyMatrix4(this.toPart);
    const to = b.clone().applyMatrix4(this.toPart);
    const length = to.distanceTo(from);
    const hit = new THREE.Ray(from, to.sub(from).normalize()).intersectBox(this.box, new THREE.Vector3());
    return hit !== null && hit.distanceTo(from) <= length;
  }
}

export type Side = "left" | "right";
export const ARMS = {
  left: { upper: BoneName.ArmL, lower: BoneName.ForearmL, hand: BoneName.HandL },
  right: { upper: BoneName.ArmR, lower: BoneName.ForearmR, hand: BoneName.HandR },
} as const;

const FRONT = new THREE.Vector3(0, 0, -1);

/** The character players see, as `CharacterAsset.ts` builds it, less the textures: those need a browser. */
export async function loadShippedFigure(): Promise<Figure> {
  setLogLevel(LogLevel.Error);
  const gltf = await new GLTFLoader().parseAsync(readModel(), "");
  prepareModel(gltf.scene);
  const built = buildHumanoidRig(gltf.scene, QUATERNIUS_BONE_MAP, QUATERNIUS_RIG);
  if (built === null) throw new Error("the skeleton could not be mapped");
  return new Figure(built.rig);
}

/** The procedural stand-in that is drawn when the model cannot be loaded. */
export function createPlaceholderFigure(): Figure {
  const rig = createHumanoidRig();
  normalizeToHeight(rig.root, 1.8);
  return new Figure(rig);
}

/** The model's two files as one GLB, which the loader reads without fetching anything. */
function readModel(): ArrayBuffer {
  const json = JSON.parse(readFileSync(new URL(`${MODEL.href}.gltf`), "utf8")) as Record<string, unknown> & {
    materials: { name: string }[];
    buffers: { byteLength: number }[];
  };
  for (const unused of ["images", "textures", "samplers"]) delete json[unused];
  json.materials = json.materials.map(({ name }) => ({ name }));
  json.buffers = json.buffers.map(({ byteLength }) => ({ byteLength }));

  const text = Buffer.from(JSON.stringify(json));
  const chunks = [
    { type: 0x4e4f534a, data: Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, " ")]) },
    { type: 0x004e4942, data: readFileSync(new URL(`${MODEL.href}.bin`)) },
  ];
  const parts = chunks.flatMap(({ type, data }) => {
    const header = Buffer.alloc(8);
    header.writeUInt32LE(data.length, 0);
    header.writeUInt32LE(type, 4);
    return [header, data];
  });
  const start = Buffer.alloc(12);
  start.write("glTF", 0, "latin1");
  start.writeUInt32LE(2, 4);
  start.writeUInt32LE(12 + parts.reduce((sum, part) => sum + part.length, 0), 8);
  return new Uint8Array(Buffer.concat([start, ...parts])).buffer;
}
