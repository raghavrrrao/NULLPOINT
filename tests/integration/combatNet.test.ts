import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { WebSocket } from "ws";

import {
  Button,
  ClientMessageType,
  CombatEventKind,
  HitZone,
  PROTOCOL_VERSION,
  SNAPSHOT_HZ,
  ServerMessageType,
  ShotOutcome,
  createInputCommand,
  decodeServerMessage,
  encodeClientMessage,
  nominalCameraOffset,
  type CombatEvent,
  type ServerMessage,
  type SnapshotMessage,
  type Vec3,
} from "../../packages/shared/src/index.ts";
import { GameServer } from "../../packages/server/src/net/gameServer.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";
import { CHEST, RANGE, aimAt, above } from "../fixtures/combatRange.ts";
import { ManualClock } from "../fixtures/manualClock.ts";

/**
 * Combat over a real WebSocket, against a real `GameServer`: a shot report and
 * a command go in, and `S_COMBAT` comes back to exactly the players §5.7 names,
 * ahead of the snapshot that carries the new health.
 *
 * Time is a `ManualClock`; a test knows the server has run when the snapshot
 * that results arrives. Nothing sleeps on the wall clock.
 */

const SNAPSHOT_MS = 1000 / SNAPSHOT_HZ;

let world: ServerWorld;
let server: GameServer;
let clock: ManualClock;
let port = 0;

class Client {
  readonly socket: WebSocket;
  readonly messages: ServerMessage[] = [];
  playerId = 0;
  private sequence = 0;
  private waiters: Array<() => void> = [];

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.binaryType = "nodebuffer";
    socket.on("message", (data: Buffer) => {
      const result = decodeServerMessage(new Uint8Array(data));
      if (!result.ok) throw new Error(`server sent an undecodable frame: ${result.detail}`);
      this.messages.push(result.message);
      if (result.message.type === ServerMessageType.Welcome) this.playerId = result.message.playerId;
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  static async join(name: string): Promise<Client> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    const client = new Client(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    client.send(encodeClientMessage({ type: ClientMessageType.Hello, protocolVersion: PROTOCOL_VERSION, idToken: name }));
    await client.until(() => client.playerId !== 0);
    return client;
  }

  send(bytes: Uint8Array): void {
    this.socket.send(bytes, { binary: true });
  }

  get nextSequence(): number {
    return this.sequence + 1;
  }

  command(buttons: number, yaw: number, pitch: number): void {
    this.sequence += 1;
    const command = createInputCommand(this.sequence, buttons, yaw, pitch);
    this.send(encodeClientMessage({ type: ClientMessageType.Input, ackSnapshotTick: 0, commands: [command] }));
  }

  get snapshots(): SnapshotMessage[] {
    return this.messages.filter((m): m is SnapshotMessage => m.type === ServerMessageType.Snapshot);
  }

  combat(): CombatEvent[] {
    return this.messages.flatMap((m) => (m.type === ServerMessageType.Combat ? [m.event] : []));
  }

  /** Resolves once `condition` holds, checking after every message. */
  async until(condition: () => boolean): Promise<void> {
    for (let i = 0; i < 1000 && !condition(); i++) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    assert.ok(condition(), "condition never held");
  }

  async dispose(): Promise<void> {
    if (this.socket.readyState !== this.socket.OPEN) return;
    const closed = new Promise<void>((resolve) => this.socket.once("close", () => resolve()));
    this.socket.close();
    await closed;
  }
}

/** Advances one snapshot interval and waits until `client` has its snapshot. */
async function advance(client: Client): Promise<SnapshotMessage> {
  const before = client.snapshots.length;
  clock.advance(SNAPSHOT_MS);
  await client.until(() => client.snapshots.length > before);
  const latest = client.snapshots.at(-1);
  assert.ok(latest !== undefined);
  return latest;
}

function feetOf(snapshot: SnapshotMessage, playerId: number): Vec3 {
  const position = snapshot.entities.find((e) => e.playerId === playerId)?.position;
  assert.ok(position !== undefined, `player ${playerId} in a FULL snapshot`);
  return position;
}

before(async () => {
  await initPhysics();
  world = new ServerWorld(RANGE);
  clock = new ManualClock();
  server = new GameServer(world, { port: 0, devAuth: true, clock, resumeGraceMs: 0 });
  port = await server.ready();
  server.start();
});

after(async () => {
  await server.stop();
  world.dispose();
});

describe("S_COMBAT over a socket", () => {
  it("tells the shooter of the hit, the victim of the damage, and everyone of the shot", async () => {
    const alpha = await Client.join("alpha");
    const bravo = await Client.join("bravo");
    const watcher = await Client.join("watcher");
    try {
      const start = await advance(alpha);
      const from = feetOf(start, alpha.playerId);
      const look = aimAt(from, above(feetOf(start, bravo.playerId), CHEST));

      // The report first, then the command it describes (§4.5).
      const wire = createInputCommand(0, 0, look.yaw, look.pitch);
      alpha.send(
        encodeClientMessage({
          type: ClientMessageType.Shot,
          sequence: alpha.nextSequence,
          shotIndex: 0,
          viewTimeMs: start.serverTimeMs,
          cameraOffset: nominalCameraOffset(wire.yaw, wire.pitch, true, { x: 0, y: 0, z: 0 }),
        }),
      );
      alpha.command(Button.Fire | Button.Aim, look.yaw, look.pitch);
      const damagedAt = (): number =>
        bravo.messages.findIndex((m) => m.type === ServerMessageType.Combat && m.event.kind === CombatEventKind.Damaged);
      for (let i = 0; i < 10 && damagedAt() < 0; i++) await advance(bravo);
      // Each client reads its own socket: the victim having its frame says
      // nothing about whether the shooter has read theirs yet.
      await alpha.until(() => alpha.combat().length > 1);

      const hit = alpha.combat().find((e) => e.kind === CombatEventKind.Hit);
      assert.ok(hit?.kind === CombatEventKind.Hit);
      assert.deepEqual(hit, { kind: CombatEventKind.Hit, victimId: bravo.playerId, damage: 25, zone: HitZone.Body, killed: false, point: hit.point });
      const damaged = bravo.combat().find((e) => e.kind === CombatEventKind.Damaged);
      assert.ok(damaged?.kind === CombatEventKind.Damaged);
      assert.equal(damaged.attackerId, alpha.playerId);
      assert.equal(damaged.health, 75);

      await watcher.until(() => watcher.combat().length > 0);
      for (const observer of [alpha, bravo, watcher]) {
        const shot = observer.combat().find((e) => e.kind === CombatEventKind.Shot);
        assert.ok(shot?.kind === CombatEventKind.Shot, "everyone is told of the shot, the shooter too");
        assert.equal(shot.shooterId, alpha.playerId);
        assert.equal(shot.outcome, ShotOutcome.Player);
        assert.deepEqual(shot.end, hit.point, "everyone is told the same place");
      }
      assert.deepEqual(
        alpha.combat().map((e) => e.kind),
        [CombatEventKind.Shot, CombatEventKind.Hit],
        "the shooter is told of the shot, then of the hit, and nothing else",
      );
      assert.deepEqual(
        watcher.combat().map((e) => e.kind),
        [CombatEventKind.Shot],
        "a bystander is told of the shot alone",
      );

      // The event comes ahead of the snapshot of the same tick, which carries the health.
      const firstWounded = bravo.messages.findIndex(
        (m) =>
          m.type === ServerMessageType.Snapshot &&
          m.entities.some((e) => e.playerId === bravo.playerId && e.health === 75),
      );
      assert.ok(damagedAt() >= 0 && firstWounded > damagedAt(), "S_COMBAT before the snapshot it explains");
    } finally {
      await Promise.all([alpha.dispose(), bravo.dispose(), watcher.dispose()]);
    }
  });
});
