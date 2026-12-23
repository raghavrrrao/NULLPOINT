import {
  ASSAULT_RIFLE,
  ClientMessageType,
  CombatEventKind,
  HitZone,
  MAX_HEALTH,
  ShotOutcome,
  clampCameraOffset,
  createShotResult,
  fallbackDisplayName,
  resolveShot,
  shotPivot,
  type CombatEvent,
  type InputCommand,
  type PlayerSnapshotState,
  type SelfState,
  type ShotEvent,
  type ShotTarget,
  type Vec3,
} from "@nullpoint/shared";

import type { BloodEffects } from "../combat/BloodEffects.ts";
import type { ImpactEffects } from "../combat/ImpactEffects.ts";
import type { WeaponSystem } from "../combat/WeaponSystem.ts";
import type { Player } from "../entities/Player.ts";
import type { RemotePlayer } from "../entities/RemotePlayer.ts";
import type { NetworkSession } from "../net/NetworkSession.ts";
import type { PredictedShot, WeaponPrediction } from "../net/WeaponPrediction.ts";
import { PhysicsWorld } from "../physics/PhysicsWorld.ts";
import type { CombatHud } from "../ui/CombatHud.ts";
import type { DamageIndicator } from "../ui/DamageIndicator.ts";
import type { DeathOverlay } from "../ui/DeathOverlay.ts";
import type { HealthHud } from "../ui/HealthHud.ts";

/** Another player's shot older than this when its moment comes is not drawn: the page was in the background. */
const STALE_SHOT_MS = 1000;
/** Other players' shots waiting for the playback time at most. */
const MAX_PENDING_SHOTS = 64;
/** About where a rifle is fired from, above the feet, m: for which way sparks and blood fly. */
const MUZZLE_HEIGHT = 1.4;

export interface NetworkCombatOptions {
  readonly session: NetworkSession;
  readonly physics: PhysicsWorld;
  readonly player: Player;
  /** Presents the predicted weapon; holds {@link WeaponPrediction.runtime} as its runtime. */
  readonly weapon: WeaponSystem;
  readonly prediction: WeaponPrediction;
  readonly combatHud: CombatHud;
  readonly health: HealthHud;
  readonly damage: DamageIndicator;
  readonly death: DeathOverlay;
  /** World-space tracers and impacts for other players' shots. */
  readonly effects: ImpactEffects;
  /** For every round that struck a player, whoever fired it. */
  readonly blood: BloodEffects;
  /** Other players as drawn this frame. */
  readonly remotes: ReadonlyMap<number, RemotePlayer>;
}

/** Another player's shot, waiting for the playback time. */
interface PendingShot {
  readonly shot: ShotEvent;
  /** It killed: its DEATH followed it (`NETWORK_PROTOCOL.md` §5.7). */
  lethal: boolean;
}

/**
 * Combat in networked play, from the local client's side (`NETWORK_PROTOCOL.md`
 * §4.5, §5.6).
 *
 * The client decides nothing here. The local weapon is predicted command by
 * command so the rifle fires, empties and reloads without waiting for the
 * server, and each predicted shot is drawn with the same shared function the
 * server resolves it with — but only to draw a tracer. What a shot hit, and
 * what it did, arrives as `S_COMBAT`: a hit marker only from `HIT`, health only
 * from the server.
 */
export class NetworkCombat {
  private readonly options: NetworkCombatOptions;
  private readonly fired: PredictedShot[] = [];
  private readonly pendingShots: PendingShot[] = [];
  private readonly targets: ShotTarget[] = [];
  private readonly result = createShotResult();
  private readonly rayHit = PhysicsWorld.createRayHit();
  private readonly pivot: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly normal: Vec3 = { x: 0, y: 0, z: 0 };
  private viewTimeMs = 0;
  private counts = {
    hits: 0,
    kills: 0,
    headshots: 0,
    damageDealt: 0,
    damaged: 0,
    damageTaken: 0,
    deaths: 0,
    respawns: 0,
    remoteShots: 0,
    staleShots: 0,
  };
  private lastHit: CombatEvent | null = null;
  private lastDamaged: CombatEvent | null = null;
  private lastDeath: CombatEvent | null = null;

  private readonly castStatic = (origin: Readonly<Vec3>, direction: Readonly<Vec3>, maxDistance: number): number | null =>
    this.options.physics.castRay(origin, direction, maxDistance, this.rayHit, this.options.player.characterCollider)
      ?.distance ?? null;

  constructor(options: NetworkCombatOptions) {
    this.options = options;
    options.health.setVisible(true);
  }

  /** Dead as of the newest snapshot: nothing is fired, and movement runs released. */
  get dead(): boolean {
    return this.options.prediction.dead;
  }

  /**
   * Steps the predicted weapon for the command the local player just ran, and
   * draws and reports whatever it fired.
   *
   * @param camera The camera's world position: the crosshair ray's origin.
   */
  predict(command: Readonly<InputCommand>, camera: Readonly<Vec3>): void {
    this.fired.length = 0;
    const step = this.options.prediction.predict(command, this.fired);
    this.options.weapon.playStepSounds(step);
    for (const shot of this.fired) this.fire(command, shot, camera);
  }

  /** The server's word on the local player, after each snapshot. */
  localState(ack: number, state: PlayerSnapshotState, self: SelfState): void {
    this.options.prediction.reconcile(ack, self);
    this.options.health.set(state.health ?? MAX_HEALTH);
    const death = this.options.death;
    if (self.respawnMs > 0) {
      // Normally the DEATH event showed it already; a resumed player, or one
      // whose event was dropped in the background, learns it from here.
      if (death.visible) death.sync(self.respawnMs);
      else death.show("", false, self.respawnMs);
    } else if (death.visible) {
      death.hide();
    }
  }

  event(event: CombatEvent): void {
    const localId = this.options.session.playerId;
    switch (event.kind) {
      case CombatEventKind.Shot:
        if (event.shooterId === localId) return;
        if (this.pendingShots.length >= MAX_PENDING_SHOTS) this.pendingShots.shift();
        this.pendingShots.push({ shot: event, lethal: false });
        return;
      case CombatEventKind.Hit:
        this.counts.hits += 1;
        this.counts.damageDealt += event.damage;
        if (event.killed) this.counts.kills += 1;
        if (event.zone === HitZone.Head) this.counts.headshots += 1;
        this.lastHit = event;
        this.options.combatHud.showHitMarker(event.killed, event.zone === HitZone.Head);
        this.bleed(this.options.player.position, event.point, event.killed);
        return;
      case CombatEventKind.Damaged:
        this.counts.damaged += 1;
        this.counts.damageTaken += event.damage;
        this.lastDamaged = event;
        this.options.health.set(event.health);
        this.options.damage.show(event.attackerPosition, event.damage);
        return;
      case CombatEventKind.Death:
        this.lastDeath = event;
        this.markLethal(event.killerId);
        if (event.victimId !== localId) {
          this.options.remotes.get(event.victimId)?.showDeath(event.shotYaw);
          return;
        }
        this.options.player.showDeath(event.shotYaw);
        this.counts.deaths += 1;
        this.options.health.set(0);
        this.options.death.show(this.nameOf(event.killerId), event.headshot, event.respawnMs);
        return;
      case CombatEventKind.Respawn:
        if (event.playerId !== localId) return;
        // The move itself comes with the next snapshot, which reconciles it.
        this.counts.respawns += 1;
        this.options.health.set(MAX_HEALTH);
        this.options.death.hide();
        this.options.damage.clear();
        return;
    }
  }

  /**
   * Once per rendered frame, after the remote players were placed.
   *
   * @param playbackTimeMs The server time other players are drawn at: their
   *                       shots are drawn when it reaches them, so a flash
   *                       comes from where the shooter is shown standing.
   * @param cameraYaw      For the damage indicator.
   */
  frame(dt: number, playbackTimeMs: number, cameraYaw: number): void {
    this.viewTimeMs = playbackTimeMs;
    while (this.pendingShots.length > 0) {
      const pending = this.pendingShots[0];
      if (pending === undefined || pending.shot.serverTimeMs > playbackTimeMs) break;
      const { shot, lethal } = pending;
      this.pendingShots.shift();
      if (playbackTimeMs - shot.serverTimeMs > STALE_SHOT_MS) {
        this.counts.staleShots += 1;
        continue;
      }
      this.showRemoteShot(shot, lethal);
    }
    this.options.health.update(dt);
    this.options.damage.update(this.options.player.position, cameraYaw, dt);
    this.options.death.update(dt);
  }

  /** A new session: nothing predicted or announced before it carries over. */
  sessionStarted(): void {
    this.options.prediction.reset();
    this.pendingShots.length = 0;
    this.options.death.hide();
    this.options.damage.clear();
  }

  inspect(): Record<string, unknown> {
    const runtime = this.options.prediction.runtime;
    return {
      dead: this.dead,
      health: this.options.health.value,
      weapon: {
        magazine: runtime.magazine,
        reserve: runtime.reserve,
        state: runtime.state,
        shotsFired: runtime.shotsFired,
      },
      weaponPrediction: this.options.prediction.stats,
      ...this.counts,
      hitMarkers: this.options.combatHud.markerCount,
      killMarkers: this.options.combatHud.killMarkerCount,
      headshotMarkers: this.options.combatHud.headshotMarkerCount,
      damageArcs: this.options.damage.count,
      damageAngle: this.options.damage.angle,
      deathVisible: this.options.death.visible,
      deathText: this.options.death.killerText,
      blood: this.options.blood.shown,
      bloodInAir: this.options.blood.activeCount,
      pendingRemoteShots: this.pendingShots.length,
      lastHit: this.lastHit,
      lastDamaged: this.lastDamaged,
      lastDeath: this.lastDeath,
    };
  }

  /** Draws one predicted shot and reports it, as the server will resolve it. */
  private fire(command: Readonly<InputCommand>, shot: PredictedShot, camera: Readonly<Vec3>): void {
    const { player, session } = this.options;
    const feet = player.state.position;
    const crouching = player.state.crouching;
    const pivot = shotPivot(feet, crouching, this.pivot);
    // Millimetres, as the wire carries it, so the tracer is drawn from the
    // camera the server will use.
    const offset = clampCameraOffset({ x: camera.x - pivot.x, y: camera.y - pivot.y, z: camera.z - pivot.z }, {
      x: 0,
      y: 0,
      z: 0,
    });
    offset.x = Math.round(offset.x * 1000) / 1000;
    offset.y = Math.round(offset.y * 1000) / 1000;
    offset.z = Math.round(offset.z * 1000) / 1000;
    const reportable = Number.isFinite(offset.x) && Number.isFinite(offset.y) && Number.isFinite(offset.z);

    this.targets.length = 0;
    for (const remote of this.options.remotes.values()) {
      if (!remote.object.visible || remote.dead) continue;
      this.targets.push({
        playerId: remote.playerId,
        feet: remote.position,
        crouched: remote.crouched,
        yaw: remote.yaw,
        gait: remote.gait,
      });
    }
    const result = resolveShot(
      {
        shooterId: session.playerId,
        feet,
        crouching,
        yaw: command.yaw,
        pitch: command.pitch,
        aiming: shot.aiming,
        cameraOffset: reportable ? offset : null,
        shotCounter: shot.shotCounter,
      },
      this.targets,
      this.castStatic,
      ASSAULT_RIFLE,
      this.result,
    );
    this.options.weapon.presentShot(result.end, result.outcome === ShotOutcome.World ? this.facing(result) : null);

    // Without a usable camera the server falls back to its nominal one, and
    // to no rewind: still a shot, never a crash in the encoder.
    if (!reportable) return;
    session.reportShot({
      type: ClientMessageType.Shot,
      sequence: command.sequence,
      shotIndex: shot.shotIndex,
      viewTimeMs: Math.min(0xffffffff, Math.max(0, Math.floor(this.viewTimeMs))),
      cameraOffset: offset,
    });
  }

  /** The shot a death followed is the killer's latest. */
  private markLethal(killerId: number): void {
    for (let i = this.pendingShots.length - 1; i >= 0; i--) {
      const pending = this.pendingShots[i];
      if (pending?.shot.shooterId !== killerId) continue;
      pending.lethal = true;
      return;
    }
  }

  /** Blood where the server says a round struck, thrown along the way it came from `feet`. */
  private bleed(feet: Readonly<Vec3>, point: Readonly<Vec3>, lethal: boolean): void {
    this.options.blood.splash(
      point,
      { x: point.x - feet.x, y: point.y - (feet.y + MUZZLE_HEIGHT), z: point.z - feet.z },
      lethal,
    );
  }

  private showRemoteShot(shot: ShotEvent, lethal: boolean): void {
    const remote = this.options.remotes.get(shot.shooterId);
    if (remote === undefined) return;
    this.counts.remoteShots += 1;
    let normal: Vec3 | null = null;
    if (shot.outcome === ShotOutcome.World) {
      // The surface's own normal is not on the wire; facing back along the
      // shot is close enough for a spark.
      const dx = remote.position.x - shot.end.x;
      const dy = remote.position.y + MUZZLE_HEIGHT - shot.end.y;
      const dz = remote.position.z - shot.end.z;
      const length = Math.hypot(dx, dy, dz) || 1;
      normal = { x: dx / length, y: dy / length, z: dz / length };
    }
    remote.showShot(shot.end, this.options.effects, normal);
    if (shot.outcome === ShotOutcome.Player) this.bleed(remote.position, shot.end, lethal);
  }

  /** A spark's facing for a predicted wall hit: back toward the muzzle. */
  private facing(result: { readonly muzzle: Vec3; readonly end: Vec3 }): Vec3 {
    const dx = result.muzzle.x - result.end.x;
    const dy = result.muzzle.y - result.end.y;
    const dz = result.muzzle.z - result.end.z;
    const length = Math.hypot(dx, dy, dz) || 1;
    this.normal.x = dx / length;
    this.normal.y = dy / length;
    this.normal.z = dz / length;
    return this.normal;
  }

  private nameOf(playerId: number): string {
    return this.options.session.remotes.get(playerId)?.displayName ?? fallbackDisplayName(playerId);
  }
}
