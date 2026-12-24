import { PLAYER_CONFIG, formatAmmo, viewDirection, wrapAngle } from "@nullpoint/shared";
import * as THREE from "three";

import type { AudioSystem } from "../audio/AudioSystem.ts";
import type { WeaponSystem } from "../combat/WeaponSystem.ts";
import type { FpsMeter } from "../debug/FpsMeter.ts";
import type { CombatBot } from "../entities/CombatBot.ts";
import type { Player } from "../entities/Player.ts";
import type { PlayerCombatant } from "../entities/PlayerCombatant.ts";
import type { MapDefinition, SpawnPoint } from "../map/types.ts";
import type { CharacterFade } from "../render/CharacterFade.ts";
import type { HitboxView } from "../render/HitboxView.ts";
import type { Renderer } from "../render/Renderer.ts";
import type { ThirdPersonCamera } from "../render/ThirdPersonCamera.ts";
import type { CombatHud } from "../ui/CombatHud.ts";
import type { DebugHudSnapshot } from "../ui/DebugHud.ts";
import type { LookSettingsPanel } from "../ui/LookSettingsPanel.ts";
import type { Arena } from "../world/Arena.ts";
import type { NetworkPlay } from "./NetworkPlay.ts";

/**
 * Read-only views of a running game: the development hooks' `inspect()` and
 * the F3 debug readout. Neither changes anything, and neither is game logic —
 * kept out of `Game`, which only composes and runs the subsystems.
 */

/** What the views read. `Game` hands over its own subsystems, never copies. */
export interface GameParts {
  readonly player: Player;
  readonly camera: ThirdPersonCamera;
  readonly renderer: Renderer;
  readonly fps: FpsMeter;
  readonly lookSettings: LookSettingsPanel;
  readonly net: NetworkPlay | null;
  readonly map: MapDefinition;
  readonly spawn: SpawnPoint;
  readonly weapon: WeaponSystem;
  readonly combatHud: CombatHud;
  readonly audio: AudioSystem;
  readonly arena: Arena;
  readonly combatant: PlayerCombatant;
  readonly bots: readonly CombatBot[];
  readonly characterSource: string;
  readonly characterFade: CharacterFade;
  readonly hitboxes: HitboxView;
}

/** Id of the spawn point nearest the player. */
function nearestSpawnId(parts: GameParts): string {
  let best = parts.spawn.id;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const point of parts.map.spawns) {
    const distance = Math.hypot(
      point.position.x - parts.player.position.x,
      point.position.z - parts.player.position.z,
    );
    if (distance < bestDistance) {
      bestDistance = distance;
      best = point.id;
    }
  }
  return best;
}

/** Between where the drawn view points and where the player aims, radians: what a shot would miss the crosshair by. */
function offAim(view: THREE.Camera, camera: ThirdPersonCamera): number {
  const aim = viewDirection(camera.viewYaw, camera.viewPitch, { x: 0, y: 0, z: 0 });
  return view.getWorldDirection(new THREE.Vector3()).angleTo(new THREE.Vector3(aim.x, aim.y, aim.z));
}

/**
 * Everything the development hooks can read. Not part of the production
 * bundle — see `main.ts`.
 */
export function inspectGame(parts: GameParts): Record<string, unknown> {
  const { player, camera, renderer, weapon, combatant, map } = parts;
  return {
    position: { ...player.position },
    velocity: { ...player.velocity },
    movementState: player.movementState,
    grounded: player.grounded,
    crouching: player.isCrouching,
    speed: player.horizontalSpeed,
    yaw: player.state.yaw,
    cameraYaw: camera.yaw,
    cameraPitch: camera.pitch,
    cameraBoom: camera.boomDistance,
    cameraRise: camera.rise,
    cameraOffAim: offAim(renderer.camera, camera),
    characterOpacity: parts.characterFade.opacity,
    lookSensitivity: camera.lookSensitivity,
    lookSettings: parts.lookSettings.settings,
    cameraPosition: renderer.camera.position.toArray(),
    fps: parts.fps.fps,
    drawCalls: renderer.drawCalls,
    triangles: renderer.triangles,
    ...renderer.memory,
    characterSource: parts.characterSource,
    net: parts.net?.inspect() ?? null,
    mapId: map.id,
    mapName: map.name,
    mapBounds: map.bounds,
    dressedBoxes: parts.arena.dressedBoxes,
    spawnId: parts.spawn.id,
    spawnCount: map.spawns.length,
    spawns: map.spawns.map((s) => ({ id: s.id, position: { ...s.position }, yaw: s.yaw })),
    nearestSpawn: nearestSpawnId(parts),
    standHeight: PLAYER_CONFIG.standHeight,
    characterHeight: player.characterHeight,

    aiming: weapon.runtime.aiming,
    aimAmount: camera.aimAmount,
    bodyYaw: player.state.yaw,
    bodyYawOffset: wrapAngle(camera.viewYaw - player.state.yaw),
    poseAimBlend: player.aimBlend,
    playerFall: player.deathFall,
    handGripError: player.handGripError(),
    armAngles: player.armAngles(),
    poseAngles: player.poseAngles(),
    footHeight: player.footHeight(),
    footPositions: player.footPositions(),
    animationClip: player.animationClip,
    groundingOffset: player.groundingOffset,
    weaponForward: weapon.weaponForward(new THREE.Vector3()).toArray(),
    fov: renderer.camera.fov,
    weaponId: weapon.definition.id,
    weaponState: weapon.runtime.state,
    magazine: weapon.runtime.magazine,
    reserve: weapon.runtime.reserve,
    ammo: formatAmmo(weapon.runtime),
    shotsFired: weapon.runtime.shotsFired,
    recoilPitch: weapon.recoil.pitch,
    muzzle: weapon.muzzleWorldPosition(new THREE.Vector3()).toArray(),
    grip: weapon.gripWorldPosition(new THREE.Vector3()).toArray(),
    muzzleFlashVisible: weapon.muzzleFlashVisible,
    muzzleFlashCount: weapon.muzzleFlashCount,
    effectCount: weapon.effects.activeCount,
    impacts: weapon.effects.inspect(),
    aimTargetId: weapon.currentAimTargetId,
    lastShot: { ...weapon.lastShotOutcome },
    hitMarkerCount: parts.combatHud.markerCount,
    audioReady: parts.audio.isReady,
    audioPlays: parts.audio.playCount,
    targets: parts.arena.targets.map((target) => ({
      id: target.damageableId,
      health: target.health,
      maxHealth: target.maxHealth,
      alive: target.isAlive,
      moving: target.isMoving,
      position: target.worldPosition,
    })),

    playerHealth: combatant.health,
    playerMaxHealth: combatant.maxHealth,
    playerAlive: combatant.isAlive,
    playerDeaths: combatant.deathCount,
    playerRespawnIn: combatant.timeToRespawn,
    bots: parts.bots.map((bot) => ({
      id: bot.damageableId,
      state: bot.botState,
      health: bot.health,
      maxHealth: bot.maxHealth,
      alive: bot.isAlive,
      distance: bot.distance,
      lineOfSight: bot.hasLineOfSight,
      cooldown: bot.fireCooldown,
      respawnIn: bot.respawnCountdown,
      shotsFired: bot.shotCount,
      lastShotHitPlayer: bot.lastShotFired?.hitPlayer ?? false,
      position: { ...bot.position },
    })),
    hitboxes: { shown: parts.hitboxes.shown, volumes: parts.hitboxes.volumes() },
  };
}

/** The F3 readout for this frame. */
export function debugReadout(parts: GameParts, physicsMs: number): DebugHudSnapshot {
  const { player, weapon, combatant } = parts;
  return {
    fps: parts.fps.fps,
    frameTimeMs: parts.fps.frameTimeMs,
    worstFrameTimeMs: parts.fps.worstFrameTimeMs,
    state: player.movementState,
    grounded: player.grounded,
    position: player.position,
    velocity: player.velocity,
    speed: player.horizontalSpeed,
    drawCalls: parts.renderer.drawCalls,
    triangles: parts.renderer.triangles,
    physicsMs,
    characterSource: parts.characterSource,
    weaponName: weapon.definition.id,
    magazine: weapon.runtime.magazine,
    reserve: weapon.runtime.reserve,
    weaponState: weapon.runtime.state,
    aiming: weapon.runtime.aiming,
    aimTarget: weapon.currentAimTargetId,
    lastDamage: weapon.lastShotOutcome.damage,
    lastTarget: weapon.lastShotOutcome.targetId,
    health: combatant.health,
    maxHealth: combatant.maxHealth,
    respawnIn: combatant.timeToRespawn,
    bots: parts.bots.map((bot) => ({
      id: bot.damageableId,
      state: bot.botState,
      health: bot.health,
      distance: bot.distance,
      lineOfSight: bot.hasLineOfSight,
      cooldown: bot.fireCooldown,
    })),
  };
}
