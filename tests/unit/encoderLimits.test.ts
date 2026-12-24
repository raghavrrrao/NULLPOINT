import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BUTTON_RESERVED_MASK,
  ByteWriter,
  ClientMessageType,
  EntityField,
  FULL_ENTITY_BYTES,
  IMPLEMENTED_ENTITY_FIELDS,
  LIMITS,
  MAX_FRAME_BYTES,
  MAX_FULL_SNAPSHOT_ENTITIES,
  PROTOCOL_VERSION,
  SNAPSHOT_FLAG_FULL,
  SNAPSHOT_HEADER_BYTES,
  ServerMessageType,
  WeaponStateCode,
  decodeClientMessage,
  decodeServerMessage,
  encodeClientMessage,
  encodeServerMessage,
  type EntityState,
  type SnapshotMessage,
} from "../../packages/shared/src/protocol/index.ts";
import { MAX_PLAYERS_PER_ROOM } from "../../packages/shared/src/constants/sim.ts";

/**
 * Encoder range validation and snapshot size boundaries.
 *
 * Before this, `DataView` silently wrapped a value that did not fit its field —
 * a 256-entity snapshot announced 0 entities — and an entity whose mask claimed
 * a field without a value simply skipped it, shifting every later byte. Both
 * produced frames that looked well-formed and were wrong.
 */

function fullEntity(playerId: number): EntityState {
  return {
    playerId,
    fieldMask: IMPLEMENTED_ENTITY_FIELDS,
    position: { x: 1.5, y: 0, z: -3 },
    velocity: { x: 0, y: -1, z: 4.25 },
    yaw: 0.5,
    pitch: -0.25,
    stateFlags: 1,
    health: 100,
  };
}

function snapshot(entities: EntityState[]): SnapshotMessage {
  return {
    type: ServerMessageType.Snapshot,
    tick: 100,
    serverTimeMs: 5000,
    ackInputSequence: 7,
    flags: SNAPSHOT_FLAG_FULL,
    baselineTick: 0,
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

const ids = (count: number): number[] => Array.from({ length: count }, (_, i) => i + 1);

describe("snapshot size boundaries", () => {
  it("derives the wire ceiling from the frame size: 233 full entities (v4)", () => {
    // v4 added the 18-byte self block to the header and health to each entity.
    assert.equal(SNAPSHOT_HEADER_BYTES, 37);
    assert.equal(FULL_ENTITY_BYTES, 35);
    assert.equal(MAX_FULL_SNAPSHOT_ENTITIES, 233);
  });

  it("keeps the room limit within what one snapshot can carry", () => {
    assert.ok(MAX_PLAYERS_PER_ROOM >= 1);
    assert.ok(
      MAX_PLAYERS_PER_ROOM <= MAX_FULL_SNAPSHOT_ENTITIES,
      `${MAX_PLAYERS_PER_ROOM} players cannot fit in one FULL snapshot`,
    );
  });

  it(`encodes a full room of ${MAX_PLAYERS_PER_ROOM} at the documented size and round-trips it`, () => {
    const bytes = encodeServerMessage(snapshot(ids(MAX_PLAYERS_PER_ROOM).map(fullEntity)));
    assert.equal(bytes.length, SNAPSHOT_HEADER_BYTES + MAX_PLAYERS_PER_ROOM * FULL_ENTITY_BYTES);
    const decoded = decodeServerMessage(bytes);
    assert.ok(decoded.ok && decoded.message.type === ServerMessageType.Snapshot);
    assert.equal(decoded.message.entities.length, MAX_PLAYERS_PER_ROOM);
  });

  it("encodes exactly the ceiling, inside MAX_FRAME_BYTES", () => {
    const bytes = encodeServerMessage(snapshot(ids(MAX_FULL_SNAPSHOT_ENTITIES).map(fullEntity)));
    assert.ok(bytes.length <= MAX_FRAME_BYTES, `${bytes.length} bytes`);
    const decoded = decodeServerMessage(bytes);
    assert.ok(decoded.ok, "a ceiling-sized snapshot must still be accepted by the receiver");
  });

  it("refuses one entity past the ceiling rather than emit an oversized frame", () => {
    assert.throws(
      () => encodeServerMessage(snapshot(ids(MAX_FULL_SNAPSHOT_ENTITIES + 1).map(fullEntity))),
      RangeError,
    );
  });

  it("refuses 256 entities instead of wrapping the u8 count to 0", () => {
    // Small entities, so the frame-size check is not what fires.
    const tiny = (playerId: number): EntityState => ({ playerId, fieldMask: EntityField.Yaw, yaw: 0 });
    assert.ok(decodeServerMessage(encodeServerMessage(snapshot(ids(255).map(tiny)))).ok);
    assert.throws(() => encodeServerMessage(snapshot(ids(256).map(tiny))), /u8 out of range: 256/);
  });

  it("refuses an entity whose mask claims a field it does not carry", () => {
    const missing: EntityState = { playerId: 1, fieldMask: EntityField.Position | EntityField.Yaw, yaw: 0 };
    assert.throws(() => encodeServerMessage(snapshot([missing])), /position/);
  });

  it("refuses a non-finite position or angle", () => {
    const nanPosition = { ...fullEntity(1), position: { x: Number.NaN, y: 0, z: 0 } };
    assert.throws(() => encodeServerMessage(snapshot([nanPosition])), /f32/);
    const nanYaw = { ...fullEntity(1), yaw: Number.NaN };
    assert.throws(() => encodeServerMessage(snapshot([nanYaw])), /yaw/);
    const infinitePitch = { ...fullEntity(1), pitch: Number.POSITIVE_INFINITY };
    assert.throws(() => encodeServerMessage(snapshot([infinitePitch])), /pitch/);
  });

  it("refuses a player id outside u16", () => {
    assert.throws(() => encodeServerMessage(snapshot([fullEntity(70_000)])), /u16/);
  });
});

describe("ByteWriter range checks", () => {
  const cases: [keyof ByteWriter & ("u8" | "u16" | "i16" | "u32"), number, number][] = [
    ["u8", 0, 0xff],
    ["u16", 0, 0xffff],
    ["i16", -0x8000, 0x7fff],
    ["u32", 0, 0xffff_ffff],
  ];

  for (const [kind, min, max] of cases) {
    it(`${kind} accepts ${min}…${max} and nothing else`, () => {
      const writer = new ByteWriter();
      writer[kind](min);
      writer[kind](max);
      for (const bad of [min - 1, max + 1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.throws(() => new ByteWriter()[kind](bad), RangeError, `${kind}(${bad})`);
      }
    });
  }

  it("f32 accepts finite float32 values and refuses the rest", () => {
    const writer = new ByteWriter();
    writer.f32(0);
    writer.f32(-3.4e38);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 3.5e38]) {
      assert.throws(() => new ByteWriter().f32(bad), RangeError, `f32(${bad})`);
    }
  });

  it("str measures its cap in UTF-8 bytes, not characters", () => {
    // "é" is two bytes: 16 fit in 32, 17 do not.
    new ByteWriter().str("é".repeat(16), LIMITS.displayNameMaxBytes);
    assert.throws(() => new ByteWriter().str("é".repeat(17), LIMITS.displayNameMaxBytes), RangeError);
  });
});

describe("message-level caps", () => {
  it("accepts a token of exactly the cap and refuses one byte more", () => {
    const at = (length: number) =>
      encodeClientMessage({ type: ClientMessageType.Hello, protocolVersion: PROTOCOL_VERSION, idToken: "x".repeat(length) });
    assert.ok(decodeClientMessage(at(LIMITS.idTokenMaxBytes)).ok);
    assert.throws(() => at(LIMITS.idTokenMaxBytes + 1), RangeError);
  });

  it("refuses a display name or reject detail over its cap", () => {
    assert.throws(
      () => encodeServerMessage({ type: ServerMessageType.PlayerJoin, playerId: 1, displayName: "n".repeat(33) }),
      RangeError,
    );
    assert.throws(
      () => encodeServerMessage({ type: ServerMessageType.Reject, reasonCode: 1, detail: "d".repeat(257) }),
      RangeError,
    );
  });

  it("still encodes a representable but out-of-domain value, for the decoder to refuse", () => {
    // Range checks are about what the wire can hold; §6.2 domains stay the
    // decoder's job, which is what lets protocol tests build violations.
    const bytes = encodeClientMessage({
      type: ClientMessageType.Input,
      ackSnapshotTick: 0,
      commands: [{ sequence: 1, buttons: BUTTON_RESERVED_MASK, yaw: 0, pitch: 0 }],
    });
    assert.equal(decodeClientMessage(bytes).ok, false);
  });
});
