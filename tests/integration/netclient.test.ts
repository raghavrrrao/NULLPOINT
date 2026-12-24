import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";

import {
  ASSAULT_RIFLE,
  Button,
  FULL_ENTITY_BYTES,
  LIMITS,
  MAP01_GAMEPLAY,
  MAX_PLAYERS_PER_ROOM,
  ROOM_FULL_RETRY_DELAY_MS,
  SIM_DT,
  SNAPSHOT_HEADER_BYTES,
  SNAPSHOT_HZ,
  createLogger,
  type CombatEvent,
  type PlayerSnapshotState,
} from "../../packages/shared/src/index.ts";
import { LocalPrediction, LocalStateResult, MotorSimulation } from "../../packages/client/src/net/LocalPrediction.ts";
import { NetStatus, NetworkSession, type NetworkListener } from "../../packages/client/src/net/NetworkSession.ts";
import { createRemotePose } from "../../packages/client/src/net/Interpolator.ts";
import { CharacterMotor } from "../../packages/client/src/physics/CharacterMotor.ts";
import { PhysicsWorld } from "../../packages/client/src/physics/PhysicsWorld.ts";
import { addMapColliders } from "../../packages/client/src/world/mapColliders.ts";
import type { SocketFactory, SocketLike } from "../../packages/client/src/net/Connection.ts";
import { GameServer, IDLE_TIMEOUT_MS } from "../../packages/server/src/net/gameServer.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";
import { FakeTimers } from "../fixtures/fakeTimers.ts";
import { ManualClock } from "../fixtures/manualClock.ts";
import { wsSocket } from "../fixtures/wsSocket.ts";

/**
 * The browser client's network stack — session, prediction, reconciliation,
 * interpolation, reconnection — against the real server over real sockets.
 *
 * Only rendering is absent: every module here is the one the browser runs. The
 * client's Rapier world is built by the client's own code from the shared map,
 * exactly as in the browser.
 *
 * One `ManualClock` is the time for both the server and the clients, and the
 * clients' timers are driven from it (`CLAUDE.md` §9). A test advances time in
 * snapshot-sized steps and then waits for the resulting snapshot to arrive; it
 * never sleeps for a duration.
 */

const log = createLogger("bandwidth");
const SNAPSHOT_MS = 1000 / SNAPSHOT_HZ;
const TICKS_PER_SNAPSHOT = 3;
const AIM = ASSAULT_RIFLE.aimMoveSpeedMultiplier;

let clock: ManualClock;
let timers: FakeTimers;
let world: ServerWorld;
let server: GameServer;
let port = 0;
const clients: NetClient[] = [];

/** Resolves once `condition` holds; fails rather than hangs if it never does. */
async function until(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/**
 * What a browser does to a page it freezes — a background tab after five
 * minutes, a discarded one — at the only place the server can see it: the
 * page sends nothing, and what arrives waits, unhandled, until it thaws.
 */
class Freezer {
  frozen = false;
  private readonly held: (() => void)[] = [];

  readonly createSocket: SocketFactory = (url) => {
    const inner = wsSocket(url);
    const outer: SocketLike = {
      get binaryType() {
        return inner.binaryType;
      },
      set binaryType(value: string) {
        inner.binaryType = value;
      },
      get readyState() {
        return inner.readyState;
      },
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send: (data) => {
        if (!this.frozen) inner.send(data);
      },
      close: (code, reason) => inner.close(code, reason),
    };
    const handle = (event: () => void): void => {
      if (this.frozen) this.held.push(event);
      else event();
    };
    inner.onopen = (event) => handle(() => outer.onopen?.(event));
    inner.onmessage = (event) => handle(() => outer.onmessage?.(event));
    inner.onclose = (event) => handle(() => outer.onclose?.(event));
    inner.onerror = (event) => handle(() => outer.onerror?.(event));
    return outer;
  };

  /** Everything that arrived while frozen is handled at once, in order — as a thawing page does. */
  thaw(): void {
    this.frozen = false;
    for (const event of this.held.splice(0)) event();
  }
}

/** A headless client: the browser's network modules and motor, no renderer. */
class NetClient implements NetworkListener {
  readonly session: NetworkSession;
  readonly prediction: LocalPrediction;
  readonly events: string[] = [];
  readonly outcomes = new Map<string, number>();
  readonly combat: CombatEvent[] = [];
  lastLocal: { ack: number; state: PlayerSnapshotState } | null = null;
  /** Commands this client has produced, all sessions. */
  commandsMade = 0;

  private readonly physics: PhysicsWorld;
  readonly motor: CharacterMotor;
  private readonly simulation: MotorSimulation;
  private readonly freezer: Freezer | null;

  private constructor(physics: PhysicsWorld, name: string, freezer: Freezer | null) {
    this.physics = physics;
    this.freezer = freezer;
    addMapColliders(physics, MAP01_GAMEPLAY.geometry);
    this.motor = new CharacterMotor(physics, { x: 0, y: 0, z: 0 });
    this.simulation = new MotorSimulation(this.motor, physics, AIM);
    this.prediction = new LocalPrediction(this.simulation);
    this.session = new NetworkSession({
      url: `ws://127.0.0.1:${port}`,
      token: name,
      createSocket: freezer?.createSocket ?? wsSocket,
      timers,
      now: () => clock.now(),
      random: () => 0.5,
    });
    this.session.setListener(this);
  }

  static async create(name: string, freezer: Freezer | null = null): Promise<NetClient> {
    const client = new NetClient(await PhysicsWorld.create(), name, freezer);
    clients.push(client);
    return client;
  }

  /** A frozen page runs neither its loop nor its handlers. */
  get frozen(): boolean {
    return this.freezer?.frozen ?? false;
  }

  count(outcome: string): number {
    return this.outcomes.get(outcome) ?? 0;
  }

  onSessionStart(playerId: number): void {
    this.events.push(`start:${playerId}`);
    this.prediction.sessionStarted();
  }

  onSessionEnd(): void {
    this.events.push("end");
    this.prediction.sessionEnded();
  }

  onPlayerJoin(playerId: number, displayName: string): void {
    this.events.push(`join:${playerId}:${displayName}`);
  }

  onPlayerLeave(playerId: number): void {
    this.events.push(`leave:${playerId}`);
  }

  onLocalState(ack: number, state: PlayerSnapshotState): void {
    this.lastLocal = { ack, state };
    const outcome = this.prediction.localState(ack, state);
    this.outcomes.set(outcome, this.count(outcome) + 1);
  }

  onCombat(event: CombatEvent): void {
    this.combat.push(event);
  }

  /** One fixed tick of the game loop's network path. */
  tick(buttons: number, yaw: number): void {
    this.session.pump();
    if (!this.prediction.spawned) return;
    const command = this.session.nextCommand(buttons, yaw, 0);
    this.commandsMade += 1;
    this.motor.advance(this.simulation.intentFor(command), SIM_DT);
    this.prediction.recorded(command);
    // As the game does in networked play: synced, never stepped.
    this.physics.syncColliders();
  }

  get snapshotsReceived(): number {
    return this.session.diagnostics().snapshots.received;
  }

  dispose(): void {
    this.session.stop();
    this.motor.dispose();
    this.physics.dispose();
  }
}

/**
 * One snapshot interval: every client runs its ticks and sends, the server
 * receives it, time moves on, and the call returns once every connected client
 * has the next snapshot.
 *
 * Waiting for the server to *have* the input is what makes this deterministic:
 * otherwise whether it arrives before the server's ticks depends on how two
 * sockets' I/O happens to interleave.
 */
async function frame(input: ReadonlyMap<NetClient, { buttons: number; yaw: number }> = new Map()): Promise<void> {
  const live = clients.filter((client) => client.session.isEstablished && !client.frozen);
  const before = new Map(live.map((client) => [client, client.snapshotsReceived]));
  const made = (): number => live.reduce((total, client) => total + client.commandsMade, 0);
  const madeBefore = made();
  const acceptedBefore = server.diagnostics.commandsAccepted;
  for (let i = 0; i < TICKS_PER_SNAPSHOT; i++) {
    for (const client of live) {
      // Not driven: no buttons, and looking where the character faces, as a
      // player who is not touching the mouse is.
      const drive = input.get(client) ?? { buttons: 0, yaw: client.motor.state.yaw };
      client.tick(drive.buttons, drive.yaw);
    }
  }
  for (const client of live) client.session.flush();
  const expected = acceptedBefore + made() - madeBefore;
  await until(() => server.diagnostics.commandsAccepted >= expected, "the server to receive this frame's input");
  timers.advance(SNAPSHOT_MS);
  await until(
    () => live.every((client) => !client.session.isEstablished || client.snapshotsReceived > (before.get(client) ?? 0)),
    "the next snapshot",
  );
  for (const client of live) client.session.pump();
}

async function frames(count: number, input?: ReadonlyMap<NetClient, { buttons: number; yaw: number }>): Promise<void> {
  for (let i = 0; i < count; i++) await frame(input);
}

async function startServer(onPort = 0): Promise<void> {
  world = new ServerWorld(MAP01_GAMEPLAY);
  server = new GameServer(world, { port: onPort, devAuth: true, clock });
  port = await server.ready();
  server.start();
}

async function stopServer(): Promise<void> {
  await server.stop();
  world.dispose();
}

async function joined(name: string, freezer: Freezer | null = null): Promise<NetClient> {
  const client = await NetClient.create(name, freezer);
  const welcome = await client.session.start();
  assert.equal(welcome.mapId, MAP01_GAMEPLAY.id);
  // Spawned from the server's first snapshot that carries this player.
  while (!client.prediction.spawned) await frame();
  return client;
}

before(async () => {
  await initPhysics();
  clock = new ManualClock();
  timers = new FakeTimers(clock);
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.dispose();
  await stopServer();
});

after(() => undefined);

describe("network client against the real server", () => {
  it("spawns from the server's state, then predicts with every acknowledgement confirmed", async () => {
    await startServer();
    const a = await joined("alpha");
    assert.deepEqual(a.events.slice(0, 2), [`start:${a.session.playerId}`, `join:${a.session.playerId}:alpha`]);
    assert.equal(a.count(LocalStateResult.Spawned), 1);

    const yaw = a.motor.state.yaw;
    const run = new Map([[a, { buttons: Button.Forward | Button.Sprint, yaw }]]);
    const start = { ...a.motor.state.position };
    await frames(40, run);
    await frames(10);

    const moved = Math.hypot(a.motor.state.position.x - start.x, a.motor.state.position.z - start.z);
    assert.ok(moved > 5, `moved only ${moved.toFixed(2)} m`);

    const stats = a.prediction.stats;
    assert.ok(a.count(LocalStateResult.Confirmed) >= 40, `confirmed ${a.count(LocalStateResult.Confirmed)}`);
    // The shared simulation is deterministic: a client that sends its commands
    // and a server that applies them agree to well within float precision.
    assert.equal(stats.corrected, 0, `corrections: ${stats.corrected}, worst error ${stats.worstError}`);
    assert.equal(stats.resets, 0);
    assert.ok(stats.worstError < 1e-4, `worst error ${stats.worstError}`);

    // Delta compression is in use, and nothing was discarded.
    const snapshots = a.session.diagnostics().snapshots;
    assert.ok(snapshots.deltas > 0, "no delta snapshots");
    assert.equal(snapshots.missingBaseline, 0);
    assert.equal(snapshots.incomplete, 0);
  });

  it("corrects a misprediction by rewinding to the server's state and replaying", async () => {
    await startServer();
    const a = await joined("alpha");
    const run = new Map([[a, { buttons: Button.Forward, yaw: a.motor.state.yaw }]]);
    await frames(10, run);
    assert.equal(a.prediction.stats.corrected, 0);

    // Something the server never saw: the client's character jumps sideways.
    a.motor.state.position.x += 1.5;
    a.motor.placeAtState();
    await frames(12, run);

    const stats = a.prediction.stats;
    assert.equal(stats.corrected, 1, "exactly one correction for one misprediction");
    assert.ok(stats.worstError > 1.4 && stats.worstError < 1.6, `error ${stats.worstError}`);
    // After the replay, prediction agrees with the server again.
    assert.ok(stats.lastError < 1e-4, `still off by ${stats.lastError} m`);
    const last = a.lastLocal;
    assert.ok(last !== null);
    assert.ok(Math.abs(a.motor.state.position.y - last.state.position.y) < 0.5);
  });

  it("shows each client the other's movement, interpolated in the past", async () => {
    await startServer();
    const a = await joined("alpha");
    const b = await joined("bravo");
    await frames(2);

    // Each learned of the other, with its name.
    assert.ok(a.events.includes(`join:${b.session.playerId}:bravo`), a.events.join(","));
    assert.ok(b.events.includes(`join:${a.session.playerId}:alpha`), b.events.join(","));

    const seen = b.session.remotes.get(a.session.playerId);
    assert.ok(seen !== undefined, "bravo has no entry for alpha");
    const pose = createRemotePose();

    b.session.playbackTime();
    await frames(4);
    assert.ok(seen.interpolator.sample(b.session.playbackTime(), pose));
    const from = { ...pose.position };

    await frames(30, new Map([[a, { buttons: Button.Forward, yaw: a.motor.state.yaw }]]));
    await frames(6);
    assert.ok(seen.interpolator.sample(b.session.playbackTime(), pose));
    const travelled = Math.hypot(pose.position.x - from.x, pose.position.z - from.z);
    assert.ok(travelled > 3, `bravo saw alpha move only ${travelled.toFixed(2)} m`);

    // Standing still again, alpha is drawn where alpha really is.
    const gap = Math.hypot(pose.position.x - a.motor.state.position.x, pose.position.z - a.motor.state.position.z);
    assert.ok(gap < 0.05, `drawn ${gap.toFixed(3)} m from the real position`);
  });

  it("delivers hostile names as bounded plain text", async () => {
    await startServer();
    const a = await joined("alpha");
    const hostile = "<img src=x onerror=alert(1)>\u202e\u200bpwned".repeat(3);
    const b = await joined(hostile);
    await frames(2);

    const join = a.events.find((event) => event.startsWith(`join:${b.session.playerId}:`));
    assert.ok(join !== undefined);
    const name = join.slice(`join:${b.session.playerId}:`.length);
    // Markup survives as text — the renderer must never interpret it — while
    // invisible and direction-changing characters are gone and the length is capped.
    assert.ok(name.startsWith("<img src=x onerror=alert(1)>"), name);
    assert.ok(!/[\u202e\u200b]/.test(name), "invisible characters survived");
    assert.ok(new TextEncoder().encode(name).byteLength <= LIMITS.displayNameMaxBytes);
  });

  it("removes a player that leaves from everyone else's view", async () => {
    await startServer();
    const a = await joined("alpha");
    const b = await joined("bravo");
    await frames(2);
    const bId = b.session.playerId;
    assert.ok(a.session.remotes.has(bId));

    b.session.stop();
    await frames(2);
    assert.ok(a.events.includes(`leave:${bId}`), a.events.join(","));
    assert.equal(a.session.remotes.has(bId), false);
    assert.equal(b.session.status, NetStatus.Disconnected);
  });

  it(`admits ${MAX_PLAYERS_PER_ROOM} players and makes the next wait, without a tight retry loop`, async () => {
    await startServer();
    for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) await joined(`p${i}`);

    const extra = await NetClient.create("ninth");
    void extra.session.start();
    await until(() => extra.session.statusDetail.includes("RoomFull"), "a RoomFull refusal");
    assert.equal(extra.session.status, NetStatus.Connecting);
    const wait = extra.session.diagnostics().nextAttemptInMs;
    assert.ok(wait >= ROOM_FULL_RETRY_DELAY_MS, `retrying after only ${wait} ms`);
    assert.equal(server.diagnostics.players, MAX_PLAYERS_PER_ROOM);
  });

  it(`measures snapshot bandwidth with a full room of ${MAX_PLAYERS_PER_ROOM}`, async () => {
    await startServer();
    const room: NetClient[] = [];
    for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) room.push(await joined(`p${i}`));
    await frames(4);

    const totals = (): { bytes: number; sent: number; full: number; fullBytes: number } => {
      const d = server.diagnostics;
      return { bytes: d.totalSnapshotBytes, sent: d.snapshotsSent, full: d.fullSnapshotsSent, fullBytes: d.fullSnapshotBytes };
    };
    // Deltas only: FULL baselines (after each join, and every 5 s) are counted
    // separately, or they would swamp a 19-byte delta in a short window.
    const perSnapshot = (from: ReturnType<typeof totals>, to: ReturnType<typeof totals>): number =>
      (to.bytes - to.fullBytes - (from.bytes - from.fullBytes)) / (to.sent - to.full - (from.sent - from.full));

    const idleFrom = totals();
    await frames(20);
    const idle = perSnapshot(idleFrom, totals());

    // Everyone running and turning: every position and facing changes every
    // tick, and most of the room ends up sliding along the arena's walls.
    const runFrom = totals();
    const yaws = room.map((client) => client.motor.state.yaw);
    for (let frame_ = 0; frame_ < 40; frame_++) {
      const input = new Map(
        room.map((client, i) => {
          yaws[i] = (yaws[i] ?? 0) + 0.05;
          return [client, { buttons: Button.Forward | Button.Sprint, yaw: yaws[i] ?? 0 }];
        }),
      );
      await frame(input);
    }
    const runTo = totals();
    const running = perSnapshot(runFrom, runTo);

    const full = SNAPSHOT_HEADER_BYTES + MAX_PLAYERS_PER_ROOM * FULL_ENTITY_BYTES;
    log.info(
      `${MAX_PLAYERS_PER_ROOM} players, per client: idle ${idle.toFixed(1)} B/snapshot ` +
        `(${((idle * SNAPSHOT_HZ) / 1024).toFixed(2)} kB/s); running ${running.toFixed(1)} B ` +
        `(${((running * SNAPSHOT_HZ) / 1024).toFixed(2)} kB/s); FULL ${full} B ` +
        `(${((full * SNAPSHOT_HZ) / 1024).toFixed(2)} kB/s); FULL share while running ` +
        `${(((runTo.full - runFrom.full) / (runTo.sent - runFrom.sent)) * 100).toFixed(1)} %`,
    );
    // Nobody moving: deltas carry no entities at all.
    assert.equal(idle, SNAPSHOT_HEADER_BYTES);
    // Moving: below the FULL worst case, which a delta can never exceed.
    assert.ok(running < full, `${running} B per snapshot`);
    for (const client of room) assert.equal(client.prediction.stats.corrected, 0);
  });

  it("does not join a server running a different map from the one it built", async () => {
    await startServer();
    // The browser client builds its world before it connects, so the server's
    // map must be the one it already has.
    const session = new NetworkSession({
      url: `ws://127.0.0.1:${port}`,
      token: "wrong-map",
      createSocket: wsSocket,
      timers,
      now: () => clock.now(),
      random: () => 0.5,
      mapId: "TRAINING",
    });
    await assert.rejects(session.start(), /MAP01/);
    assert.equal(session.status, NetStatus.Disconnected);
    assert.match(session.statusDetail, /server runs map MAP01/);
    assert.equal(session.diagnostics().nextAttemptInMs, 0, "a different map is not retried");
    // It left rather than lingering as a player who will never move.
    await until(() => server.diagnostics.players === 0, "the server to see it leave");
    session.stop();
  });

  it("takes back its own player, where it stood, after the server gives up on a frozen page", async () => {
    await startServer();
    const freezer = new Freezer();
    const a = await joined("alpha", freezer);
    const b = await joined("bravo");
    const id = a.session.playerId;
    assert.ok(id !== null);
    // Walk out from the spawn, then stand still.
    await frames(15, new Map([[a, { buttons: Button.Forward, yaw: a.motor.state.yaw }]]));
    await frames(10);
    const stood = a.lastLocal?.state.position;
    assert.ok(stood !== undefined);

    const seenBefore = b.events.length;
    freezer.frozen = true;
    await frames(Math.ceil((IDLE_TIMEOUT_MS + 2000) / SNAPSHOT_MS));
    assert.equal(server.diagnostics.suspended, 1, "the silent player is kept, not removed");

    freezer.thaw();
    await until(() => {
      a.session.pump();
      return a.events.includes("end");
    }, "the thawed page to learn it was dropped");
    timers.advance(a.session.diagnostics().nextAttemptInMs);
    await until(() => a.session.status === NetStatus.Connected, "the reconnect");
    while (!a.prediction.spawned) await frame();

    assert.equal(a.session.playerId, id, "the same player");
    assert.equal(a.session.diagnostics().resumes, 1);
    assert.equal(server.diagnostics.suspended, 0);
    const back = a.motor.state.position;
    const moved = Math.hypot(back.x - stood.x, back.y - stood.y, back.z - stood.z);
    assert.ok(moved < 0.05, `back ${moved.toFixed(3)} m from where it stood, not at a spawn`);
    // Nobody else saw it go or come back.
    assert.deepEqual(
      b.events.slice(seenBefore).filter((event) => event === `leave:${id}` || event.startsWith(`join:${id}:`)),
      [],
    );

    // And it plays on: commands from a fresh sequence, nothing stale replayed.
    await frames(10, new Map([[a, { buttons: Button.Forward, yaw: a.motor.state.yaw }]]));
    const after = a.lastLocal?.state.position;
    assert.ok(after !== undefined && Math.hypot(after.x - stood.x, after.z - stood.z) > 0.5, "walks again");
    assert.equal(a.session.status, NetStatus.Connected);
  });

  it("reconnects after the server restarts, as a new player, and spawns again", async () => {
    await startServer();
    const a = await joined("alpha");
    const firstPort = port;

    await stopServer();
    // Events reach the listener only through `pump`, on the game's loop.
    await until(() => {
      a.session.pump();
      return a.events.includes("end");
    }, "the session to end");
    assert.equal(a.session.status, NetStatus.Reconnecting);
    assert.equal(a.prediction.spawned, false);

    await startServer(firstPort);
    const retry = a.session.diagnostics().nextAttemptInMs;
    assert.ok(retry > 0 && retry <= 1200, `first retry in ${retry} ms`);
    timers.advance(retry);
    await until(() => a.session.status === NetStatus.Connected, "the reconnect");
    while (!a.prediction.spawned) await frame();

    assert.equal(a.events.filter((event) => event.startsWith("start:")).length, 2);
    assert.equal(a.session.diagnostics().connections, 2);
    // A fresh server's snapshots are acknowledged from scratch, not from the
    // old server's tick numbers — which this server would refuse as the future.
    await frames(5, new Map([[a, { buttons: Button.Forward, yaw: a.motor.state.yaw }]]));
    assert.equal(a.session.status, NetStatus.Connected);
    assert.equal(a.prediction.stats.corrected, 0);
  });
});
