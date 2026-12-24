import { PLAYER_CONFIG, SIM_HZ, type GameplayMap, type SpawnPoint, type Vec3 } from "@nullpoint/shared";

import type { ServerPlayer } from "../sim/ServerPlayer.ts";
import type { ServerWorld } from "../sim/world.ts";
import { placeSpawn, safestFirst } from "./spawnPlacement.ts";

const SIM_DT = 1 / SIM_HZ;
/** Longest a placed player is given to land on the floor, ticks (2 s). */
const SPAWN_SETTLE_TICKS = 120;
/** Gap kept between a placed player and anyone already standing, metres. */
const SPAWN_CLEARANCE = 0.1;

/**
 * Where players start, on joining and on respawning.
 *
 * **Temporary, development only.** Round-robin over the map's spawn points
 * on joining; on respawning, the one furthest from everyone else first.
 * Real selection is a game-mode decision and is still OPEN (`PROJECT.md` Q2/Q8).
 * Where a spawn is taken, `placeSpawn` finds a clear spot beside it, so two
 * players never start inside each other — they would not be pushed apart,
 * because players do not collide (`ServerWorld`).
 */
export class Spawner {
  private readonly world: ServerWorld;
  private readonly map: GameplayMap;

  constructor(world: ServerWorld) {
    this.world = world;
    this.map = world.map;
  }

  /**
   * A spawn for a player, starting the search at spawn `cursor`.
   *
   * @param others Feet of everyone a new arrival must not overlap.
   */
  choose(cursor: number, others: Iterable<Readonly<Vec3>>): SpawnPoint {
    const spawns = this.map.spawns;
    if (spawns.length === 0) throw new Error(`map ${this.map.id} has no spawns`);
    const standing = [...others];
    return placeSpawn(
      spawns,
      cursor % spawns.length,
      (feet, from) => this.world.canStandAt(feet, from) && !occupied(feet, standing),
    );
  }

  /**
   * Drops a just-placed player onto the floor before anyone sees them. Spawn
   * points sit a little above it. Bounded, so one over nothing cannot stall.
   */
  land(player: ServerPlayer): void {
    for (let i = 0; i < SPAWN_SETTLE_TICKS && !player.state.grounded; i++) {
      player.applyIdleTick(SIM_DT);
      this.world.syncColliders();
    }
  }

  /**
   * Places a dead player at the free spawn furthest from everyone else (all
   * are opponents until teams exist, Q2), clears their momentum and lands
   * them. Returns where they now stand.
   *
   * Joining keeps plain round-robin: who stands where on joining is what
   * Phase 4's tests and A-8 rely on, and a joining player has no killer.
   */
  respawn(player: ServerPlayer, cursor: number, others: Iterable<Readonly<Vec3>>): Readonly<Vec3> {
    const standing = [...others];
    const spawns = safestFirst(this.map.spawns, cursor, standing);
    if (spawns.length === 0) throw new Error(`map ${this.map.id} has no spawns`);
    player.respawnAt(
      placeSpawn(spawns, 0, (feet, from) => this.world.canStandAt(feet, from) && !occupied(feet, standing)),
    );
    this.land(player);
    return player.state.position;
  }
}

/**
 * Whether a standing player here would overlap one already in the room.
 * Checked by position, not by Rapier: players are not in the broad phase
 * (`ServerWorld`).
 */
function occupied(feet: Readonly<Vec3>, others: readonly Readonly<Vec3>[]): boolean {
  const clearance = 2 * PLAYER_CONFIG.radius + SPAWN_CLEARANCE;
  for (const other of others) {
    if (Math.abs(other.y - feet.y) >= PLAYER_CONFIG.standHeight) continue;
    if (Math.hypot(other.x - feet.x, other.z - feet.z) < clearance) return true;
  }
  return false;
}
