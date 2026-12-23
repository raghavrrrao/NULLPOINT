import {
  createLogger,
  buttonsFromIntent,
  type CombatEvent,
  type HitboxPose,
  type MoveIntent,
  type PlayerSnapshotState,
  type SelfState,
  type Vec3,
} from "@nullpoint/shared";
import type * as THREE from "three";

import type { CharacterAsset } from "../character/CharacterAsset.ts";
import { BloodEffects } from "../combat/BloodEffects.ts";
import { ImpactEffects } from "../combat/ImpactEffects.ts";
import type { WeaponSystem } from "../combat/WeaponSystem.ts";
import type { Player } from "../entities/Player.ts";
import { RemotePlayer } from "../entities/RemotePlayer.ts";
import { PlaybackMode } from "../net/Interpolator.ts";
import { LocalPrediction, LocalStateResult, MotorSimulation } from "../net/LocalPrediction.ts";
import type { NetworkListener, NetworkSession } from "../net/NetworkSession.ts";
import type { WeaponPrediction } from "../net/WeaponPrediction.ts";
import { PhysicsWorld } from "../physics/PhysicsWorld.ts";
import type { CombatHud } from "../ui/CombatHud.ts";
import { DamageIndicator, type DamageIndicatorElements } from "../ui/DamageIndicator.ts";
import { DeathOverlay, type DeathOverlayElements } from "../ui/DeathOverlay.ts";
import { HealthHud, type HealthHudElements } from "../ui/HealthHud.ts";
import { ConnectionBanner, Netgraph } from "../ui/Netgraph.ts";
import { NetworkCombat } from "./NetworkCombat.ts";

const log = createLogger("netplay");

export interface NetworkPlayOptions {
  readonly session: NetworkSession;
  readonly physics: PhysicsWorld;
  readonly scene: THREE.Scene;
  readonly player: Player;
  readonly aimSpeedMultiplier: number;
  /** One character model per remote player. */
  readonly loadAsset: () => Promise<CharacterAsset>;
  /** The server placed the local player: face and frame them there. */
  readonly onSpawn: (position: Readonly<Vec3>, yaw: number) => void;
  readonly netgraph: HTMLElement;
  readonly banner: HTMLElement;
  /** The local weapon: presented here, predicted by `prediction`, whose runtime it shows. */
  readonly weapon: WeaponSystem;
  readonly prediction: WeaponPrediction;
  readonly combatHud: CombatHud;
  readonly hud: {
    readonly health: HealthHudElements;
    readonly damage: DamageIndicatorElements;
    readonly death: DeathOverlayElements;
  };
}

/**
 * Networked play: the local player predicted and reconciled, everyone else
 * interpolated.
 *
 * The per-tick order, driven by `Game`:
 *
 * 1. {@link beforeTick} — whatever the server sent is applied: roster changes,
 *    and the local player's authoritative state, reconciled against prediction.
 * 2. {@link predict} — the tick's input becomes a numbered command, quantised
 *    exactly as the wire will carry it, and the local player is simulated with
 *    the intent the server will derive from it.
 *
 * Then once per rendered frame, {@link frame}: the frame's commands are sent,
 * and remote players are drawn at the playback time.
 *
 * The client still never decides anything: the server's state always wins, and
 * prediction only decides what to draw until it arrives.
 */
export class NetworkPlay implements NetworkListener {
  private readonly options: NetworkPlayOptions;
  private readonly session: NetworkSession;
  private readonly player: Player;
  private readonly simulation: MotorSimulation;
  private readonly prediction: LocalPrediction;
  private readonly remotes = new Map<number, RemotePlayer>();
  private readonly netgraph: Netgraph;
  private readonly banner: ConnectionBanner;
  private readonly playback = { interpolate: 0, extrapolate: 0, hold: 0 };
  private readonly combat: NetworkCombat;
  private readonly rayHit = PhysicsWorld.createRayHit();
  /** Other players' tracers and impacts. */
  private readonly remoteEffects = new ImpactEffects();
  /** Everyone's hits, the local player's included. */
  private readonly blood = new BloodEffects();

  constructor(options: NetworkPlayOptions) {
    this.options = options;
    this.session = options.session;
    this.player = options.player;
    this.simulation = new MotorSimulation(options.player.motor, options.physics, options.aimSpeedMultiplier);
    this.prediction = new LocalPrediction(this.simulation);
    this.netgraph = new Netgraph(options.netgraph);
    this.banner = new ConnectionBanner(options.banner);
    options.scene.add(this.remoteEffects.group, this.blood.group);
    this.combat = new NetworkCombat({
      session: options.session,
      physics: options.physics,
      player: options.player,
      weapon: options.weapon,
      prediction: options.prediction,
      combatHud: options.combatHud,
      health: new HealthHud(options.hud.health),
      damage: new DamageIndicator(options.hud.damage, document),
      death: new DeathOverlay(options.hud.death),
      effects: this.remoteEffects,
      blood: this.blood,
      remotes: this.remotes,
    });
    this.session.setListener(this);
    window.addEventListener("keydown", this.onKey);
  }

  /** Whether the local player exists on the server yet. Nothing is predicted before. */
  get spawned(): boolean {
    return this.prediction.spawned;
  }

  /** Dead as of the newest snapshot. */
  get dead(): boolean {
    return this.combat.dead;
  }

  beforeTick(): void {
    this.session.pump();
  }

  /** Each remote player that can be shot now: drawn, and alive. For the hitbox view. */
  forEachHittable(visit: (pose: HitboxPose) => void): void {
    for (const remote of this.remotes.values()) {
      if (remote.object.visible && !remote.dead) {
        visit({ feet: remote.position, crouched: remote.crouched, yaw: remote.yaw, gait: remote.gait });
      }
    }
  }

  /**
   * Runs this tick's input as a command: simulates the local player with it,
   * then steps the predicted weapon, drawing and reporting what it fires.
   *
   * @param camera The camera's world position, for the shot reports.
   */
  predict(
    intent: Readonly<MoveIntent>,
    fire: boolean,
    reload: boolean,
    yaw: number,
    pitch: number,
    dt: number,
    camera: Readonly<Vec3>,
  ): void {
    const command = this.session.nextCommand(buttonsFromIntent(intent, fire, reload), yaw, pitch);
    this.simulation.dead = this.combat.dead;
    this.player.fixedUpdate(this.simulation.intentFor(command), dt);
    this.prediction.recorded(command);
    // After the movement: a shot leaves from where the command put the player.
    this.combat.predict(command, camera);
  }

  /** @param cameraYaw For the damage indicator. */
  frame(dt: number, nowMs: number, cameraYaw: number): void {
    this.session.flush();

    this.playback.interpolate = 0;
    this.playback.extrapolate = 0;
    this.playback.hold = 0;
    const time = this.session.playbackTime();
    for (const [id, remote] of this.remotes) {
      const entry = this.session.remotes.get(id);
      if (entry === undefined || !remote.update(entry.interpolator, time, dt)) continue;
      if (remote.playbackMode === PlaybackMode.Interpolate) this.playback.interpolate += 1;
      else if (remote.playbackMode === PlaybackMode.Extrapolate) this.playback.extrapolate += 1;
      else this.playback.hold += 1;
    }
    this.combat.frame(dt, time, cameraYaw);
    this.remoteEffects.update(dt);
    this.blood.update(dt);

    const net = this.session.diagnostics();
    this.banner.update(net);
    this.netgraph.update(
      {
        net,
        prediction: this.prediction.stats,
        playback: this.playback,
        correctionOffset: this.player.correctionOffsetLength,
      },
      nowMs,
    );
  }

  // ---- NetworkListener ----

  onSessionStart(playerId: number): void {
    log.info(`session started as player ${playerId}`);
    this.prediction.sessionStarted();
    this.combat.sessionStarted();
    this.simulation.dead = false;
    this.clearRemotes();
  }

  onSessionEnd(): void {
    this.prediction.sessionEnded();
    this.clearRemotes();
  }

  onPlayerJoin(playerId: number, displayName: string): void {
    if (playerId === this.session.playerId || this.remotes.has(playerId)) return;
    const { physics, player } = this.options;
    const remote = new RemotePlayer(
      playerId,
      displayName,
      (from, direction, distance) =>
        physics.castRay(from, direction, distance, this.rayHit, player.characterCollider)?.distance ?? distance,
    );
    this.remotes.set(playerId, remote);
    this.options.scene.add(remote.object);
    this.options
      .loadAsset()
      .then((asset) => remote.attachAsset(asset))
      .catch((error: unknown) => log.error(`no character model for player ${playerId}`, error));
  }

  onPlayerLeave(playerId: number): void {
    this.remotes.get(playerId)?.dispose();
    this.remotes.delete(playerId);
  }

  onLocalState(ack: number, state: PlayerSnapshotState, self: SelfState): void {
    // The weapon first: it says whether the commands since `ack` ran dead,
    // which the movement replay must know.
    this.combat.localState(ack, state, self);
    this.simulation.dead = this.combat.dead;
    const result = this.prediction.localState(ack, state);
    switch (result) {
      case LocalStateResult.Spawned:
        this.player.snapTo();
        this.options.onSpawn(this.player.state.position, this.player.state.yaw);
        break;
      case LocalStateResult.Reset:
        this.player.snapTo();
        break;
      case LocalStateResult.Corrected:
        this.player.smoothCorrection(this.prediction.positionBeforeCorrection, this.prediction.yawBeforeCorrection);
        break;
      case LocalStateResult.Confirmed:
      case LocalStateResult.None:
        break;
    }
  }

  onCombat(event: CombatEvent): void {
    this.combat.event(event);
  }

  /** Read-only view for the development hooks. */
  inspect(): Record<string, unknown> {
    const net = this.session.diagnostics();
    return {
      ...net,
      spawned: this.prediction.spawned,
      prediction: this.prediction.stats,
      correctionOffset: this.player.correctionOffsetLength,
      playback: { ...this.playback },
      combat: this.combat.inspect(),
      netgraphVisible: this.netgraph.visible,
      netgraphText: this.options.netgraph.textContent,
      bannerText: this.options.banner.hidden ? "" : this.options.banner.textContent,
      remotes: [...this.remotes.values()].map((remote) => ({
        id: remote.playerId,
        name: remote.displayName,
        visible: remote.object.visible,
        position: { ...remote.position },
        yaw: remote.yaw,
        mode: remote.playbackMode,
        movementState: remote.movementState,
        hasModel: remote.hasModel,
        clip: remote.animationClip,
        arms: remote.armAnglesFromDown(),
        health: remote.health,
        dead: remote.dead,
        fall: remote.deathFall,
        aiming: remote.aiming,
        reloading: remote.reloading,
        hasRifle: remote.hasRifle,
        shotsShown: remote.shotsShown,
      })),
    };
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKey);
    this.session.stop();
    this.clearRemotes();
    this.remoteEffects.group.removeFromParent();
    this.remoteEffects.dispose();
    this.blood.group.removeFromParent();
    this.blood.dispose();
  }

  private clearRemotes(): void {
    for (const remote of this.remotes.values()) remote.dispose();
    this.remotes.clear();
  }

  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.code === "F4") {
      event.preventDefault();
      this.netgraph.toggle();
    }
  };
}
