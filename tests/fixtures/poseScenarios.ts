import { createHash } from "node:crypto";

import * as THREE from "three";

import { LocomotionClip } from "../../packages/client/src/character/clips.ts";
import { Player } from "../../packages/client/src/entities/Player.ts";
import { MuzzleFlashes } from "../../packages/client/src/combat/MuzzleFlash.ts";
import { RemotePlayer } from "../../packages/client/src/entities/RemotePlayer.ts";
import { EntityInterpolator } from "../../packages/client/src/net/Interpolator.ts";
import { PhysicsWorld } from "../../packages/client/src/physics/PhysicsWorld.ts";
import {
  MAX_HEALTH,
  MovementState,
  PLAYER_CONFIG,
  StateFlag,
  resolveMovementState,
  type PlayerSnapshotState,
} from "../../packages/shared/src/index.ts";
import { createPlaceholderFigure, loadShippedFigure, type Figure, type Stance } from "./characterModel.ts";
import { assetOf, stubDocument } from "./remoteCharacter.ts";

/**
 * Characters living through a script, and every bone of theirs in every frame:
 * what `poseRegression.test.ts` holds the posing code to, to the last bit.
 *
 * No server and no simulation: the script says where the character is, so a
 * change to movement cannot pass for a change to posing.
 */

const FRAME = 1 / 60;
/** Server time between two states of a remote player, frames: 20 Hz. */
export const FRAMES_A_SNAPSHOT = 3;
const FRAME_MS = 1000 / 60;
/** How far behind the newest state others are drawn, ms. */
const BEHIND_MS = 100;

/** What a character does for a stretch of frames: whole snapshots, so that a remote player's begins when a local one's does. */
export interface Chapter {
  readonly name: string;
  readonly frames: number;
  /** Along the way they face, m/s. */
  readonly speed?: number;
  /** Turning, rad/s: of the body, and of the aim beyond it. */
  readonly turn?: number;
  readonly pitch?: number;
  readonly crouched?: boolean;
  readonly aiming?: boolean;
  readonly reloading?: boolean;
  /** Metres per second upward at the start of a jump. */
  readonly jump?: number;
  readonly dead?: boolean;
  /** Where the chapter begins, when not where the last one ended: a respawn. */
  readonly at?: readonly [number, number, number];
  readonly yaw?: number;
}

/** @param shot Which way the fatal round went relative to the way the victim faces: 0 strikes the back. */
export interface Life {
  readonly chapters: readonly Chapter[];
  readonly shot: number;
}

/** The rest of a life once shot: falling, lying, and up again somewhere else, on the move at once. */
const dieAndReturn: readonly Chapter[] = [
  { name: "dying", frames: 51, dead: true },
  { name: "lying", frames: 39, dead: true },
  { name: "respawned", frames: 12, at: [-14, 0.5, 9], yaw: -2 },
  { name: "running again", frames: 24, speed: 4.5, turn: -1 },
  { name: "killed again", frames: 21, dead: true },
  { name: "respawned again", frames: 15, at: [6, 0, -6], yaw: 3.1, aiming: true },
];

export const LIVES = {
  "shot in the front on the run": {
    shot: Math.PI,
    chapters: [
      { name: "standing", frames: 30, at: [3, 0.4, -5], yaw: 0.7 },
      { name: "walking", frames: 24, speed: 1.6, turn: 1.5, pitch: 0.4 },
      { name: "sprinting", frames: 30, speed: 7, turn: -2 },
      { name: "jumping", frames: 39, speed: 5, jump: 5 },
      { name: "running", frames: 24, speed: 4.5, turn: 2 },
      ...dieAndReturn,
    ],
  },
  "shot in the back while aiming up": {
    shot: 0,
    chapters: [
      { name: "aiming down", frames: 24, at: [-2, 0, 8], yaw: 3, aiming: true, pitch: 1.2 },
      { name: "aiming on the move", frames: 39, speed: 2, turn: 3, aiming: true, pitch: -0.5 },
      { name: "aiming up", frames: 24, aiming: true, pitch: -1.3 },
      ...dieAndReturn,
    ],
  },
  "shot from the side, crouched and reloading": {
    shot: Math.PI / 2,
    chapters: [
      { name: "crouched", frames: 24, at: [0, 0.2, 0], yaw: -1, crouched: true, aiming: true, pitch: 0.3 },
      { name: "creeping", frames: 39, speed: 1.8, turn: 1, crouched: true },
      { name: "jumping crouched", frames: 30, speed: 1.8, jump: 4, crouched: true },
      { name: "reloading", frames: 21, crouched: true, reloading: true },
      ...dieAndReturn,
    ],
  },
} satisfies Readonly<Record<string, Life>>;

/** The character at one frame of its script. */
interface Moment {
  readonly chapter: string;
  readonly first: boolean;
  readonly state: PlayerSnapshotState;
  readonly speed: number;
  readonly movement: MovementState;
}

function* moments({ chapters }: Life): Generator<Moment> {
  let [x, y, z, yaw] = [0, 0, 0, 0];
  for (const { name, frames, speed = 0, turn = 0, pitch = 0, crouched = false, aiming = false, reloading = false, jump, dead = false, ...start } of chapters as readonly Chapter[]) {
    if (start.at !== undefined) [x, y, z] = start.at;
    yaw = start.yaw ?? yaw;
    const floor = y;
    let rising = jump ?? 0;
    let grounded = jump === undefined;
    for (let i = 0; i < frames; i++) {
      yaw += turn * FRAME;
      const velocity = { x: -Math.sin(yaw) * speed, y: grounded ? 0 : rising, z: -Math.cos(yaw) * speed };
      x += velocity.x * FRAME;
      z += velocity.z * FRAME;
      if (!grounded) {
        y += rising * FRAME;
        rising -= 15 * FRAME;
        if (y <= floor) [y, grounded] = [floor, true];
      }
      const stateFlags =
        (grounded ? StateFlag.Grounded : 0) |
        (crouched ? StateFlag.Crouched : 0) |
        (aiming ? StateFlag.Aiming : 0) |
        (reloading ? StateFlag.Reloading : 0);
      yield {
        chapter: name,
        first: i === 0,
        speed,
        movement: resolveMovementState(speed, velocity.y, grounded, crouched, PLAYER_CONFIG),
        state: { playerId: 1, position: { x, y, z }, velocity, yaw, pitch, stateFlags, health: dead ? 0 : MAX_HEALTH },
      };
    }
  }
}

/** Every number of every object of a character, as the renderer would find them. */
export type Sink = (chapter: string, character: THREE.Object3D) => void;

/** One character on its way through a life, a frame at a time. */
export interface Actor {
  readonly figure: Figure;
  readonly object: THREE.Object3D;
  /** Draws the next frame. Returns its chapter, or `null` when the script is over. */
  next(): string | null;
  dispose(): void;
}

/** The player at this keyboard: the client's own `Player`, called as `Game.render` calls it. */
export async function localActor(life: Life): Promise<Actor> {
  stubDocument();
  const physics = await PhysicsWorld.create();
  const figure = await loadShippedFigure();
  const player = new Player(physics, assetOf(figure), { x: 0, y: 0, z: 0 });
  player.setWeaponGrips({ right: figure.rifle.gripRight, left: figure.rifle.gripLeft });
  const script = moments(life);
  return {
    figure,
    object: player.object,
    dispose: () => player.dispose(),
    next() {
      const { value: moment } = script.next();
      if (moment === undefined) return null;
      const { position, velocity, yaw, pitch, stateFlags, health } = (moment as Moment).state;
      const { chapter, first, speed, movement } = moment as Moment;
      const dead = health === 0;
      const aiming = (stateFlags & StateFlag.Aiming) !== 0;
      const lowered = (stateFlags & StateFlag.Reloading) !== 0;
      Object.assign(player.state.position, position);
      Object.assign(player.state.velocity, velocity);
      player.state.yaw = yaw;
      player.state.grounded = (stateFlags & StateFlag.Grounded) !== 0;
      player.state.crouching = (stateFlags & StateFlag.Crouched) !== 0;
      player.state.measuredSpeed = speed;
      player.state.movementState = movement;
      player.snapTo();
      if (dead && first) player.showDeath(yaw + life.shot);
      player.render(1, FRAME, dead);
      player.applyWeaponPose(
        {
          aiming: aiming && !lowered,
          sprinting: lowered || (movement === MovementState.Sprint && !aiming),
          aimYaw: yaw,
          aimPitch: pitch,
          bodyYaw: yaw,
          recoilPitch: 0,
          crouchBlend: player.crouchBlend,
        },
        FRAME,
      );
      return chapter;
    },
  };
}

/**
 * The muzzle flash that hung unlit from every other player's rifle when the
 * fingerprints were recorded, and is now drawn apart. They hold everything on
 * the character, so without it they would all be new, and prove nothing.
 */
function idleFlash(): THREE.Object3D {
  const [flash, cone, glow] = [new THREE.Object3D(), new THREE.Object3D(), new THREE.Object3D()];
  cone.rotation.x = -Math.PI / 2;
  cone.position.z = -0.11;
  glow.scale.setScalar(0.34);
  return flash.add(cone, glow);
}

/** Another player: the client's own `RemotePlayer`, drawn from states a tenth of a second old. */
export async function remoteActor(life: Life): Promise<Actor> {
  stubDocument();
  const figure = await loadShippedFigure();
  const remote = new RemotePlayer(1, "remote", new MuzzleFlashes());
  remote.attachAsset(assetOf(figure));
  // The figure has a rifle of its own; the last is the player's.
  remote.object.getObjectsByProperty("name", "muzzle").at(-1)?.add(idleFlash());
  const interpolator = new EntityInterpolator();
  const script = [...moments(life)];
  let frame = -1;
  let toldOf = -1;
  const behind = Math.round(BEHIND_MS / FRAME_MS);
  // The first states are there before anything is drawn, as after joining.
  const receive = (at: number): void => {
    const moment = script[at];
    if (moment !== undefined && at % FRAMES_A_SNAPSHOT === 0) interpolator.push(at * FRAME_MS, moment.state);
  };
  for (let at = 0; at < behind; at++) receive(at);
  return {
    figure,
    object: remote.object,
    dispose: () => remote.dispose(),
    next() {
      frame += 1;
      const moment = script[frame];
      if (moment === undefined) return null;
      const arriving = frame + behind;
      receive(arriving);
      const newest = script[arriving];
      if (newest?.state.health === 0 && newest.first && arriving > toldOf && script[arriving - 1]?.state.health !== 0) {
        toldOf = arriving;
        remote.showDeath(newest.state.yaw + life.shot);
      }
      remote.update(interpolator, frame * FRAME_MS, FRAME);
      return moment.chapter;
    },
  };
}

/** Draws every actor in turn, frame by frame in one scene, as the game does. */
export function play(actors: readonly Actor[], see: (actor: number, chapter: string) => void): void {
  const scene = new THREE.Scene();
  scene.add(...actors.map(({ object }) => object));
  for (let playing = true; playing; ) {
    const chapters = actors.map((actor) => actor.next());
    playing = chapters.some((chapter) => chapter !== null);
    scene.updateMatrixWorld();
    for (const [i, chapter] of chapters.entries()) if (chapter !== null) see(i, chapter);
  }
  for (const actor of actors) actor.dispose();
}

/** Settled stances of a figure: every clip, carried, aimed and sprinting, over the whole range of the aim. */
export function* stances(): Generator<Stance> {
  for (const clip of Object.values(LocomotionClip)) {
    const crouched = clip === LocomotionClip.CrouchIdle || clip === LocomotionClip.CrouchMove;
    for (const hold of [{}, { aiming: true }, { sprinting: true }]) {
      for (const up of [-80, -30, 0, 45, 80]) for (const left of [-60, 0, 60]) yield { clip, crouched, up, left, recoil: 3, ...hold };
    }
  }
}

function settle(figure: Figure, see: Sink): void {
  figure.actor.position.set(12.3, 0.4, -7.7);
  figure.actor.rotation.y = 0.7;
  for (const stance of stances()) figure.hold(stance, () => see("settled", figure.actor), 8);
}

const names = Object.keys(LIVES) as (keyof typeof LIVES)[];

/** Everything the posing code is held to, by name. */
export const SCENARIOS: ReadonlyMap<string, (see: Sink) => Promise<void>> = new Map([
  ["settled stances", async (see: Sink) => settle(await loadShippedFigure(), see)],
  ["settled stances of the placeholder", async (see: Sink) => settle(createPlaceholderFigure(), see)],
  ...names.flatMap((name) =>
    ([["local", localActor], ["remote", remoteActor]] as const).map(
      ([who, make]) =>
        [
          `${who} player, ${name}`,
          async (see: Sink) => {
            const actor = await make(LIVES[name]);
            play([actor], (_, chapter) => see(chapter, actor.object));
          },
        ] as const,
    ),
  ),
]);

/** Hands over every matrix of a character. */
export function eachMatrix(character: THREE.Object3D, see: (elements: readonly number[], node: THREE.Object3D) => void): void {
  character.traverse((node) => see(node.matrixWorld.elements, node));
}

/** A fingerprint of everything seen: the same only if every bit is. */
export class Fingerprint {
  private readonly hash = createHash("sha256");
  poses = 0;
  numbers = 0;

  add(character: THREE.Object3D): void {
    const all: number[] = [];
    eachMatrix(character, (elements) => all.push(...elements));
    this.hash.update(new Float64Array(all));
    this.poses += 1;
    this.numbers += all.length;
  }

  toString(): string {
    return this.hash.digest("hex").slice(0, 32);
  }
}
