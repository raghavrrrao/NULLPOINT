import {
  CAMERA_CONFIG,
  WeaponState,
  createLogger,
  createMoveIntent,
  vec3,
  wrapAngle,
  type MoveIntent,
} from "@nullpoint/shared";

import * as THREE from "three";

import { createAudioSystem, type AudioSystem } from "../audio/AudioSystem.ts";
import { CharacterLibrary, type CharacterAsset } from "../character/CharacterAsset.ts";
import { CombatBot } from "../entities/CombatBot.ts";
import { PlayerCombatant, PLAYER_COMBAT_DEFAULTS } from "../entities/PlayerCombatant.ts";
import { DamageableRegistry } from "../combat/DamageableRegistry.ts";
import { FIRING_READY_SECONDS } from "../character/weaponPose.ts";
import { WeaponSystem } from "../combat/WeaponSystem.ts";
import { FpsMeter } from "../debug/FpsMeter.ts";
import type { BodyLandmarks } from "../character/bodyLandmarks.ts";
import { Player } from "../entities/Player.ts";
import { InputAction, InputManager } from "../input/InputManager.ts";
import { CombatHud } from "../ui/CombatHud.ts";
import type { DamageIndicatorElements } from "../ui/DamageIndicator.ts";
import type { DeathOverlayElements } from "../ui/DeathOverlay.ts";
import type { HealthHudElements } from "../ui/HealthHud.ts";
import { PhysicsWorld } from "../physics/PhysicsWorld.ts";
import { Renderer } from "../render/Renderer.ts";
import { CharacterFade } from "../render/CharacterFade.ts";
import { HitboxView } from "../render/HitboxView.ts";
import { createSceneEnvironment, type SceneEnvironment } from "../render/SceneEnvironment.ts";
import { createSky, type Sky } from "../render/sky.ts";
import { ThirdPersonCamera } from "../render/ThirdPersonCamera.ts";
import { DebugHud } from "../ui/DebugHud.ts";
import { LookSettingsPanel } from "../ui/LookSettingsPanel.ts";
import { LookSettingsStore, type SettingsStorage } from "../settings/lookSettings.ts";
import { Arena } from "../world/Arena.ts";
import { loadMapModels } from "../world/mapModels.ts";
import { loadMapTextures } from "../world/mapTextures.ts";
import { MaterialLibrary } from "../world/MaterialLibrary.ts";
import type { MapDefinition, SpawnPoint } from "../map/types.ts";
import type { NetworkSession } from "../net/NetworkSession.ts";
import { WeaponPrediction } from "../net/WeaponPrediction.ts";
import { debugReadout, inspectGame, type GameParts } from "./gameInspection.ts";
import { GameLoop } from "./GameLoop.ts";
import { NetworkPlay } from "./NetworkPlay.ts";

const log = createLogger("game");

export interface GameElements {
  readonly container: HTMLElement;
  readonly hud: HTMLElement;
  readonly lockOverlay: HTMLElement;
  readonly crosshair: HTMLElement;
  readonly hitMarker: HTMLElement;
  readonly ammo: HTMLElement;
  readonly netgraph: HTMLElement;
  readonly netStatus: HTMLElement;
  /** The mouse-sensitivity sliders on the overlay. */
  readonly lookSettings: HTMLElement;
  /** Networked play's combat HUD; hidden in the sandbox. */
  readonly health: HealthHudElements;
  readonly damage: DamageIndicatorElements;
  readonly death: DeathOverlayElements;
}

/** `localStorage`, or nothing where reading the property itself throws (a blocked origin). */
function browserStorage(): SettingsStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Wires the prototype together and owns the frame loop.
 *
 * Composition only — no gameplay rules live here. Every subsystem is constructed
 * with its dependencies passed in, per `ARCHITECTURE.md` §6's ban on global
 * mutable singletons.
 */
export class Game {
  private readonly elements: GameElements;
  private readonly renderer: Renderer;
  private readonly environment: SceneEnvironment;
  private readonly sky: Sky | null;
  private readonly physics: PhysicsWorld;
  private readonly arena: Arena;
  private readonly player: Player;
  private readonly camera: ThirdPersonCamera;
  private readonly lookSettings: LookSettingsPanel;
  private readonly input: InputManager;
  private readonly hud: DebugHud;
  private readonly loop: GameLoop;
  private readonly fps = new FpsMeter();
  private readonly hitboxes = new HitboxView();

  private readonly damageables = new DamageableRegistry();
  private readonly combatant: PlayerCombatant;
  private readonly bots: readonly CombatBot[];
  private readonly audio: AudioSystem;
  private readonly weapon: WeaponSystem;
  private readonly characters: CharacterLibrary;
  private readonly characterFade: CharacterFade;
  private readonly combatHud: CombatHud;
  private readonly cameraWorldPosition = new THREE.Vector3();
  private readonly cameraWorldDirection = new THREE.Vector3();

  private readonly intent: MoveIntent = createMoveIntent();
  private readonly mouseDelta = { x: 0, y: 0 };
  private physicsMs = 0;
  private readonly characterSource: string;
  private readonly map: MapDefinition;
  private readonly spawn: SpawnPoint;
  /** Networked play, or `null` for the single-player sandbox. */
  private readonly net: NetworkPlay | null;
  /** What the read-only views see: the subsystems themselves. */
  private readonly parts: GameParts;

  private constructor(
    elements: GameElements,
    physics: PhysicsWorld,
    characters: CharacterLibrary,
    asset: CharacterAsset,
    loaded: MapDefinition,
    models: ReadonlyMap<string, THREE.Object3D>,
    materials: MaterialLibrary,
    session: NetworkSession | null,
  ) {
    this.elements = elements;
    this.physics = physics;
    this.characters = characters;
    this.characterSource = asset.source === "placeholder" ? "PLACEHOLDER (procedural)" : "GLB";
    // Training targets and bots are client-side combat sandbox entities: the
    // client deciding their hits is fine alone and wrong in a match, so
    // networked play has neither until Phase 5 puts combat on the server.
    const map = session === null ? loaded : { ...loaded, targets: [], bots: [] };
    this.map = map;

    // A map always has at least one spawn; the first is the local player's.
    // Which spawn a player gets in a real match is a game-mode decision and is
    // still OPEN (`PROJECT.md` Q2/Q8).
    const spawn = map.spawns[0];
    if (spawn === undefined) throw new Error(`map ${map.id} has no spawn points`);
    this.spawn = spawn;

    this.renderer = new Renderer(elements.container);
    this.environment = createSceneEnvironment(map.lighting);
    const { sky, keyDirection } = map.lighting;
    this.sky = sky === undefined ? null : createSky(this.renderer.renderer, sky, keyDirection);
    if (sky !== undefined && this.sky !== null) {
      this.environment.scene.background = this.sky.background;
      this.environment.scene.environment = this.sky.environment;
      this.environment.scene.environmentIntensity = sky.intensity;
    }
    this.arena = new Arena(physics, this.damageables, map, models, materials);
    this.environment.scene.add(this.arena.group);

    this.player = new Player(physics, asset, vec3(spawn.position.x, spawn.position.y, spawn.position.z));
    this.player.state.yaw = spawn.yaw;
    this.environment.scene.add(this.player.object);

    this.camera = new ThirdPersonCamera(this.renderer.camera, physics);
    // Without this the camera collides with the character it is following: the
    // boom sweep starts at the pivot, which sits inside the player's capsule.
    this.camera.ignoreCollider(this.player.characterCollider);
    this.camera.turnBy(spawn.yaw);
    this.lookSettings = new LookSettingsPanel(elements.lookSettings, new LookSettingsStore(browserStorage()), (look) =>
      this.camera.setLookSensitivity(CAMERA_CONFIG.sensitivity * look.horizontal, CAMERA_CONFIG.sensitivity * look.vertical),
    );
    this.camera.snapTo(spawn.position.x, spawn.position.y, spawn.position.z, CAMERA_CONFIG.pivotHeight);

    this.audio = createAudioSystem();
    // Networked, the weapon is the server's: predicted per command, and only
    // presented by `WeaponSystem`, which then shows the prediction's state.
    const prediction = session === null ? null : new WeaponPrediction();
    this.weapon = new WeaponSystem(physics, this.damageables, this.audio, {
      // Parented to the right hand so the rifle inherits the character's
      // movement, rotation and animation without any per-frame bookkeeping.
      attachTo: this.player.weaponAttachment,
      ignoreCollider: this.player.characterCollider,
      surfaces: this.arena.surfaces,
      ...(prediction === null ? {} : { runtime: prediction.runtime }),
    });
    // Impact marks and tracers are world-space, so they hang off the scene
    // rather than the weapon — otherwise they would follow the gun around.
    this.environment.scene.add(this.weapon.effectsGroup, this.weapon.flashes.group);
    // The arms are solved onto these, so the grip is correct by construction.
    this.player.setWeaponGrips(this.weapon.grips);
    // Now that the rifle is in the character's hands: both fade together.
    this.characterFade = new CharacterFade(this.player.object);

    // The player is damageable through the same contract as everything else, so
    // the bot's hitscan resolves against it by the identical path.
    this.combatant = new PlayerCombatant({
      maxHealth: PLAYER_COMBAT_DEFAULTS.maxHealth,
      respawnDelay: PLAYER_COMBAT_DEFAULTS.respawnDelay,
      spawn: vec3(spawn.position.x, spawn.position.y, spawn.position.z),
    });
    this.damageables.register(this.player.characterCollider.handle, this.combatant);

    this.bots = map.bots.map(
      (spawn) =>
        new CombatBot(physics, this.damageables, {
          id: spawn.id,
          spawn: vec3(spawn.position[0], spawn.position[1], spawn.position[2]),
          weapon: this.weapon.definition,
          damage: spawn.damage,
        }),
    );
    for (const bot of this.bots) this.environment.scene.add(bot.group);

    this.input = new InputManager(this.renderer.domElement);
    this.input.onPointerLockChanged(({ locked }) => {
      elements.lockOverlay.hidden = locked;
      if (!locked) return;
      // Browsers only allow audio to start from a user gesture.
      this.audio.resume();
      // A sensitivity slider keeps keyboard focus once the overlay is hidden,
      // and the arrow keys would move it as well as the player.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    elements.lockOverlay.addEventListener("click", () => {
      this.input.requestPointerLock();
      this.audio.resume();
    });

    this.combatHud = new CombatHud({
      crosshair: elements.crosshair,
      hitMarker: elements.hitMarker,
      ammo: elements.ammo,
    });

    this.environment.scene.add(this.hitboxes.group);
    // Development only, like Shift+F3: a player's build never shows it, and F3
    // does nothing there (`import.meta.env.DEV` is statically false).
    this.hud = new DebugHud(elements.hud, import.meta.env.DEV);
    window.addEventListener("keydown", this.onDebugKey);

    this.net =
      session === null || prediction === null
        ? null
        : new NetworkPlay({
            session,
            physics,
            scene: this.environment.scene,
            player: this.player,
            aimSpeedMultiplier: this.weapon.definition.aimMoveSpeedMultiplier,
            loadAsset: () => characters.create(),
            onSpawn: (position, yaw) => {
              this.camera.turnBy(wrapAngle(yaw - this.camera.yaw));
              this.camera.snapTo(position.x, position.y, position.z, CAMERA_CONFIG.pivotHeight);
            },
            netgraph: elements.netgraph,
            banner: elements.netStatus,
            weapon: this.weapon,
            prediction,
            combatHud: this.combatHud,
            hud: { health: elements.health, damage: elements.damage, death: elements.death },
          });

    this.parts = {
      player: this.player,
      camera: this.camera,
      renderer: this.renderer,
      fps: this.fps,
      lookSettings: this.lookSettings,
      net: this.net,
      map: this.map,
      spawn: this.spawn,
      weapon: this.weapon,
      combatHud: this.combatHud,
      audio: this.audio,
      arena: this.arena,
      combatant: this.combatant,
      bots: this.bots,
      characterSource: this.characterSource,
      characterFade: this.characterFade,
      hitboxes: this.hitboxes,
    };

    this.loop = new GameLoop({
      fixedUpdate: (dt) => this.fixedUpdate(dt),
      render: (alpha, dt) => this.render(alpha, dt),
    });
  }

  /**
   * @param session A session for networked play, not yet started — it joins
   *                only a server running `map` — or nothing for the
   *                single-player sandbox.
   */
  static async create(elements: GameElements, map: MapDefinition, session: NetworkSession | null = null): Promise<Game> {
    const physics = await PhysicsWorld.create();
    const characters = new CharacterLibrary();
    const [asset, models] = await Promise.all([characters.create(), loadMapModels(map.placements)]);
    const materials = new MaterialLibrary(await loadMapTextures(map, models));
    const game = new Game(elements, physics, characters, asset, map, models, materials, session);
    // Other players look unlike the local one to the shaders, and join later.
    const others = await characters.sharedModel();
    if (others !== null) game.environment.scene.add(others);
    game.renderer.prepare(game.environment.scene);
    others?.removeFromParent();
    log.info(`game ready on map ${map.id} (${map.name})${session === null ? "" : ", networked"}`);
    return game;
  }

  start(): void {
    this.loop.start();
  }

  stop(): void {
    this.loop.stop();
  }

  private readonly onDebugKey = (event: KeyboardEvent): void => {
    if (event.code === "F3") {
      event.preventDefault();
      // Both development only. The hit volumes draw through walls, so in a
      // player's build they would show where everyone hides; the debug HUD is
      // not the game's HUD. `import.meta.env.DEV` is statically false there,
      // and both branches are dropped.
      if (!import.meta.env.DEV) return;
      if (event.shiftKey) this.hitboxes.visible = !this.hitboxes.visible;
      else this.hud.toggle();
    }
  };

  /** The hit volumes of everyone who can be shot, where each is drawn this frame. */
  private placeHitboxes(): void {
    if (!this.hitboxes.visible) return;
    this.hitboxes.begin();
    if (!(this.net?.dead ?? this.combatant.isDead)) {
      this.hitboxes.add(this.player.hitboxPose());
    }
    this.net?.forEachHittable((pose) => this.hitboxes.add(pose));
  }

  private fixedUpdate(dt: number): void {
    const started = performance.now();

    if (this.net !== null) {
      this.net.beforeTick();
      if (!this.net.spawned) {
        // Not on the server yet: nothing to predict.
        this.input.endTick();
        this.physicsMs = performance.now() - started;
        return;
      }
    }

    this.input.sampleIntent(this.camera.viewYaw, this.intent);
    // Aiming slows the character. The multiplier rides on the intent so the
    // movement simulation never has to know a weapon exists.
    this.intent.speedMultiplier = this.intent.aim
      ? this.weapon.definition.aimMoveSpeedMultiplier
      : 1;

    // Dead players do not drive. The intent is blanked rather than the
    // simulation skipped, so gravity, collision and settling still run.
    // Networked, the server says who is dead.
    const dead = this.net?.dead ?? this.combatant.isDead;
    if (dead) {
      this.intent.forward = 0;
      this.intent.right = 0;
      this.intent.sprint = false;
      this.intent.jump = false;
      this.intent.aim = false;
    }

    if (this.net !== null) {
      // The command, not the raw intent: quantised as the server will see it,
      // and turned back into an intent by the same function the server uses.
      // A press shorter than a tick still reaches the command. The weapon runs
      // inside, per command; here it only recovers its recoil.
      this.weapon.settle(dt);
      this.renderer.camera.getWorldPosition(this.cameraWorldPosition);
      this.net.predict(
        this.intent,
        !dead && (this.input.isHeld(InputAction.Fire) || this.input.wasPressed(InputAction.Fire)),
        !dead && (this.input.isHeld(InputAction.Reload) || this.input.wasPressed(InputAction.Reload)),
        this.camera.viewYaw,
        this.camera.viewPitch,
        dt,
        this.cameraWorldPosition,
      );
      // The server owns death and respawn: nothing local decides either.
      this.physics.syncColliders();
      this.input.endTick();
      this.physicsMs = performance.now() - started;
      return;
    }

    this.player.fixedUpdate(this.intent, dt);
    if (this.combatant.fixedUpdate(dt)) {
      const point = this.combatant.spawnPoint;
      this.teleport(point.x, point.y, point.z);
    }

    // Refreshes the query pipeline the camera, headroom and hitscan read from.
    // Stepped before the weapon so shots trace against this tick's positions.
    // Networked play only syncs, above: nothing but the map may enter the broad
    // phase there, or prediction stops matching the server (`PhysicsWorld.syncColliders`).
    this.physics.step();

    this.renderer.camera.getWorldPosition(this.cameraWorldPosition);
    this.renderer.camera.getWorldDirection(this.cameraWorldDirection);
    for (const bot of this.bots) {
      bot.fixedUpdate(this.player.position, !dead, this.player.characterCollider, dt);
    }

    this.weapon.fixedUpdate(
      // Firing is disabled while dead. Reloading is too, so the player does not
      // respawn mid-reload.
      !dead && this.input.wasPressed(InputAction.Fire),
      !dead && this.input.isHeld(InputAction.Fire),
      !dead && this.input.wasPressed(InputAction.Reload),
      this.intent.aim,
      this.cameraWorldPosition,
      this.cameraWorldDirection,
      dt,
    );

    this.input.endTick();

    this.physicsMs = performance.now() - started;
  }

  private render(alpha: number, dt: number): void {
    this.fps.sample(dt);

    this.input.consumeMouseDelta(this.mouseDelta);
    this.camera.applyMouseDelta(this.mouseDelta.x, this.mouseDelta.y);
    this.camera.setAiming(this.intent.aim);
    // Recoil is a view offset that decays, so the shot climbs and settles back
    // instead of permanently re-aiming the player.
    this.camera.setRecoil(this.weapon.recoil.pitch, this.weapon.recoil.yaw);

    // Dead, the character falls and lies as every other client draws it, and
    // the weapon pose below is out of play (`deathPose.ts`).
    const dead = this.net?.dead ?? this.combatant.isDead;
    this.player.render(alpha, dt, dead);
    // Applied after the animation mixer so the weapon pose wins on the bones it
    // touches, leaving legs and hips entirely to the locomotion clips.
    // A reload lowers the rifle as a sprint does: the interim pose.
    const lowered = this.weapon.runtime.state === WeaponState.Reloading;
    const firing = this.weapon.secondsSinceShot < FIRING_READY_SECONDS;
    this.player.applyWeaponPose(
      {
        aiming: this.intent.aim && !lowered,
        sprinting: lowered || (this.intent.sprint && !this.intent.aim && !firing),
        aimYaw: this.camera.viewYaw,
        aimPitch: this.camera.viewPitch,
        bodyYaw: this.player.state.yaw,
        recoilPitch: this.weapon.recoil.pitch,
        crouchBlend: this.player.crouchBlend,
      },
      dt,
    );
    this.weapon.render(dt);
    this.arena.update(dt);
    for (const bot of this.bots) bot.render(dt);
    this.net?.frame(dt, performance.now(), this.camera.viewYaw);
    // Everyone is posed: the flashes go where the rifles now are.
    this.weapon.flashes.place();
    this.placeHitboxes();

    const p = this.player.object.position;
    this.camera.update(
      p.x,
      p.y,
      p.z,
      this.player.pivotHeight(CAMERA_CONFIG.pivotHeight, CAMERA_CONFIG.crouchPivotHeight),
      dt,
    );
    this.characterFade.apply(this.camera.characterOpacity);
    this.environment.update(p.x, p.z);

    this.renderer.render(this.environment.scene);

    if (this.weapon.consumeHitMarker()) {
      this.combatHud.showHitMarker(this.weapon.consumeKillMarker());
    }
    this.combatHud.update(this.weapon.runtime, this.camera.aimAmount, dt);

    if (this.hud.visible) this.hud.update(debugReadout(this.parts, this.physicsMs), performance.now());
  }

  /**
   * Read-only view of the running game, for the development test hooks.
   * Not part of the production bundle — see `main.ts`.
   */
  inspect(): Record<string, unknown> {
    return inspectGame(this.parts);
  }

  /** Development hook: the drawn body, to measure the hit volumes against. */
  bodyLandmarks(): BodyLandmarks | null {
    return this.player.bodyLandmarks();
  }

  /** Development hook: restores every training target to full health. */
  resetTargets(): void {
    this.arena.resetTargets();
  }

  /** Development hook: restores the player to full health immediately. */
  healPlayer(): void {
    this.combatant.reset();
  }

  /** Development hook: applies damage directly, without needing a bot to land it. */
  damagePlayer(amount: number): void {
    this.combatant.takeDamage(amount, {
      point: { ...this.player.position },
      normal: { x: 0, y: 1, z: 0 },
      distance: 0,
      sourceId: "DEBUG",
    });
  }

  /** Development hook: pointer lock cannot be driven from an automated test. */
  applyMouseDelta(deltaX: number, deltaY: number): void {
    this.camera.applyMouseDelta(deltaX, deltaY);
  }

  /** Development hook: places the player, e.g. to test a specific obstacle. */
  teleport(x: number, y: number, z: number): void {
    this.player.state.position.x = x;
    this.player.state.position.y = y;
    this.player.state.position.z = z;
    this.player.state.velocity.x = 0;
    this.player.state.velocity.y = 0;
    this.player.state.velocity.z = 0;
    // The capsule goes too, so the next tick solves from the new place. In
    // networked play the server never hears of this: it is how the tests make
    // prediction wrong on purpose and watch reconciliation put it right.
    this.player.motor.placeAtState();
  }

  hideOverlay(): void {
    this.elements.lockOverlay.hidden = true;
  }

  dispose(): void {
    this.stop();
    window.removeEventListener("keydown", this.onDebugKey);
    this.input.dispose();
    this.weapon.dispose();
    this.audio.dispose();
    this.net?.dispose();
    this.player.dispose();
    this.characters.dispose();
    this.hitboxes.dispose();
    this.arena.dispose();
    this.sky?.dispose();
    this.renderer.dispose();
    this.physics.dispose();
  }
}
