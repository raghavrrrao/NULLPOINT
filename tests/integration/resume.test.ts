import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { WebSocket } from "ws";

import {
  Button,
  ClientMessageType,
  MAP01_GAMEPLAY,
  MAX_PLAYERS_PER_ROOM,
  PROTOCOL_VERSION,
  ReasonCode,
  SNAPSHOT_FLAG_FULL,
  SNAPSHOT_HZ,
  ServerMessageType,
  WELCOME_FLAG_RESUMED,
  closeCodeFor,
  decodeServerMessage,
  encodeClientMessage,
  type ServerMessage,
  type SnapshotMessage,
  type WelcomeMessage,
} from "../../packages/shared/src/index.ts";
import { GameServer, IDLE_TIMEOUT_MS } from "../../packages/server/src/net/gameServer.ts";
import { RESUME_GRACE_MS } from "../../packages/server/src/net/resumption.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";
import { ManualClock } from "../fixtures/manualClock.ts";

/**
 * Session resumption (`NETWORK_PROTOCOL.md` §3.1), end to end over real
 * sockets: a player whose connection drops without a goodbye is kept, and the
 * client that held it takes it back — same id, same server-held state, no
 * stale commands — while everyone else sees nothing happen.
 *
 * The browser case this exists for is a tab the browser stopped running: its
 * timers stop, so it falls silent past the idle timeout, or its connection is
 * dropped. Each test gets its own server, on a `ManualClock`.
 */

const SNAPSHOT_MS = 1000 / SNAPSHOT_HZ;
/**
 * Yaw that runs a player west. Forward is (−sin yaw, −cos yaw); MAP01's spawns
 * have cover a few metres north of them, and open floor to the west.
 */
const WEST = Math.PI / 2;

interface Harness {
  readonly server: GameServer;
  readonly clock: ManualClock;
  readonly port: number;
  readonly world: ServerWorld;
}

before(async () => {
  await initPhysics();
});

async function withServer(test: (h: Harness) => Promise<void>, resumeGraceMs?: number): Promise<void> {
  const world = new ServerWorld(MAP01_GAMEPLAY);
  const clock = new ManualClock();
  const server = new GameServer(world, {
    port: 0,
    devAuth: true,
    clock,
    ...(resumeGraceMs === undefined ? {} : { resumeGraceMs }),
  });
  const port = await server.ready();
  server.start();
  try {
    await test({ server, clock, port, world });
  } finally {
    await server.stop();
    world.dispose();
  }
}

class Client {
  readonly messages: ServerMessage[] = [];
  private readonly socket: WebSocket;
  private sequence = 0;
  private closeCode: number | null = null;
  private readonly waiters: (() => void)[] = [];

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.binaryType = "nodebuffer";
    socket.on("message", (data: Buffer) => {
      const result = decodeServerMessage(new Uint8Array(data));
      if (!result.ok) throw new Error(`undecodable server frame: ${result.detail}`);
      this.messages.push(result.message);
      for (const wake of this.waiters.splice(0)) wake();
    });
    socket.on("close", (code: number) => {
      this.closeCode = code;
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  static async connect(h: Harness): Promise<Client> {
    const socket = new WebSocket(`ws://127.0.0.1:${h.port}`);
    const client = new Client(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    return client;
  }

  /** Connects and says hello, presenting `resumeToken` if given. */
  static async join(h: Harness, name: string, resumeToken?: Uint8Array): Promise<{ client: Client; welcome: WelcomeMessage }> {
    const client = await Client.connect(h);
    client.send(
      encodeClientMessage({
        type: ClientMessageType.Hello,
        protocolVersion: PROTOCOL_VERSION,
        idToken: name,
        ...(resumeToken === undefined ? {} : { resumeToken }),
      }),
    );
    const welcome = await client.waitFor((m): m is WelcomeMessage => m.type === ServerMessageType.Welcome);
    return { client, welcome };
  }

  send(bytes: Uint8Array): void {
    this.socket.send(bytes, { binary: true });
  }

  /** One command per call, numbered from 1 on this connection. */
  input(buttons: number, yaw = WEST): number {
    this.sequence += 1;
    this.send(
      encodeClientMessage({
        type: ClientMessageType.Input,
        ackSnapshotTick: 0,
        commands: [{ sequence: this.sequence, buttons, yaw, pitch: 0 }],
      }),
    );
    return this.sequence;
  }

  /** A ping, answered — so the server has certainly heard from this client. */
  async ping(): Promise<void> {
    const from = this.messages.length;
    this.send(encodeClientMessage({ type: ClientMessageType.Ping, clientTimeMs: 1 }));
    await this.waitFor((m): m is ServerMessage => m.type === ServerMessageType.Pong, from);
  }

  async waitFor<T extends ServerMessage>(predicate: (m: ServerMessage) => m is T, from = 0): Promise<T> {
    const deadline = Date.now() + 5000;
    for (;;) {
      const found = this.messages.slice(from).find(predicate);
      if (found !== undefined) return found;
      if (this.closeCode !== null) throw new Error(`closed with ${this.closeCode} while waiting`);
      if (Date.now() > deadline) throw new Error("timed out waiting for a message");
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 100);
      });
    }
  }

  snapshotsSince(from: number): SnapshotMessage[] {
    return this.messages.slice(from).filter((m): m is SnapshotMessage => m.type === ServerMessageType.Snapshot);
  }

  get latestSnapshot(): SnapshotMessage | undefined {
    return this.snapshotsSince(0).at(-1);
  }

  async closed(): Promise<number> {
    while (this.closeCode === null) await new Promise<void>((resolve) => this.waiters.push(resolve));
    return this.closeCode;
  }

  /** The connection is lost — no goodbye, no closing handshake (1006) — as when a link drops. */
  async drop(): Promise<void> {
    this.socket.terminate();
    await this.closed();
  }

  /**
   * What a browser does as its page closes, reloads or navigates away, when the
   * page itself sent nothing: closes with 1001, "going away" (RFC 6455 §7.4.1).
   */
  async closePage(): Promise<void> {
    this.socket.close(1001);
    await this.closed();
  }

  async leave(): Promise<void> {
    this.send(encodeClientMessage({ type: ClientMessageType.Leave }));
    await this.closed();
  }
}

/** Advances server time one snapshot interval and waits until `observer` has that snapshot. */
async function step(h: Harness, observer: Client): Promise<SnapshotMessage> {
  const from = observer.messages.length;
  h.clock.advance(SNAPSHOT_MS);
  return observer.waitFor((m): m is SnapshotMessage => m.type === ServerMessageType.Snapshot, from);
}

async function steps(h: Harness, observer: Client, count: number): Promise<SnapshotMessage> {
  let last: SnapshotMessage | undefined;
  for (let i = 0; i < count; i++) last = await step(h, observer);
  if (last === undefined) throw new Error("no steps");
  return last;
}

/**
 * Drives `count` commands paced as a client sends them — a snapshot interval's
 * worth (one per tick) at a time — until the server has applied them all. A
 * burst would mostly be dropped: the server applies one command per tick and
 * caps what it queues.
 */
async function drive(h: Harness, client: Client, buttons: number, count: number): Promise<SnapshotMessage> {
  const perStep = Math.round((SNAPSHOT_MS * 60) / 1000);
  let sequence = 0;
  let snapshot: SnapshotMessage | undefined;
  for (let sent = 0; sent < count; sent += perStep) {
    for (let i = 0; i < Math.min(perStep, count - sent); i++) sequence = client.input(buttons);
    snapshot = await step(h, client);
  }
  for (let attempt = 0; attempt < 20 && (snapshot?.ackInputSequence ?? 0) < sequence; attempt++) {
    snapshot = await step(h, client);
  }
  if (snapshot === undefined || snapshot.ackInputSequence < sequence) throw new Error(`input ${sequence} never applied`);
  return snapshot;
}

/**
 * Advances `ms` of server time in pieces, keeping `keep` alive with a ping
 * before each, so only the clients left out fall idle.
 */
async function wait(h: Harness, ms: number, keep: Client): Promise<void> {
  const piece = IDLE_TIMEOUT_MS / 2;
  for (let left = ms; left > 0; left -= piece) {
    await keep.ping();
    h.clock.advance(Math.min(piece, left));
    await keep.ping();
  }
}

function positionOf(snapshot: SnapshotMessage | undefined, playerId: number): { x: number; y: number; z: number } {
  const position = snapshot?.entities.find((e) => e.playerId === playerId)?.position;
  if (position === undefined) throw new Error(`no position for player ${playerId}`);
  return position;
}

function distance(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** Runs forward for a second, then stands still until stopped, and returns where. */
async function moveAndStop(h: Harness, client: Client, playerId: number): Promise<{ x: number; y: number; z: number }> {
  await drive(h, client, Button.Forward, 60);
  const stopped = await drive(h, client, 0, 60);
  return positionOf(stopped, playerId);
}

describe("session resumption (§3.1)", () => {
  it("keeps a dropped player, unannounced, for their client to resume", async () => {
    await withServer(async (h) => {
      const watcher = (await Client.join(h, "watcher")).client;
      const { client: alpha, welcome } = await Client.join(h, "alpha");
      const spawn = positionOf(await step(h, alpha), welcome.playerId);
      const here = await moveAndStop(h, alpha, welcome.playerId);
      assert.ok(distance(here, spawn) > 2, "alpha moved away from the spawn");

      const watched = watcher.messages.length;
      await alpha.drop();
      await steps(h, watcher, 10);
      assert.equal(h.server.diagnostics.suspended, 1);
      assert.ok(
        !watcher.messages.slice(watched).some((m) => m.type === ServerMessageType.PlayerLeave),
        "nobody is told a suspended player left",
      );
      // Still in the world, still where they stopped.
      assert.ok(distance(positionOf(watcher.latestSnapshot, welcome.playerId), here) < 1e-3);

      const back = await Client.join(h, "alpha", welcome.resumeToken);
      assert.equal(back.welcome.flags & WELCOME_FLAG_RESUMED, WELCOME_FLAG_RESUMED);
      assert.equal(back.welcome.playerId, welcome.playerId, "the same player, not a new one");
      assert.notDeepEqual(back.welcome.resumeToken, welcome.resumeToken, "a fresh token");
      assert.equal(h.server.diagnostics.suspended, 0);
      assert.equal(h.server.diagnostics.players, 2);

      // The resumed client is given the roster; nobody else hears a thing.
      await back.client.waitFor(
        (m): m is ServerMessage => m.type === ServerMessageType.PlayerJoin && m.playerId === welcome.playerId,
      );
      const first = await step(h, back.client);
      assert.equal(first.flags & SNAPSHOT_FLAG_FULL, SNAPSHOT_FLAG_FULL, "a fresh connection is sent a FULL snapshot");
      assert.equal(first.ackInputSequence, 0, "the new connection's commands start afresh");
      assert.ok(distance(positionOf(first, welcome.playerId), here) < 1e-3, "back where they were, not at a spawn");
      assert.ok(
        !watcher.messages.slice(watched).some((m) => m.type === ServerMessageType.PlayerLeave || m.type === ServerMessageType.PlayerJoin),
        "the watcher saw neither a leave nor a join",
      );

      // And movement resumes, numbered from 1. Back the way they came: ahead,
      // the cover they ran toward leaves less than a metre.
      const moved = await drive(h, back.client, Button.Back, 30);
      assert.equal(moved.ackInputSequence, 30);
      assert.ok(distance(positionOf(moved, welcome.playerId), here) > 1, "the resumed player moves again");
    });
  });

  it("resumes a client that fell silent past the idle timeout — a tab the browser stopped running", async () => {
    await withServer(async (h) => {
      const watcher = (await Client.join(h, "watcher")).client;
      const { client: alpha, welcome } = await Client.join(h, "alpha");
      const here = await moveAndStop(h, alpha, welcome.playerId);

      // Alpha sends nothing more; the watcher keeps pinging.
      await wait(h, IDLE_TIMEOUT_MS + 1000, watcher);
      assert.equal(await alpha.closed(), closeCodeFor(ReasonCode.Timeout));
      await steps(h, watcher, 2);
      assert.equal(h.server.diagnostics.suspended, 1, "timed out, but kept");

      const back = await Client.join(h, "alpha", welcome.resumeToken);
      assert.equal(back.welcome.playerId, welcome.playerId);
      assert.equal(back.welcome.flags & WELCOME_FLAG_RESUMED, WELCOME_FLAG_RESUMED);
      assert.ok(distance(positionOf(await step(h, back.client), welcome.playerId), here) < 1e-3);
    });
  });

  it("never applies a command the dropped connection had queued", async () => {
    await withServer(async (h) => {
      const { client: alpha, welcome } = await Client.join(h, "alpha");
      const here = await moveAndStop(h, alpha, welcome.playerId);

      // Queued, but no tick runs before the connection drops.
      for (let i = 0; i < 8; i++) alpha.input(Button.Forward | Button.Sprint);
      await alpha.drop();

      const back = await Client.join(h, "alpha", welcome.resumeToken);
      const later = await steps(h, back.client, 20);
      assert.equal(later.ackInputSequence, 0);
      assert.ok(distance(positionOf(later, welcome.playerId), here) < 1e-3, "the stale commands moved nobody");
    });
  });

  it("gives up on a player not resumed within the grace, and tells everyone", async () => {
    const graceMs = 15_000;
    await withServer(async (h) => {
      const watcher = (await Client.join(h, "watcher")).client;
      const { client: alpha, welcome } = await Client.join(h, "alpha");
      await alpha.drop();

      await wait(h, graceMs + 1000, watcher);
      const leave = await watcher.waitFor(
        (m): m is ServerMessage & { reasonCode: number } =>
          m.type === ServerMessageType.PlayerLeave && m.playerId === welcome.playerId,
      );
      assert.equal(leave.reasonCode, ReasonCode.Timeout);
      assert.equal(h.server.diagnostics.suspended, 0);
      assert.equal(h.server.diagnostics.players, 1, "no player left behind");

      const late = await Client.join(h, "alpha", welcome.resumeToken);
      assert.equal(late.welcome.flags & WELCOME_FLAG_RESUMED, 0, "too late: a new player");
      assert.notEqual(late.welcome.playerId, welcome.playerId);
    }, graceMs);
  });

  it("keeps a player for the documented two minutes", async () => {
    assert.equal(RESUME_GRACE_MS, 120_000);
    await withServer(async (h) => {
      const watcher = (await Client.join(h, "watcher")).client;
      const { client: alpha, welcome } = await Client.join(h, "alpha");
      await alpha.drop();
      await wait(h, RESUME_GRACE_MS - 5000, watcher);
      const back = await Client.join(h, "alpha", welcome.resumeToken);
      assert.equal(back.welcome.playerId, welcome.playerId);
    });
  });

  it("removes a player who said goodbye at once; their token resumes nothing", async () => {
    await withServer(async (h) => {
      const watcher = (await Client.join(h, "watcher")).client;
      const { client: alpha, welcome } = await Client.join(h, "alpha");
      await alpha.leave();
      await watcher.waitFor(
        (m): m is ServerMessage => m.type === ServerMessageType.PlayerLeave && m.playerId === welcome.playerId,
      );
      assert.equal(h.server.diagnostics.suspended, 0);
      const again = await Client.join(h, "alpha", welcome.resumeToken);
      assert.equal(again.welcome.flags & WELCOME_FLAG_RESUMED, 0);
      assert.notEqual(again.welcome.playerId, welcome.playerId);
    });
  });

  it("removes a player whose browser closed the page at once, goodbye or not", async () => {
    await withServer(async (h) => {
      const watcher = (await Client.join(h, "watcher")).client;
      const { client: alpha, welcome } = await Client.join(h, "alpha");
      await alpha.closePage();
      const left = await watcher.waitFor(
        (m): m is ServerMessage => m.type === ServerMessageType.PlayerLeave && m.playerId === welcome.playerId,
      );
      assert.equal(left.type === ServerMessageType.PlayerLeave && left.reasonCode, ReasonCode.Normal);
      assert.equal(h.server.diagnostics.suspended, 0, "a closed page is not coming back to resume");
      assert.equal(h.server.diagnostics.players, 1);
      const again = await Client.join(h, "alpha", welcome.resumeToken);
      assert.equal(again.welcome.flags & WELCOME_FLAG_RESUMED, 0);
    });
  });

  it("removes a player whose connection was refused for what it sent", async () => {
    await withServer(async (h) => {
      const { client: alpha, welcome } = await Client.join(h, "alpha");
      alpha.send(new Uint8Array([0x7f]));
      assert.equal(await alpha.closed(), closeCodeFor(ReasonCode.UnknownMessage));
      const again = await Client.join(h, "alpha", welcome.resumeToken);
      assert.equal(again.welcome.flags & WELCOME_FLAG_RESUMED, 0, "a violation is not resumable");
    });
  });

  it("spends a token once, and a connected player's token takes nothing over", async () => {
    await withServer(async (h) => {
      const { client: alpha, welcome } = await Client.join(h, "alpha");

      // A second tab holding the same token while the first is still connected
      // — a duplicated tab copies its storage — joins as someone new.
      const twin = await Client.join(h, "alpha", welcome.resumeToken);
      assert.equal(twin.welcome.flags & WELCOME_FLAG_RESUMED, 0);
      assert.notEqual(twin.welcome.playerId, welcome.playerId);

      await alpha.drop();
      const back = await Client.join(h, "alpha", welcome.resumeToken);
      assert.equal(back.welcome.playerId, welcome.playerId);
      await back.client.drop();

      // That token is spent; only the one the resume issued works now.
      const replay = await Client.join(h, "alpha", welcome.resumeToken);
      assert.notEqual(replay.welcome.playerId, welcome.playerId);
      const current = await Client.join(h, "alpha", back.welcome.resumeToken);
      assert.equal(current.welcome.playerId, welcome.playerId);
    });
  });

  it("resumes into a full room, since the player already holds a place", async () => {
    await withServer(async (h) => {
      const players = [];
      for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) players.push(await Client.join(h, `p${i}`));
      const dropped = players[0];
      assert.ok(dropped !== undefined);
      await dropped.client.drop();

      // The suspended player still counts: a newcomer is refused...
      const newcomer = await Client.connect(h);
      newcomer.send(encodeClientMessage({ type: ClientMessageType.Hello, protocolVersion: PROTOCOL_VERSION, idToken: "late" }));
      assert.equal(await newcomer.closed(), closeCodeFor(ReasonCode.RoomFull));

      // ...but the player can come back.
      const back = await Client.join(h, "p0", dropped.welcome.resumeToken);
      assert.equal(back.welcome.playerId, dropped.welcome.playerId);
    });
  });
});
