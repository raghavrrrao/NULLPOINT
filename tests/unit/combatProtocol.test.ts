import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CAMERA_REPORT_MAX_REACH, MAX_HEALTH } from "../../packages/shared/src/constants/combat.ts";
import {
  COMBAT_MESSAGE_BYTES,
  ClientMessageType,
  CombatEventKind,
  EntityField,
  FIXED_SIZES,
  FULL_ENTITY_BYTES,
  IMPLEMENTED_ENTITY_FIELDS,
  LIMITS,
  MAX_FULL_SNAPSHOT_ENTITIES,
  ReasonCode,
  SELF_STATE_BYTES,
  SNAPSHOT_FLAG_FULL,
  SNAPSHOT_HEADER_BYTES,
  ServerMessageType,
  StateFlag,
  WeaponStateCode,
  checkClientFrameLength,
  decodeClientMessage,
  decodeServerMessage,
  encodeClientMessage,
  encodeServerMessage,
  preflightClientFrame,
} from "../../packages/shared/src/protocol/index.ts";
import type {
  CombatEvent,
  SelfState,
  ServerMessage,
  ShotReportMessage,
  SnapshotMessage,
} from "../../packages/shared/src/protocol/messages.ts";

/**
 * Protocol v4 conformance: the shot report, the snapshot's self block and
 * health, and the combat events (`NETWORK_PROTOCOL.md` §4.5, §5.3, §5.7).
 * The same three kinds of test as `protocol.test.ts`: round trip, malformed
 * input, and literal byte layout against the document's tables.
 */

function rejectsServer(bytes: Uint8Array, reason: ReasonCode, note: string): void {
  const result = decodeServerMessage(bytes);
  assert.equal(result.ok, false, `${note}: expected rejection`);
  if (!result.ok) assert.equal(result.reason, reason, `${note}: ${result.detail}`);
}

function rejectsClient(bytes: Uint8Array, reason: ReasonCode, note: string): void {
  const result = decodeClientMessage(bytes);
  assert.equal(result.ok, false, `${note}: expected rejection`);
  if (!result.ok) assert.equal(result.reason, reason, `${note}: ${result.detail}`);
}

function serverRoundTrip(message: ServerMessage): ServerMessage {
  const result = decodeServerMessage(encodeServerMessage(message));
  assert.ok(result.ok, `decode failed: ${result.ok ? "" : result.detail}`);
  return result.message;
}

/** A copy of `bytes` with `value` written at `offset`. */
function patched(bytes: Uint8Array, offset: number, ...values: number[]): Uint8Array {
  const copy = new Uint8Array(bytes);
  values.forEach((value, i) => (copy[offset + i] = value));
  return copy;
}

function longer(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes.length + 1);
  copy.set(bytes);
  return copy;
}

describe("combat constants", () => {
  it("agrees with the gameplay constants it encodes", () => {
    assert.equal(LIMITS.healthMax, MAX_HEALTH);
    assert.equal(LIMITS.cameraOffsetMaxMm, CAMERA_REPORT_MAX_REACH * 1000);
  });

  it("has the documented sizes", () => {
    assert.equal(SELF_STATE_BYTES, 18);
    assert.equal(SNAPSHOT_HEADER_BYTES, 19 + SELF_STATE_BYTES);
    assert.equal(FULL_ENTITY_BYTES, 35);
    assert.equal(MAX_FULL_SNAPSHOT_ENTITIES, 233);
    assert.equal(FIXED_SIZES.shot, 16);
    assert.deepEqual(COMBAT_MESSAGE_BYTES, { 1: 21, 2: 20, 3: 21, 4: 11, 5: 18 });
  });

  it("sets health in a FULL snapshot", () => {
    assert.equal(IMPLEMENTED_ENTITY_FIELDS & EntityField.Health, EntityField.Health);
  });
});

describe("C_SHOT", () => {
  const report: ShotReportMessage = {
    type: ClientMessageType.Shot,
    sequence: 0x01020304,
    shotIndex: 2,
    viewTimeMs: 123_456,
    cameraOffset: { x: 0.55, y: 0.25, z: 3.5 },
  };

  it("round-trips, the offset to the millimetre", () => {
    const decoded = decodeClientMessage(encodeClientMessage(report));
    assert.ok(decoded.ok);
    assert.deepEqual(decoded.message, report);
  });

  it("has the documented layout", () => {
    const bytes = encodeClientMessage({ ...report, cameraOffset: { x: -0.001, y: 1, z: 2 } });
    assert.deepEqual(
      [...bytes],
      [
        0x06, // type
        0x04, 0x03, 0x02, 0x01, // sequence
        0x02, // shotIndex
        0x40, 0xe2, 0x01, 0x00, // viewTimeMs = 123456
        0xff, 0xff, // x = −1 mm
        0xe8, 0x03, // y = 1000 mm
        0xd0, 0x07, // z = 2000 mm
      ],
    );
  });

  it("passes the header checks as a known type of fixed size", () => {
    const bytes = encodeClientMessage(report);
    const preflight = preflightClientFrame(bytes);
    assert.ok(preflight.ok);
    assert.equal(preflight.message, ClientMessageType.Shot);
    assert.ok(checkClientFrameLength(ClientMessageType.Shot, bytes).ok);
    const short = checkClientFrameLength(ClientMessageType.Shot, bytes.subarray(0, 15));
    assert.equal(short.ok, false);
    if (!short.ok) assert.equal(short.reason, ReasonCode.BadLength);
    const long = checkClientFrameLength(ClientMessageType.Shot, longer(bytes));
    assert.equal(long.ok, false);
  });

  it("rejects a frame a byte short or a byte long", () => {
    const bytes = encodeClientMessage(report);
    rejectsClient(bytes.subarray(0, 15), ReasonCode.BadLength, "truncated");
    rejectsClient(longer(bytes), ReasonCode.BadLength, "over-long");
  });

  it("accepts shot indices 0–3 and refuses 4", () => {
    for (const shotIndex of [0, 3]) {
      assert.ok(decodeClientMessage(encodeClientMessage({ ...report, shotIndex })).ok);
    }
    rejectsClient(encodeClientMessage({ ...report, shotIndex: 4 }), ReasonCode.InvalidField, "shotIndex 4");
  });

  it("accepts a camera 6 m away and refuses one a millimetre further", () => {
    assert.ok(decodeClientMessage(encodeClientMessage({ ...report, cameraOffset: { x: 0, y: 0, z: -6 } })).ok);
    rejectsClient(
      encodeClientMessage({ ...report, cameraOffset: { x: 0, y: 0, z: -6.001 } }),
      ReasonCode.InvalidField,
      "6001 mm",
    );
    // Along a diagonal, where no single component is out of range: 3465 mm on
    // each axis is 6001.5 mm in all.
    rejectsClient(
      encodeClientMessage({ ...report, cameraOffset: { x: 3.465, y: 3.465, z: 3.465 } }),
      ReasonCode.InvalidField,
      "diagonal",
    );
    assert.ok(
      decodeClientMessage(encodeClientMessage({ ...report, cameraOffset: { x: 3.464, y: 3.464, z: 3.464 } })).ok,
    );
  });

  it("accepts any sequence and view time: neither has a domain", () => {
    for (const value of [0, 0xffffffff]) {
      assert.ok(decodeClientMessage(encodeClientMessage({ ...report, sequence: value, viewTimeMs: value })).ok);
    }
  });

  it("refuses to encode an offset that is not a number", () => {
    assert.throws(() => encodeClientMessage({ ...report, cameraOffset: { x: Number.NaN, y: 0, z: 0 } }), RangeError);
  });

  it("is a client message only", () => {
    rejectsServer(encodeClientMessage(report), ReasonCode.UnknownMessage, "0x06 sent to a client");
  });
});

const SELF: SelfState = {
  magazine: 17,
  reserve: 90,
  weaponState: WeaponStateCode.Reloading,
  cooldown: -0.0078125,
  reloadRemaining: 1.25,
  shotCounter: 70_000,
  respawnMs: 0,
};

const SNAPSHOT: SnapshotMessage = {
  type: ServerMessageType.Snapshot,
  tick: 1234,
  serverTimeMs: 20_567,
  ackInputSequence: 99,
  flags: SNAPSHOT_FLAG_FULL,
  baselineTick: 0,
  self: SELF,
  entities: [
    {
      playerId: 1,
      fieldMask: IMPLEMENTED_ENTITY_FIELDS,
      position: { x: 1.5, y: 0.25, z: -3.75 },
      velocity: { x: -2, y: 0, z: 4 },
      yaw: 1.25,
      pitch: -0.5,
      stateFlags: StateFlag.Grounded | StateFlag.Reloading | StateFlag.Aiming,
      health: 75,
    },
  ],
};

describe("S_SNAPSHOT v4", () => {
  it("round-trips the self block exactly", () => {
    const decoded = serverRoundTrip(SNAPSHOT);
    assert.equal(decoded.type, ServerMessageType.Snapshot);
    if (decoded.type !== ServerMessageType.Snapshot) return;
    assert.deepEqual(decoded.self, SELF);
    assert.equal(decoded.entities[0]?.health, 75);
    assert.equal(decoded.entities[0]?.stateFlags, StateFlag.Grounded | StateFlag.Reloading | StateFlag.Aiming);
  });

  it("puts the self block between the header and the entity count", () => {
    const bytes = encodeServerMessage({
      ...SNAPSHOT,
      self: { ...SELF, cooldown: 0, reloadRemaining: 0, weaponState: WeaponStateCode.Firing, respawnMs: 2500 },
      entities: [{ playerId: 4, fieldMask: EntityField.Health, health: 100 }],
    });
    assert.deepEqual(
      [...bytes.subarray(18, 42)],
      [
        17, // magazine
        90, 0x00, // reserve
        0x01, // weaponState = firing
        0x00, 0x00, 0x00, 0x00, // cooldown
        0x00, 0x00, 0x00, 0x00, // reloadRemaining
        0x70, 0x11, 0x01, 0x00, // shotCounter = 70000
        0xc4, 0x09, // respawnMs = 2500
        0x01, // entityCount
        0x04, 0x00, // playerId
        0x20, 0x00, // fieldMask = Health (bit 5)
        0x64, // health = 100, low byte …
      ],
    );
    assert.equal(bytes.length, SNAPSHOT_HEADER_BYTES + 2 + 2 + 2);
  });

  it("carries a FULL entity in 35 bytes", () => {
    const bytes = encodeServerMessage(SNAPSHOT);
    assert.equal(bytes.length, SNAPSHOT_HEADER_BYTES + FULL_ENTITY_BYTES);
  });

  it("refuses a weapon state outside 0–3", () => {
    const bytes = encodeServerMessage(SNAPSHOT);
    rejectsServer(patched(bytes, 18 + 3, 4), ReasonCode.InvalidField, "weaponState 4");
  });

  it("refuses health over 100", () => {
    const bytes = encodeServerMessage({ ...SNAPSHOT, entities: [{ playerId: 1, fieldMask: EntityField.Health, health: 101 }] });
    rejectsServer(bytes, ReasonCode.InvalidField, "health 101");
    const zero = encodeServerMessage({ ...SNAPSHOT, entities: [{ playerId: 1, fieldMask: EntityField.Health, health: 0 }] });
    assert.ok(decodeServerMessage(zero).ok, "0 is dead, not invalid");
  });

  it("still reserves stateFlags bits 5–7 and fieldMask bits 6–15", () => {
    for (const stateFlags of [1 << 5, 1 << 7]) {
      const bytes = encodeServerMessage({
        ...SNAPSHOT,
        entities: [{ playerId: 1, fieldMask: EntityField.StateFlags, stateFlags }],
      });
      rejectsServer(bytes, ReasonCode.InvalidField, `stateFlags 0x${stateFlags.toString(16)}`);
    }
    rejectsServer(
      encodeServerMessage({ ...SNAPSHOT, entities: [{ playerId: 1, fieldMask: 1 << 6 }] }),
      ReasonCode.InvalidField,
      "fieldMask bit 6",
    );
  });

  it("rejects a snapshot cut off inside the self block", () => {
    const bytes = encodeServerMessage({ ...SNAPSHOT, entities: [] });
    rejectsServer(bytes.subarray(0, 30), ReasonCode.BadLength, "truncated self block");
  });
});

const EVENTS: readonly CombatEvent[] = [
  { kind: CombatEventKind.Shot, shooterId: 3, serverTimeMs: 61_000, end: { x: 1.5, y: 1.25, z: -40 }, outcome: 2 },
  { kind: CombatEventKind.Hit, victimId: 7, damage: 50, zone: 2, killed: true, point: { x: 1.5, y: 1.625, z: -12.25 } },
  {
    kind: CombatEventKind.Damaged,
    attackerId: 3,
    damage: 25,
    zone: 1,
    health: 75,
    attackerPosition: { x: -4, y: 0, z: 12.5 },
  },
  { kind: CombatEventKind.Death, victimId: 7, killerId: 3, headshot: true, respawnMs: 3000, shotYaw: Math.PI / 2 },
  { kind: CombatEventKind.Respawn, playerId: 7, position: { x: 10, y: 0, z: -20 }, yaw: 0 },
];

function combat(event: CombatEvent): Uint8Array {
  return encodeServerMessage({ type: ServerMessageType.Combat, event });
}

describe("S_COMBAT", () => {
  it("round-trips every kind", () => {
    for (const event of EVENTS) {
      const decoded = serverRoundTrip({ type: ServerMessageType.Combat, event });
      assert.deepEqual(decoded, { type: ServerMessageType.Combat, event }, `kind ${event.kind}`);
    }
  });

  it("gives every kind its documented size, and refuses a byte more or less", () => {
    for (const event of EVENTS) {
      const bytes = combat(event);
      assert.equal(bytes.length, COMBAT_MESSAGE_BYTES[event.kind], `kind ${event.kind}`);
      rejectsServer(bytes.subarray(0, bytes.length - 1), ReasonCode.BadLength, `kind ${event.kind} truncated`);
      rejectsServer(longer(bytes), ReasonCode.BadLength, `kind ${event.kind} over-long`);
    }
  });

  it("has the documented HIT layout", () => {
    const bytes = combat({ kind: CombatEventKind.Hit, victimId: 0x0102, damage: 25, zone: 1, killed: true, point: { x: 1, y: 2, z: -4 } });
    assert.deepEqual([...bytes.subarray(0, 8)], [0x87, 0x02, 0x02, 0x01, 25, 0x00, 0x01, 0x01]);
    // 1, 2 and −4 as little-endian f32.
    assert.deepEqual([...bytes.subarray(8)], [0, 0, 0x80, 0x3f, 0, 0, 0, 0x40, 0, 0, 0x80, 0xc0]);
  });

  it("has the documented DEATH layout", () => {
    const bytes = combat({ kind: CombatEventKind.Death, victimId: 0x0102, killerId: 0x0304, headshot: true, respawnMs: 3000, shotYaw: Math.PI / 2 });
    // A quarter turn is 0x4000 (§1.2).
    assert.deepEqual([...bytes], [0x87, 0x04, 0x02, 0x01, 0x04, 0x03, 0x01, 0xb8, 0x0b, 0x00, 0x40]);
  });

  it("refuses to send, or to accept, a hit point or a shot direction that is not a number", () => {
    const hit = { kind: CombatEventKind.Hit, victimId: 7, damage: 25, zone: 1, killed: false } as const;
    const death = { kind: CombatEventKind.Death, victimId: 7, killerId: 3, headshot: false, respawnMs: 3000 } as const;
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => combat({ ...hit, point: { x: bad, y: 0, z: 0 } }), RangeError);
      assert.throws(() => combat({ ...death, shotYaw: bad }), RangeError);
    }
    const bytes = combat({ ...hit, point: { x: 0, y: 0, z: 0 } });
    // A quiet NaN in `point.y`.
    rejectsServer(patched(bytes, 12, 0, 0, 0xc0, 0x7f), ReasonCode.InvalidField, "NaN hit point");
  });

  it("refuses an unknown kind", () => {
    for (const kind of [0, 6, 255]) {
      rejectsServer(new Uint8Array([0x87, kind, 0, 0, 0, 0, 0, 0]), ReasonCode.InvalidField, `kind ${kind}`);
    }
    rejectsServer(new Uint8Array([0x87]), ReasonCode.BadLength, "no kind");
  });

  it("refuses player ids 0 and 65535 in every id field", () => {
    for (const event of EVENTS) {
      const bytes = combat(event);
      for (const bad of [[0x00, 0x00], [0xff, 0xff]]) {
        rejectsServer(patched(bytes, 2, ...bad), ReasonCode.InvalidField, `kind ${event.kind} id ${bad.join(",")}`);
      }
    }
    const death = combat(EVENTS[3] as CombatEvent);
    rejectsServer(patched(death, 4, 0x00, 0x00), ReasonCode.InvalidField, "killerId 0");
  });

  it("refuses a zone other than body or head", () => {
    const hit = combat(EVENTS[1] as CombatEvent);
    const damaged = combat(EVENTS[2] as CombatEvent);
    for (const zone of [0, 3]) {
      rejectsServer(patched(hit, 6, zone), ReasonCode.InvalidField, `HIT zone ${zone}`);
      rejectsServer(patched(damaged, 6, zone), ReasonCode.InvalidField, `DAMAGED zone ${zone}`);
    }
  });

  it("refuses reserved flag bits", () => {
    rejectsServer(patched(combat(EVENTS[1] as CombatEvent), 7, 0x03), ReasonCode.InvalidField, "HIT flags");
    rejectsServer(patched(combat(EVENTS[3] as CombatEvent), 6, 0x02), ReasonCode.InvalidField, "DEATH flags");
  });

  it("refuses health over 100 and an outcome over 2", () => {
    rejectsServer(patched(combat(EVENTS[2] as CombatEvent), 7, 101, 0), ReasonCode.InvalidField, "health 101");
    rejectsServer(patched(combat(EVENTS[0] as CombatEvent), 20, 3), ReasonCode.InvalidField, "outcome 3");
  });

  it("is a server message only, and leaves 0x88 and 0x05 reserved", () => {
    rejectsClient(combat(EVENTS[1] as CombatEvent), ReasonCode.UnknownMessage, "0x87 sent to the server");
    rejectsServer(new Uint8Array([0x88]), ReasonCode.UnknownMessage, "0x88");
    rejectsClient(new Uint8Array([0x05]), ReasonCode.UnknownMessage, "0x05");
  });
});
