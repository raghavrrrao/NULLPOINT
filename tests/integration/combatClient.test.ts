import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";

import {
  ASSAULT_RIFLE,
  Button,
  ClientMessageType,
  CombatEventKind,
  HITBOX_CONFIG,
  MAX_PLAYERS_PER_ROOM,
  SIM_DT,
  SNAPSHOT_HZ,
  ServerMessageType,
  ShotOutcome,
  WeaponState,
  nominalCameraOffset,
  type CombatEvent,
  type PlayerSnapshotState,
  type SelfState,
} from "../../packages/shared/src/index.ts";
import type { SocketFactory, SocketLike } from "../../packages/client/src/net/Connection.ts";
import { createRemotePose } from "../../packages/client/src/net/Interpolator.ts";
import { LocalPrediction, LocalStateResult, MotorSimulation } from "../../packages/client/src/net/LocalPrediction.ts";
import { NetworkSession, type NetworkListener } from "../../packages/client/src/net/NetworkSession.ts";
import { WeaponPrediction, type PredictedShot } from "../../packages/client/src/net/WeaponPrediction.ts";
import { CharacterMotor } from "../../packages/client/src/physics/CharacterMotor.ts";
import { PhysicsWorld } from "../../packages/client/src/physics/PhysicsWorld.ts";
import { addMapColliders } from "../../packages/client/src/world/mapColliders.ts";
import { GameServer } from "../../packages/server/src/net/gameServer.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";
import { CHEST, RANGE, aimAt, above } from "../fixtures/combatRange.ts";
import { FakeTimers } from "../fixtures/fakeTimers.ts";
import { ManualClock } from "../fixtures/manualClock.ts";
import { wsSocket } from "../fixtures/wsSocket.ts";

/**
 * The client's half of combat against the real server, over real sockets: the
 * predicted weapon, the shot reports, and a dead player's prediction.
 *
 * Every module here is the browser's — `NetworkSession`, `WeaponPrediction`,
 * `LocalPrediction` — driven per tick in the order `NetworkPlay` drives them.
 * Only `NetworkCombat`'s drawing is absent. One `ManualClock` is the time for
 * server and clients; a test advances a snapshot at a time and waits for the
 * result, never for a duration (`CLAUDE.md` §9).
 */

const SNAPSHOT_MS = 1000 / SNAPSHOT_HZ;
const TICKS_PER_SNAPSHOT = 3;

let clock: ManualClock;
let timers: FakeTimers;
let world: ServerWorld;
let server: GameServer;
let port = 0;
const clients: CombatClient[] = [];

/**
 * Waits for `condition`, always giving the sockets a turn first: a frame with
 * nobody established yet would otherwise never let a held welcome through.
 */
async function until(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  do {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  } while (!condition());
}

/**
 * Latency on the way down: everything the server sends reaches the client
 * `delayMs` of the shared clock after it arrived. The half of a round trip
 * that decides how far behind the server the shooter sees; the server's rewind
 * for a shot is the same whichever way the delay is split.
 */
class Lag {
  readonly delayMs: number;
  /** Snapshots that have arrived on the socket, handed over or not. */
  snapshots = 0;
  private readonly held: { readonly at: number; readonly deliver: () => void }[] = [];

  constructor(delayMs: number) {
    this.delayMs = delayMs;
  }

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
      send: (data) => inner.send(data),
      close: (code, reason) => inner.close(code, reason),
    };
    inner.onopen = (event) => outer.onopen?.(event);
    inner.onmessage = (event) => {
      const data = event.data;
      // The client asks for ArrayBuffers; a Buffer is a Uint8Array.
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data instanceof Uint8Array ? data : null;
      if (bytes !== null && bytes[0] === ServerMessageType.Snapshot) this.snapshots += 1;
      this.held.push({ at: clock.now(), deliver: () => outer.onmessage?.(event) });
    };
    inner.onclose = (event) => outer.onclose?.(event);
    inner.onerror = (event) => outer.onerror?.(event);
    return outer;
  };

  /** Hands over, in order, everything that has waited out the delay. */
  release(): void {
    const now = clock.now();
    while (this.held.length > 0 && now - (this.held[0]?.at ?? now) >= this.delayMs) this.held.shift()?.deliver();
  }
}

interface Drive {
  readonly buttons: number;
  readonly yaw: number;
  readonly pitch: number;
}

class CombatClient implements NetworkListener {
  readonly session: NetworkSession;
  readonly prediction: LocalPrediction;
  readonly weapon = new WeaponPrediction();
  readonly motor: CharacterMotor;
  readonly combat: CombatEvent[] = [];
  readonly outcomes: string[] = [];
  self: SelfState | null = null;
  state: PlayerSnapshotState | null = null;
  commandsMade = 0;
  reports = 0;
  /** Snapshots that brought this player's death, and their respawn. */
  deaths = 0;
  respawns = 0;
  /** Respawns that put the player somewhere other than where they lay. */
  respawnsElsewhere = 0;
  /** Movement corrections on the snapshot that brought a death, and a respawn. */
  deathCorrections = 0;
  respawnCorrections = 0;
  /** Movement corrections on any other snapshot, by acknowledged command. */
  readonly unexplained: number[] = [];
  /** The server time this client draws others at, taken once a frame as the game does. */
  viewTimeMs = 0;
  private readonly lag: Lag | null;
  private readonly physics: PhysicsWorld;
  private readonly simulation: MotorSimulation;
  private readonly fired: PredictedShot[] = [];

  private constructor(physics: PhysicsWorld, name: string, lag: Lag | null) {
    this.physics = physics;
    this.lag = lag;
    addMapColliders(physics, RANGE.geometry);
    this.motor = new CharacterMotor(physics, { x: 0, y: 0, z: 0 });
    this.simulation = new MotorSimulation(this.motor, physics, ASSAULT_RIFLE.aimMoveSpeedMultiplier);
    this.prediction = new LocalPrediction(this.simulation);
    this.session = new NetworkSession({
      url: `ws://127.0.0.1:${port}`,
      token: name,
      createSocket: lag?.createSocket ?? wsSocket,
      timers,
      now: () => clock.now(),
      random: () => 0.5,
    });
    this.session.setListener(this);
  }

  static async join(name: string, lag: Lag | null = null): Promise<CombatClient> {
    const client = new CombatClient(await PhysicsWorld.create(), name, lag);
    clients.push(client);
    // Behind a lag the welcome waits for frames to release it.
    const started = client.session.start();
    while (!client.prediction.spawned) await frame();
    await started;
    return client;
  }

  /** Snapshots on the wire, whether or not the lag has handed them over yet. */
  get arrived(): number {
    return this.lag?.snapshots ?? this.snapshotsReceived;
  }

  /** What a rendered frame does first: take what has arrived, and the time to draw others at. */
  beginFrame(): void {
    this.lag?.release();
    this.session.pump();
    this.viewTimeMs = this.session.playbackTime();
  }

  get dead(): boolean {
    return this.weapon.dead;
  }

  corrections(from = 0): number {
    return this.outcomes.slice(from).filter((outcome) => outcome === LocalStateResult.Corrected).length;
  }

  onSessionStart(): void {
    this.prediction.sessionStarted();
    this.weapon.reset();
  }

  onSessionEnd(): void {
    this.prediction.sessionEnded();
  }

  onPlayerJoin(): void {}

  onPlayerLeave(): void {}

  onLocalState(ack: number, state: PlayerSnapshotState, self: SelfState): void {
    const wasDead = (this.self?.respawnMs ?? 0) > 0;
    const respawned = wasDead && self.respawnMs === 0;
    const died = !wasDead && self.respawnMs > 0;
    if (died) this.deaths += 1;
    if (respawned) {
      this.respawns += 1;
      const lay = this.state?.position;
      if (lay === undefined || Math.hypot(lay.x - state.position.x, lay.y - state.position.y, lay.z - state.position.z) > 0.01) {
        this.respawnsElsewhere += 1;
      }
    }
    this.self = self;
    this.state = state;
    // As `NetworkPlay`: the weapon first, so the replay knows who was dead.
    this.weapon.reconcile(ack, self);
    this.simulation.dead = this.weapon.dead;
    const outcome = this.prediction.localState(ack, state);
    this.outcomes.push(outcome);
    // Combat moves the player where no prediction could only twice: a death
    // between snapshots stops them mid-stride, and a respawn moves them
    // (`NETWORK_PROTOCOL.md` §4.2.2). Any other correction is a parity fault.
    if (outcome === LocalStateResult.Corrected) {
      if (respawned) this.respawnCorrections += 1;
      else if (died) this.deathCorrections += 1;
      else this.unexplained.push(ack);
    }
  }

  onCombat(event: CombatEvent): void {
    this.combat.push(event);
  }

  /** One fixed tick of `NetworkPlay.predict`, the camera unobstructed. */
  tick(drive: Drive): void {
    this.session.pump();
    if (!this.prediction.spawned) return;
    const command = this.session.nextCommand(drive.buttons, drive.yaw, drive.pitch);
    this.commandsMade += 1;
    this.simulation.dead = this.weapon.dead;
    this.motor.advance(this.simulation.intentFor(command), SIM_DT);
    this.prediction.recorded(command);
    this.fired.length = 0;
    this.weapon.predict(command, this.fired);
    for (const shot of this.fired) {
      this.session.reportShot({
        type: ClientMessageType.Shot,
        sequence: command.sequence,
        shotIndex: shot.shotIndex,
        viewTimeMs: Math.max(0, Math.floor(this.viewTimeMs)),
        cameraOffset: nominalCameraOffset(command.yaw, command.pitch, shot.aiming, { x: 0, y: 0, z: 0 }),
      });
      this.reports += 1;
    }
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

/** What a client does over a frame: the same every tick, or tick by tick (0 first). */
type FrameDrive = Drive | ((tick: number) => Drive);

/** One snapshot interval, the server holding every client's input before it ticks. */
async function frame(input: ReadonlyMap<CombatClient, FrameDrive> = new Map()): Promise<void> {
  for (const client of clients) client.beginFrame();
  const live = clients.filter((client) => client.session.isEstablished);
  const before = new Map(live.map((client) => [client, client.arrived]));
  const made = (): number => live.reduce((total, client) => total + client.commandsMade, 0);
  const madeBefore = made();
  const acceptedBefore = server.diagnostics.commandsAccepted;
  for (let i = 0; i < TICKS_PER_SNAPSHOT; i++) {
    for (const client of live) {
      const drive = input.get(client);
      client.tick(
        typeof drive === "function" ? drive(i) : (drive ?? { buttons: 0, yaw: client.motor.state.yaw, pitch: 0 }),
      );
    }
  }
  for (const client of live) client.session.flush();
  // Reports go ahead of the input on the same socket, so they are in too.
  const expected = acceptedBefore + made() - madeBefore;
  await until(() => server.diagnostics.commandsAccepted >= expected, "the server to receive this frame's input");
  timers.advance(SNAPSHOT_MS);
  await until(
    () => live.every((client) => client.arrived > (before.get(client) ?? 0)),
    "the next snapshot",
  );
  for (const client of clients) {
    client.beginFrame();
  }
}

/** Alpha's look at bravo's chest, from where both stand now. */
function lookAt(shooter: CombatClient, target: CombatClient): { yaw: number; pitch: number } {
  return aimAt(shooter.motor.state.position, above(target.motor.state.position, CHEST));
}

before(async () => {
  await initPhysics();
  clock = new ManualClock();
  timers = new FakeTimers(clock);
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.dispose();
  await server.stop();
  world.dispose();
});

after(() => undefined);

async function startServer(): Promise<void> {
  world = new ServerWorld(RANGE);
  server = new GameServer(world, { port: 0, devAuth: true, clock, resumeGraceMs: 0 });
  port = await server.ready();
  server.start();
}

describe("client combat against the real server", () => {
  it("predicts the server's weapon through a magazine and a reload, every shot reported", async () => {
    await startServer();
    const alpha = await CombatClient.join("alpha");
    const bravo = await CombatClient.join("bravo");
    const look = lookAt(alpha, bravo);
    const fire = new Map([[alpha, { buttons: Button.Fire | Button.Aim, ...look }]]);

    // Comfortably more than a magazine's worth at 700 rounds a minute.
    const magazineSeconds = ASSAULT_RIFLE.magazineSize * (60 / ASSAULT_RIFLE.fireRateRpm);
    for (let i = 0; i < Math.ceil((magazineSeconds * 1000) / SNAPSHOT_MS) + 10; i++) await frame(fire);
    assert.equal(alpha.weapon.runtime.magazine, 0, "the magazine ran dry");
    assert.equal(alpha.self?.magazine, 0, "and the server agrees");

    await frame(new Map([[alpha, { buttons: Button.Reload, ...look }]]));
    assert.equal(alpha.weapon.runtime.state, WeaponState.Reloading);
    const reloadFrames = Math.ceil((ASSAULT_RIFLE.reloadSeconds * 1000) / SNAPSHOT_MS) + 4;
    for (let i = 0; i < reloadFrames; i++) await frame();

    assert.equal(alpha.self?.magazine, ASSAULT_RIFLE.magazineSize);
    assert.equal(alpha.self?.reserve, ASSAULT_RIFLE.reserveAmmo - ASSAULT_RIFLE.magazineSize);
    assert.equal(alpha.weapon.runtime.magazine, ASSAULT_RIFLE.magazineSize);
    assert.equal(alpha.weapon.runtime.shotsFired, ASSAULT_RIFLE.magazineSize);
    const stats = alpha.weapon.stats;
    assert.equal(stats.corrected, 0, "no snapshot changed the predicted weapon");
    assert.ok(stats.confirmed > 50, `${stats.confirmed} confirmed`);

    const combat = server.combatDiagnostics;
    assert.equal(alpha.reports, ASSAULT_RIFLE.magazineSize);
    assert.equal(combat.reportsUsed, alpha.reports, "every report found its shot");
    assert.equal(combat.shotsWithoutReport, 0);
    assert.equal(combat.reportsDiscarded, 0);
    assert.ok(alpha.combat.some((e) => e.kind === CombatEventKind.Hit && e.victimId === bravo.session.playerId));
  });

  /** What a client was told of `shooter`'s shots. */
  const shotsBy = (shooter: CombatClient, toldTo: CombatClient) =>
    toldTo.combat.flatMap((e) => (e.kind === CombatEventKind.Shot && e.shooterId === shooter.session.playerId ? [e] : []));
  const DOWN = { yaw: Math.PI / 2, pitch: 0.4 };

  it("tells the shooter where each of their shots stopped, as it tells everyone, and of none it did not fire", async () => {
    await startServer();
    const alpha = await CombatClient.join("alpha");
    const bravo = await CombatClient.join("bravo");
    const burst = async (look: { yaw: number; pitch: number }): Promise<void> => {
      for (let i = 0; i < 6; i++) await frame(new Map([[alpha, { buttons: Button.Fire | Button.Aim, ...look }]]));
      for (let i = 0; i < 4; i++) await frame(new Map([[alpha, { buttons: Button.Aim, ...look }]]));
    };

    await burst(DOWN);
    const atFloor = shotsBy(alpha, alpha);
    assert.ok(atFloor.length >= 3 && atFloor.length === alpha.reports, `${atFloor.length} told of, ${alpha.reports} fired`);
    for (const { outcome, end } of atFloor) {
      assert.equal(outcome, ShotOutcome.World);
      assert.ok(Math.abs(end.y) < 0.01, "on the floor");
    }
    await burst(lookAt(alpha, bravo));
    assert.ok(shotsBy(alpha, alpha).some(({ outcome }) => outcome === ShotOutcome.Player), "bravo was hit");
    assert.deepEqual(shotsBy(alpha, alpha), shotsBy(alpha, bravo), "both are told the same");

    // Shots the server never fires: the page thinks it has rounds left.
    while (alpha.self?.magazine !== 0) await burst(DOWN);
    const [told, reports] = [shotsBy(alpha, alpha).length, alpha.reports];
    alpha.weapon.runtime.magazine = 5;
    await burst(DOWN);
    assert.ok(alpha.reports > reports, "the page fired");
    assert.equal(shotsBy(alpha, alpha).length, told, "and was told of nothing");
  });

  it("tells a shooter whose position it corrects where the shot went from where they really were", async () => {
    await startServer();
    const alpha = await CombatClient.join("alpha");
    const bravo = await CombatClient.join("bravo");
    const tap = new Map([[alpha, (tick: number): Drive => ({ buttons: Button.Aim | (tick === 0 ? Button.Fire : 0), ...DOWN })]]);
    const shoot = async (): Promise<void> => {
      await frame(tap);
      for (let i = 0; i < 6; i++) await frame();
    };
    await shoot();
    const MOVED = 1.5;
    alpha.motor.state.position.x += MOVED;
    alpha.motor.placeAtState();
    await shoot();
    assert.ok(alpha.corrections() > 0, "the page was put back");
    const [first, second] = shotsBy(alpha, alpha);
    assert.ok(first !== undefined && second !== undefined);
    const apart = Math.hypot(second.end.x - first.end.x, second.end.z - first.end.z);
    assert.ok(apart < MOVED / 3, `${apart} m from the shot before, not the ${MOVED} the page was out by`);
    assert.deepEqual(shotsBy(alpha, alpha), shotsBy(alpha, bravo));
  });

  it("predicts a dead player as the server runs them: released, until the respawn moves them", async () => {
    await startServer();
    const alpha = await CombatClient.join("alpha");
    const bravo = await CombatClient.join("bravo");
    const look = lookAt(alpha, bravo);
    const fire = new Map([[alpha, { buttons: Button.Fire | Button.Aim, ...look }]]);
    for (let i = 0; i < 60 && !bravo.dead; i++) await frame(fire);
    assert.ok(bravo.dead, "bravo was killed");
    assert.equal(bravo.state?.health, 0);
    assert.ok((bravo.self?.respawnMs ?? 0) > 0);

    // Dead, bravo's client goes on sending Forward. The server releases every
    // button; so must the prediction, or each snapshot corrects it.
    const fell = { ...bravo.motor.state.position };
    const outcomesAtDeath = bravo.outcomes.length;
    const run = { buttons: Button.Forward | Button.Sprint, yaw: bravo.motor.state.yaw, pitch: 0 };
    let deadFrames = 0;
    let lastDead = { ...fell };
    while (bravo.dead && deadFrames < 100) {
      await frame(new Map([[bravo, run]]));
      if (!bravo.dead) break;
      deadFrames += 1;
      lastDead = { ...bravo.motor.state.position };
    }
    assert.ok(deadFrames >= 50, `dead for ${deadFrames} snapshots`);
    assert.ok(!bravo.dead, "respawned");

    // Every snapshot while dead confirmed the released prediction; only the
    // respawn itself may move the player.
    const whileDead = bravo.outcomes.slice(outcomesAtDeath, -1);
    assert.equal(whileDead.filter((o) => o === LocalStateResult.Corrected).length, 0, whileDead.join(","));
    const respawn = bravo.combat.find((e) => e.kind === CombatEventKind.Respawn && e.playerId === bravo.session.playerId);
    assert.ok(respawn?.kind === CombatEventKind.Respawn);
    assert.equal(bravo.state?.health, 100);
    assert.equal(bravo.self?.magazine, ASSAULT_RIFLE.magazineSize);
    assert.ok(Math.hypot(lastDead.x - fell.x, lastDead.z - fell.z) < 1e-3, "a dead player goes nowhere, Forward or not");
    // At most a tick or two of running between the respawn and the snapshot.
    const offSpawn = Math.hypot(bravo.motor.state.position.x - respawn.position.x, bravo.motor.state.position.z - respawn.position.z);
    assert.ok(offSpawn < 0.25, `${offSpawn.toFixed(3)} m from where the server respawned them`);
    // Alive again, Forward moves bravo once more, confirmed as before.
    const corrected = bravo.corrections();
    const from = { ...bravo.motor.state.position };
    for (let i = 0; i < 10; i++) await frame(new Map([[bravo, run]]));
    assert.ok(Math.hypot(bravo.motor.state.position.x - from.x, bravo.motor.state.position.z - from.z) > 1, "running again");
    assert.equal(bravo.corrections(), corrected, "and predicted without correction");
  });

  it("predicts a respawn on any tick of a snapshot interval on from the snapshot that brings it", async () => {
    await startServer();
    const alpha = await CombatClient.join("alpha");
    const bravo = await CombatClient.join("bravo");
    // Crouched where they are shot: the capsule a corpse keeps is not the one a respawn stands in.
    const still = (): Drive => ({ buttons: Button.Crouch, yaw: bravo.motor.state.yaw, pitch: 0 });
    const run = (to = Button.Left): Drive => ({ buttons: to | Button.Sprint, yaw: bravo.motor.state.yaw, pitch: 0 });
    const kills = (): number => alpha.combat.filter((e) => e.kind === CombatEventKind.Hit && e.killed).length;

    // The fatal shot on each tick of a snapshot interval in turn, so that one
    // respawn falls on the tick a snapshot is taken: that snapshot then holds
    // the respawn and none of the commands after it.
    for (let tick = 0; tick < TICKS_PER_SNAPSHOT; tick++) {
      // Away from the spawn, to stand still where the shots can find them.
      for (let i = 0; i < 6; i++) await frame(new Map([[bravo, run()]]));
      for (let hit = 0; hit < 3; hit++) {
        await frame(new Map([[alpha, { buttons: Button.Fire | Button.Aim, ...lookAt(alpha, bravo) }], [bravo, still()]]));
        await frame(new Map([[alpha, { buttons: Button.Aim, ...lookAt(alpha, bravo) }], [bravo, still()]]));
      }
      const look = lookAt(alpha, bravo);
      const fatal = (i: number): Drive => ({ buttons: Button.Aim | (i === tick ? Button.Fire : 0), ...look });
      // Bravo holds a run from the fatal shot to well past their respawn.
      const respawnsBefore = bravo.respawns;
      await frame(new Map<CombatClient, FrameDrive>([[alpha, fatal], [bravo, run()]]));
      const hits = alpha.combat.filter((e) => e.kind === CombatEventKind.Hit).slice(-4);
      assert.equal(kills(), tick + 1, `the shot on tick ${tick} killed: ${JSON.stringify(hits)}, ${JSON.stringify(server.combatDiagnostics)}`);
      for (let i = 0; i < 80 && bravo.respawns === respawnsBefore; i++) await frame(new Map([[bravo, run()]]));
      assert.equal(bravo.respawns, respawnsBefore + 1, "respawned");
      // There and back, so every round is shot from the same range.
      for (let i = 0; i < 20; i++) await frame(new Map([[bravo, run(i < 10 ? Button.Left : Button.Right)]]));
    }

    assert.deepEqual(bravo.unexplained, [], `corrected at acks ${bravo.unexplained.join(", ")}`);
    assert.equal(bravo.respawnCorrections, bravo.respawnsElsewhere);
    assert.equal(bravo.respawnsElsewhere, TICKS_PER_SNAPSHOT, "each respawn moved them");
  });

  it("hits a running target where the shooter's client draws it, 150 ms behind the server", async () => {
    await startServer();
    const lag = new Lag(150);
    const alpha = await CombatClient.join("alpha", lag);
    const bravo = await CombatClient.join("bravo");
    const bravoId = bravo.session.playerId;
    // Bravo sprints across alpha's line of fire, and keeps going.
    const run = { buttons: Button.Right | Button.Sprint, yaw: bravo.motor.state.yaw, pitch: 0 };
    for (let i = 0; i < 15; i++) await frame(new Map([[bravo, run]]));

    const pose = createRemotePose();
    let lead = Number.POSITIVE_INFINITY;
    const trace: string[] = [];
    const rounds = 3;
    for (let round = 0; round < rounds; round++) {
      // Aimed where alpha draws bravo this frame, as a player aims at the screen.
      const drawn = alpha.session.remotes.get(bravoId);
      assert.ok(drawn !== undefined && drawn.interpolator.sample(alpha.viewTimeMs, pose), "alpha draws bravo");
      const look = aimAt(alpha.motor.state.position, above(pose.position, CHEST));
      const truth = bravo.motor.state.position;
      lead = Math.min(lead, Math.hypot(truth.x - pose.position.x, truth.z - pose.position.z));
      trace.push(
        `drawn (${pose.position.x.toFixed(2)}, ${pose.position.z.toFixed(2)}) at ${alpha.viewTimeMs.toFixed(0)} ms,` +
          ` really (${truth.x.toFixed(2)}, ${truth.z.toFixed(2)}) at ${clock.now()} ms`,
      );
      await frame(new Map([[alpha, { buttons: Button.Fire | Button.Aim, ...look }], [bravo, run]]));
      // Released, so the next round is a fresh press.
      await frame(new Map([[alpha, { buttons: Button.Aim, ...look }], [bravo, run]]));
    }
    for (let i = 0; i < 8; i++) await frame(new Map([[bravo, run]]));

    // Bravo really stood more than a body's width from where alpha drew them,
    // so a shot at the drawing passes clear of where they were: only the rewind
    // can make these hits.
    assert.ok(
      lead > 2 * HITBOX_CONFIG.bodyRadius,
      `bravo ran only ${lead.toFixed(2)} m ahead of where alpha drew them: ${trace.join("; ")}`,
    );
    const hits = alpha.combat.filter((e) => e.kind === CombatEventKind.Hit && e.victimId === bravoId);
    assert.equal(hits.length, rounds, `${hits.length} of ${rounds} rounds hit`);
    const combat = server.combatDiagnostics;
    assert.equal(combat.reportsUsed, rounds);
    assert.equal(combat.shotsHit, rounds);
    assert.equal(bravo.state?.health, 100 - 25 * rounds);
  });

  it("predicts a full room's movement exactly with combat running, but for each respawn", async () => {
    await startServer();
    const room: CombatClient[] = [];
    for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) room.push(await CombatClient.join(`p${i}`));
    const [target, ...shooters] = room;
    assert.ok(target !== undefined);

    // The target stands; everyone else circles it in both directions, walking,
    // sprinting and crouching, holding 4–8 m off, and fires in bursts. Crossfire
    // hits shooters too. The target dies in every burst and respawns 3 s on.
    const strafes = [Button.Left | Button.Sprint, Button.Right, Button.Left | Button.Crouch, Button.Right | Button.Sprint];
    for (let f = 0; f < 200; f++) {
      const input = new Map<CombatClient, Drive>();
      shooters.forEach((shooter, i) => {
        const at = target.motor.state.position;
        const from = shooter.motor.state.position;
        const distance = Math.hypot(at.x - from.x, at.z - from.z);
        const range = distance > 8 ? Button.Forward : distance < 4 ? Button.Back : 0;
        const strafe = strafes[(Math.floor(f / 20) + i) % strafes.length] ?? 0;
        const firing = f % 60 < 8 ? Button.Fire | Button.Aim : 0;
        input.set(shooter, { buttons: strafe | range | firing, ...aimAt(from, above(at, CHEST)) });
      });
      await frame(input);
    }
    for (let i = 0; i < 6; i++) await frame();

    const combat = server.combatDiagnostics;
    const respawns = room.reduce((total, client) => total + client.respawns, 0);
    assert.ok(combat.kills >= 3 && respawns >= 2, `${combat.kills} kills, ${respawns} respawns`);
    assert.ok(combat.shotsHit > 20 && combat.reportsUsed > 100, JSON.stringify(combat));
    for (const [i, client] of room.entries()) {
      assert.deepEqual(client.unexplained, [], `p${i} corrected at acks ${client.unexplained.join(", ")}`);
      // A respawn onto the spot where the player lay moves nothing to correct.
      assert.equal(
        client.respawnCorrections,
        client.respawnsElsewhere,
        `p${i}: ${client.respawns} respawns, ${client.respawnsElsewhere} elsewhere`,
      );
      assert.ok(client.deathCorrections <= client.deaths, `p${i}: ${client.deathCorrections} at ${client.deaths} deaths`);
      // The weapon can only have been wrong about the commands sent between a
      // death or respawn on the server and the snapshot that told the client.
      const weapon = client.weapon.stats.corrected;
      assert.ok(weapon <= client.deaths + client.respawns, `p${i}: ${weapon} weapon corrections`);
    }
  });
});
