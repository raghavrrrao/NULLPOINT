import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import {
  BASELINE_ACK_TIMEOUT_MS,
  Button,
  INPUT_STARVATION_TICKS,
  MAP01_GAMEPLAY,
  MAX_PLAYERS_PER_ROOM,
  PLAYER_CONFIG,
  SNAPSHOT_FLAG_FULL,
  createInputCommand,
  type InputCommand,
  type SnapshotMessage,
} from "../../packages/shared/src/index.ts";
import { Room } from "../../packages/server/src/rooms/Room.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";

/**
 * The room's input and snapshot rules, driven tick by tick with no transport.
 *
 * These are the server-side halves of prediction: that a command is applied to
 * exactly the state the client was last told about, never early and never
 * twice, and that each client gets a snapshot it can actually decode.
 */

let world: ServerWorld;

before(async () => {
  await initPhysics();
});

function freshRoom(): Room {
  world?.dispose();
  world = new ServerWorld(MAP01_GAMEPLAY);
  return new Room(world);
}

after(() => world.dispose());

function commands(from: number, to: number, buttons = Button.Forward, yaw = 0): InputCommand[] {
  const list: InputCommand[] = [];
  for (let sequence = from; sequence <= to; sequence++) list.push(createInputCommand(sequence, buttons, yaw, 0));
  return list;
}

function own(snapshots: Map<number, SnapshotMessage>, playerId: number): SnapshotMessage {
  const message = snapshots.get(playerId);
  assert.ok(message !== undefined, `no snapshot for player ${playerId}`);
  return message;
}

describe("joining", () => {
  it("lands a new player on the floor and holds them there until they send input", () => {
    const room = freshRoom();
    const player = room.addPlayer("alpha");
    assert.equal(player.state.grounded, true, "landed at join");

    const landed = structuredClone(player.state);
    for (let i = 0; i < 60; i++) room.tickOnce();
    // Not simulated, not even idly: the first command must start from exactly
    // the state every snapshot so far has reported.
    assert.deepEqual(player.state, landed);
    assert.equal(player.acknowledgedSequence, 0);
  });

  it("starts a full room with nobody inside anybody else", () => {
    const room = freshRoom();
    // MAP01 has four spawn points and a room holds eight.
    assert.ok(MAP01_GAMEPLAY.spawns.length < MAX_PLAYERS_PER_ROOM);
    const players = [];
    for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) players.push(room.addPlayer(`p${i}`));

    for (const [i, a] of players.entries()) {
      assert.equal(a.state.grounded, true, `${a.displayName} landed`);
      for (const b of players.slice(i + 1)) {
        const apart = Math.hypot(a.state.position.x - b.state.position.x, a.state.position.z - b.state.position.z);
        assert.ok(apart >= 2 * PLAYER_CONFIG.radius, `${a.displayName} and ${b.displayName} are ${apart.toFixed(2)} m apart`);
      }
    }
    // The first four still get the map's spawn points, in order.
    for (const [i, spawn] of MAP01_GAMEPLAY.spawns.entries()) {
      const player = players[i];
      assert.ok(player !== undefined);
      assert.ok(Math.hypot(player.state.position.x - spawn.position.x, player.state.position.z - spawn.position.z) < 1e-3);
    }
  });

  it("sanitises the requested name, keeping markup as text", () => {
    const room = freshRoom();
    assert.equal(room.addPlayer("\u202e<b>evil</b>\u200b").displayName, "<b>evil</b>");
    assert.equal(room.addPlayer("\u200b \u200b").displayName, "player-2");
  });
});

describe("input-driven simulation", () => {
  it("applies one command per tick, holds a starved player, then catches up at most one extra per tick", () => {
    const room = freshRoom();
    const player = room.addPlayer("alpha");
    const id = player.playerId;
    let ticks = 0;
    const tick = (): void => {
      room.tickOnce();
      ticks += 1;
    };

    room.enqueueInput(id, commands(1, 3));
    for (let i = 0; i < 3; i++) tick();
    assert.equal(player.acknowledgedSequence, 3);

    // Five ticks with nothing: held, not simulated.
    const held = structuredClone(player.state.position);
    for (let i = 0; i < 5; i++) tick();
    assert.deepEqual(player.state.position, held);
    assert.equal(room.diagnostics.heldTicks, 5);

    // The late commands arrive together; the owed five come back one extra per tick.
    room.enqueueInput(id, commands(4, 13));
    const applied: number[] = [];
    let last = player.acknowledgedSequence;
    for (let i = 0; i < 6; i++) {
      tick();
      applied.push(player.acknowledgedSequence - last);
      last = player.acknowledgedSequence;
    }
    assert.deepEqual(applied, [2, 2, 2, 2, 2, 0]);
    assert.equal(room.diagnostics.catchUpCommands, 5);
    // The property "one per tick" protects: never more commands than time.
    assert.ok(player.acknowledgedSequence <= ticks, `${player.acknowledgedSequence} commands in ${ticks} ticks`);
  });

  it("keeps a standing player exactly still, so an idle room sends empty deltas", () => {
    const room = freshRoom();
    const player = room.addPlayer("alpha");
    room.enqueueInput(player.playerId, commands(1, 30, 0));
    for (let i = 0; i < 10; i++) room.tickOnce();
    const standing = structuredClone(player.state.position);
    for (let i = 0; i < 20; i++) {
      room.tickOnce();
      assert.deepEqual(player.state.position, standing, `moved on idle tick ${i}`);
    }
  });

  it("ignores repeated and old commands", () => {
    const room = freshRoom();
    const player = room.addPlayer("alpha");
    room.enqueueInput(player.playerId, commands(1, 4));
    room.enqueueInput(player.playerId, commands(2, 6)); // overlapping redundancy
    for (let i = 0; i < 10; i++) room.tickOnce();
    assert.equal(player.acknowledgedSequence, 6);
    assert.equal(room.enqueueInput(player.playerId, commands(3, 6)), 0);
  });

  it("simulates a player gone quiet past the starvation window, so nobody hangs in the air", () => {
    const room = freshRoom();
    const player = room.addPlayer("alpha");
    room.enqueueInput(player.playerId, [createInputCommand(1, Button.Jump, 0, 0)]);
    room.tickOnce();
    assert.equal(player.state.grounded, false, "jumped");
    for (let i = 0; i < INPUT_STARVATION_TICKS + 60; i++) room.tickOnce();
    assert.equal(player.state.grounded, true, "fell back down once the hold expired");
    assert.equal(room.diagnostics.heldTicks, INPUT_STARVATION_TICKS);
    // One departure from the client's commands, however long it lasted.
    assert.equal(room.diagnostics.idleRuns, 1);

    room.enqueueInput(player.playerId, [createInputCommand(2, 0, 0, 0)]);
    room.tickOnce();
    assert.equal(room.diagnostics.idleRuns, 1, "a command ends the run");
    for (let i = 0; i < INPUT_STARVATION_TICKS + 1; i++) room.tickOnce();
    assert.equal(room.diagnostics.idleRuns, 2);
  });

  it("counts a hold that input ends in time as no departure at all", () => {
    const room = freshRoom();
    const player = room.addPlayer("alpha");
    room.enqueueInput(player.playerId, commands(1, 1));
    for (let i = 0; i < INPUT_STARVATION_TICKS + 1; i++) room.tickOnce();
    // Fifteen late commands: within the queue, and exactly the time owed.
    room.enqueueInput(player.playerId, commands(2, 16));
    for (let i = 0; i < 20; i++) room.tickOnce();
    assert.equal(player.acknowledgedSequence, 16);
    assert.equal(room.diagnostics.idleRuns, 0);
    assert.equal(room.diagnostics.queueOverflows, 0);
    assert.equal(room.diagnostics.inputGaps, 0);
  });

  it("counts each time commands never arrived — lost beyond the redundancy", () => {
    const room = freshRoom();
    const player = room.addPlayer("alpha");
    room.enqueueInput(player.playerId, commands(1, 4));
    room.enqueueInput(player.playerId, commands(3, 6)); // redundancy, no gap
    assert.equal(room.diagnostics.inputGaps, 0);
    room.enqueueInput(player.playerId, commands(9, 10)); // 7 and 8 lost
    assert.equal(room.diagnostics.inputGaps, 1);
    for (let i = 0; i < 10; i++) room.tickOnce();
    assert.equal(player.acknowledgedSequence, 10);
    room.enqueueInput(player.playerId, commands(12, 12)); // 11 lost, after all were applied
    assert.equal(room.diagnostics.inputGaps, 2);
  });

  it("counts each time a full queue drops commands", () => {
    const room = freshRoom();
    const player = room.addPlayer("alpha");
    room.enqueueInput(player.playerId, commands(1, 40));
    assert.equal(room.diagnostics.queueOverflows, 1);
    room.enqueueInput(player.playerId, commands(41, 42));
    assert.equal(room.diagnostics.queueOverflows, 2);
  });
});

describe("per-recipient snapshots", () => {
  it("sends FULL first, deltas once acknowledged, and FULL again when acknowledgements stop", () => {
    const room = freshRoom();
    const alpha = room.addPlayer("alpha", 0).playerId;

    room.tickOnce();
    const first = own(room.buildSnapshots(0, 0), alpha);
    assert.equal(first.flags & SNAPSHOT_FLAG_FULL, SNAPSHOT_FLAG_FULL);

    room.acknowledgeSnapshot(alpha, first.tick, 10);
    room.tickOnce();
    const second = own(room.buildSnapshots(50, 50), alpha);
    assert.equal(second.flags & SNAPSHOT_FLAG_FULL, 0);
    assert.equal(second.baselineTick, first.tick);
    // Standing still, nothing changed: an empty delta.
    assert.equal(second.entities.length, 0);

    room.tickOnce();
    const stale = own(room.buildSnapshots(100, 11 + BASELINE_ACK_TIMEOUT_MS), alpha);
    assert.equal(stale.flags & SNAPSHOT_FLAG_FULL, SNAPSHOT_FLAG_FULL);
  });

  it("sends FULL to everyone when a player joins, since a delta cannot add or remove one", () => {
    const room = freshRoom();
    const alpha = room.addPlayer("alpha", 0).playerId;
    room.tickOnce();
    const first = own(room.buildSnapshots(0, 0), alpha);
    room.acknowledgeSnapshot(alpha, first.tick, 1);

    room.addPlayer("bravo", 2);
    room.tickOnce();
    const after = own(room.buildSnapshots(50, 50), alpha);
    assert.equal(after.flags & SNAPSHOT_FLAG_FULL, SNAPSHOT_FLAG_FULL);
    assert.equal(after.entities.length, 2);
  });

  it("acknowledges each recipient's own commands only", () => {
    const room = freshRoom();
    const alpha = room.addPlayer("alpha").playerId;
    const bravo = room.addPlayer("bravo").playerId;
    room.enqueueInput(alpha, commands(1, 5));
    room.enqueueInput(bravo, commands(1, 2));
    for (let i = 0; i < 5; i++) room.tickOnce();
    const snapshots = room.buildSnapshots(0, 0);
    assert.equal(own(snapshots, alpha).ackInputSequence, 5);
    assert.equal(own(snapshots, bravo).ackInputSequence, 2);
  });
});
