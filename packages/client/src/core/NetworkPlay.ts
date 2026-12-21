import { createLogger, buttonsFromIntent, type MoveIntent, type PlayerSnapshotState, type Vec3 } from "@nullpoint/shared";
import type * as THREE from "three";

import type { CharacterAsset } from "../character/CharacterAsset.ts";
import type { Player } from "../entities/Player.ts";
import { RemotePlayer } from "../entities/RemotePlayer.ts";
import { PlaybackMode } from "../net/Interpolator.ts";
import { LocalPrediction, LocalStateResult, MotorSimulation } from "../net/LocalPrediction.ts";
import type { NetworkListener, NetworkSession } from "../net/NetworkSession.ts";
import type { PhysicsWorld } from "../physics/PhysicsWorld.ts";
import { ConnectionBanner, Netgraph } from "../ui/Netgraph.ts";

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

  constructor(options: NetworkPlayOptions) {
    this.options = options;
    this.session = options.session;
    this.player = options.player;
    this.simulation = new MotorSimulation(options.player.motor, options.physics, options.aimSpeedMultiplier);
    this.prediction = new LocalPrediction(this.simulation);
    this.netgraph = new Netgraph(options.netgraph);
    this.banner = new ConnectionBanner(options.banner);
    this.session.setListener(this);
    window.addEventListener("keydown", this.onKey);
  }

  /** Whether the local player exists on the server yet. Nothing is predicted before. */
  get spawned(): boolean {
    return this.prediction.spawned;
  }

  beforeTick(): void {
    this.session.pump();
  }

  /** Runs this tick's input as a command and simulates the local player with it. */
  predict(intent: Readonly<MoveIntent>, fire: boolean, yaw: number, pitch: number, dt: number): void {
    const command = this.session.nextCommand(buttonsFromIntent(intent, fire), yaw, pitch);
    this.player.fixedUpdate(this.simulation.intentFor(command), dt);
    this.prediction.recorded(command);
  }

  frame(dt: number, nowMs: number): void {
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
    this.clearRemotes();
  }

  onSessionEnd(): void {
    this.prediction.sessionEnded();
    this.clearRemotes();
  }

  onPlayerJoin(playerId: number, displayName: string): void {
    if (playerId === this.session.playerId || this.remotes.has(playerId)) return;
    const remote = new RemotePlayer(playerId, displayName);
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

  onLocalState(ack: number, state: PlayerSnapshotState): void {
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

  /** Read-only view for the development hooks. */
  inspect(): Record<string, unknown> {
    const net = this.session.diagnostics();
    return {
      ...net,
      spawned: this.prediction.spawned,
      prediction: this.prediction.stats,
      correctionOffset: this.player.correctionOffsetLength,
      playback: { ...this.playback },
      netgraphVisible: this.netgraph.visible,
      netgraphText: this.options.netgraph.textContent,
      bannerText: this.options.banner.hidden ? "" : this.options.banner.textContent,
      remotes: [...this.remotes.values()].map((remote) => ({
        id: remote.playerId,
        name: remote.displayName,
        visible: remote.object.visible,
        position: { ...remote.position },
        mode: remote.playbackMode,
        movementState: remote.movementState,
        hasModel: remote.hasModel,
        clip: remote.animationClip,
        arms: remote.armAnglesFromDown(),
      })),
    };
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKey);
    this.session.stop();
    this.clearRemotes();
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
