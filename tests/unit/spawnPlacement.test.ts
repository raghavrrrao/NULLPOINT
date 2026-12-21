import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { SpawnPoint, Vec3 } from "../../packages/shared/src/index.ts";
import { placeSpawn, safestFirst } from "../../packages/server/src/rooms/spawnPlacement.ts";

/** Interim spawn placement (`PROJECT.md` §6, Assumption A-8): never inside anyone. */

const spawns: SpawnPoint[] = [
  { id: "a", position: { x: 0, y: 0, z: 0 }, yaw: 0, cover: "none" },
  { id: "b", position: { x: 10, y: 0, z: 0 }, yaw: Math.PI / 2, cover: "none" },
];

/** Free everywhere except within `radius` of the taken points. */
function standing(taken: Vec3[], radius = 0.8): (feet: Readonly<Vec3>) => boolean {
  return (feet) => taken.every((point) => Math.hypot(point.x - feet.x, point.z - feet.z) >= radius);
}

describe("placeSpawn", () => {
  it("takes the preferred spawn point when it is free", () => {
    assert.equal(placeSpawn(spawns, 1, standing([])).id, "b");
  });

  it("moves on to the next free spawn point, in order", () => {
    const placed = placeSpawn(spawns, 0, standing([{ x: 0, y: 0, z: 0 }]));
    assert.equal(placed.id, "b");
    assert.deepEqual(placed.position, { x: 10, y: 0, z: 0 });
  });

  it("goes beside a spawn point once all are taken, keeping its facing", () => {
    const placed = placeSpawn(spawns, 0, standing([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }]));
    assert.equal(placed.id, "a");
    assert.equal(placed.yaw, 0);
    const offset = Math.hypot(placed.position.x, placed.position.z);
    assert.ok(Math.abs(offset - 1.2) < 1e-9, `placed ${offset} m from the spawn point`);
    // Behind it: model forward is −Z, so behind a yaw-0 spawn is +Z.
    assert.ok(placed.position.z > 1.19, `placed at z=${placed.position.z}`);
  });

  it("asks that the spot beside a spawn point is reachable from it", () => {
    const froms: (Readonly<Vec3> | undefined)[] = [];
    placeSpawn(spawns, 0, (_feet, from) => {
      froms.push(from);
      return from !== undefined;
    });
    assert.equal(froms[0], undefined);
    assert.deepEqual(froms.at(-1), spawns[0]?.position);
  });

  it("falls back to the preferred spawn point rather than refusing a player", () => {
    assert.equal(placeSpawn(spawns, 1, () => false).id, "b");
  });

  it("refuses a map without spawn points", () => {
    assert.throws(() => placeSpawn([], 0, () => true));
  });
});

describe("safestFirst (respawns)", () => {
  const four: SpawnPoint[] = [
    { id: "w", position: { x: -20, y: 0, z: 0 }, yaw: 0, cover: "none" },
    { id: "n", position: { x: 0, y: 0, z: -20 }, yaw: 0, cover: "none" },
    { id: "e", position: { x: 20, y: 0, z: 0 }, yaw: 0, cover: "none" },
    { id: "s", position: { x: 0, y: 0, z: 20 }, yaw: 0, cover: "none" },
  ];
  const ids = (spawns: readonly SpawnPoint[]): string[] => spawns.map((spawn) => spawn.id);

  it("orders spawn points by the distance to the nearest opponent, furthest first", () => {
    // One opponent at the west spawn: east is furthest, west last.
    assert.deepEqual(ids(safestFirst(four, 0, [{ x: -19, y: 0, z: 0 }])), ["e", "n", "s", "w"]);
  });

  it("judges a spawn point by its nearest opponent, not the average", () => {
    // By average distance west would be worst (21 m against east's 32); by the
    // nearest opponent east is, with one 1 m away.
    const opponents = [{ x: -15, y: 0, z: 0 }, { x: 19, y: 0, z: 0 }, { x: -40, y: 0, z: 0 }];
    assert.deepEqual(ids(safestFirst(four, 0, opponents)).at(-1), "e");
    assert.deepEqual(ids(safestFirst(four, 0, opponents)).slice(0, 2).sort(), ["n", "s"]);
  });

  it("keeps the round-robin order, from the cursor, between equally safe points and with nobody about", () => {
    assert.deepEqual(ids(safestFirst(four, 2, [])), ["e", "s", "w", "n"]);
    assert.deepEqual(ids(safestFirst(four, 1, [{ x: 0, y: 0, z: 0 }])), ["n", "e", "s", "w"]);
  });
});
