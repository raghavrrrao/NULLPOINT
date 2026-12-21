import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { WebSocket } from "ws";

import {
  Button,
  ClientMessageType,
  MAP01_GAMEPLAY,
  PROTOCOL_VERSION,
  RESUME_TOKEN_BYTES,
  ReasonCode,
  SNAPSHOT_HZ,
  ServerMessageType,
  StateFlag,
  decodeServerMessage,
  encodeClientMessage,
  type RejectMessage,
  type ServerMessage,
  type SnapshotMessage,
  type WelcomeMessage,
} from "../../packages/shared/src/index.ts";
import { GameServer } from "../../packages/server/src/net/gameServer.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";
import { ManualClock } from "../fixtures/manualClock.ts";

/**
 * The authoritative loop, end to end, over a real WebSocket.
 *
 * A real socket and the real codecs — not a mocked transport. What is being
 * tested is that a client which only ever sends *intent* ends up moved by the
 * server, and that everything a hostile client could send is refused with the
 * documented reason code.
 *
 * Time is a `ManualClock` (`CLAUDE.md` §9): the server simulates only when a
 * test advances it, and a test knows the server has observed an advance when
 * the resulting snapshot arrives. Nothing here sleeps on the wall clock.
 */

/** Server time per snapshot: 3 ticks at 60 Hz. */
const SNAPSHOT_MS = 1000 / SNAPSHOT_HZ;
/** Commands sent per snapshot interval, one per tick. */
const TICKS_PER_SNAPSHOT = 3;

let world: ServerWorld;
let server: GameServer;
let clock: ManualClock;
let port = 0;

/** Minimal protocol client: connect, handshake, drive input, collect snapshots. */
class TestClient {
  readonly socket: WebSocket;
  readonly snapshots: SnapshotMessage[] = [];
  readonly messages: ServerMessage[] = [];
  closeCode: number | null = null;
  playerId = 0;
  private sequence = 0;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.binaryType = "nodebuffer";
    socket.on("message", (data: Buffer) => {
      const result = decodeServerMessage(new Uint8Array(data));
      if (!result.ok) throw new Error(`server sent an undecodable frame: ${result.detail}`);
      this.messages.push(result.message);
      if (result.message.type === ServerMessageType.Snapshot) this.snapshots.push(result.message);
      if (result.message.type === ServerMessageType.Welcome) this.playerId = result.message.playerId;
    });
    socket.on("close", (code: number) => {
      this.closeCode = code;
    });
  }

  static async connect(): Promise<TestClient> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    const client = new TestClient(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    return client;
  }

  send(bytes: Uint8Array): void {
    this.socket.send(bytes, { binary: true });
  }

  async handshake(token = "dev-token"): Promise<WelcomeMessage> {
    this.send(
      encodeClientMessage({
        type: ClientMessageType.Hello,
        protocolVersion: PROTOCOL_VERSION,
        idToken: token,
      }),
    );
    const welcome = await this.waitFor(
      (m): m is WelcomeMessage => m.type === ServerMessageType.Welcome,
      2000,
    );
    return welcome;
  }

  /**
   * Sends input the way a real client does: paced, not bursted.
   *
   * Firing every command at once is not a faster version of the same thing. The
   * server applies **at most one command per tick** and caps the queue, so a
   * burst is mostly discarded — which is the correct anti-speedhack behaviour
   * and makes a burst a bad way to ask for a second of movement.
   *
   * So commands go one snapshot interval's worth at a time (one per tick), and
   * server time is advanced until the server acknowledges the last of them.
   * Whether a chunk arrives before or after the wake that would consume it,
   * every command is applied exactly once.
   */
  async drive(buttons: number, ticks: number, yaw = 0, pitch = 0): Promise<void> {
    let sent = 0;
    while (sent < ticks) {
      const chunk = Math.min(TICKS_PER_SNAPSHOT, ticks - sent);
      for (let i = 0; i < chunk; i++) {
        this.sequence += 1;
        this.send(
          encodeClientMessage({
            type: ClientMessageType.Input,
            ackSnapshotTick: 0,
            commands: [{ sequence: this.sequence, buttons, yaw, pitch }],
          }),
        );
      }
      sent += chunk;
      await this.advanceUntilAcknowledged(this.sequence);
    }
  }

  /** Advances server time one snapshot interval and waits for the snapshot. */
  async advance(): Promise<SnapshotMessage> {
    const before = this.snapshots.length;
    clock.advance(SNAPSHOT_MS);
    return this.waitFor(
      (m): m is SnapshotMessage => m.type === ServerMessageType.Snapshot && this.snapshots.length > before,
      2000,
    );
  }

  /** Advances `count` snapshot intervals, one at a time. */
  async advanceSnapshots(count: number): Promise<void> {
    for (let i = 0; i < count; i++) await this.advance();
  }

  private async advanceUntilAcknowledged(sequence: number): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const snapshot = await this.advance();
      if (snapshot.ackInputSequence >= sequence) return;
    }
    throw new Error(`server never acknowledged input ${sequence}`);
  }

  get lastSequence(): number {
    return this.sequence;
  }

  /**
   * Resolves with the first message, received or future, matching `predicate`.
   * `timeoutMs` only guards against a hung test; no assertion depends on it.
   */
  async waitFor<T extends ServerMessage>(
    predicate: (message: ServerMessage) => message is T,
    timeoutMs: number,
  ): Promise<T> {
    const existing = this.messages.find(predicate);
    if (existing !== undefined) return existing;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for a message")), timeoutMs);
      const onMessage = (data: Buffer): void => {
        const result = decodeServerMessage(new Uint8Array(data));
        if (result.ok && predicate(result.message)) {
          clearTimeout(timer);
          this.socket.off("message", onMessage);
          resolve(result.message);
        }
      };
      this.socket.on("message", onMessage);
    });
  }

  /** Advances server time until `count` snapshots have arrived. */
  async collectSnapshots(count: number): Promise<SnapshotMessage[]> {
    while (this.snapshots.length < count) await this.advance();
    return this.snapshots;
  }

  async closed(): Promise<number> {
    if (this.closeCode !== null) return this.closeCode;
    return new Promise<number>((resolve) => {
      this.socket.once("close", (code: number) => resolve(code));
    });
  }

  /** Closes and waits for the close to complete, so the next test starts clean. */
  async dispose(): Promise<void> {
    if (this.socket.readyState === this.socket.OPEN) this.socket.close();
    await this.closed();
  }
}

function selfEntity(snapshot: SnapshotMessage, playerId: number) {
  return snapshot.entities.find((e) => e.playerId === playerId);
}

before(async () => {
  await initPhysics();
  world = new ServerWorld(MAP01_GAMEPLAY);
  clock = new ManualClock();
  // Resumption off (a grace of 0): every test here shares one server and ends
  // its clients by dropping the socket, which this suite asserts removes the
  // player at once — v2's behaviour. Resumption is `resume.test.ts`'s.
  server = new GameServer(world, { port: 0, devAuth: true, clock, resumeGraceMs: 0 });
  port = await server.ready();
  server.start();
});

after(async () => {
  await server.stop();
  world.dispose();
});

describe("connection lifecycle", () => {
  it("assigns a player id and reports the documented rates", async () => {
    const client = await TestClient.connect();
    const welcome = await client.handshake();

    assert.equal(welcome.protocolVersion, PROTOCOL_VERSION);
    assert.ok(welcome.playerId >= 1 && welcome.playerId <= 65534);
    assert.equal(welcome.simHz, 60);
    assert.equal(welcome.snapshotHz, SNAPSHOT_HZ);
    await client.dispose();
  });

  it("spawns the player at a MAP01 spawn point, on the floor", async () => {
    const client = await TestClient.connect();
    const welcome = await client.handshake();
    const [first] = await client.collectSnapshots(1);

    const self = selfEntity(first!, welcome.playerId);
    assert.ok(self !== undefined, "the snapshot should contain the player");
    assert.ok(self.position !== undefined);

    const near = MAP01_GAMEPLAY.spawns.some(
      (spawn) =>
        Math.hypot(spawn.position.x - self.position!.x, spawn.position.z - self.position!.z) < 1.5,
    );
    assert.ok(near, `spawned at ${JSON.stringify(self.position)}, not near any MAP01 spawn`);
    // On the ground rather than falling through it or floating.
    assert.ok(self.position.y < 1, `spawn y ${self.position.y}`);
    await client.dispose();
  });

  it("refuses anything before the handshake", async () => {
    const client = await TestClient.connect();
    client.send(encodeClientMessage({ type: ClientMessageType.Ping, clientTimeMs: 1 }));

    const code = await client.closed();
    assert.equal(code, 4000 + ReasonCode.ProtocolError);
  });

  it("refuses a version mismatch and does not admit the player", async () => {
    const client = await TestClient.connect();
    client.send(
      encodeClientMessage({
        type: ClientMessageType.Hello,
        protocolVersion: PROTOCOL_VERSION + 7,
        idToken: "dev",
      }),
    );
    const code = await client.closed();
    assert.equal(code, 4000 + ReasonCode.VersionMismatch);
  });

  it("tells a client on another version so, however that version lays out its hello", async () => {
    // Another version's hello is laid out by that version: v3's is 16 bytes
    // longer than v2's. A server that judged its length by its own layout first
    // answered the first v3 client with "BadLength: type 0x1 declares 12 bytes,
    // frame is 28", which says nothing of the real fault. Both directions here.
    const helloFrom = (version: number): Uint8Array =>
      encodeClientMessage({ type: ClientMessageType.Hello, protocolVersion: version, idToken: "player1" });
    const older = helloFrom(PROTOCOL_VERSION - 1);
    const newer = helloFrom(PROTOCOL_VERSION + 1);
    const layouts = [
      { version: PROTOCOL_VERSION - 1, frame: older.subarray(0, older.byteLength - RESUME_TOKEN_BYTES) },
      { version: PROTOCOL_VERSION + 1, frame: Uint8Array.from([...newer, ...new Uint8Array(RESUME_TOKEN_BYTES)]) },
    ];

    // Every layout's answer is collected before comparing, so a failure shows
    // what the server told each of them.
    const answers: { hello: string; reason: ReasonCode; detail: string; closeCode: number; admitted: boolean }[] = [];
    for (const { version, frame } of layouts) {
      const playersBefore = server.diagnostics.players;
      const client = await TestClient.connect();
      client.send(frame);
      const reject = await client.waitFor(
        (m): m is RejectMessage => m.type === ServerMessageType.Reject,
        2000,
      );
      answers.push({
        hello: `v${version}, ${frame.byteLength} bytes`,
        reason: reject.reasonCode,
        detail: reject.detail,
        closeCode: await client.closed(),
        // Only a rise can be this hello's; an earlier test's player leaving late can only lower it.
        admitted: server.diagnostics.players > playersBefore,
      });
    }

    assert.deepEqual(
      answers,
      layouts.map(({ version, frame }) => ({
        hello: `v${version}, ${frame.byteLength} bytes`,
        reason: ReasonCode.VersionMismatch,
        detail: `protocol ${version}, server speaks ${PROTOCOL_VERSION}`,
        closeCode: 4000 + ReasonCode.VersionMismatch,
        admitted: false,
      })),
    );
  });

  it("answers a ping with the echoed client time", async () => {
    const client = await TestClient.connect();
    await client.handshake();
    client.send(encodeClientMessage({ type: ClientMessageType.Ping, clientTimeMs: 4242 }));

    const pong = await client.waitFor((m) => m.type === ServerMessageType.Pong, 2000);
    assert.equal(pong.clientTimeMs, 4242);
    await client.dispose();
  });
});

describe("authoritative movement", () => {
  it("moves the player when it is sent forward input, and only then", async () => {
    const client = await TestClient.connect();
    const welcome = await client.handshake();
    await client.collectSnapshots(2);

    const before = selfEntity(client.snapshots[client.snapshots.length - 1]!, welcome.playerId)!;
    const startZ = before.position!.z;

    // Yaw 0 means forward is −Z.
    await client.drive(Button.Forward, 45);
    await client.advanceSnapshots(4);

    const after = selfEntity(client.snapshots[client.snapshots.length - 1]!, welcome.playerId)!;
    assert.ok(
      after.position!.z < startZ - 0.5,
      `expected to travel −Z; ${startZ} -> ${after.position!.z}`,
    );
    await client.dispose();
  });

  it("acknowledges the input sequence it has applied", async () => {
    const client = await TestClient.connect();
    await client.handshake();
    await client.drive(Button.Forward, 20);
    await client.advanceSnapshots(6);

    const latest = client.snapshots[client.snapshots.length - 1]!;
    assert.ok(latest.ackInputSequence > 0, "server should acknowledge applied input");
    assert.ok(
      latest.ackInputSequence <= client.lastSequence,
      "server must not acknowledge input it was never sent",
    );
    await client.dispose();
  });

  it("reports crouch and sprint through the state flags", async () => {
    const client = await TestClient.connect();
    const welcome = await client.handshake();
    await client.collectSnapshots(1);

    await client.drive(Button.Crouch, 25);
    await client.advanceSnapshots(4);
    const crouched = selfEntity(client.snapshots[client.snapshots.length - 1]!, welcome.playerId)!;
    assert.ok(((crouched.stateFlags ?? 0) & StateFlag.Crouched) !== 0, "crouch should replicate");

    // Aimed at the middle of the map rather than straight ahead. Every spawn has
    // cover a couple of metres in front of it — that is the point of a spawn —
    // so "hold forward" runs into a wall long before sprint speed is reached.
    const here = selfEntity(client.snapshots[client.snapshots.length - 1]!, welcome.playerId)!;
    const towardCentre = Math.atan2(-(0 - here.position!.x), -(0 - here.position!.z));

    const before = client.snapshots.length;
    await client.drive(Button.Forward | Button.Sprint, 110, towardCentre);
    await client.advanceSnapshots(4);

    const sprinted = client.snapshots
      .slice(before)
      .some((snapshot) => {
        const self = selfEntity(snapshot, welcome.playerId);
        return (((self?.stateFlags ?? 0) & StateFlag.Sprinting) !== 0);
      });
    assert.ok(sprinted, "sprint should replicate at some point during the run");
    await client.dispose();
  });

  it("leaves the player grounded and stationary with no input", async () => {
    const client = await TestClient.connect();
    const welcome = await client.handshake();
    await client.collectSnapshots(6);

    const latest = selfEntity(client.snapshots[client.snapshots.length - 1]!, welcome.playerId)!;
    assert.ok(((latest.stateFlags ?? 0) & StateFlag.Grounded) !== 0, "should settle on the ground");
    assert.ok(Math.abs(latest.velocity!.x) < 0.01 && Math.abs(latest.velocity!.z) < 0.01);
    await client.dispose();
  });

  it("keeps the player inside the map when it drives at a wall", async () => {
    const client = await TestClient.connect();
    const welcome = await client.handshake();
    await client.collectSnapshots(1);

    // Drive north for long enough to cross the whole map.
    await client.drive(Button.Forward | Button.Sprint, 150);
    await client.advanceSnapshots(8);

    const self = selfEntity(client.snapshots[client.snapshots.length - 1]!, welcome.playerId)!;
    assert.ok(
      self.position!.z > MAP01_GAMEPLAY.bounds.z[0],
      `escaped the north boundary: z ${self.position!.z}`,
    );
    await client.dispose();
  });
});

describe("input validation", () => {
  it("rejects a reserved button bit", async () => {
    const client = await TestClient.connect();
    await client.handshake();
    // Bit 15 is reserved and must be zero.
    client.send(
      encodeClientMessage({
        type: ClientMessageType.Input,
        ackSnapshotTick: 0,
        commands: [{ sequence: 1, buttons: 1 << 15, yaw: 0, pitch: 0 }],
      }),
    );
    assert.equal(await client.closed(), 4000 + ReasonCode.InvalidField);
  });

  it("rejects an acknowledgement of a tick the server has not reached", async () => {
    const client = await TestClient.connect();
    await client.handshake();
    client.send(
      encodeClientMessage({
        type: ClientMessageType.Input,
        ackSnapshotTick: 0xffffff,
        commands: [{ sequence: 1, buttons: 0, yaw: 0, pitch: 0 }],
      }),
    );
    assert.equal(await client.closed(), 4000 + ReasonCode.InvalidField);
  });

  it("rejects an unknown message id", async () => {
    const client = await TestClient.connect();
    await client.handshake();
    client.send(new Uint8Array([0x7e]));
    assert.equal(await client.closed(), 4000 + ReasonCode.UnknownMessage);
  });

  it("ignores replayed commands rather than applying them twice", async () => {
    const client = await TestClient.connect();
    const welcome = await client.handshake();
    await client.collectSnapshots(1);

    const replay = encodeClientMessage({
      type: ClientMessageType.Input,
      ackSnapshotTick: 0,
      commands: [{ sequence: 1, buttons: Button.Forward, yaw: 0, pitch: 0 }],
    });
    // The same command twenty times: redundant sends are normal traffic
    // (§4.2), so this must be absorbed, not stacked into twenty ticks of travel.
    for (let i = 0; i < 20; i++) client.send(replay);
    // 700 ms of server time, as the wall-clock version waited.
    await client.advanceSnapshots(14);

    const self = selfEntity(client.snapshots[client.snapshots.length - 1]!, welcome.playerId)!;
    // One tick of walking is centimetres; twenty would be far more.
    assert.ok(Math.abs(self.velocity!.z) < 6, `replay was stacked: vz ${self.velocity!.z}`);
    await client.dispose();
  });
});

describe("snapshots", () => {
  it("arrive at exactly the documented rate per second of server time", async () => {
    const client = await TestClient.connect();
    await client.handshake();
    await client.collectSnapshots(1);

    // One second of server time as four 250 ms advances — the most one wake
    // converts — so the count is the server's, not the number of advances.
    // After each, a ping's pong proves every snapshot that wake produced has
    // arrived: the server wrote them before it read the ping, and the socket
    // keeps them in order.
    const before = client.snapshots.length;
    for (let quarter = 0; quarter < 4; quarter++) {
      const snapshotsSoFar = client.snapshots.length;
      clock.advance(250);
      await client.waitFor(
        (m): m is SnapshotMessage => m.type === ServerMessageType.Snapshot && client.snapshots.length > snapshotsSoFar,
        2000,
      );
      const pongsSoFar = client.messages.filter((m) => m.type === ServerMessageType.Pong).length;
      client.send(encodeClientMessage({ type: ClientMessageType.Ping, clientTimeMs: quarter }));
      await client.waitFor(
        (m): m is ServerMessage =>
          m.type === ServerMessageType.Pong &&
          client.messages.filter((x) => x.type === ServerMessageType.Pong).length > pongsSoFar,
        2000,
      );
    }
    const produced = client.snapshots.length - before;

    // Previously a 12–28 band around a loaded machine's timer; on server time
    // the rate is exact.
    assert.equal(produced, SNAPSHOT_HZ, `${produced} snapshots in 1 s of server time`);
    await client.dispose();
  });

  it("advance the server tick monotonically", async () => {
    const client = await TestClient.connect();
    await client.handshake();
    const snapshots = await client.collectSnapshots(5);

    for (let i = 1; i < snapshots.length; i++) {
      assert.ok(
        snapshots[i]!.tick > snapshots[i - 1]!.tick,
        `tick went backwards: ${snapshots[i - 1]!.tick} -> ${snapshots[i]!.tick}`,
      );
    }
    await client.dispose();
  });
});

describe("disconnect", () => {
  it("removes the player and tells the remaining clients", async () => {
    const watcher = await TestClient.connect();
    await watcher.handshake();

    const leaver = await TestClient.connect();
    const leaverWelcome = await leaver.handshake();

    leaver.send(encodeClientMessage({ type: ClientMessageType.Leave }));
    // Matched on the specific id: this watcher has seen other players leave in
    // earlier tests, and the first PlayerLeave in its history is not this one.
    const notice = await watcher.waitFor(
      (m): m is ServerMessage & { playerId: number } =>
        m.type === ServerMessageType.PlayerLeave && m.playerId === leaverWelcome.playerId,
      2000,
    );
    assert.equal(notice.playerId, leaverWelcome.playerId);

    // And the departed player stops appearing in snapshots.
    const before = watcher.snapshots.length;
    await watcher.advanceSnapshots(8);
    for (const snapshot of watcher.snapshots.slice(before)) {
      assert.equal(
        selfEntity(snapshot, leaverWelcome.playerId),
        undefined,
        "a disconnected player must not remain in the world",
      );
    }
    await watcher.dispose();
  });

  it("survives repeated connect/disconnect without leaking players", async () => {
    const watcher = await TestClient.connect();
    await watcher.handshake();
    await watcher.collectSnapshots(1);
    const baseline = watcher.snapshots[watcher.snapshots.length - 1]!.entities.length;

    for (let i = 0; i < 4; i++) {
      const client = await TestClient.connect();
      const welcome = await client.handshake();
      await watcher.advanceSnapshots(2);
      client.socket.close();
      // Wait for the room to announce this particular departure. Ids are not
      // reused until the id space wraps, and this watcher is new in this test.
      await watcher.waitFor(
        (m): m is ServerMessage & { playerId: number } =>
          m.type === ServerMessageType.PlayerLeave && m.playerId === welcome.playerId,
        2000,
      );
    }

    const after = (await watcher.advance()).entities.length;
    assert.equal(
      after,
      baseline,
      `four connect/disconnect cycles leaked ${after - baseline} players`,
    );
    await watcher.dispose();
  });
});
