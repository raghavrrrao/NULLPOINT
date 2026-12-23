import * as THREE from "three";

import { angleDelta, clamp, type Vec3 } from "@nullpoint/shared";

import { ON_THE_BACK, ON_THE_FACE, type DeathKey } from "./deathKeys.ts";
import { poseBone, readBindPose, type BindPose } from "./retarget.ts";
import { BoneName, type HumanoidRig } from "./rig.ts";
import type { WeaponPose } from "./weaponPose.ts";

/**
 * How a death is drawn, for the local player and everyone else alike: the body
 * jerks, its knees go, and it falls the way the killing round was travelling
 * and lies there, the rifle on the floor under its right hand.
 *
 * Procedural, until the character has death clips, and not a ragdoll: it is a
 * function of the time since the death, the round's direction and the pose the
 * player was killed in, so two clients that agree on those draw the same body.
 * It takes over the whole skeleton. The aim, the locomotion clips and the way
 * the dead player's body turns with their mouse no longer reach it.
 *
 * **Only drawing.** Who is dead, since when and for how long is the server's
 * (`NETWORK_PROTOCOL.md` §5.7); the character's own position never moves.
 */

/** The body topples between these, seconds after the death: slowly, then all at once, as falling things do. */
const TOPPLE_FROM = 0.08;
const TOPPLE_TO = 0.62;
/** Twisting toward the way it falls, and the feet sliding out from under it. */
const TWIST_TO = 0.5;
/** The rifle leaves the hold it was in and reaches the floor between these. */
const DROP_FROM = 0.16;
const DROP_TO = 0.7;
/** By when the floor carries the body rather than the pose it was killed in. */
const CONTACT_BY = 0.12;

/** A round from behind by at least this (the cosine) puts the body on its face. From a side it goes on its back. */
const FROM_BEHIND = 0.3;

/** Head to heel when lying, and how far the feet slide back so that the body drops near where it stood, m. */
const LYING_LENGTH = 1.85;
const FEET_SLIDE = 0.55;
/** Height the way is felt for walls at: above a step, under any cover, m. */
const FEELER_HEIGHT = 0.35;

/** Where the rifle comes to rest: along the body from the heels, out to its right, and its half-thickness, m. */
const RIFLE_ALONG = 1.02;
const RIFLE_OUT = 0.44;
const RIFLE_UP = 0.045;
/** The way the barrel then points: back past the hip, and away from the body. */
const BARREL_BACK = 0.8;
const BARREL_OUT = 0.6;
/** What of the rifle can meet the floor first, in its own axes, m: muzzle, butt, magazine and grip. */
const RIFLE_ENDS: readonly THREE.Vector3[] = [
  new THREE.Vector3(0, 0.06, -0.73),
  new THREE.Vector3(0, 0.015, 0.15),
  new THREE.Vector3(0, -0.085, -0.19),
  new THREE.Vector3(0, -0.11, -0.02),
];

/** Flesh round a joint, m: how close to the floor it gets. The feet's is measured from how the character stands. */
const FLESH: Readonly<Partial<Record<BoneName, number>>> = {
  [BoneName.Hips]: 0.12,
  [BoneName.Chest]: 0.13,
  [BoneName.Head]: 0.1,
  [BoneName.ForearmL]: 0.05,
  [BoneName.HandL]: 0.04,
  [BoneName.ShinL]: 0.06,
  [BoneName.ShinR]: 0.06,
};

/** From the ankle to the tip of the toes, m: a body falling on its face goes over them. */
const TOE_AHEAD = 0.17;
const TOE_FLESH = 0.03;

/** How far a level ray gets before the map stops it, up to `distance`, m. */
export type FreeWay = (from: Readonly<Vec3>, direction: Readonly<Vec3>, distance: number) => number;

/** How far a character dead for `seconds` has toppled: 0 standing, 1 lying. */
export function fallAfter(seconds: number): number {
  return clamp((seconds - TOPPLE_FROM) / (TOPPLE_TO - TOPPLE_FROM), 0, 1) ** 2;
}

function ease(seconds: number, from: number, to: number): number {
  const t = clamp((seconds - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
}

/** A bone the death poses, and what it is brought back to. */
interface Posed {
  readonly bone: THREE.Object3D;
  /** Its keys, or `null` to go back to rest: a neck or a shoulder blade. */
  readonly slot: BoneName | null;
  readonly rest: THREE.Quaternion;
  /** As drawn when the player was killed. */
  readonly killed: THREE.Quaternion;
}

export class DeathPose {
  private readonly body: THREE.Object3D;
  private readonly rig: HumanoidRig;
  private readonly weapon: WeaponPose;
  private readonly freeWay: FreeWay;
  private readonly bind: BindPose;
  private readonly bones: readonly Posed[];
  private readonly hipsRest: THREE.Vector3;
  private readonly footHeight: number;
  /** Each foot, and its toes in its own axes. */
  private readonly toes: readonly { readonly foot: THREE.Object3D; readonly toe: THREE.Vector3 }[];

  private active = false;
  private keys: readonly DeathKey[] = ON_THE_BACK;
  private onFace = false;
  /** World yaws: the body's when killed, the turn it makes, and the way it falls. */
  private killedYaw = 0;
  private turn = 0;
  private slide = 0;
  private readonly along = new THREE.Vector3();
  private readonly hipsKilled = new THREE.Vector3();
  private readonly heldAt = new THREE.Vector3();
  private readonly held = new THREE.Quaternion();

  private readonly from = new THREE.Quaternion();
  private readonly to = new THREE.Quaternion();
  private readonly scratch = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();
  private readonly basis = new THREE.Matrix4();
  private readonly rifleAt = new THREE.Vector3();
  private readonly rifleTurn = new THREE.Quaternion();

  /**
   * Call before anything has posed the skeleton.
   *
   * @param body Between the character's place in the world and its model: this
   *             moves and turns it, and nothing else may.
   */
  constructor(body: THREE.Object3D, rig: HumanoidRig, weapon: WeaponPose, freeWay: FreeWay) {
    this.body = body;
    this.rig = rig;
    this.weapon = weapon;
    this.freeWay = freeWay;
    this.bind = readBindPose(rig);
    const posed = (bone: THREE.Object3D, slot: BoneName | null): Posed => ({
      bone,
      slot,
      rest: bone.quaternion.clone(),
      killed: new THREE.Quaternion(),
    });
    const loose = [rig.torso.neck?.bone, rig.arms.left.clavicle, rig.arms.right.clavicle];
    this.bones = [
      ...Object.values(BoneName).map((slot) => posed(rig.bones[slot], slot)),
      ...loose.flatMap((bone) => (bone === null || bone === undefined ? [] : [posed(bone, null)])),
    ];
    const hips = rig.bones[BoneName.Hips];
    this.hipsRest = hips.position.clone();
    const { right, left } = weapon.footHeight();
    this.footHeight = Math.min(right, left) * rig.root.getWorldScale(this.scratch).y;
    this.toes = [BoneName.FootL, BoneName.FootR].map((slot) => {
      const foot = rig.bones[slot];
      const toe = this.scratch.set(0, TOE_FLESH - this.footHeight, -TOE_AHEAD);
      body.getWorldQuaternion(this.from);
      return { foot, toe: foot.worldToLocal(toe.applyQuaternion(this.from).add(foot.getWorldPosition(this.offset)).clone()) };
    });
  }

  /**
   * Draws the body `seconds` after the death. The character's place must be set.
   *
   * @param shotYaw The way the round went, or `null` for someone who was not
   *                told: the body then falls backward.
   */
  update(seconds: number, shotYaw: number | null): void {
    if (!this.active) this.begin(shotYaw);
    this.placeBody(seconds, 0);
    this.poseBones(seconds);
    // The floor holds up whatever is lowest: the feet while the knees fold, then
    // the back. The lift is found with the body where it is, so it is exact.
    this.body.updateWorldMatrix(true, true);
    this.placeBody(seconds, -this.clearance() * clamp(seconds / CONTACT_BY, 0, 1));
    this.body.updateWorldMatrix(true, true);
    this.placeRifle(seconds);
  }

  /** Gives the skeleton back as it was before anything posed it. */
  end(): void {
    if (!this.active) return;
    this.active = false;
    this.body.position.set(0, 0, 0);
    this.body.rotation.set(0, 0, 0);
    for (const { bone, rest } of this.bones) bone.quaternion.copy(rest);
    this.rig.bones[BoneName.Hips].position.copy(this.hipsRest);
  }

  private begin(shotYaw: number | null): void {
    this.active = true;
    const place = this.body.parent;
    this.killedYaw = place?.rotation.y ?? 0;
    const yaw = shotYaw ?? this.killedYaw + Math.PI;
    this.onFace = Math.cos(yaw - this.killedYaw) > FROM_BEHIND;
    this.keys = this.onFace ? ON_THE_FACE : ON_THE_BACK;
    // Turned to face along the fall, or away from it, so it lands flat.
    this.turn = angleDelta(this.killedYaw, this.onFace ? yaw : yaw + Math.PI);
    this.along.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    this.slide = this.findRoom(place?.position ?? this.scratch.set(0, 0, 0));

    for (const { bone, killed } of this.bones) killed.copy(bone.quaternion);
    this.hipsKilled.copy(this.rig.bones[BoneName.Hips].position);
    const { weaponSocket } = this.rig;
    this.heldAt.copy(weaponSocket.position);
    this.held.copy(weaponSocket.quaternion);
  }

  /** How far back the feet slide: enough that a wall ahead stops short of the head, if there is the room behind. */
  private findRoom({ x, y, z }: THREE.Vector3): number {
    const from = { x, y: y + FEELER_HEIGHT, z };
    const { along } = this;
    const ahead = this.freeWay(from, along, LYING_LENGTH);
    const behind = this.freeWay(from, { x: -along.x, y: 0, z: -along.z }, LYING_LENGTH);
    return Math.min(Math.max(FEET_SLIDE, LYING_LENGTH - ahead), behind);
  }

  private placeBody(seconds: number, lift: number): void {
    const { body } = this;
    const placeYaw = body.parent?.rotation.y ?? 0;
    body.rotation.order = "YXZ";
    body.rotation.set(
      fallAfter(seconds) * (this.onFace ? -Math.PI / 2 : Math.PI / 2),
      this.killedYaw + this.turn * ease(seconds, 0, TWIST_TO) - placeYaw,
      0,
    );
    body.position.copy(this.along).multiplyScalar(-this.slide * ease(seconds, TOPPLE_FROM, TOPPLE_TO));
    body.position.y = lift;
    body.position.applyAxisAngle(THREE.Object3D.DEFAULT_UP, -placeYaw);
  }

  private poseBones(seconds: number): void {
    const next = this.keys.findIndex((key) => seconds < key.at);
    const to = this.keys[next === -1 ? this.keys.length - 1 : next];
    if (to === undefined) return;
    const from = next === -1 ? to : this.keys[next - 1];
    const since = from?.at ?? 0;
    const t = next === -1 ? 1 : ease(seconds, since, to.at);

    for (const { bone, slot, rest, killed } of this.bones) {
      if (slot === null) this.to.copy(rest);
      else poseBone(this.bind, slot, to.rotations[slot] ?? [0, 0, 0], this.to);
      if (from === undefined) this.from.copy(killed);
      else if (slot === null) this.from.copy(rest);
      else poseBone(this.bind, slot, from.rotations[slot] ?? [0, 0, 0], this.from);
      bone.quaternion.slerpQuaternions(this.from, this.to, t);
    }
    // Whatever a clip had done to the pelvis's height: the floor sets it now.
    this.rig.bones[BoneName.Hips].position.lerpVectors(this.hipsKilled, this.hipsRest, ease(seconds, 0, CONTACT_BY));
  }

  /** How far the lowest part of the body is above the character's floor, m. Negative under it. */
  private clearance(): number {
    const floor = this.body.parent?.position.y ?? 0;
    const above = (bone: BoneName, flesh: number): number =>
      this.rig.bones[bone].getWorldPosition(this.scratch).y - flesh - floor;
    let lowest = Math.min(above(BoneName.FootL, this.footHeight), above(BoneName.FootR, this.footHeight));
    for (const [bone, flesh] of Object.entries(FLESH) as [BoneName, number][]) lowest = Math.min(lowest, above(bone, flesh));
    for (const { foot, toe } of this.toes) {
      lowest = Math.min(lowest, foot.localToWorld(this.scratch.copy(toe)).y - TOE_FLESH - floor);
    }
    return lowest;
  }

  /** From the hold it was in, falling with the chest, to flat on the floor beside the body. The hand goes with it. */
  private placeRifle(seconds: number): void {
    const { weaponSocket: socket } = this.rig;
    const { parent } = socket;
    const place = this.body.parent;
    if (parent === null || place === null) return;
    const dropped = ease(seconds, DROP_FROM, DROP_TO);
    socket.position.copy(this.heldAt);
    socket.quaternion.copy(this.held);
    socket.updateWorldMatrix(true, false);
    socket.getWorldPosition(this.rifleAt);
    socket.getWorldQuaternion(this.rifleTurn);

    // On its left side: the grip's own right faces up, and the palm lies on it.
    const { along, scratch, offset } = this;
    const up = THREE.Object3D.DEFAULT_UP;
    const out = offset.crossVectors(along, up).multiplyScalar(this.onFace ? 1 : -1);
    const back = scratch.copy(along).multiplyScalar(BARREL_BACK).addScaledVector(out, -BARREL_OUT).normalize();
    this.basis.makeBasis(up, new THREE.Vector3().crossVectors(back, up), back);
    this.rifleTurn.slerp(this.to.setFromRotationMatrix(this.basis), dropped);
    out.multiplyScalar(RIFLE_OUT).addScaledVector(along, RIFLE_ALONG - this.slide).add(place.position);
    out.y = place.position.y + RIFLE_UP;
    this.rifleAt.lerp(out, dropped);

    let under = 0;
    for (const end of RIFLE_ENDS) {
      const { y } = scratch.copy(end).applyQuaternion(this.rifleTurn);
      under = Math.max(under, place.position.y + RIFLE_UP - (this.rifleAt.y + y));
    }
    this.rifleAt.y += under * dropped ** 0.25;

    socket.position.copy(parent.worldToLocal(this.rifleAt));
    socket.quaternion.copy(parent.getWorldQuaternion(this.to).invert()).multiply(this.rifleTurn);
    this.weapon.trail(dropped);
  }
}
