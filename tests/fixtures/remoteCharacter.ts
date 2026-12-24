import * as THREE from "three";

import {
  ASSAULT_RIFLE,
  Button,
  CombatEventKind,
  SIM_HZ,
  createInputCommand,
  createRewoundPlayer,
  headCentre,
  muzzlePosition,
  sampleHistory,
  shotDamage,
  shotPivot,
  vec3,
  type DeathEvent,
  type GameplayMap,
  type HitZone,
  type PlayerSnapshotState,
  type ShotEvent,
  type TimedStates,
  type Vec3,
} from "../../packages/shared/src/index.ts";
import { measureBodyLandmarks, type BodyPoint } from "../../packages/client/src/character/bodyLandmarks.ts";
import type { CharacterAsset } from "../../packages/client/src/character/CharacterAsset.ts";
import type { FreeWay } from "../../packages/client/src/character/deathPose.ts";
import { createLocomotionClips } from "../../packages/client/src/character/clips.ts";
import { BoneName } from "../../packages/client/src/character/rig.ts";
import { ImpactEffects } from "../../packages/client/src/combat/ImpactEffects.ts";
import { MuzzleFlashes } from "../../packages/client/src/combat/MuzzleFlash.ts";
import { RemotePlayer } from "../../packages/client/src/entities/RemotePlayer.ts";
import { EntityInterpolator } from "../../packages/client/src/net/Interpolator.ts";
import { resolveShots } from "../../packages/server/src/combat/ShotResolver.ts";
import { Room } from "../../packages/server/src/rooms/Room.ts";
import type { ServerPlayer } from "../../packages/server/src/sim/ServerPlayer.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";
import { loadShippedFigure, type Figure } from "./characterModel.ts";
import { aimAt } from "./combatRange.ts";

/**
 * Another player, as a shooter sees them and as the server knows them, at once.
 *
 * The server's own room moves them from commands and records its snapshots. The
 * client's own `EntityInterpolator` and `RemotePlayer` draw them from those,
 * a tenth of a second behind as a client does, with the shipped model. So what
 * is measured is the character on a shooter's screen, against the volumes the
 * server will rewind to for a shot at that moment.
 */

/** How far behind the newest server time others are drawn, ms: what `NetClock` settles at on a good link. */
const PLAYBACK_DELAY_MS = 100;
/** How far off, and from how many sides, the target is shot at. */
const SHOOTER_DISTANCE = 7;
const SIDES = 8;
/** The game's rifle without its spread: a round goes where the crosshair is. */
const RIFLE = { ...ASSAULT_RIFLE, hipSpread: 0, aimSpread: 0 };

/** Nothing but floor, as wide as the training map's: enough to sprint across. */
const FIELD: GameplayMap = {
  id: "test-field",
  name: "Field",
  summary: "Open floor",
  bounds: { x: [-30, 30], z: [-30, 30] },
  geometry: [{ name: "floor", position: [0, -0.5, 0], size: [60, 1, 60], surface: "floor" }],
  spawns: [
    { id: "watcher", position: { x: 25, y: 0.05, z: 0 }, yaw: 0, cover: "none" },
    { id: "target", position: { x: 0, y: 0.05, z: 0 }, yaw: 0, cover: "none" },
  ],
};

/** What a player does for a stretch of ticks: buttons, and where they look. */
export interface Act {
  readonly buttons?: number;
  /** Pressed on the first tick only. */
  readonly press?: number;
  /** Look direction, radians. The body faces this way when it moves or aims. */
  readonly yaw?: number;
  /** Positive looks down. */
  readonly pitch?: number;
  /** What the watcher, 25 m along +x, does meanwhile. */
  readonly watcher?: { readonly buttons: number; readonly yaw: number; readonly pitch: number };
}

/** The shipped figure as the game's loader would hand it over. */
export function assetOf({ rig }: Figure): CharacterAsset {
  return { root: rig.root, rig, clips: createLocomotionClips(rig), source: "glb", assetClips: [], height: 1.8, dispose: () => {} };
}

export class RemoteStage {
  readonly remote: RemotePlayer;
  readonly target: ServerPlayer;
  /** The states a shot is rewound through, oldest first, as the server records them. */
  readonly history: TimedStates[] = [];
  /** The server time the target is drawn at. */
  viewTimeMs = 0;
  timeMs = 0;
  /** Every death of the target's. `hearsDeaths` off is a client that joined after them. */
  readonly deaths: DeathEvent[] = [];
  hearsDeaths = true;
  /** Off while the client is not there yet. */
  drawing = true;

  private readonly world: ServerWorld;
  private readonly room: Room;
  private readonly watcher: ServerPlayer;
  private readonly interpolator = new EntityInterpolator();
  private readonly effects = new ImpactEffects();
  private readonly pendingShots: ShotEvent[] = [];
  private readonly model: Awaited<ReturnType<typeof loadShippedFigure>>;
  private sequence = 0;
  private tick = 0;

  private constructor(world: ServerWorld, model: Figure, freeWay?: FreeWay) {
    this.world = world;
    this.model = model;
    this.room = new Room(world);
    this.watcher = this.room.addPlayer("watcher");
    this.target = this.room.addPlayer("target");
    this.remote = new RemotePlayer(this.target.playerId, "target", new MuzzleFlashes(), freeWay);
    this.remote.attachAsset(assetOf(model));
  }

  /** @param freeWay How far the drawn body may fall, for a wall the server's open field does not have. */
  static async create(freeWay?: FreeWay): Promise<RemoteStage> {
    await initPhysics();
    stubDocument();
    return new RemoteStage(new ServerWorld(FIELD), await loadShippedFigure(), freeWay);
  }

  dispose(): void {
    this.remote.dispose();
    this.world.dispose();
  }

  /** Runs `ticks` ticks of `act`, drawing one frame after each, and hands each drawn frame to `see`. */
  play(ticks: number, act: Act = {}, see?: () => void): void {
    for (let i = 0; i < ticks; i++) {
      this.sequence += 1;
      const buttons = (act.buttons ?? 0) | (i === 0 ? (act.press ?? 0) : 0);
      const { yaw = 0, pitch = 0 } = act;
      this.room.enqueueInput(this.target.playerId, [createInputCommand(this.sequence, buttons, yaw, pitch)]);
      const w = act.watcher ?? { buttons: 0, yaw: 0, pitch: 0 };
      this.room.enqueueInput(this.watcher.playerId, [createInputCommand(this.sequence, w.buttons, w.yaw, w.pitch)]);
      this.tick += 1;
      this.timeMs = Math.floor((this.tick * 1000) / SIM_HZ);
      this.room.tickOnce(this.timeMs);
      for (const { event } of this.room.drainCombatEvents()) {
        if (event.kind === CombatEventKind.Shot && event.shooterId === this.target.playerId) this.pendingShots.push(event);
        if (event.kind === CombatEventKind.Death && event.victimId === this.target.playerId) {
          this.deaths.push(event);
          if (this.hearsDeaths) this.remote.showDeath(event.shotYaw);
        }
      }
      if (this.room.shouldSnapshot()) this.record();
      this.viewTimeMs = this.timeMs - PLAYBACK_DELAY_MS;
      if (!this.drawing || !this.remote.update(this.interpolator, this.viewTimeMs, 1 / SIM_HZ)) continue;
      // As `NetworkCombat` does: once the target is drawn where they fired from.
      while (this.pendingShots[0] !== undefined && this.pendingShots[0].serverTimeMs <= this.viewTimeMs) {
        const shot = this.pendingShots.shift();
        if (shot !== undefined) this.remote.showShot(shot.end, this.effects, false);
      }
      // As the renderer does: a skinned mesh is only up to date after this.
      this.remote.object.updateMatrixWorld(true);
      see?.();
    }
  }

  /**
   * The watcher shoots the target dead, along −x, while the target does `act`.
   * Returns on the first frame the target is drawn dead.
   */
  kill(act: Act = {}): void {
    const before = this.deaths.length;
    for (let round = 0; round < 40 && this.deaths.length === before; round++) {
      const { x, y, z } = this.target.state.position;
      const look = aimAt(this.watcher.state.position, { x, y: y + (this.target.state.crouching ? 0.7 : 1.1), z });
      this.play(1, { ...act, watcher: { buttons: Button.Fire | Button.Aim, ...look } });
      if (this.deaths.length === before) this.play(6, { ...act, watcher: { buttons: Button.Aim, ...look } });
    }
    if (this.deaths.length === before) throw new Error("the target survived");
    if (!this.drawing) return this.play(10, act);
    for (let i = 0; i < 30 && !this.remote.dead; i++) this.play(1, act);
    if (!this.remote.dead) throw new Error("the target is not drawn dead");
  }

  /** The figure under the remote player, for `bodyProbe.ts`. */
  get figure(): Figure {
    return this.model;
  }

  /** From the centre of the volume the server would test for the head to the centre of the head drawn, m. */
  headOffset(): { off: number; up: number; ahead: number } {
    const rewound = createRewoundPlayer();
    if (!sampleHistory(this.history, this.viewTimeMs, this.target.playerId, rewound)) throw new Error("nobody to hit");
    const volume = headCentre(rewound, { x: 0, y: 0, z: 0 });
    const drawn = this.headDrawn();
    const dx = drawn.x - volume.x;
    const up = drawn.y - volume.y;
    const dz = drawn.z - volume.z;
    return { off: Math.hypot(dx, up, dz), up, ahead: -dx * Math.sin(rewound.yaw) - dz * Math.cos(rewound.yaw) };
  }

  /** What the server makes of a round fired now by someone with their crosshair on `point`, from each side in turn. */
  shootAt(point: Readonly<Vec3>): { zone: HitZone; damage: number }[] {
    const { x, z } = this.remote.position;
    return Array.from({ length: SIDES }, (_, side) => {
      const around = (side / SIDES) * 2 * Math.PI;
      const feet = { x: x + SHOOTER_DISTANCE * Math.sin(around), y: 0, z: z + SHOOTER_DISTANCE * Math.cos(around) };
      const { yaw, pitch } = aimAt(feet, point);
      const shot = {
        shooterId: this.watcher.playerId,
        feet,
        crouching: false,
        yaw,
        pitch,
        aiming: true,
        cameraOffset: null,
        shotCounter: 1,
        viewTimeMs: this.viewTimeMs,
      };
      const [resolved] = resolveShots([shot], this.history, this.timeMs, [this.target.playerId], () => null, RIFLE);
      if (resolved === undefined) throw new Error("the shot was not resolved");
      const { zone, distance } = resolved.result;
      return { zone, damage: shotDamage(RIFLE, distance, zone) };
    });
  }

  /** Whether a side `shootAt` fires from is straight behind the target. */
  isBehind(side: number): boolean {
    const around = (side / SIDES) * 2 * Math.PI;
    // The target faces (−sin yaw, −cos yaw), and side 0 is on +z.
    return Math.cos(around - this.remote.yaw) > Math.cos(Math.PI / SIDES);
  }

  /** The centre of the head's skin as drawn, in the world. */
  headDrawn(): Vec3 {
    const { headCentre } = this.landmarks();
    return this.inWorld(headCentre);
  }

  /**
   * The rifle as drawn against the shot the server would fire along `yaw` and
   * `pitch`: how far the barrel points off it, degrees, and the muzzle is from
   * where it starts, m. The model's own rifle hangs in the same socket.
   */
  rifleOff(yaw: number, pitch = 0): { barrel: number; muzzle: number } {
    const { root, muzzle } = this.model.rifle;
    const barrel = new THREE.Vector3(0, 0, -1).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()));
    const aim = new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    const from = muzzlePosition(shotPivot(this.remote.position, this.remote.crouched, vec3()), yaw, pitch, vec3());
    return {
      barrel: THREE.MathUtils.radToDeg(barrel.angleTo(aim)),
      muzzle: muzzle.getWorldPosition(new THREE.Vector3()).distanceTo(from),
    };
  }

  /** The middle of the drawn chest: between the hips and the neck. */
  chestDrawn(): Vec3 {
    const at = (bone: BoneName): THREE.Vector3 => this.model.rig.bones[bone].getWorldPosition(new THREE.Vector3());
    const { x, y, z } = at(BoneName.Hips).lerp(at(BoneName.Chest), 0.75);
    return { x, y, z };
  }

  /** Height of the lower foot above the ground the target stands on, m, less what it is standing still. */
  lowerFoot(): number {
    this.remote.object.updateMatrixWorld(true);
    const height = (bone: BoneName): number => this.model.rig.bones[bone].getWorldPosition(new THREE.Vector3()).y;
    return Math.min(height(BoneName.FootL), height(BoneName.FootR)) - this.remote.position.y;
  }

  landmarks(): NonNullable<ReturnType<typeof measureBodyLandmarks>> {
    const measured = measureBodyLandmarks(this.remote.object, this.model.rig);
    if (measured === null) throw new Error("the drawn character has no head");
    return measured;
  }

  private inWorld({ up, forward, right }: BodyPoint): Vec3 {
    const feet = this.remote.position;
    const { yaw } = this.remote;
    return {
      x: feet.x - Math.sin(yaw) * forward + Math.cos(yaw) * right,
      y: feet.y + up,
      z: feet.z - Math.cos(yaw) * forward - Math.sin(yaw) * right,
    };
  }

  private record(): void {
    // Never acknowledged, so every snapshot is a full one: the whole state.
    const message = this.room.buildSnapshots(this.timeMs, this.timeMs).get(this.watcher.playerId);
    if (message === undefined) throw new Error("no snapshot");
    const states = new Map<number, PlayerSnapshotState>();
    for (const entity of message.entities) states.set(entity.playerId, entity as PlayerSnapshotState);
    const state = states.get(this.target.playerId);
    if (state === undefined) throw new Error("the target is in no snapshot");
    this.interpolator.push(this.timeMs, state);
    this.history.push({ timeMs: this.timeMs, states });
  }
}

/** What moves a player, by name. */
export const KEYS = {
  forward: Button.Forward,
  back: Button.Back,
  left: Button.Left,
  right: Button.Right,
  jump: Button.Jump,
  sprint: Button.Sprint,
  crouch: Button.Crouch,
  aim: Button.Aim,
  walk: Button.Walk,
  fire: Button.Fire,
  reload: Button.Reload,
} as const;

/** Name tags and glows are painted on canvases; nothing here looks at them. */
export function stubDocument(): void {
  if ("document" in globalThis) return;
  const canvas = { width: 0, height: 0, getContext: () => null };
  Object.defineProperty(globalThis, "document", { value: { createElement: () => canvas }, configurable: true });
}
