import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as THREE from "three";

import {
  ASSAULT_RIFLE,
  BASELINE_ACK_TIMEOUT_MS,
  BASELINE_MAX_INTERVAL_MS,
  Button,
  EntityField,
  IMPLEMENTED_ENTITY_FIELDS,
  LIMITS,
  SNAPSHOT_FLAG_FULL,
  ServerMessageType,
  StateFlag,
  buttonsFromIntent,
  changedFields,
  createInputCommand,
  createMoveIntent,
  deltaEntities,
  fallbackDisplayName,
  fullEntities,
  idleIntent,
  intentFromCommand,
  quaternionFromEulerXY,
  quantiseCharacterState,
  createCharacterSimState,
  reconstructSnapshot,
  sanitizeDisplayName,
  toWireState,
  truncateUtf8,
  WeaponStateCode,
  type PlayerSnapshotState,
  type SnapshotMessage,
} from "../../packages/shared/src/index.ts";
import { RecipientBaseline, SnapshotHistory } from "../../packages/server/src/rooms/snapshotBaselines.ts";

const bytes = (text: string): number => new TextEncoder().encode(text).byteLength;

describe("sanitizeDisplayName (SEC-8)", () => {
  it("keeps an ordinary name unchanged", () => {
    assert.equal(sanitizeDisplayName("alpha", "x"), "alpha");
    assert.equal(sanitizeDisplayName("Zoë 草", "x"), "Zoë 草");
  });

  it("keeps markup characters — the renderer shows them as text, it does not delete them", () => {
    assert.equal(sanitizeDisplayName("<img src=x onerror=1>", "x"), "<img src=x onerror=1>");
    assert.equal(sanitizeDisplayName("a & b", "x"), "a & b");
  });

  it("removes control, invisible and direction-changing characters", () => {
    assert.equal(sanitizeDisplayName("ev\u202eil", "x"), "evil");
    assert.equal(sanitizeDisplayName("a\u200bb\u200dc\ufeffd", "x"), "abcd");
    assert.equal(sanitizeDisplayName("tab\there\nnew", "x"), "tabherenew");
    assert.equal(sanitizeDisplayName("tag\u{e0041}s", "x"), "tags");
  });

  it("collapses and trims whitespace", () => {
    assert.equal(sanitizeDisplayName("  big    gap  ", "x"), "big gap");
  });

  it("caps the name at 32 bytes without splitting a character", () => {
    const long = sanitizeDisplayName("é".repeat(40), "x");
    assert.ok(bytes(long) <= LIMITS.displayNameMaxBytes);
    assert.equal(long, "é".repeat(16));
    const emoji = sanitizeDisplayName("😀".repeat(10), "x");
    assert.equal(emoji, "😀".repeat(8));
  });

  it("falls back when nothing visible is left", () => {
    assert.equal(sanitizeDisplayName("\u200b\u202e  ", fallbackDisplayName(7)), "player-7");
    assert.equal(sanitizeDisplayName("", fallbackDisplayName(1)), "player-1");
  });

  it("normalises to NFC, so a decomposed name is not longer for it", () => {
    assert.equal(sanitizeDisplayName("e\u0301", "x"), "\u00e9");
  });

  it("truncateUtf8 never exceeds its budget", () => {
    for (let budget = 0; budget < 12; budget++) {
      assert.ok(bytes(truncateUtf8("a€😀b€", budget)) <= budget, `budget ${budget}`);
    }
  });
});

describe("commands: intent → buttons → intent", () => {
  it("round-trips every movement button", () => {
    const intent = createMoveIntent();
    intent.forward = 1;
    intent.right = -1;
    intent.sprint = true;
    intent.walk = true;
    intent.crouch = true;
    intent.aim = true;
    intent.jump = true;
    const buttons = buttonsFromIntent(intent, true);
    assert.equal(
      buttons,
      Button.Forward | Button.Left | Button.Sprint | Button.Walk | Button.Crouch | Button.Aim | Button.Jump | Button.Fire,
    );
    const back = intentFromCommand(createInputCommand(1, buttons, 0.5, 0), ASSAULT_RIFLE.aimMoveSpeedMultiplier, createMoveIntent());
    assert.equal(back.forward, 1);
    assert.equal(back.right, -1);
    assert.equal(back.sprint && back.walk && back.crouch && back.aim && back.jump, true);
    assert.equal(back.speedMultiplier, ASSAULT_RIFLE.aimMoveSpeedMultiplier);
  });

  it("sets Reload only when asked, and the motor ignores it", () => {
    const intent = createMoveIntent();
    assert.equal(buttonsFromIntent(intent), 0);
    assert.equal(buttonsFromIntent(intent, false, true), Button.Reload);
    assert.equal(buttonsFromIntent(intent, true, true), Button.Fire | Button.Reload);
    const moved = intentFromCommand(createInputCommand(1, Button.Reload, 0, 0), 1, createMoveIntent());
    assert.deepEqual(moved, intentFromCommand(createInputCommand(1, 0, 0, 0), 1, createMoveIntent()));
  });

  it("opposite keys cancel, as they do in the client's input", () => {
    const intent = intentFromCommand(
      createInputCommand(1, Button.Forward | Button.Back | Button.Left | Button.Right, 0, 0),
      1,
      createMoveIntent(),
    );
    assert.equal(intent.forward, 0);
    assert.equal(intent.right, 0);
  });

  it("takes the command's quantised yaw as the camera yaw", () => {
    const command = createInputCommand(1, 0, 1.0000001, 0);
    const intent = intentFromCommand(command, 1, createMoveIntent());
    assert.equal(intent.cameraYaw, command.yaw);
  });

  it("an idle tick keeps the last look and crouch but stops moving and jumping", () => {
    const last = intentFromCommand(
      createInputCommand(1, Button.Forward | Button.Crouch | Button.Jump, 2, 0),
      1,
      createMoveIntent(),
    );
    const idle = idleIntent(last, createMoveIntent());
    assert.equal(idle.forward, 0);
    assert.equal(idle.jump, false);
    assert.equal(idle.crouch, true);
    assert.equal(idle.cameraYaw, last.cameraYaw);
  });
});

describe("quaternionFromEulerXY", () => {
  it("matches Three.js's XYZ Euler for rotations about both axes", () => {
    for (const [x, y] of [
      [0, 0],
      [0.3, 0],
      [0, 1.2],
      [0.4, -0.9],
      [-1.1, 2.5],
    ] as const) {
      const expected = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, 0, "XYZ"));
      const actual = quaternionFromEulerXY(x, y);
      for (const axis of ["x", "y", "z", "w"] as const) {
        assert.ok(Math.abs(actual[axis] - expected[axis]) < 1e-12, `(${x}, ${y}) ${axis}`);
      }
    }
  });
});

describe("quantiseCharacterState", () => {
  it("holds position and velocity at f32, the precision a snapshot carries", () => {
    const state = createCharacterSimState({ x: 0.1, y: 1 / 3, z: -7.123456789 });
    state.velocity.x = Math.PI;
    quantiseCharacterState(state);
    assert.equal(state.position.x, Math.fround(0.1));
    assert.equal(state.position.y, Math.fround(1 / 3));
    assert.equal(state.velocity.x, Math.fround(Math.PI));
    // Idempotent: a quantised state survives the wire unchanged.
    const wire = toWireState({ playerId: 1, position: state.position, velocity: state.velocity, yaw: 0, pitch: 0, stateFlags: 0, health: 100 });
    assert.deepEqual(wire.position, state.position);
    assert.deepEqual(wire.velocity, state.velocity);
  });
});

function player(id: number, x: number, overrides: Partial<PlayerSnapshotState> = {}): PlayerSnapshotState {
  return toWireState({
    playerId: id,
    position: { x, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    stateFlags: StateFlag.Grounded,
    health: 100,
    ...overrides,
  });
}

function message(entities: SnapshotMessage["entities"], baselineTick: number): SnapshotMessage {
  return {
    type: ServerMessageType.Snapshot,
    tick: baselineTick + 3,
    serverTimeMs: 0,
    ackInputSequence: 0,
    flags: baselineTick === 0 ? SNAPSHOT_FLAG_FULL : 0,
    baselineTick,
    self: {
    magazine: 30,
    reserve: 120,
    weaponState: WeaponStateCode.Idle,
    cooldown: 0,
    reloadRemaining: 0,
    shotCounter: 0,
    respawnMs: 0,
  },
    entities,
  };
}

describe("delta snapshots (§5.3)", () => {
  it("judges change on the wire form: a sub-f32 or sub-quantum change is no change", () => {
    const before = player(1, 1);
    assert.equal(changedFields(before, player(1, 1 + 1e-12)), 0);
    assert.equal(changedFields(before, player(1, 1, { yaw: 1e-7 })), 0);
    assert.equal(changedFields(before, player(1, 2)), EntityField.Position);
    assert.equal(
      changedFields(before, player(1, 1, { stateFlags: StateFlag.Crouched, pitch: 0.5 })),
      EntityField.StateFlags | EntityField.Pitch,
    );
  });

  it("omits unchanged players and reconstructs exactly what a FULL would have said", () => {
    const baseline = new Map([
      [1, player(1, 1)],
      [2, player(2, 2)],
    ]);
    const current = [player(1, 5), player(2, 2)];
    const entities = deltaEntities(baseline, current);
    assert.equal(entities.length, 1, "player 2 did not change");
    assert.equal(entities[0]?.fieldMask, EntityField.Position);

    const rebuilt = reconstructSnapshot(message(entities, 3), (tick) => (tick === 3 ? baseline : undefined));
    assert.ok(rebuilt.ok);
    const fromFull = reconstructSnapshot(message(fullEntities(current), 0), () => undefined);
    assert.ok(fromFull.ok);
    assert.deepEqual([...rebuilt.states], [...fromFull.states]);
  });

  it("cannot be applied without its baseline", () => {
    const result = reconstructSnapshot(message([], 3), () => undefined);
    assert.deepEqual(result, { ok: false, reason: "missing-baseline" });
  });

  it("refuses a partial entity for a player the baseline lacks", () => {
    const entities = [{ playerId: 9, fieldMask: EntityField.Position, position: { x: 0, y: 0, z: 0 } }];
    assert.deepEqual(reconstructSnapshot(message(entities, 3), () => new Map()), { ok: false, reason: "incomplete-entity" });
  });

  it("a FULL snapshot sets every implemented field", () => {
    for (const entity of fullEntities([player(1, 1)])) assert.equal(entity.fieldMask, IMPLEMENTED_ENTITY_FIELDS);
  });
});

describe("RecipientBaseline", () => {
  const states = [player(1, 1), player(2, 2)];

  function history(...ticks: number[]): SnapshotHistory {
    const recorded = new SnapshotHistory();
    for (const tick of ticks) recorded.record(tick, tick * 50, states);
    return recorded;
  }

  it("sends FULL until the client acknowledges something", () => {
    const baseline = new RecipientBaseline(0);
    assert.equal(baseline.choose(history(3), states, 10), null);
  });

  it("deltas against the newest acknowledged tick", () => {
    const baseline = new RecipientBaseline(0);
    baseline.sentFull(0);
    baseline.acknowledge(3, 50);
    baseline.acknowledge(2, 60); // older: ignored
    assert.equal(baseline.choose(history(3, 6), states, 100)?.tick, 3);
  });

  it("falls back to FULL when acknowledgements stop", () => {
    const baseline = new RecipientBaseline(0);
    baseline.sentFull(0);
    baseline.acknowledge(3, 50);
    assert.notEqual(baseline.choose(history(3), states, 50 + BASELINE_ACK_TIMEOUT_MS), null);
    assert.equal(baseline.choose(history(3), states, 51 + BASELINE_ACK_TIMEOUT_MS), null);
  });

  it("sends FULL at least every 5 s regardless", () => {
    const baseline = new RecipientBaseline(0);
    baseline.sentFull(0);
    baseline.acknowledge(3, BASELINE_MAX_INTERVAL_MS - 10);
    assert.equal(baseline.choose(history(3), states, BASELINE_MAX_INTERVAL_MS), null);
  });

  it("sends FULL when the players have changed since the baseline, or it is gone", () => {
    const baseline = new RecipientBaseline(0);
    baseline.sentFull(0);
    baseline.acknowledge(3, 10);
    assert.equal(baseline.choose(history(3), [player(1, 1)], 20), null, "a player left");
    assert.equal(baseline.choose(history(6), states, 20), null, "baseline no longer held");
  });
});
