import type { Vec3 } from "@nullpoint/shared";

import type { ArenaBox } from "../world/arenaLayout.ts";
import type { TrainingTargetOptions } from "../world/TrainingTarget.ts";
import type { BotSpawn } from "../world/trainingRange.ts";

/**
 * What a playable map is made of.
 *
 * A map is **data**, not code: geometry, spawns, targets and bot placements are
 * declared here and built by the same loop that has always built the arena, so a
 * piece of geometry still cannot end up visible-but-not-solid.
 *
 * The split matters more than it looks. When the authoritative server arrives it
 * needs the *gameplay* geometry and nothing else — no meshes, no materials, no
 * lights. Keeping decoration in a separate list from collision means that
 * subset already exists and is explicit, rather than having to be recovered from
 * a scene graph later (`ARCHITECTURE.md` §5.4).
 */

/**
 * A piece of the map that exists only to be looked at.
 *
 * Deliberately a distinct type from {@link ArenaBox}: there is no way to add one
 * of these and accidentally get a collider, or to add gameplay geometry and
 * accidentally get none.
 */
export interface DecorBox {
  readonly name: string;
  readonly position: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly rotation?: readonly [number, number];
  /** Colour, so decoration can read differently from cover the player can use. */
  readonly colour: number;
  /** Emissive strength, 0–1. Used for light fittings and markings. */
  readonly glow?: number;
}

/**
 * A model placed in a map (`world/MapDressing.ts`).
 *
 * Only its looks. What is solid is the boxes it covers, which are then not
 * drawn themselves; a test holds the two together to 5 cm.
 */
export interface Placement {
  /** Its folder in `assets/source/models/`. */
  readonly model: string;
  /** Where the middle of its foot stands. */
  readonly position: readonly [number, number, number];
  /** Which way it faces, radians. Quarter turns for anything solid. */
  readonly yaw: number;
  /** Names of the {@link ArenaBox}es it stands for. Empty for decoration. */
  readonly covers: readonly string[];
  /** Laid over all of this copy's own colours. */
  readonly tint?: number;
}

/**
 * Somewhere a player can start.
 *
 * Multiplayer does not exist yet, but spawn selection is a map property rather
 * than a player property, so it belongs in the map from the beginning. The local
 * player currently always takes the first.
 */
export interface SpawnPoint {
  readonly id: string;
  /** Feet position. */
  readonly position: Vec3;
  /** Facing on spawn, radians. Character forward is −Z. */
  readonly yaw: number;
  /** Human-readable note on what this spawn is protected by. */
  readonly cover: string;
}

/** A map's sky, and the light that everything reflects (`render/sky.ts`). */
export interface SkyLighting {
  readonly zenith: number;
  readonly horizon: number;
  /** Below the horizon: what faces down reflects this. */
  readonly ground: number;
  readonly cloud: number;
  /** 0 is a clear sky. */
  readonly cloudiness: number;
  /** Strength of the reflected light. */
  readonly intensity: number;
}

/** Lighting for a map. Deliberately small — three lights, no post-processing. */
export interface MapLighting {
  /** Key light colour and intensity. */
  readonly keyColour: number;
  readonly keyIntensity: number;
  /** Key light direction, from the light toward the origin. */
  readonly keyDirection: readonly [number, number, number];
  /** Sky and ground hemisphere colours, for fill. */
  readonly skyColour: number;
  readonly groundColour: number;
  readonly hemisphereIntensity: number;
  readonly ambientIntensity: number;
  readonly fogColour: number;
  readonly fogDensity: number;
  /** How far the shadow map is held off each surface, m. More where walls are ribbed, which it is too coarse for. */
  readonly shadowNormalBias?: number;
  /** Without one the background is the fog's colour, and nothing is reflected. */
  readonly sky?: SkyLighting;
}

export interface MapDefinition {
  readonly id: string;
  readonly name: string;
  /** One line on what the map is for. Shown in the development HUD. */
  readonly summary: string;
  /** Playable bounds, metres: [minX, maxX] and [minZ, maxZ]. */
  readonly bounds: { readonly x: readonly [number, number]; readonly z: readonly [number, number] };
  /** Everything solid. Meshes and colliders are both built from this. */
  readonly geometry: readonly ArenaBox[];
  /** Materials (`world/mapMaterials.ts`) for boxes that no model covers, by the box's name. Any other is drawn in its surface's flat colour. */
  readonly finishes?: Readonly<Record<string, string>>;
  /** Everything visual-only. Never given a collider. */
  readonly decor: readonly DecorBox[];
  /** Models drawn in place of boxes, or as decoration. Never given a collider. */
  readonly placements: readonly Placement[];
  readonly spawns: readonly SpawnPoint[];
  readonly targets: readonly TrainingTargetOptions[];
  readonly bots: readonly BotSpawn[];
  readonly lighting: MapLighting;
}
