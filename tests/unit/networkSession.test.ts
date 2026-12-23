import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  Button,
  ClientMessageType,
  CombatEventKind,
  PING_INTERVAL_MS,
  PROTOCOL_VERSION,
  RESUME_TOKEN_BYTES,
  ReasonCode,
  SIM_HZ,
  SNAPSHOT_FLAG_FULL,
  SNAPSHOT_HZ,
  ServerMessageType,
  StateFlag,
  WELCOME_FLAG_RESUMED,
  closeCodeFor,
  decodeClientMessage,
  WeaponStateCode,
  IMPLEMENTED_ENTITY_FIELDS,
  type ClientMessage,
  type CombatEvent,
  type PlayerSnapshotState,
  type SelfState,
  type ServerMessage,
} from "../../packages/shared/src/index.ts";
import { MAX_QUEUED_COMBAT_EVENTS } from "../../packages/client/src/net/SessionQueue.ts";
import { NetworkSession, type NetworkListener, type ResumeTokenStore } from "../../packages/client/src/net/NetworkSession.ts";
import { parseToken, storedResumeToken, type TokenStorage } from "../../packages/client/src/net/resumeTokenStore.ts";
import { FakeSocket } from "../fixtures/fakeSocket.ts";
import { FakeTimers } from "../fixtures/fakeTimers.ts";
import { ManualClock } from "../fixtures/manualClock.ts";

/**
 * `NetworkSession` as logic: a hand-driven socket, a manual clock, timers
 * that run only when told. What a real browser does to a background page —
 * stops its frames, throttles its timers, drops its connection — is modelled
 * by simply not running them.
 */

const TOKEN_A = Uint8Array.from({ length: RESUME_TOKEN_BYTES }, (_, i) => i + 1);
const TOKEN_B = Uint8Array.from({ length: RESUME_TOKEN_BYTES }, (_, i) => 0xf0 - i);
const SNAPSHOT_MS = 1000 / SNAPSHOT_HZ;
/** Past the first reconnect delay (1 s ± 20 %), short of the next attempt's handshake timeout. */
const RETRY_MS = 1500;

function welcome(playerId: number, resumeToken: Uint8Array, flags = 0): ServerMessage {
  return {
    type: ServerMessageType.Welcome,
    protocolVersion: PROTOCOL_VERSION,
    playerId,
    serverTimeMs: 0,
    currentTick: 0,
    simHz: SIM_HZ,
    snapshotHz: SNAPSHOT_HZ,
    mapId: "MAP01",
    flags,
    resumeToken,
  };
}

function snapshot(tick: number, playerId: number, ack: number, x: number): ServerMessage {
  return {
    type: ServerMessageType.Snapshot,
    tick,
    serverTimeMs: tick * SNAPSHOT_MS,
    ackInputSequence: ack,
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
    entities: [
      {
        playerId,
        fieldMask: IMPLEMENTED_ENTITY_FIELDS,
        position: { x, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        yaw: 0,
        pitch: 0,
        stateFlags: StateFlag.Grounded,
        health: 100,
      },
    ],
  };
}

class MemoryStore implements ResumeTokenStore {
  token: Uint8Array | null;
  constructor(token: Uint8Array | null = null) {
    this.token = token;
  }
  load(): Uint8Array | null {
    return this.token;
  }
  save(token: Uint8Array): void {
    this.token = token;
  }
  clear(): void {
    this.token = null;
  }
}

function rig(store?: ResumeTokenStore): {
  session: NetworkSession;
  sockets: FakeSocket[];
  clock: ManualClock;
  timers: FakeTimers;
} {
  const sockets: FakeSocket[] = [];
  const clock = new ManualClock(0);
  const timers = new FakeTimers(clock);
  const session = new NetworkSession({
    url: "ws://localhost:1",
    token: "alpha",
    createSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    timers,
    now: () => clock.now(),
    random: () => 0.5,
    mapId: "MAP01",
    ...(store === undefined ? {} : { resumeStore: store }),
  });
  return { session, sockets, clock, timers };
}

function sent(socket: FakeSocket | undefined): ClientMessage[] {
  assert.ok(socket !== undefined);
  return socket.sent.map((frame) => {
    const decoded = decodeClientMessage(frame);
    assert.ok(decoded.ok, "the client sent an undecodable frame");
    return decoded.message;
  });
}

function helloOf(socket: FakeSocket | undefined): ClientMessage & { type: typeof ClientMessageType.Hello } {
  const hello = sent(socket).find((m) => m.type === ClientMessageType.Hello);
  assert.ok(hello !== undefined && hello.type === ClientMessageType.Hello, "no hello");
  return hello;
}

const pings = (socket: FakeSocket | undefined): number => sent(socket).filter((m) => m.type === ClientMessageType.Ping).length;

function shotEvent(serverTimeMs: number): ServerMessage {
  return {
    type: ServerMessageType.Combat,
    event: { kind: CombatEventKind.Shot, shooterId: 9, serverTimeMs, end: { x: 1, y: 1, z: -5 }, outcome: 1 },
  };
}

function report(sequence: number): ClientMessage {
  return { type: ClientMessageType.Shot, sequence, shotIndex: 0, viewTimeMs: 1234, cameraOffset: { x: 0.5, y: 0.25, z: 3 } };
}

/** Records what the game would be told, in order. */
function recorder(): { listener: NetworkListener; heard: string[]; selves: SelfState[]; combat: CombatEvent[] } {
  const heard: string[] = [];
  const selves: SelfState[] = [];
  const combat: CombatEvent[] = [];
  return {
    heard,
    selves,
    combat,
    listener: {
      onSessionStart: (id: number) => heard.push(`start:${id}`),
      onSessionEnd: () => heard.push("end"),
      onPlayerJoin: (id: number) => heard.push(`join:${id}`),
      onPlayerLeave: (id: number) => heard.push(`leave:${id}`),
      onLocalState: (ack: number, _state: PlayerSnapshotState, self: SelfState) => {
        heard.push(`local:${ack}`);
        selves.push(self);
      },
      onCombat: (event: CombatEvent) => {
        heard.push(`combat:${event.kind}`);
        combat.push(event);
      },
    },
  };
}

describe("NetworkSession: combat (v4)", () => {
  it("sends a shot report ahead of the input that carries its command", () => {
    const { session, sockets } = rig();
    void session.start();
    sockets[0]?.open();
    sockets[0]?.deliver(welcome(4, TOKEN_A));
    const command = session.nextCommand(Button.Fire, 0, 0);
    const shot = report(command.sequence);
    if (shot.type !== ClientMessageType.Shot) throw new Error("not a shot");
    session.reportShot(shot);
    session.flush();
    const types = sent(sockets[0]).map((message) => message.type);
    const shotAt = types.indexOf(ClientMessageType.Shot);
    const inputAt = types.indexOf(ClientMessageType.Input);
    assert.ok(shotAt >= 0 && inputAt > shotAt, `order ${types.join(",")}`);
    assert.deepEqual(sent(sockets[0])[shotAt], shot);
    assert.equal(session.diagnostics().shotsReported, 1);

    // Sent once: the next flush has nothing new to say about it.
    session.nextCommand(0, 0, 0);
    session.flush();
    assert.equal(sent(sockets[0]).filter((message) => message.type === ClientMessageType.Shot).length, 1);
  });

  it("never carries a report over to another connection", () => {
    const { session, sockets, timers } = rig();
    void session.start();
    sockets[0]?.open();
    const early = report(1);
    if (early.type !== ClientMessageType.Shot) throw new Error("not a shot");
    // Before the welcome there is nobody to report to.
    session.reportShot(early);
    sockets[0]?.deliver(welcome(4, TOKEN_A));
    session.nextCommand(Button.Fire, 0, 0);
    session.flush();
    assert.equal(sent(sockets[0]).filter((message) => message.type === ClientMessageType.Shot).length, 0);

    // Held for a flush that never came on this connection.
    session.reportShot(early);
    sockets[0]?.serverCloses(1006);
    timers.advance(RETRY_MS);
    sockets[1]?.open();
    sockets[1]?.deliver(welcome(4, TOKEN_B, WELCOME_FLAG_RESUMED));
    session.nextCommand(Button.Fire, 0, 0);
    session.flush();
    assert.equal(sent(sockets[1]).filter((message) => message.type === ClientMessageType.Shot).length, 0);
  });

  it("hands over combat events in arrival order, and the self block with the local state", () => {
    const { session, sockets } = rig();
    const { listener, heard, selves, combat } = recorder();
    session.setListener(listener);
    void session.start();
    sockets[0]?.open();
    sockets[0]?.deliver(welcome(4, TOKEN_A));
    sockets[0]?.deliver({
      type: ServerMessageType.Combat,
      event: { kind: CombatEventKind.Hit, victimId: 7, damage: 50, zone: 2, killed: false, point: { x: 1, y: 1.5, z: -3 } },
    });
    const dead = snapshot(3, 4, 2, 0);
    if (dead.type !== ServerMessageType.Snapshot) throw new Error("not a snapshot");
    sockets[0]?.deliver({ ...dead, self: { ...dead.self, respawnMs: 2500, magazine: 12 } });
    session.pump();
    assert.deepEqual(heard, ["start:4", `combat:${CombatEventKind.Hit}`, "local:2"]);
    assert.deepEqual(combat[0], { kind: CombatEventKind.Hit, victimId: 7, damage: 50, zone: 2, killed: false, point: { x: 1, y: 1.5, z: -3 } });
    assert.equal(selves[0]?.respawnMs, 2500);
    assert.equal(selves[0]?.magazine, 12);
  });

  it("keeps only the newest local state while its loop is paused, combat or no combat", () => {
    const { session, sockets } = rig();
    const { listener, heard } = recorder();
    session.setListener(listener);
    void session.start();
    sockets[0]?.open();
    sockets[0]?.deliver(welcome(4, TOKEN_A));
    // A fight seen from a background tab: shots between every snapshot.
    for (let tick = 1; tick <= 400; tick++) {
      sockets[0]?.deliver(shotEvent(tick * SNAPSHOT_MS));
      sockets[0]?.deliver(snapshot(tick, 4, tick, tick / 100));
    }
    session.pump();
    assert.deepEqual(
      heard.filter((entry) => entry.startsWith("local")),
      ["local:400"],
    );
    const shots = heard.filter((entry) => entry.startsWith("combat")).length;
    assert.equal(shots, MAX_QUEUED_COMBAT_EVENTS);
    assert.equal(session.diagnostics().droppedCombatEvents, 400 - MAX_QUEUED_COMBAT_EVENTS);
    // The newest are the ones kept, and the local state comes after them.
    assert.equal(heard.at(-1), "local:400");
  });

  it("counts its held events right through a drain with no listener", () => {
    const { session, sockets } = rig();
    void session.start();
    sockets[0]?.open();
    sockets[0]?.deliver(welcome(4, TOKEN_A));
    for (let i = 0; i < 300; i++) sockets[0]?.deliver(shotEvent(i));
    session.pump();
    const { listener, combat } = recorder();
    session.setListener(listener);
    for (let i = 0; i < MAX_QUEUED_COMBAT_EVENTS; i++) sockets[0]?.deliver(shotEvent(1000 + i));
    session.pump();
    assert.equal(combat.length, MAX_QUEUED_COMBAT_EVENTS, "a full queue, none of it dropped");
    assert.equal(session.diagnostics().droppedCombatEvents, 300 - MAX_QUEUED_COMBAT_EVENTS);
  });
});

describe("NetworkSession: resuming its player", () => {
  it("asks for nothing on its first connection, and for its player on the next", () => {
    const { session, sockets, timers } = rig();
    void session.start();
    sockets[0]?.open();
    assert.equal(helloOf(sockets[0]).resumeToken, undefined);
    sockets[0]?.deliver(welcome(4, TOKEN_A));

    // The server gives up on a silent page; the client tries again.
    sockets[0]?.serverCloses(closeCodeFor(ReasonCode.Timeout));
    timers.advance(RETRY_MS);
    sockets[1]?.open();
    assert.deepEqual(helloOf(sockets[1]).resumeToken, TOKEN_A);

    // Resumed: the next connection carries the new token, never the spent one.
    sockets[1]?.deliver(welcome(4, TOKEN_B, WELCOME_FLAG_RESUMED));
    assert.equal(session.diagnostics().resumes, 1);
    assert.equal(session.playerId, 4);
    sockets[1]?.serverCloses(1006);
    timers.advance(RETRY_MS);
    sockets[2]?.open();
    assert.deepEqual(helloOf(sockets[2]).resumeToken, TOKEN_B);
  });

  it("keeps its token across page loads, and forgets it on leaving", () => {
    const store = new MemoryStore();
    const first = rig(store);
    void first.session.start();
    first.sockets[0]?.open();
    first.sockets[0]?.deliver(welcome(4, TOKEN_A));
    assert.deepEqual(store.token, TOKEN_A);

    // A reload: a new page, the same tab's storage.
    const reloaded = rig(store);
    void reloaded.session.start();
    reloaded.sockets[0]?.open();
    assert.deepEqual(helloOf(reloaded.sockets[0]).resumeToken, TOKEN_A);

    reloaded.sockets[0]?.deliver(welcome(4, TOKEN_B, WELCOME_FLAG_RESUMED));
    reloaded.session.stop();
    assert.equal(store.token, null, "a goodbye leaves nothing to resume");
  });

  it("keeps its token when it is stopped without a connection to say goodbye on", () => {
    // A page unloading while its connection is down cannot tell the server it
    // is leaving: its player stays suspended, and only this token claims it.
    const store = new MemoryStore();
    const { session, sockets } = rig(store);
    void session.start();
    sockets[0]?.open();
    sockets[0]?.deliver(welcome(4, TOKEN_A));
    sockets[0]?.serverCloses(closeCodeFor(ReasonCode.Timeout));
    session.stop();
    assert.deepEqual(store.token, TOKEN_A);
    assert.equal(sent(sockets[0]).filter((m) => m.type === ClientMessageType.Leave).length, 0);
  });

  it("forgets its token when it gives up for good", () => {
    const store = new MemoryStore(TOKEN_A);
    const { session, sockets } = rig(store);
    void session.start();
    sockets[0]?.open();
    sockets[0]?.serverCloses(closeCodeFor(ReasonCode.VersionMismatch));
    assert.equal(store.token, null);
  });
});

describe("NetworkSession: a page the browser has put in the background", () => {
  it("keeps the connection alive from arriving snapshots when its timers stop running", () => {
    const { session, sockets, clock } = rig();
    void session.start();
    sockets[0]?.open();
    sockets[0]?.deliver(welcome(4, TOKEN_A));
    const before = pings(sockets[0]);

    // 30 s with no timer run at all — only snapshots arriving, as they still
    // do for a throttled background tab.
    for (let tick = 1; tick <= 600; tick++) {
      clock.advance(SNAPSHOT_MS);
      sockets[0]?.deliver(snapshot(tick, 4, 0, 0));
    }
    const sentWhileThrottled = pings(sockets[0]) - before;
    // At least one a second — far inside the server's 10 s idle timeout...
    assert.ok(sentWhileThrottled >= 30, `${sentWhileThrottled} pings in 30 s`);
    // ...and never more than the timer itself would send.
    assert.ok(sentWhileThrottled <= 30_000 / PING_INTERVAL_MS, `${sentWhileThrottled} pings in 30 s`);
  });

  it("adds nothing while its timers keep time", () => {
    const { session, sockets, timers } = rig();
    void session.start();
    sockets[0]?.open();
    sockets[0]?.deliver(welcome(4, TOKEN_A));
    const before = pings(sockets[0]);
    for (let tick = 1; tick <= 100; tick++) {
      timers.advance(SNAPSHOT_MS);
      sockets[0]?.deliver(snapshot(tick, 4, 0, 0));
    }
    // 5 s of a timer every 500 ms: ten, exactly as before.
    assert.equal(pings(sockets[0]) - before, 5000 / PING_INTERVAL_MS);
  });

  it("hands the game only the newest of the states that arrived while its loop was paused", () => {
    const { session, sockets } = rig();
    const local: { ack: number; x: number }[] = [];
    let starts = 0;
    const listener: NetworkListener = {
      onSessionStart: () => (starts += 1),
      onSessionEnd: () => undefined,
      onPlayerJoin: () => undefined,
      onPlayerLeave: () => undefined,
      onLocalState: (ack: number, state: PlayerSnapshotState) => local.push({ ack, x: state.position.x }),
      onCombat: () => undefined,
    };
    session.setListener(listener);
    void session.start();
    sockets[0]?.open();
    sockets[0]?.deliver(welcome(4, TOKEN_A));
    // An hour in the background would be 72 000 of these.
    for (let tick = 1; tick <= 400; tick++) sockets[0]?.deliver(snapshot(tick, 4, tick, tick / 100));
    session.pump();
    assert.equal(starts, 1);
    assert.deepEqual(local, [{ ack: 400, x: 4 }]);
  });
});

describe("stored resume token", () => {
  class MapStorage implements TokenStorage {
    readonly values = new Map<string, string>();
    broken = false;
    getItem(key: string): string | null {
      if (this.broken) throw new Error("blocked");
      return this.values.get(key) ?? null;
    }
    setItem(key: string, value: string): void {
      if (this.broken) throw new Error("quota");
      this.values.set(key, value);
    }
    removeItem(key: string): void {
      if (this.broken) throw new Error("blocked");
      this.values.delete(key);
    }
  }

  it("round-trips, under a key for its own server only", () => {
    const storage = new MapStorage();
    storedResumeToken(storage, "ws://127.0.0.1:8080/").save(TOKEN_A);
    assert.deepEqual(storedResumeToken(storage, "ws://127.0.0.1:8080/").load(), TOKEN_A);
    assert.equal(storedResumeToken(storage, "ws://127.0.0.1:9090/").load(), null, "not offered to another server");
    storedResumeToken(storage, "ws://127.0.0.1:8080/").clear();
    assert.equal(storedResumeToken(storage, "ws://127.0.0.1:8080/").load(), null);
  });

  it("reads anything that is not exactly a token as none", () => {
    for (const text of [null, "", "00", "zz".repeat(16), "0".repeat(31), "0".repeat(33), "A".repeat(32)]) {
      assert.equal(parseToken(text), null, String(text));
    }
  });

  it("never lets storage that fails stop the game", () => {
    const storage = new MapStorage();
    storage.broken = true;
    const store = storedResumeToken(storage, "ws://127.0.0.1:8080/");
    assert.equal(store.load(), null);
    store.save(TOKEN_A);
    store.clear();
    assert.equal(storedResumeToken(null, "ws://127.0.0.1:8080/").load(), null);
  });
});
