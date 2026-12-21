import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  Button,
  ClientMessageType,
  EntityField,
  IMPLEMENTED_ENTITY_FIELDS,
  INPUT_REDUNDANCY,
  INTERPOLATION_DELAY_MS,
  LIMITS,
  MAX_EXTRAPOLATION_MS,
  MAX_INTERPOLATION_DELAY_MS,
  PREDICTION_HISTORY,
  PROTOCOL_VERSION,
  RECONNECT_INITIAL_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
  ROOM_FULL_RETRY_DELAY_MS,
  ReasonCode,
  SIM_HZ,
  SNAPSHOT_FLAG_FULL,
  SNAPSHOT_HZ,
  ServerMessageType,
  StateFlag,
  closeCodeFor,
  createCharacterSimState,
  createInputCommand,
  decodeClientMessage,
  WeaponStateCode,
  type CharacterSimState,
  type InputCommand,
  type PlayerSnapshotState,
  type ServerMessage,
  type SnapshotMessage,
} from "../../packages/shared/src/index.ts";
import { CommandStream } from "../../packages/client/src/net/CommandStream.ts";
import { Connection } from "../../packages/client/src/net/Connection.ts";
import { EntityInterpolator, PlaybackMode, createRemotePose } from "../../packages/client/src/net/Interpolator.ts";
import { NetClock } from "../../packages/client/src/net/NetClock.ts";
import { RateMeter } from "../../packages/client/src/net/NetStats.ts";
import { Predictor, ReconcileOutcome, type PredictedSimulation } from "../../packages/client/src/net/Predictor.ts";
import { ReconnectPolicy, type CloseInfo } from "../../packages/client/src/net/ReconnectPolicy.ts";
import { SnapshotReceiver } from "../../packages/client/src/net/SnapshotReceiver.ts";
import { parseServerUrl } from "../../packages/client/src/net/browserSocket.ts";
import { Netgraph } from "../../packages/client/src/ui/Netgraph.ts";
import { FakeSocket } from "../fixtures/fakeSocket.ts";
import { FakeTimers } from "../fixtures/fakeTimers.ts";
import { ManualClock } from "../fixtures/manualClock.ts";

/**
 * The client's network modules as pure logic: no socket, no browser, no
 * wall clock. Their behaviour over real sockets against the real server is
 * `tests/integration/netclient.test.ts`.
 */

function close(reason: ReasonCode | null, established = false): CloseInfo {
  return { reason, detail: "", established };
}

describe("ReconnectPolicy", () => {
  it("backs off exponentially from 1 s to a 15 s cap, and restarts once connected", () => {
    const policy = new ReconnectPolicy(() => 0.5); // no jitter
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      const decision = policy.next(close(null));
      assert.ok(decision.retry);
      delays.push(decision.delayMs);
    }
    assert.deepEqual(delays, [1000, 2000, 4000, 8000, 15000, 15000, 15000]);
    assert.equal(delays[0], RECONNECT_INITIAL_DELAY_MS);
    assert.equal(delays[6], RECONNECT_MAX_DELAY_MS);

    policy.established();
    const again = policy.next(close(ReasonCode.ServerShutdown, true));
    assert.ok(again.retry && again.delayMs === 1000);
  });

  it("jitters every delay by at most ±20 %", () => {
    const low = new ReconnectPolicy(() => 0).next(close(null));
    const high = new ReconnectPolicy(() => 0.999999).next(close(null));
    assert.ok(low.retry && high.retry);
    assert.equal(low.delayMs, 800);
    assert.equal(high.delayMs, 1200);
  });

  it("never retries a full room sooner than 5 s", () => {
    const policy = new ReconnectPolicy(() => 0);
    for (let i = 0; i < 3; i++) {
      const decision = policy.next(close(ReasonCode.RoomFull));
      assert.ok(decision.retry);
      assert.ok(decision.delayMs >= ROOM_FULL_RETRY_DELAY_MS, `attempt ${i}: ${decision.delayMs} ms`);
    }
  });

  it("gives up on reasons a retry cannot fix", () => {
    for (const reason of [
      ReasonCode.Normal,
      ReasonCode.VersionMismatch,
      ReasonCode.AuthFailed,
      ReasonCode.Kicked,
      ReasonCode.ProtocolError,
      ReasonCode.UnknownMessage,
      ReasonCode.BadLength,
      ReasonCode.InvalidField,
      ReasonCode.MessageTooLarge,
      ReasonCode.RateLimited,
    ]) {
      assert.equal(new ReconnectPolicy().next(close(reason)).retry, false, `reason ${reason}`);
    }
    for (const reason of [
      null,
      ReasonCode.HandshakeTimeout,
      ReasonCode.Timeout,
      ReasonCode.RoomFull,
      ReasonCode.ServerShutdown,
      ReasonCode.InternalError,
    ]) {
      assert.equal(new ReconnectPolicy().next(close(reason)).retry, true, `reason ${String(reason)}`);
    }
  });
});

describe("NetClock", () => {
  it("smooths round-trip time and its variation", () => {
    const clock = new NetClock();
    clock.onPong(1000, 1100);
    assert.equal(clock.rttMs, 100);
    assert.equal(clock.jitterMs, 50);
    for (let i = 0; i < 100; i++) clock.onPong(2000 + i * 500, 2000 + i * 500 + 60);
    assert.ok(Math.abs(clock.rttMs - 60) < 0.5, `rtt ${clock.rttMs}`);
    assert.ok(clock.jitterMs < 1, `jitter ${clock.jitterMs}`);
  });

  it("plays back two snapshot intervals behind the newest server time, on a steady stream", () => {
    const clock = new NetClock();
    // Snapshots every 50 ms of server time, each arriving 30 ms later.
    let local = 10_000;
    for (let tick = 0; tick < 40; tick++) {
      clock.onSnapshot(tick * 50, local + 30);
      local += 50;
    }
    assert.equal(clock.interpolationDelayMs, INTERPOLATION_DELAY_MS);
    const now = local + 30 - 50;
    // Newest heard of: server 39 × 50 at local now; drawn 100 ms before that.
    assert.equal(clock.playbackTime(now), 39 * 50 - INTERPOLATION_DELAY_MS);
  });

  it("widens the delay with arrival jitter, up to its cap", () => {
    const clock = new NetClock();
    let local = 0;
    for (let tick = 0; tick < 64; tick++) {
      local += 50;
      // Every other snapshot arrives 120 ms late.
      clock.onSnapshot(tick * 50, local + (tick % 2 === 0 ? 0 : 120));
    }
    assert.ok(clock.interpolationDelayMs > INTERPOLATION_DELAY_MS, `delay ${clock.interpolationDelayMs}`);
    assert.ok(clock.interpolationDelayMs <= MAX_INTERPOLATION_DELAY_MS);
  });

  it("never runs playback backwards, and slews rather than jumps for a small change", () => {
    const clock = new NetClock();
    clock.onSnapshot(1000, 0);
    let last = clock.playbackTime(0);
    for (let local = 16; local < 2000; local += 16) {
      // The estimate moves 40 ms earlier part way through.
      if (local === 1008) for (let i = 0; i < 40; i++) clock.onSnapshot(1000 + local - 40, local);
      const now = clock.playbackTime(local);
      assert.ok(now >= last, `went backwards at ${local}: ${now} < ${last}`);
      assert.ok(now - last <= 16 * 1.1 + 1e-9, `jumped at ${local}: ${now - last}`);
      last = now;
    }
  });

  it("starts playback from the first snapshot, however it was asked for before one", () => {
    // A page open for ten minutes joins a server up for one: frames ask for a
    // playback time before any snapshot has said what time it is on the server.
    const clock = new NetClock();
    const pageAge = 600_000;
    const serverAge = 60_000;
    for (let local = pageAge; local < pageAge + 200; local += 16) clock.playbackTime(local);
    let local = pageAge + 200;
    for (let tick = 0; tick < 10; tick++) {
      clock.onSnapshot(serverAge + tick * 50, local + 30);
      local += 50;
    }
    const now = local + 30 - 50;
    const drawn = clock.playbackTime(now);
    assert.equal(drawn, clock.serverNow(now) - clock.interpolationDelayMs);
    assert.equal(drawn, serverAge + 9 * 50 - INTERPOLATION_DELAY_MS);
    // And it runs on from there.
    assert.equal(clock.playbackTime(now + 16), drawn + 16);
  });
});

function entity(playerId: number, x: number, mask = IMPLEMENTED_ENTITY_FIELDS): SnapshotMessage["entities"][number] {
  return {
    playerId,
    fieldMask: mask,
    ...((mask & EntityField.Position) !== 0 ? { position: { x, y: 0, z: 0 } } : {}),
    ...((mask & EntityField.Velocity) !== 0 ? { velocity: { x: 0, y: 0, z: 0 } } : {}),
    ...((mask & EntityField.Yaw) !== 0 ? { yaw: 0 } : {}),
    ...((mask & EntityField.Pitch) !== 0 ? { pitch: 0 } : {}),
    ...((mask & EntityField.StateFlags) !== 0 ? { stateFlags: StateFlag.Grounded } : {}),
    ...((mask & EntityField.Health) !== 0 ? { health: 100 } : {}),
  };
}

function snapshot(tick: number, entities: SnapshotMessage["entities"], baselineTick = 0): SnapshotMessage {
  return {
    type: ServerMessageType.Snapshot,
    tick,
    serverTimeMs: tick * 16,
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

describe("SnapshotReceiver", () => {
  it("rebuilds deltas against acknowledged baselines and acknowledges the newest tick", () => {
    const receiver = new SnapshotReceiver();
    const full = receiver.receive(snapshot(3, [entity(1, 1), entity(2, 2)]));
    assert.ok(full !== null && full.full);
    assert.equal(receiver.ackTick, 3);

    // Player 1 moved; player 2 omitted because unchanged.
    const delta = receiver.receive(snapshot(6, [entity(1, 5, EntityField.Position)], 3));
    assert.ok(delta !== null && !delta.full);
    assert.equal(delta.states.get(1)?.position.x, 5);
    assert.equal(delta.states.get(2)?.position.x, 2);
    assert.equal(receiver.ackTick, 6);
  });

  it("discards a delta whose baseline it never had, then recovers on the next FULL", () => {
    const receiver = new SnapshotReceiver();
    receiver.receive(snapshot(3, [entity(1, 1)]));
    assert.equal(receiver.receive(snapshot(9, [entity(1, 4, EntityField.Position)], 6)), null);
    assert.equal(receiver.stats.missingBaseline, 1);
    assert.equal(receiver.ackTick, 3, "a discarded delta must not be acknowledged");

    const recovered = receiver.receive(snapshot(12, [entity(1, 7)]));
    assert.ok(recovered !== null);
    assert.equal(recovered.states.get(1)?.position.x, 7);
  });

  it("ignores a snapshot no newer than the last applied", () => {
    const receiver = new SnapshotReceiver();
    receiver.receive(snapshot(6, [entity(1, 1)]));
    assert.equal(receiver.receive(snapshot(6, [entity(1, 2)])), null);
    assert.equal(receiver.receive(snapshot(3, [entity(1, 2)])), null);
    assert.equal(receiver.stats.stale, 2);
  });

  it("rejects a delta naming a player with no prior state", () => {
    const receiver = new SnapshotReceiver();
    receiver.receive(snapshot(3, [entity(1, 1)]));
    assert.equal(receiver.receive(snapshot(6, [entity(2, 1, EntityField.Position)], 3)), null);
    assert.equal(receiver.stats.incomplete, 1);
  });
});

describe("CommandStream", () => {
  it("sends each new command with up to INPUT_REDUNDANCY before it, oldest first", () => {
    const stream = new CommandStream();
    assert.equal(stream.flush(0), null, "nothing new, nothing sent");
    for (let i = 0; i < 6; i++) stream.next(Button.Forward, 0, 0);
    const first = stream.flush(4);
    assert.ok(first !== null);
    assert.equal(first.type, ClientMessageType.Input);
    assert.equal(first.ackSnapshotTick, 4);
    assert.deepEqual(first.commands.map((command) => command.sequence), [1, 2, 3, 4, 5, 6]);

    stream.next(0, 0, 0);
    const second = stream.flush(5);
    assert.ok(second !== null);
    // Command 7 is new; 4–6 ride along again in case their message was lost.
    assert.equal(INPUT_REDUNDANCY, 3);
    assert.deepEqual(second.commands.map((command) => command.sequence), [4, 5, 6, 7]);
  });

  it("never exceeds the wire's command limit", () => {
    const stream = new CommandStream();
    for (let i = 0; i < 20; i++) stream.next(0, 0, 0);
    const message = stream.flush(0);
    assert.ok(message !== null);
    assert.equal(message.commands.length, LIMITS.commandCountMax);
    assert.equal(message.commands.at(-1)?.sequence, 20);
    assert.equal(stream.droppedCommands, 20 - LIMITS.commandCountMax);
  });

  it("quantises yaw and pitch exactly as the wire does", () => {
    const stream = new CommandStream();
    const command = stream.next(0, 1.2345678, -0.3456789);
    assert.deepEqual(command, createInputCommand(1, 0, 1.2345678, -0.3456789));
  });
});

/** A one-dimensional stand-in for the motor: each command moves x by `buttons`. */
class LineSimulation implements PredictedSimulation {
  readonly state: CharacterSimState = createCharacterSimState({ x: 0, y: 0, z: 0 });
  placed = 0;
  settled = 0;
  apply(command: InputCommand): void {
    this.state.position.x += command.buttons;
    this.state.velocity.x = command.buttons;
    this.state.grounded = true;
  }
  placeAtState(): void {
    this.placed += 1;
  }
  settleBetweenTicks(): void {
    this.settled += 1;
  }
}

function server(x: number, vx: number): Parameters<Predictor["reconcile"]>[1] {
  return { position: { x, y: 0, z: 0 }, velocity: { x: vx, y: 0, z: 0 }, yaw: 0, grounded: true, crouching: false };
}

function predictTicks(predictor: Predictor, simulation: LineSimulation, from: number, to: number, step = 1): void {
  for (let sequence = from; sequence <= to; sequence++) {
    const command = createInputCommand(sequence, step, 0, 0);
    simulation.apply(command);
    predictor.record(command, simulation.state);
  }
}

describe("Predictor", () => {
  it("confirms a prediction the server agrees with, without touching the simulation", () => {
    const predictor = new Predictor();
    const simulation = new LineSimulation();
    predictTicks(predictor, simulation, 1, 10);
    assert.equal(predictor.reconcile(4, server(4, 1), simulation), ReconcileOutcome.Confirmed);
    assert.equal(simulation.state.position.x, 10);
    assert.equal(simulation.placed, 0);
    assert.equal(predictor.stats.pending, 6);
    assert.equal(predictor.reconcile(4, server(4, 1), simulation), ReconcileOutcome.None, "same ack twice");
  });

  it("rewinds to the server's state and replays every later command", () => {
    const predictor = new Predictor();
    const simulation = new LineSimulation();
    predictTicks(predictor, simulation, 1, 10);
    // The server says that after command 4 the player was at 2, not 4.
    assert.equal(predictor.reconcile(4, server(2, 1), simulation), ReconcileOutcome.Corrected);
    assert.equal(simulation.state.position.x, 8, "2 plus commands 5–10");
    assert.equal(simulation.placed, 1);
    assert.equal(simulation.settled, 6, "one settle per replayed tick");
    assert.equal(predictor.stats.replayed, 6);
    assert.equal(predictor.stats.lastError, 2);

    // The history was rewritten too: the next ack agrees with the replay.
    assert.equal(predictor.reconcile(7, server(5, 1), simulation), ReconcileOutcome.Confirmed);
  });

  it("treats a velocity disagreement as a misprediction even at the right position", () => {
    const predictor = new Predictor();
    const simulation = new LineSimulation();
    predictTicks(predictor, simulation, 1, 3);
    assert.equal(predictor.reconcile(3, server(3, 0), simulation), ReconcileOutcome.Corrected);
  });

  it("takes the server's state outright when the acknowledged command is no longer held", () => {
    const predictor = new Predictor();
    const simulation = new LineSimulation();
    predictTicks(predictor, simulation, 1, PREDICTION_HISTORY + 50);
    assert.equal(predictor.stats.pending, PREDICTION_HISTORY);
    assert.equal(predictor.reconcile(10, server(-3, 0), simulation), ReconcileOutcome.Reset);
    assert.equal(simulation.state.position.x, -3);
    assert.equal(predictor.stats.pending, 0);
  });
});

function state(x: number, vx = 0, flags = StateFlag.Grounded, yaw = 0): PlayerSnapshotState {
  return { playerId: 2, position: { x, y: 0, z: 0 }, velocity: { x: vx, y: 0, z: 0 }, yaw, pitch: 0, stateFlags: flags, health: 100 };
}

describe("EntityInterpolator", () => {
  it("interpolates between the two states either side of the playback time", () => {
    const interpolator = new EntityInterpolator();
    interpolator.push(100, state(0));
    interpolator.push(150, state(1));
    interpolator.push(200, state(3));
    const pose = createRemotePose();
    assert.ok(interpolator.sample(175, pose));
    assert.equal(pose.mode, PlaybackMode.Interpolate);
    assert.equal(pose.position.x, 2);
  });

  it("turns the short way round through ±π", () => {
    const interpolator = new EntityInterpolator();
    interpolator.push(0, state(0, 0, StateFlag.Grounded, Math.PI - 0.1));
    interpolator.push(100, state(0, 0, StateFlag.Grounded, -Math.PI + 0.1));
    const pose = createRemotePose();
    interpolator.sample(50, pose);
    assert.ok(Math.abs(Math.abs(pose.yaw) - Math.PI) < 1e-9, `yaw ${pose.yaw}`);
  });

  it("extrapolates briefly past the newest state, then holds", () => {
    const interpolator = new EntityInterpolator();
    interpolator.push(0, state(0, 2));
    interpolator.push(50, state(0.1, 2));
    const pose = createRemotePose();
    interpolator.sample(100, pose);
    assert.equal(pose.mode, PlaybackMode.Extrapolate);
    assert.ok(Math.abs(pose.position.x - 0.2) < 1e-9);
    interpolator.sample(50 + MAX_EXTRAPOLATION_MS + 500, pose);
    assert.equal(pose.mode, PlaybackMode.Hold);
    assert.ok(Math.abs(pose.position.x - (0.1 + (2 * MAX_EXTRAPOLATION_MS) / 1000)) < 1e-9, "capped");
  });

  it("does not sink a grounded player by extrapolating its downward velocity", () => {
    const interpolator = new EntityInterpolator();
    const grounded = { ...state(0), velocity: { x: 0, y: -2, z: 0 } };
    interpolator.push(0, grounded);
    const pose = createRemotePose();
    interpolator.sample(80, pose);
    assert.equal(pose.position.y, 0);
  });

  it("does not blend across a teleport", () => {
    const interpolator = new EntityInterpolator();
    interpolator.push(0, state(0));
    interpolator.push(50, state(20));
    const pose = createRemotePose();
    interpolator.sample(25, pose);
    assert.ok(pose.position.x === 0 || pose.position.x === 20, `blended to ${pose.position.x}`);
  });

  it("has nothing to draw before the first state", () => {
    assert.equal(new EntityInterpolator().sample(0, createRemotePose()), false);
  });

  it("never blends health: it takes the nearer state's, as it does the flags", () => {
    const interpolator = new EntityInterpolator();
    interpolator.push(0, { ...state(0), health: 50 });
    interpolator.push(50, { ...state(1), health: 0 });
    const pose = createRemotePose();
    interpolator.sample(20, pose);
    assert.equal(pose.health, 50);
    interpolator.sample(30, pose);
    assert.equal(pose.health, 0);
    // Extrapolating and holding carry the newest.
    interpolator.sample(500, pose);
    assert.equal(pose.health, 0);
  });
});

describe("RateMeter", () => {
  it("measures bytes and messages over the last second", () => {
    const meter = new RateMeter();
    for (let t = 0; t < 2000; t += 50) meter.record(100, t);
    assert.equal(meter.bytesPerSecond(1950), 2000);
    assert.equal(meter.messagesPerSecond(1950), 20);
    assert.equal(meter.bytesPerSecond(5000), 0);
    assert.equal(meter.totalBytes, 4000);
  });
});

function welcome(overrides: Partial<{ protocolVersion: number; simHz: number }> = {}): ServerMessage {
  return {
    type: ServerMessageType.Welcome,
    protocolVersion: overrides.protocolVersion ?? PROTOCOL_VERSION,
    playerId: 3,
    serverTimeMs: 0,
    currentTick: 0,
    simHz: overrides.simHz ?? SIM_HZ,
    snapshotHz: SNAPSHOT_HZ,
    mapId: "MAP01",
    flags: 0,
    resumeToken: new Uint8Array(16).fill(7),
  };
}

function connect(): {
  socket: FakeSocket;
  clock: ManualClock;
  timers: FakeTimers;
  closes: CloseInfo[];
  welcomes: number[];
} {
  const socket = new FakeSocket();
  const clock = new ManualClock(0);
  const timers = new FakeTimers(clock);
  const closes: CloseInfo[] = [];
  const welcomes: number[] = [];
  new Connection("ws://localhost:1", "alpha", () => socket, timers, () => clock.now(), {
    onWelcome: (message) => welcomes.push(message.playerId),
    onMessage: () => undefined,
    onClose: (info) => closes.push(info),
  });
  return { socket, clock, timers, closes, welcomes };
}

describe("Connection", () => {
  it("says hello on open and reports the welcome", () => {
    const { socket, welcomes } = connect();
    assert.equal(socket.binaryType, "arraybuffer");
    socket.open();
    const hello = socket.sent[0];
    assert.ok(hello !== undefined);
    const decoded = decodeClientMessage(hello);
    assert.ok(decoded.ok && decoded.message.type === ClientMessageType.Hello);
    assert.equal(decoded.message.idToken, "alpha");
    socket.deliver(welcome());
    assert.deepEqual(welcomes, [3]);
  });

  it("carries the server's refusal reason through to the close", () => {
    const { socket, closes } = connect();
    socket.open();
    socket.deliver({ type: ServerMessageType.Reject, reasonCode: ReasonCode.RoomFull, detail: "room is full" });
    socket.serverCloses(closeCodeFor(ReasonCode.RoomFull));
    assert.deepEqual(closes, [{ reason: ReasonCode.RoomFull, detail: "room is full", established: false }]);
  });

  it("ends the session on a protocol version it does not speak", () => {
    const { socket, closes, welcomes } = connect();
    socket.open();
    socket.deliver(welcome({ protocolVersion: PROTOCOL_VERSION + 1 }));
    assert.deepEqual(welcomes, []);
    assert.equal(closes[0]?.reason, ReasonCode.VersionMismatch);
    assert.equal(socket.closedWith, closeCodeFor(ReasonCode.VersionMismatch));
  });

  it("ends the session on a server that runs other tick rates", () => {
    const { socket, closes } = connect();
    socket.open();
    socket.deliver(welcome({ simHz: 30 }));
    assert.equal(closes[0]?.reason, ReasonCode.VersionMismatch);
  });

  it("refuses an undecodable frame rather than reading part of it", () => {
    const { socket, closes } = connect();
    socket.open();
    socket.deliver(welcome());
    socket.onmessage?.({ data: new Uint8Array([0x83, 1, 2]).buffer });
    assert.equal(closes[0]?.reason, ReasonCode.BadLength);
    assert.equal(closes[0]?.established, true);
  });

  it("gives up on a server that never welcomes it", () => {
    const { socket, timers, closes } = connect();
    socket.open();
    timers.advance(4999);
    assert.equal(closes.length, 0);
    timers.advance(1);
    assert.equal(closes[0]?.reason, ReasonCode.HandshakeTimeout);
  });

  it("does not blame the server for time the page itself was frozen", () => {
    const { socket, clock, timers, closes, welcomes } = connect();
    socket.open();
    // The page stalls for 8 s, running nothing; when it wakes, the overdue
    // timeout runs before the welcome that arrived meanwhile.
    clock.advance(8000);
    timers.advance(0);
    socket.deliver(welcome());
    timers.advance(5000);
    assert.deepEqual(closes, []);
    assert.deepEqual(welcomes, [3]);
  });

  it("still gives up on a silent server after a stall, once the page is awake", () => {
    const { socket, clock, timers, closes } = connect();
    socket.open();
    clock.advance(8000);
    timers.advance(0);
    assert.equal(closes.length, 0, "a late timeout is not the server's fault");
    timers.advance(999);
    assert.equal(closes.length, 0);
    timers.advance(1);
    assert.equal(closes[0]?.reason, ReasonCode.HandshakeTimeout);
  });

  it("reports a dropped transport as having no reason", () => {
    const { socket, closes } = connect();
    socket.open();
    socket.deliver(welcome());
    socket.serverCloses(1006);
    assert.deepEqual(closes, [{ reason: null, detail: "transport closed (1006)", established: true }]);
  });
});

describe("parseServerUrl", () => {
  it("accepts a WebSocket URL on this machine", () => {
    assert.equal(parseServerUrl("ws://localhost:8080").port, "8080");
    assert.equal(parseServerUrl("ws://127.0.0.1:8080").hostname, "127.0.0.1");
    assert.equal(parseServerUrl("wss://[::1]:8443").hostname, "[::1]");
  });

  it("refuses another host, so a link cannot send a token elsewhere", () => {
    assert.throws(() => parseServerUrl("ws://example.com:8080"), /this machine/);
    assert.throws(() => parseServerUrl("ws://192.168.1.5:8080"), /this machine/);
    assert.throws(() => parseServerUrl("ws://localhost.example.com"), /this machine/);
  });

  it("refuses anything that is not a WebSocket URL", () => {
    assert.throws(() => parseServerUrl("http://localhost:8080"), /ws:\/\//);
    assert.throws(() => parseServerUrl("not a url"), /not a URL/);
  });
});

describe("Netgraph", () => {
  it("lists player names as plain text", () => {
    const text = Netgraph.format({
      net: {
        status: "connected",
        statusDetail: "",
        playerId: 1,
        mapId: "MAP01",
        connections: 1,
        resumes: 0,
        reconnectAttempts: 0,
        nextAttemptInMs: 0,
        rttMs: 12,
        latestRttMs: 12,
        jitterMs: 1,
        snapshotJitterMs: 0,
        interpolationDelayMs: 100,
        bytesInPerSecond: 2048,
        bytesOutPerSecond: 1024,
        snapshotsPerSecond: 20,
        inputsPerSecond: 60,
        totalBytesIn: 0,
        totalBytesOut: 0,
        snapshots: { received: 0, full: 0, deltas: 0, missingBaseline: 0, incomplete: 0, stale: 0 },
        ackTick: 0,
        latestSequence: 0,
        droppedCommands: 0,
        shotsReported: 0,
        droppedCombatEvents: 0,
        players: [
          { id: 1, name: "alpha", local: true },
          { id: 2, name: "<b>bold</b>", local: false },
        ],
      },
      prediction: { confirmed: 0, corrected: 0, resets: 0, replayed: 0, lastError: 0, worstError: 0, pending: 0 },
      playback: { interpolate: 1, extrapolate: 0, hold: 0 },
      correctionOffset: 0,
    });
    assert.match(text, /rtt 12 ms/);
    assert.match(text, /in 2\.0 kB\/s/);
    assert.match(text, / {2}1 {2}alpha {2}\(you\)/);
    assert.ok(text.includes("<b>bold</b>"), "the name appears verbatim");
  });
});
