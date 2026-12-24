import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { after, before, describe, it } from "node:test";
import { WebSocket } from "ws";

import {
  ClientMessageType,
  MAP01_GAMEPLAY,
  MAX_FRAME_BYTES,
  MAX_PLAYERS_PER_ROOM,
  PROTOCOL_VERSION,
  ReasonCode,
  SIM_HZ,
  ServerMessageType,
  closeCodeFor,
  decodeServerMessage,
  encodeClientMessage,
  type ServerMessage,
} from "../../packages/shared/src/index.ts";
import { createRandom } from "../../packages/shared/src/combat/ballistics.ts";
import {
  GameServer,
  HANDSHAKE_TIMEOUT_MS,
  IDLE_TIMEOUT_MS,
  TRANSPORT_MAX_PAYLOAD_BYTES,
} from "../../packages/server/src/net/gameServer.ts";
import type { HealthReport } from "../../packages/server/src/net/health.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";
import { ManualClock } from "../fixtures/manualClock.ts";

/**
 * Phase 3 exit criteria over a real WebSocket.
 *
 * The server runs on a `ManualClock`: its timer still wakes it, but nothing
 * time-dependent happens until the test advances the clock. So timeouts and
 * rate limits are asserted as logic — the tests wait on *events* (a close, a
 * message), never on a duration.
 */

let world: ServerWorld;
let clock: ManualClock;
let server: GameServer;
let port: number;

/** Every frame a client received, and how it was closed. */
class Client {
  readonly socket: WebSocket;
  readonly messages: ServerMessage[] = [];
  closeCode: number | null = null;
  private readonly closedPromise: Promise<number>;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.binaryType = "nodebuffer";
    socket.on("message", (data: Buffer) => {
      const result = decodeServerMessage(new Uint8Array(data));
      if (!result.ok) throw new Error(`server sent an undecodable frame: ${result.detail}`);
      this.messages.push(result.message);
    });
    // Sending into a socket the server is closing can surface as a client-side
    // error; what is under test is the close code, not the local write.
    socket.on("error", () => {});
    this.closedPromise = new Promise<number>((resolve) => {
      socket.on("close", (code: number) => {
        this.closeCode = code;
        resolve(code);
      });
    });
  }

  static async connect(options: { origin?: string; port?: number } = {}): Promise<Client> {
    const target = options.port ?? port;
    const socket =
      options.origin === undefined
        ? new WebSocket(`ws://127.0.0.1:${target}`)
        : new WebSocket(`ws://127.0.0.1:${target}`, { origin: options.origin });
    const client = new Client(socket);
    await new Promise<void>((resolve, reject) => {
      client.socket.once("open", () => resolve());
      client.socket.once("error", reject);
    });
    return client;
  }

  send(bytes: Uint8Array | string): void {
    this.socket.send(bytes, { binary: typeof bytes !== "string" });
  }

  async handshake(token = "dev-token"): Promise<void> {
    this.send(encodeClientMessage({ type: ClientMessageType.Hello, protocolVersion: PROTOCOL_VERSION, idToken: token }));
    await this.next((m) => m.type === ServerMessageType.Welcome);
  }

  /** Resolves with the first message (already received or future) matching `predicate`. */
  next(predicate: (m: ServerMessage) => boolean, fromIndex = 0): Promise<ServerMessage> {
    return new Promise((resolve, reject) => {
      const check = (): boolean => {
        const found = this.messages.slice(fromIndex).find(predicate);
        if (found === undefined) return false;
        resolve(found);
        return true;
      };
      if (check()) return;
      const onMessage = (): void => {
        if (check()) cleanup();
      };
      const onClose = (): void => {
        cleanup();
        reject(new Error("closed while waiting for a message"));
      };
      const cleanup = (): void => {
        this.socket.off("message", onMessage);
        this.socket.off("close", onClose);
      };
      // Registered after the constructor's listener, so `messages` is current.
      this.socket.on("message", onMessage);
      this.socket.on("close", onClose);
    });
  }

  closed(): Promise<number> {
    return this.closedPromise;
  }

  rejectReason(): number | undefined {
    const reject = this.messages.find((m) => m.type === ServerMessageType.Reject);
    return reject?.type === ServerMessageType.Reject ? reject.reasonCode : undefined;
  }

  /** Closes and waits for the close to complete, so the next test starts clean. */
  async dispose(): Promise<void> {
    if (this.socket.readyState === this.socket.OPEN) this.socket.close();
    await this.closed();
  }
}

/** Resolves with the HTTP status of a refused WebSocket handshake. */
function refusedStatus(options: { origin?: string; port?: number } = {}): Promise<number> {
  const target = options.port ?? port;
  const socket =
    options.origin === undefined
      ? new WebSocket(`ws://127.0.0.1:${target}`)
      : new WebSocket(`ws://127.0.0.1:${target}`, { origin: options.origin });
  return new Promise((resolve, reject) => {
    socket.on("unexpected-response", (_request, response) => {
      resolve(response.statusCode ?? 0);
      socket.terminate();
    });
    socket.on("open", () => {
      socket.close();
      reject(new Error("the handshake was accepted"));
    });
    socket.on("error", () => {});
  });
}

const ping = (t = 1): Uint8Array => encodeClientMessage({ type: ClientMessageType.Ping, clientTimeMs: t });

/** Advances the clock and waits until the server has observed it (a snapshot reaches `observer`). */
async function advanceAndObserve(observer: Client, ms: number): Promise<void> {
  const from = observer.messages.length;
  clock.advance(ms);
  await observer.next((m) => m.type === ServerMessageType.Snapshot, from);
}

before(async () => {
  await initPhysics();
  world = new ServerWorld(MAP01_GAMEPLAY);
  clock = new ManualClock();
  // Resumption off (a grace of 0): every test here shares one server and ends
  // its clients by dropping the socket. The player then goes at the server's
  // next wake-up, not with the socket: see `roomEmptied`. Resumption is
  // `resume.test.ts`'s.
  server = new GameServer(world, { port: 0, devAuth: true, clock, resumeGraceMs: 0 });
  port = await server.ready();
  server.start();
});

after(async () => {
  await server.stop();
  world.dispose();
});

describe("frame size (§6 step 2)", () => {
  it("refuses MAX_FRAME_BYTES + 1 with S_REJECT and 4006", async () => {
    const client = await Client.connect();
    await client.handshake();
    client.send(new Uint8Array(MAX_FRAME_BYTES + 1).fill(ClientMessageType.Ping));
    assert.equal(await client.closed(), closeCodeFor(ReasonCode.MessageTooLarge));
    assert.equal(client.rejectReason(), ReasonCode.MessageTooLarge);
  });

  it("refuses an oversized frame before the handshake too", async () => {
    const client = await Client.connect();
    client.send(new Uint8Array(MAX_FRAME_BYTES * 2));
    assert.equal(await client.closed(), closeCodeFor(ReasonCode.MessageTooLarge));
  });

  it("cuts off a frame over the transport cap at the transport, with 1009", async () => {
    // Never buffered as a message at all — `ws` refuses it while reading.
    const client = await Client.connect();
    await client.handshake();
    client.send(new Uint8Array(TRANSPORT_MAX_PAYLOAD_BYTES + 1));
    assert.equal(await client.closed(), 1009);
  });

  it("still serves new players after oversize attacks", async () => {
    const client = await Client.connect();
    await client.handshake();
    await client.dispose();
  });
});

describe("rate limits (§6 step 7)", () => {
  it("closes a ping flood with 4007", async () => {
    const client = await Client.connect();
    await client.handshake();
    // The clock is frozen, so no token refills: the 25th ping must breach.
    for (let i = 0; i < 25; i++) client.send(ping(i));
    assert.equal(await client.closed(), closeCodeFor(ReasonCode.RateLimited));
    assert.equal(client.rejectReason(), ReasonCode.RateLimited);
    // The 24 within the burst were answered before the breach.
    assert.equal(client.messages.filter((m) => m.type === ServerMessageType.Pong).length, 24);
  });

  it("closes an input flood with 4007", async () => {
    const client = await Client.connect();
    await client.handshake();
    for (let sequence = 1; sequence <= 721; sequence++) {
      client.send(
        encodeClientMessage({
          type: ClientMessageType.Input,
          ackSnapshotTick: 0,
          commands: [{ sequence, buttons: 0, yaw: 0, pitch: 0 }],
        }),
      );
    }
    assert.equal(await client.closed(), closeCodeFor(ReasonCode.RateLimited));
  });

  it("closes a repeated handshake attempt as a protocol error, not by rate", async () => {
    const client = await Client.connect();
    await client.handshake();
    client.send(encodeClientMessage({ type: ClientMessageType.Hello, protocolVersion: PROTOCOL_VERSION, idToken: "x" }));
    assert.equal(await client.closed(), closeCodeFor(ReasonCode.ProtocolError));
  });
});

describe("remaining reason codes (§7)", () => {
  it("1 — closes a text frame as a protocol error", async () => {
    const client = await Client.connect();
    client.send("hello");
    assert.equal(await client.closed(), closeCodeFor(ReasonCode.ProtocolError));
  });

  it("4 — closes a frame whose length disagrees with its type", async () => {
    const client = await Client.connect();
    await client.handshake();
    client.send(new Uint8Array([ClientMessageType.Ping, 0, 0]));
    assert.equal(await client.closed(), closeCodeFor(ReasonCode.BadLength));
  });

  it("8 — refuses an empty token", async () => {
    const client = await Client.connect();
    client.send(encodeClientMessage({ type: ClientMessageType.Hello, protocolVersion: PROTOCOL_VERSION, idToken: "" }));
    assert.equal(await client.closed(), closeCodeFor(ReasonCode.AuthFailed));
  });

  it("0 — closes a graceful leave with 1000 and tells the room", async () => {
    const watcher = await Client.connect();
    await watcher.handshake();
    const leaver = await Client.connect();
    await leaver.handshake();
    const from = watcher.messages.length;

    leaver.send(new Uint8Array([ClientMessageType.Leave]));
    assert.equal(await leaver.closed(), 1000);
    const notice = await watcher.next((m) => m.type === ServerMessageType.PlayerLeave, from);
    assert.ok(notice.type === ServerMessageType.PlayerLeave && notice.reasonCode === ReasonCode.Normal);
    await watcher.dispose();
  });
});

describe("timeouts (§3), on injected time", () => {
  it("9 — closes a connection that never handshakes, at 5000 ms and not before", async () => {
    const observer = await Client.connect();
    await observer.handshake();
    const silent = await Client.connect();

    await advanceAndObserve(observer, HANDSHAKE_TIMEOUT_MS - 1);
    assert.equal(silent.closeCode, null, "closed before the handshake window ended");

    clock.advance(1);
    assert.equal(await silent.closed(), closeCodeFor(ReasonCode.HandshakeTimeout));
    assert.equal(silent.rejectReason(), ReasonCode.HandshakeTimeout);
    assert.equal(observer.closeCode, null, "the identified observer must be unaffected");
    await observer.dispose();
  });

  it("10 — closes an identified connection that goes silent, at 10 000 ms and not before", async () => {
    const observer = await Client.connect();
    await observer.handshake();
    const idle = await Client.connect();
    await idle.handshake();

    // Halfway, the observer speaks and so stays alive; the idle client does not.
    await advanceAndObserve(observer, IDLE_TIMEOUT_MS / 2);
    const from = observer.messages.length;
    observer.send(ping(1));
    await observer.next((m) => m.type === ServerMessageType.Pong, from);

    await advanceAndObserve(observer, IDLE_TIMEOUT_MS / 2 - 1);
    assert.equal(idle.closeCode, null, "closed before the idle window ended");

    clock.advance(1);
    assert.equal(await idle.closed(), closeCodeFor(ReasonCode.Timeout));
    assert.equal(observer.closeCode, null, "a connection that spoke must not time out");
    await observer.dispose();
  });
});

describe("fuzzing over the socket", () => {
  it("survives 400 connections sending random bytes, and still admits a player", async () => {
    // Batches of 8 — half of them handshaking — so each batch fits in the room
    // and under the connection cap; each is fully closed before the next.
    const random = createRandom(0xd1ce);
    const validCloses = new Set<number>([
      1000,
      1009,
      ...Object.values(ReasonCode).map((reason) => closeCodeFor(reason)),
    ]);

    for (let batch = 0; batch < 50; batch++) {
      const clients = await Promise.all(Array.from({ length: 8 }, () => Client.connect()));
      await Promise.all(
        clients.map(async (client, i) => {
          if (i % 2 === 0) await client.handshake();
          const length = 1 + Math.floor(random() * 256);
          const frame = new Uint8Array(length);
          for (let b = 0; b < length; b++) frame[b] = Math.floor(random() * 256);
          if (random() < 0.7) frame[0] = 1 + Math.floor(random() * 4);
          client.send(frame);
          // A frame that happens to be valid leaves the client connected.
          await Promise.race([client.closed(), client.next(() => true, client.messages.length)]).catch(() => {});
          await client.dispose();
          const code = await client.closed();
          assert.ok(validCloses.has(code) || code === 1005, `undocumented close code ${code}`);
          assert.notEqual(code, closeCodeFor(ReasonCode.InternalError), "random bytes caused an internal error");
        }),
      );
    }

    const survivor = await Client.connect();
    await survivor.handshake();
    await survivor.dispose();
  });
});

describe("health endpoint", () => {
  async function getHealth(): Promise<HealthReport> {
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /application\/json/);
    return (await response.json()) as HealthReport;
  }

  it("reports tick rate, room count and uptime", async () => {
    const report = await getHealth();
    assert.equal(report.status, "ok");
    assert.equal(report.protocolVersion, PROTOCOL_VERSION);
    assert.equal(report.simHz, SIM_HZ);
    assert.equal(report.rooms, 1);
    assert.ok(report.uptimeSeconds > 0);
    assert.ok(Number.isFinite(report.measuredTickHz));
    assert.ok(report.tick >= 0 && report.players >= 0 && report.connections >= 0);
  });

  it("measures uptime on the server's clock", async () => {
    const before = await getHealth();
    clock.advance(1_500);
    const after = await getHealth();
    assert.equal(after.uptimeSeconds - before.uptimeSeconds, 1.5);
  });

  it("counts players and connections", async () => {
    const before = await getHealth();
    const client = await Client.connect();
    await client.handshake();
    const during = await getHealth();
    assert.equal(during.players, before.players + 1);
    assert.equal(during.connections, before.connections + 1);
    await client.dispose();
    await client.closed();
  });

  it("answers anything else with 404, and non-GET with 405", async () => {
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/admin`)).status, 404);
    const post = await fetch(`http://127.0.0.1:${port}/health`, { method: "POST" });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get("allow"), "GET, HEAD");
  });
});

describe("12 — server shutdown", () => {
  it("closes every connection with 4012 and stops listening", async () => {
    const ownWorld = new ServerWorld(MAP01_GAMEPLAY);
    const own = new GameServer(ownWorld, { port: 0, devAuth: true, clock: new ManualClock() });
    const ownPort = await own.ready();
    own.start();

    const client = new WebSocket(`ws://127.0.0.1:${ownPort}`);
    client.on("error", () => {});
    const closed = new Promise<number>((resolve) => client.on("close", (code: number) => resolve(code)));
    await new Promise<void>((resolve) => client.once("open", () => resolve()));

    await own.stop();
    assert.equal(await closed, closeCodeFor(ReasonCode.ServerShutdown));
    await assert.rejects(fetch(`http://127.0.0.1:${ownPort}/health`));
    ownWorld.dispose();
  });
});

/** Current `/health` report of the shared server. */
async function healthOf(targetPort = port): Promise<HealthReport> {
  return (await (await fetch(`http://127.0.0.1:${targetPort}/health`)).json()) as HealthReport;
}

/**
 * Waits until the server has removed every player whose client is gone.
 *
 * A client's close completes before the server next looks at who has left, and
 * until then the player still takes up a place. Asked a bounded number of times,
 * so that players who never leave fail the test.
 */
async function roomEmptied(): Promise<void> {
  let players = Number.NaN;
  for (let asked = 0; asked < 2000; asked++) {
    ({ players } = await healthOf());
    if (players === 0) return;
  }
  assert.equal(players, 0, "earlier tests left players behind");
}

describe(`room capacity — ${MAX_PLAYERS_PER_ROOM} players (Q1)`, () => {
  it(`admits ${MAX_PLAYERS_PER_ROOM}, refuses the next with 4011, and admits again after a leave`, async () => {
    await roomEmptied();

    const admitted: Client[] = [];
    for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) {
      const client = await Client.connect();
      await client.handshake();
      admitted.push(client);
    }
    assert.equal((await healthOf()).players, MAX_PLAYERS_PER_ROOM);

    const extra = await Client.connect();
    extra.send(encodeClientMessage({ type: ClientMessageType.Hello, protocolVersion: PROTOCOL_VERSION, idToken: "ninth" }));
    assert.equal(await extra.closed(), closeCodeFor(ReasonCode.RoomFull));
    assert.equal(extra.rejectReason(), ReasonCode.RoomFull);
    assert.equal((await healthOf()).players, MAX_PLAYERS_PER_ROOM, "the refused player must not be in the room");

    // A full snapshot carries exactly the room, never more.
    const [first, second] = admitted;
    assert.ok(first !== undefined && second !== undefined);
    await advanceAndObserve(first, 50);
    const snapshot = [...first.messages].reverse().find((m) => m.type === ServerMessageType.Snapshot);
    assert.ok(snapshot?.type === ServerMessageType.Snapshot);
    assert.equal(snapshot.entities.length, MAX_PLAYERS_PER_ROOM);

    // One leaves; once the room has said so, a newcomer is admitted.
    const from = second.messages.length;
    await first.dispose();
    await second.next((m) => m.type === ServerMessageType.PlayerLeave, from);
    const late = await Client.connect();
    await late.handshake();

    for (const client of [...admitted.slice(1), late]) await client.dispose();
    // The next test needs a place.
    await roomEmptied();
  });
});

describe("browser origin (§5.4)", () => {
  it("admits the local development client's origin", async () => {
    for (const origin of ["http://localhost:5173", "http://127.0.0.1:5173", "HTTP://LOCALHOST:5173/"]) {
      const client = await Client.connect({ origin });
      await client.handshake();
      await client.dispose();
    }
  });

  it("refuses any other origin with 403, before a WebSocket exists", async () => {
    for (const origin of ["https://evil.example", "http://localhost:5174", "http://localhost.evil.example:5173", "null"]) {
      assert.equal(await refusedStatus({ origin }), 403, origin);
    }
    assert.equal((await healthOf()).connections, 0, "a refused origin must not become a connection");
  });

  it("admits a non-browser client that sends no origin", async () => {
    // Every other test in this file connects that way; asserted here so the
    // rule is stated, not only implied.
    const client = await Client.connect();
    await client.handshake();
    await client.dispose();
  });
});

describe("DNS-rebinding guard (loopback only)", () => {
  function statusFor(host: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: "/health", headers: { Host: host } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
  }

  it("serves /health to a loopback Host and refuses any other name with 421", async () => {
    assert.equal(await statusFor(`127.0.0.1:${port}`), 200);
    assert.equal(await statusFor(`localhost:${port}`), 200);
    assert.equal(await statusFor(`[::1]:${port}`), 200);
    assert.equal(await statusFor(`rebound.evil.example:${port}`), 421);
  });
});

describe("connection cap (SEC-4)", () => {
  it("refuses handshakes past the cap with 503, and admits again once one closes", async () => {
    const ownWorld = new ServerWorld(MAP01_GAMEPLAY);
    const own = new GameServer(ownWorld, { port: 0, devAuth: true, clock: new ManualClock(), maxConnections: 3 });
    const ownPort = await own.ready();
    own.start();

    const open = await Promise.all([0, 1, 2].map(() => Client.connect({ port: ownPort })));
    assert.equal(await refusedStatus({ port: ownPort }), 503);

    const [closing] = open;
    assert.ok(closing !== undefined);
    await closing.dispose();
    // The server sees the close a moment after the client does.
    for (let attempt = 0; (await healthOf(ownPort)).connections >= 3; attempt++) {
      assert.ok(attempt < 100, "the server never released the closed connection");
      await new Promise((resolve) => setImmediate(resolve));
    }
    const admitted = await Client.connect({ port: ownPort });

    for (const client of [...open.slice(1), admitted]) await client.dispose();
    await own.stop();
    ownWorld.dispose();
  });
});

describe("fail-safe (SEC-6)", () => {
  it("closes everyone with 4014, refuses new traffic and reports 503 when a tick throws", async () => {
    const ownWorld = new ServerWorld(MAP01_GAMEPLAY);
    const ownClock = new ManualClock();
    const own = new GameServer(ownWorld, { port: 0, devAuth: true, clock: ownClock });
    const ownPort = await own.ready();
    own.start();

    const client = await Client.connect({ port: ownPort });
    await client.handshake();

    // Simulate a server bug inside the tick, in the one physics call every
    // tick makes.
    (ownWorld as unknown as { syncColliders: () => void }).syncColliders = () => {
      throw new Error("injected simulation fault");
    };
    ownClock.advance(50);

    assert.equal(await client.closed(), closeCodeFor(ReasonCode.InternalError));
    const response = await fetch(`http://127.0.0.1:${ownPort}/health`);
    assert.equal(response.status, 503);
    assert.equal(((await response.json()) as HealthReport).status, "failed");
    assert.equal(await refusedStatus({ port: ownPort }), 503);

    await own.stop();
    ownWorld.dispose();
  });
});
