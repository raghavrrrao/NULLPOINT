import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";

import {
  ClientMessageType,
  LIMITS,
  MAP01_GAMEPLAY,
  MAX_FRAME_BYTES,
  MAX_PLAYERS_PER_ROOM,
  PROTOCOL_VERSION,
  RESUME_TOKEN_BYTES,
  ReasonCode,
  ServerMessageType,
  checkClientFrameLength,
  closeCodeFor,
  decodeServerMessage,
  encodeClientMessage,
  preflightClientFrame,
  type ClientMessage,
} from "../../packages/shared/src/index.ts";
import { createRandom } from "../../packages/shared/src/combat/ballistics.ts";
import { NORMAL_CLOSURE, Session, type Admission, type SessionAction } from "../../packages/server/src/net/session.ts";
import { Room } from "../../packages/server/src/rooms/Room.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";

/**
 * The trust boundary, driven directly.
 *
 * `Session` is transport-agnostic — bytes in, frames and a close decision out —
 * so the §6 validation order, every rate limit and a large fuzz corpus can be
 * exercised here with time passed in explicitly, no socket and no sleeping.
 * `transport.test.ts` repeats the important cases over a real WebSocket.
 */

let world: ServerWorld;
let room: Room;

before(async () => {
  await initPhysics();
  world = new ServerWorld(MAP01_GAMEPLAY);
  room = new Room(world);
});

after(() => {
  world.dispose();
});

/** Every session a test created, so each test leaves the shared room empty. */
const created: Session[] = [];

afterEach(() => {
  for (const session of created.splice(0)) {
    if (session.id !== 0) room.removePlayer(session.id);
  }
  assert.equal(room.playerCount, 0, "a test left players in the shared room");
});

/**
 * Admits to the shared room as the game server does, short of resumption:
 * `null` once the room is full. Resumption is `resume.test.ts`'s.
 */
function admitNew(name: string): Admission | null {
  if (room.isFull) return null;
  return { playerId: room.addPlayer(name).playerId, resumed: false, resumeToken: new Uint8Array(RESUME_TOKEN_BYTES) };
}

/** A session wired to the shared room, recording what it asked the room to do. */
function newSession(nowMs = 0): { session: Session; left: ReasonCode[] } {
  const left: ReasonCode[] = [];
  const session = new Session(
    room,
    {
      onHandshake: (name) => admitNew(name),
      onLeave: (reason) => {
        left.push(reason);
        if (session.id !== 0) room.removePlayer(session.id);
      },
    },
    true,
    nowMs,
  );
  created.push(session);
  return { session, left };
}

const hello = (token = "dev-token"): Uint8Array =>
  encodeClientMessage({ type: ClientMessageType.Hello, protocolVersion: PROTOCOL_VERSION, idToken: token });
const ping = (t = 1): Uint8Array => encodeClientMessage({ type: ClientMessageType.Ping, clientTimeMs: t });
const shot = (sequence = 1, shotIndex = 0, cameraOffset = { x: 0.5, y: 0.2, z: 3.5 }): Uint8Array =>
  encodeClientMessage({ type: ClientMessageType.Shot, sequence, shotIndex, viewTimeMs: 1000, cameraOffset });
const input = (sequence: number, buttons = 0): Uint8Array =>
  encodeClientMessage({
    type: ClientMessageType.Input,
    ackSnapshotTick: 0,
    commands: [{ sequence, buttons, yaw: 0, pitch: 0 }],
  });

function closeReason(action: SessionAction): ReasonCode | undefined {
  return action.close?.reason;
}

/** The reason code carried by the `S_REJECT` the action sends, if any. */
function rejectReason(action: SessionAction): number | undefined {
  for (const frame of action.send) {
    const decoded = decodeServerMessage(frame);
    if (decoded.ok && decoded.message.type === ServerMessageType.Reject) return decoded.message.reasonCode;
  }
  return undefined;
}

function identified(nowMs = 0): Session {
  const { session } = newSession(nowMs);
  const action = session.handleFrame(hello(), nowMs, 0);
  assert.equal(action.close, undefined, "handshake should succeed");
  return session;
}

describe("preflight checks (§6 steps 2–4, 6)", () => {
  it("rejects MAX_FRAME_BYTES + 1 by length alone", () => {
    const result = preflightClientFrame(new Uint8Array(MAX_FRAME_BYTES + 1));
    assert.ok(!result.ok && result.reason === ReasonCode.MessageTooLarge);
  });

  it("rejects an empty frame", () => {
    const result = preflightClientFrame(new Uint8Array(0));
    assert.ok(!result.ok && result.reason === ReasonCode.ProtocolError);
  });

  it("rejects server→client and unknown ids", () => {
    for (const id of [0x00, 0x05, 0x81, 0x7e, 0xff]) {
      const result = preflightClientFrame(new Uint8Array([id]));
      assert.ok(!result.ok && result.reason === ReasonCode.UnknownMessage, `id 0x${id.toString(16)}`);
    }
  });

  it("accepts the length of every well-formed client message", () => {
    const messages: ClientMessage[] = [
      { type: ClientMessageType.Hello, protocolVersion: PROTOCOL_VERSION, idToken: "tökén" },
      {
        type: ClientMessageType.Input,
        ackSnapshotTick: 9,
        commands: [
          { sequence: 1, buttons: 0, yaw: 0, pitch: 0 },
          { sequence: 2, buttons: 0, yaw: 0, pitch: 0 },
        ],
      },
      { type: ClientMessageType.Ping, clientTimeMs: 7 },
      { type: ClientMessageType.Leave },
      {
        type: ClientMessageType.Shot,
        sequence: 3,
        shotIndex: 1,
        viewTimeMs: 2000,
        cameraOffset: { x: 0.5, y: 0.2, z: 3.5 },
      },
    ];
    for (const message of messages) {
      const bytes = encodeClientMessage(message);
      const result = checkClientFrameLength(message.type, bytes);
      assert.ok(result.ok, `type 0x${message.type.toString(16)}`);
    }
  });

  it("rejects a length one byte short or long for every type", () => {
    for (const bytes of [hello("ab"), input(1), ping(), new Uint8Array([ClientMessageType.Leave]), shot()]) {
      const type = bytes[0] as ClientMessageType;
      const short = bytes.subarray(0, bytes.length - 1);
      const long = new Uint8Array(bytes.length + 1);
      long.set(bytes);
      for (const frame of [short, long]) {
        if (frame.length === 0) continue;
        const result = checkClientFrameLength(type, frame);
        assert.ok(!result.ok && result.reason === ReasonCode.BadLength, `type 0x${type.toString(16)} len ${frame.length}`);
      }
    }
  });
});

describe("validation order (§6)", () => {
  it("refuses a malformed non-handshake frame before the handshake as a protocol error", () => {
    // Bad length *and* before the handshake: step 5 fires before step 6.
    const { session } = newSession();
    const action = session.handleFrame(new Uint8Array([ClientMessageType.Ping, 1]), 0, 0);
    assert.equal(closeReason(action), ReasonCode.ProtocolError);
    assert.equal(rejectReason(action), ReasonCode.ProtocolError);
  });

  it("refuses an unknown id before the handshake as unknown, not as a protocol error", () => {
    // Step 4 fires before step 5.
    const { session } = newSession();
    assert.equal(closeReason(session.handleFrame(new Uint8Array([0x7e]), 0, 0)), ReasonCode.UnknownMessage);
  });

  it("reports a bad length before a reserved button bit", () => {
    // Step 6 before step 8: a truncated input with a reserved bit is a length error.
    const session = identified();
    const frame = input(1, 1 << 15).subarray(0, 15);
    assert.equal(closeReason(session.handleFrame(frame, 0, 0)), ReasonCode.BadLength);
  });

  it("reports a rate-limit breach before a bad field", () => {
    // Step 7 before step 8: once the bucket is empty, even a bad frame is a flood.
    const session = identified();
    for (let i = 0; i < 24; i++) assert.equal(session.handleFrame(ping(i), 0, 0).close, undefined);
    const badField = input(1, 1 << 15);
    // Ping's bucket is drained, but this is an input — so this one is a field error.
    assert.equal(closeReason(session.handleFrame(badField, 0, 0)), ReasonCode.InvalidField);

    const flooded = identified();
    for (let i = 1; i <= 720; i++) assert.equal(flooded.handleFrame(input(i), 0, 0).close, undefined);
    assert.equal(closeReason(flooded.handleFrame(badField, 0, 0)), ReasonCode.RateLimited);
  });

  it("refuses a second handshake", () => {
    const session = identified();
    assert.equal(closeReason(session.handleFrame(hello(), 0, 0)), ReasonCode.ProtocolError);
  });

  it("refuses an empty token as an auth failure", () => {
    const { session } = newSession();
    assert.equal(closeReason(session.handleFrame(hello(""), 0, 0)), ReasonCode.AuthFailed);
  });

  it("refuses a handshake when development auth is off", () => {
    const session = new Session(room, { onHandshake: (name) => admitNew(name), onLeave: () => {} }, false, 0);
    assert.equal(closeReason(session.handleFrame(hello(), 0, 0)), ReasonCode.AuthFailed);
  });

  it("closes a graceful leave with 1000, not a 4000-range code (§3, §4.4)", () => {
    const session = identified();
    const action = session.handleFrame(new Uint8Array([ClientMessageType.Leave]), 0, 0);
    assert.equal(action.close?.code, NORMAL_CLOSURE);
    assert.equal(action.close?.reason, ReasonCode.Normal);
  });

  it("closes every refusal with 4000 + reason and sends S_REJECT first", () => {
    const { session } = newSession();
    const action = session.handleFrame(new Uint8Array([0x7e]), 0, 0);
    assert.equal(action.close?.code, closeCodeFor(ReasonCode.UnknownMessage));
    assert.equal(rejectReason(action), ReasonCode.UnknownMessage);
  });
});

describe("rate limits (§6.1), on injected time", () => {
  it("allows a ping burst of 24 and refuses the 25th", () => {
    const session = identified();
    for (let i = 0; i < 24; i++) assert.equal(session.handleFrame(ping(i), 0, 0).close, undefined, `ping ${i}`);
    assert.equal(closeReason(session.handleFrame(ping(24), 0, 0)), ReasonCode.RateLimited);
  });

  it("sustains 4 pings per second indefinitely", () => {
    const session = identified();
    // 4 per second for 30 seconds, after an initial full burst.
    for (let i = 0; i < 24; i++) session.handleFrame(ping(i), 0, 0);
    for (let i = 1; i <= 120; i++) {
      const action = session.handleFrame(ping(i), i * 250, 0);
      assert.equal(action.close, undefined, `ping at ${i * 250} ms`);
    }
  });

  it("refuses pings sent faster than 4 per second once the burst is spent", () => {
    const session = identified();
    let refusedAt = -1;
    // 10 per second: the 24-token burst absorbs the 6/s excess for about 4 s,
    // then runs out.
    for (let i = 0; i < 100; i++) {
      if (session.handleFrame(ping(i), i * 100, 0).close !== undefined) {
        refusedAt = i;
        break;
      }
    }
    assert.ok(refusedAt > 24 && refusedAt < 60, `refused at ping ${refusedAt}`);
  });

  it("allows an input burst of 720 and refuses the 721st", () => {
    const session = identified();
    for (let i = 1; i <= 720; i++) assert.equal(session.handleFrame(input(i), 0, 0).close, undefined, `input ${i}`);
    assert.equal(closeReason(session.handleFrame(input(721), 0, 0)), ReasonCode.RateLimited);
  });

  it("sustains input at 60 Hz for a minute", () => {
    const session = identified();
    for (let i = 1; i <= 3600; i++) {
      const action = session.handleFrame(input(i), Math.floor((i * 1000) / 60), 0);
      assert.equal(action.close, undefined, `input ${i}`);
    }
  });

  it("refuses input sustained at 120 Hz", () => {
    const session = identified();
    let refusedAt = -1;
    // The 30/s excess spends the 720-token burst in 24 s.
    for (let i = 1; i <= 7200 && refusedAt < 0; i++) {
      if (session.handleFrame(input(i), Math.floor((i * 1000) / 120), 0).close !== undefined) refusedAt = i;
    }
    assert.ok(refusedAt > 0, "a 120 Hz flood must exhaust a 90/s bucket");
    assert.ok(refusedAt < 120 * 30, `refused only at input ${refusedAt}`);
  });

  it("accepts a whole idle window's traffic delivered at once", () => {
    // The server tolerates 10 s of silence (`IDLE_TIMEOUT_MS`). A client whose
    // traffic was held up that long — a stall on either side, or bunching in
    // transit — delivers it all together, and is not a flood.
    const session = identified();
    const arrival = 9_999;
    for (let i = 0; i < 21; i++) {
      assert.equal(session.handleFrame(ping(i), arrival, 0).close, undefined, `ping ${i}`);
    }
    for (let i = 1; i <= 600; i++) {
      assert.equal(session.handleFrame(input(i), arrival, 0).close, undefined, `input ${i}`);
    }
  });

  it("does not let a clock reading in the past mint tokens", () => {
    const session = identified(10_000);
    for (let i = 0; i < 24; i++) session.handleFrame(ping(i), 10_000, 0);
    assert.equal(closeReason(session.handleFrame(ping(24), 0, 0)), ReasonCode.RateLimited);
  });
});

describe("C_SHOT (v4, §4.5)", () => {
  it("is taken only after the handshake, as aim and nothing more", () => {
    const { session } = newSession();
    assert.equal(closeReason(session.handleFrame(shot(), 0, 0)), ReasonCode.ProtocolError);

    const joined = identified();
    const before = room.combatDiagnostics;
    assert.equal(joined.handleFrame(shot(5), 0, 0).close, undefined);
    // A report fires nothing: only an applied command can.
    assert.equal(room.combatDiagnostics.shotsFired, before.shotsFired);
  });

  it("refuses a report one byte short or long", () => {
    for (const frame of [shot().subarray(0, 15), new Uint8Array([...shot(), 0])]) {
      assert.equal(closeReason(identified().handleFrame(frame, 0, 0)), ReasonCode.BadLength, `length ${frame.length}`);
    }
  });

  it("refuses a shot index over 3 and a camera over 6 m from the pivot", () => {
    assert.equal(closeReason(identified().handleFrame(shot(1, 3), 0, 0)), undefined);
    assert.equal(closeReason(identified().handleFrame(shot(1, 4), 0, 0)), ReasonCode.InvalidField);
    assert.equal(closeReason(identified().handleFrame(shot(1, 0, { x: 0, y: 0, z: 6 }), 0, 0)), undefined);
    assert.equal(
      closeReason(identified().handleFrame(shot(1, 0, { x: 0, y: 0, z: 6.001 }), 0, 0)),
      ReasonCode.InvalidField,
    );
  });

  it("allows a burst of 160 and refuses the 161st", () => {
    const session = identified();
    for (let i = 1; i <= 160; i++) assert.equal(session.handleFrame(shot(i), 0, 0).close, undefined, `report ${i}`);
    assert.equal(closeReason(session.handleFrame(shot(161), 0, 0)), ReasonCode.RateLimited);
  });

  it("sustains the rifle's 700 rounds a minute for a minute, and refuses 60 a second", () => {
    const steady = identified();
    for (let i = 1; i <= 700; i++) {
      assert.equal(steady.handleFrame(shot(i), Math.floor((i * 60_000) / 700), 0).close, undefined, `report ${i}`);
    }
    const flood = identified();
    let refusedAt = -1;
    for (let i = 1; i <= 3600 && refusedAt < 0; i++) {
      if (flood.handleFrame(shot(i), Math.floor((i * 1000) / 60), 0).close !== undefined) refusedAt = i;
    }
    // The 30/s excess spends the 160-token burst in about 5 s.
    assert.ok(refusedAt > 160 && refusedAt < 60 * 10, `refused at report ${refusedAt}`);
  });
});

describe("fuzzing", () => {
  /** Random frames, biased toward plausible headers so they reach deep checks. */
  function randomFrame(random: () => number): Uint8Array {
    const roll = random();
    const length =
      roll < 0.05 ? MAX_FRAME_BYTES + 1 + Math.floor(random() * 64)
      : roll < 0.1 ? 0
      : 1 + Math.floor(random() * (roll < 0.8 ? 96 : 2048));
    const frame = new Uint8Array(length);
    for (let i = 0; i < length; i++) frame[i] = Math.floor(random() * 256);
    // Most frames get a real client type id, or nearly every one would stop at step 4.
    if (length > 0 && random() < 0.8) frame[0] = 1 + Math.floor(random() * 4);
    return frame;
  }

  it("never throws and always answers with a documented reason, over 20 000 random frames", () => {
    const random = createRandom(0xf022);
    const validReasons = new Set<number>(Object.values(ReasonCode));
    const seen = new Map<number, number>();
    const baseline = room.playerCount;

    for (let i = 0; i < 20_000; i++) {
      // Half the corpus hits a session that has already handshaken, so the
      // post-handshake paths (input, ping, leave) are fuzzed too.
      const session = i % 2 === 0 ? newSession().session : identified();
      const frame = randomFrame(random);

      let action: SessionAction;
      try {
        action = session.handleFrame(frame, i, i);
      } catch (error) {
        assert.fail(`frame ${i} (${frame.length} bytes) threw: ${String(error)}`);
      }
      if (action.close !== undefined) {
        assert.ok(validReasons.has(action.close.reason), `undocumented reason ${action.close.reason}`);
        assert.notEqual(action.close.reason, ReasonCode.InternalError, `frame ${i} caused an internal error`);
        seen.set(action.close.reason, (seen.get(action.close.reason) ?? 0) + 1);
      }
      for (const sent of action.send) {
        assert.ok(decodeServerMessage(sent).ok, "the server must only ever send well-formed frames");
      }
      if (session.id !== 0) room.removePlayer(session.id);
      created.length = 0;
    }

    // The corpus should actually reach the deep checks, not stop at the first one.
    for (const reason of [
      ReasonCode.MessageTooLarge,
      ReasonCode.ProtocolError,
      ReasonCode.UnknownMessage,
      ReasonCode.BadLength,
    ]) {
      assert.ok((seen.get(reason) ?? 0) > 0, `fuzzing never produced reason ${reason}`);
    }
    assert.equal(room.playerCount, baseline, "fuzzing leaked players into the room");
  });

  it("survives well-formed inputs carrying random command fields", () => {
    const random = createRandom(0xbeef);
    for (let n = 0; n < 2_000; n++) {
      const session = identified();
      const count = 1 + Math.floor(random() * 8);
      const frame = new Uint8Array(6 + count * 10);
      frame[0] = ClientMessageType.Input;
      frame[5] = count;
      for (let i = 6; i < frame.length; i++) frame[i] = Math.floor(random() * 256);

      const action = session.handleFrame(frame, 0, 0);
      if (action.close !== undefined) {
        assert.equal(action.close.reason, ReasonCode.InvalidField, `input ${n}`);
      }
      room.removePlayer(session.id);
      created.length = 0;
    }
  });
});

describe("input sequence order (§4.2, §6.2)", () => {
  const inputOf = (...sequences: number[]): Uint8Array =>
    encodeClientMessage({
      type: ClientMessageType.Input,
      ackSnapshotTick: 0,
      commands: sequences.map((sequence) => ({ sequence, buttons: 0, yaw: 0, pitch: 0 })),
    });

  it("accepts overlapping redundant messages", () => {
    // Each message repeats the previous ones' newest commands: normal traffic.
    const session = identified();
    for (const frame of [inputOf(1, 2, 3), inputOf(2, 3, 4), inputOf(3, 4, 5), inputOf(5)]) {
      assert.equal(session.handleFrame(frame, 0, 0).close, undefined);
    }
  });

  it("accepts the same message repeated", () => {
    const session = identified();
    for (let i = 0; i < 5; i++) assert.equal(session.handleFrame(inputOf(7, 8), 0, 0).close, undefined);
  });

  it("disconnects a message whose newest command is older than one already received", () => {
    const session = identified();
    assert.equal(session.handleFrame(inputOf(10, 11, 12), 0, 0).close, undefined);
    const action = session.handleFrame(inputOf(4, 5), 0, 0);
    assert.equal(closeReason(action), ReasonCode.InvalidField);
  });

  it("disconnects a message whose sequences go backwards within it", () => {
    const session = identified();
    assert.equal(closeReason(session.handleFrame(inputOf(9, 4), 0, 0)), ReasonCode.InvalidField);
  });
});

describe(`room capacity (${MAX_PLAYERS_PER_ROOM} players)`, () => {
  it(`admits ${MAX_PLAYERS_PER_ROOM} handshakes and refuses the next with ROOM_FULL`, () => {
    for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) identified();
    assert.equal(room.playerCount, MAX_PLAYERS_PER_ROOM);
    assert.ok(room.isFull);

    const { session } = newSession();
    const action = session.handleFrame(hello(), 0, 0);
    assert.equal(closeReason(action), ReasonCode.RoomFull);
    assert.equal(rejectReason(action), ReasonCode.RoomFull);
    assert.equal(room.playerCount, MAX_PLAYERS_PER_ROOM, "a refused handshake must not add a player");
  });

  it("checks authentication before capacity, so an anonymous client learns nothing", () => {
    for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) identified();
    const { session } = newSession();
    assert.equal(closeReason(session.handleFrame(hello(""), 0, 0)), ReasonCode.AuthFailed);
  });

  it("refuses at the room itself even if a caller skips the check", () => {
    for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) identified();
    assert.throws(() => room.addPlayer("bypass"), /full/);
  });
});

describe("rejection detail", () => {
  it("sends its S_REJECT within the detail field's byte cap", () => {
    // A rejection whose detail overflowed would be refused by the encoder's
    // range check, losing the S_REJECT itself; the session truncates details to
    // the cap by UTF-8 bytes. Driven through a version mismatch, whose detail
    // the server writes, and checked on the frame actually produced.
    const { session } = newSession();
    const action = session.handleFrame(
      encodeClientMessage({ type: ClientMessageType.Hello, protocolVersion: PROTOCOL_VERSION + 1, idToken: "t" }),
      0,
      0,
    );
    const [frame] = action.send;
    assert.ok(frame !== undefined, "an S_REJECT must be sent");
    assert.ok(frame.length <= 1 + 2 + 2 + LIMITS.detailMaxBytes);
    assert.equal(rejectReason(action), ReasonCode.VersionMismatch);
  });
});
