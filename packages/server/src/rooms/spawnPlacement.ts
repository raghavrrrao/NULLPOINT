import type { SpawnPoint, Vec3 } from "@nullpoint/shared";

/** Distances from a spawn point tried when every spawn point is taken, metres. */
const RING_RADII: readonly number[] = [1.2, 2.4];
/** Directions tried on each ring. */
const RING_DIRECTIONS = 8;

export type CanStandAt = (feet: Readonly<Vec3>, from?: Readonly<Vec3>) => boolean;

/**
 * The map's spawn points for a **respawn**, safest first: the furthest from
 * the nearest opponent leads. Ties — and every point when nobody else is in
 * the room — keep the round-robin order from `cursor`.
 *
 * Part of the interim respawn rule (`PROJECT.md` A-13). Without it a killed
 * player could be sent back beside the player who had just killed them.
 * Distance is horizontal, as the overlap check's is; line of sight is not
 * judged. A map with one spawn point, or a full room, can still place a player
 * near an opponent: then the nearest is as far as the map allows.
 */
export function safestFirst(
  spawns: readonly SpawnPoint[],
  cursor: number,
  opponents: readonly Readonly<Vec3>[],
): SpawnPoint[] {
  const count = spawns.length;
  const ranked: { spawn: SpawnPoint; clearance: number; order: number }[] = [];
  for (let i = 0; i < count; i++) {
    const spawn = spawns[(cursor + i) % count];
    if (spawn === undefined) continue;
    let clearance = Number.POSITIVE_INFINITY;
    for (const opponent of opponents) {
      clearance = Math.min(clearance, Math.hypot(opponent.x - spawn.position.x, opponent.z - spawn.position.z));
    }
    ranked.push({ spawn, clearance, order: i });
  }
  ranked.sort((a, b) => b.clearance - a.clearance || a.order - b.order);
  return ranked.map((entry) => entry.spawn);
}

/**
 * Where a joining player goes.
 *
 * **Interim, and deliberately minimal** (`PROJECT.md` §6, Assumption A-8): which
 * spawn a player gets in a real match is a game-mode rule, still open as Q2/Q8
 * for Phase 6. This decides only what physics requires whatever that rule
 * turns out to be — **never inside another player or a wall**:
 *
 * 1. the map's spawn points in the existing round-robin order, starting at
 *    `preferred`, taking the first one free;
 * 2. if all are taken — MAP01 has four spawns and a room holds eight — the
 *    first free spot on a ring around each, reachable from the spawn without
 *    passing through anything, keeping the spawn's facing;
 * 3. failing even that, the preferred spawn, overlapping, rather than refusing
 *    a player the room has admitted.
 */
export function placeSpawn(spawns: readonly SpawnPoint[], preferred: number, canStandAt: CanStandAt): SpawnPoint {
  const count = spawns.length;
  const ordered: SpawnPoint[] = [];
  for (let i = 0; i < count; i++) {
    const spawn = spawns[(preferred + i) % count];
    if (spawn !== undefined) ordered.push(spawn);
  }
  const first = ordered[0];
  if (first === undefined) throw new Error("a map without spawn points");

  for (const spawn of ordered) {
    if (canStandAt(spawn.position)) return spawn;
  }
  for (const radius of RING_RADII) {
    for (const spawn of ordered) {
      for (let k = 0; k < RING_DIRECTIONS; k++) {
        // Start behind the spawn's facing (model forward is −Z) and go round.
        const angle = spawn.yaw + (k * 2 * Math.PI) / RING_DIRECTIONS;
        const feet = {
          x: spawn.position.x + Math.sin(angle) * radius,
          y: spawn.position.y,
          z: spawn.position.z + Math.cos(angle) * radius,
        };
        if (canStandAt(feet, spawn.position)) return { ...spawn, position: feet };
      }
    }
  }
  return first;
}
