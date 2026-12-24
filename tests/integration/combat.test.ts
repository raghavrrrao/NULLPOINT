import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import {
  ASSAULT_RIFLE,
  Button,
  ClientMessageType,
  CombatEventKind,
  HITBOX_CONFIG,
  HitZone,
  MAX_HEALTH,
  MAX_REWIND_MS,
  PLAYER_CONFIG,
  RESPAWN_DELAY_MS,
  RESPAWN_DELAY_TICKS,
  SIM_HZ,
  ShotOutcome,
  WeaponStateCode,
  angleDelta,
  createInputCommand,
  nominalCameraOffset,
  type CombatEvent,
  type EntityState,
  type GameplayMap,
  type ShotReportMessage,
  type SnapshotMessage,
  type Vec3,
} from "../../packages/shared/src/index.ts";
import { deliversTo, type OutgoingCombatEvent } from "../../packages/server/src/combat/CombatSystem.ts";
import { Room } from "../../packages/server/src/rooms/Room.ts";
import type { ServerPlayer } from "../../packages/server/src/sim/ServerPlayer.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";
import { CHEST, RANGE, WALLED, aimAt, above, type Look } from "../fixtures/combatRange.ts";

/**
 * Combat as the room runs it, tick by tick with no transport: what the server
 * decides about shots, damage, death and respawn, and what it tells whom
 * (`NETWORK_PROTOCOL.md` §4.2.2, §4.5, §5.3, §5.7).
 *
 * Every outcome here comes from commands alone — buttons and a look direction —
 * plus the optional camera report a client sends with a shot. Nothing in a
 * test hands the server a hit.
 */

let world: ServerWorld | undefined;

before(async () => {
  await initPhysics();
});

after(() => world?.dispose());

/** A room and two players driven one command each per tick. */
class Rig {
  readonly room: Room;
  readonly alpha: ServerPlayer;
  readonly bravo: ServerPlayer;
  readonly events: OutgoingCombatEvent[] = [];
  /** Server time of each snapshot tick, and where bravo stood then. */
  readonly bravoAt = new Map<number, Vec3>();
  /** The same, with how bravo was moving and facing. */
  readonly bravoMotionAt = new Map<number, { readonly velocity: Vec3; readonly yaw: number }>();
  latest = new Map<number, SnapshotMessage>();
  tick = 0;
  timeMs = 0;

  private readonly sequences = new Map<number, number>();
  private readonly looks = new Map<number, Look>();

  constructor(map: GameplayMap) {
    world?.dispose();
    world = new ServerWorld(map);
    this.room = new Room(world);
    this.alpha = this.room.addPlayer("alpha");
    this.bravo = this.room.addPlayer("bravo");
    for (const player of [this.alpha, this.bravo]) {
      this.sequences.set(player.playerId, 0);
      this.looks.set(player.playerId, { yaw: player.state.yaw, pitch: 0 });
    }
  }

  look(player: ServerPlayer, look: Look): void {
    this.looks.set(player.playerId, look);
  }

  /** The sequence `player`'s next command will carry. */
  nextSequence(player: ServerPlayer): number {
    return (this.sequences.get(player.playerId) ?? 0) + 1;
  }

  /** One tick: a command for each player (buttons as given, else none), then a snapshot if one is due. */
  step(buttons: ReadonlyMap<ServerPlayer, number> = new Map()): void {
    for (const player of [this.alpha, this.bravo]) {
      const sequence = this.nextSequence(player);
      this.sequences.set(player.playerId, sequence);
      const look = this.looks.get(player.playerId) ?? { yaw: 0, pitch: 0 };
      const command = createInputCommand(sequence, buttons.get(player) ?? 0, look.yaw, look.pitch);
      this.room.enqueueInput(player.playerId, [command]);
    }
    this.tick += 1;
    this.timeMs = Math.floor((this.tick * 1000) / SIM_HZ);
    this.room.tickOnce(this.timeMs);
    this.events.push(...this.room.drainCombatEvents());
    if (this.room.shouldSnapshot()) {
      this.latest = this.room.buildSnapshots(this.timeMs, this.timeMs);
      this.bravoAt.set(this.timeMs, { ...this.bravo.state.position });
      this.bravoMotionAt.set(this.timeMs, { velocity: { ...this.bravo.state.velocity }, yaw: this.bravo.state.yaw });
    }
  }

  steps(count: number, buttons: ReadonlyMap<ServerPlayer, number> = new Map()): void {
    for (let i = 0; i < count; i++) this.step(buttons);
  }

  /** One aimed round from `shooter`, then enough commands for the rifle to be ready again. */
  fire(shooter: ServerPlayer): void {
    this.step(new Map([[shooter, Button.Fire | Button.Aim]]));
    this.steps(6, new Map([[shooter, Button.Aim]]));
  }

  /** Every event `player` was sent, oldest first. */
  received(player: ServerPlayer): CombatEvent[] {
    return this.events.filter((outgoing) => deliversTo(outgoing.to, player.playerId)).map((outgoing) => outgoing.event);
  }

  /** The events of one kind `player` was sent, oldest first. */
  eventsFor<K extends CombatEventKind>(player: ServerPlayer, kind: K): Extract<CombatEvent, { kind: K }>[] {
    return this.received(player).filter((event): event is Extract<CombatEvent, { kind: K }> => event.kind === kind);
  }

  /** The newest snapshot `recipient` was sent. Steps idle ticks until one is due. */
  snapshot(recipient: ServerPlayer): SnapshotMessage {
    const tick = this.tick;
    while (this.latestTick() <= tick) this.step();
    const message = this.latest.get(recipient.playerId);
    assert.ok(message !== undefined, `no snapshot for ${recipient.displayName}`);
    return message;
  }

  private latestTick(): number {
    return this.latest.values().next().value?.tick ?? -1;
  }
}

function entity(message: SnapshotMessage, player: ServerPlayer): EntityState {
  const found = message.entities.find((candidate) => candidate.playerId === player.playerId);
  assert.ok(found !== undefined, `no entity for ${player.displayName}`);
  return found;
}

function healthOf(rig: Rig, player: ServerPlayer): number {
  const health = entity(rig.snapshot(player), player).health;
  assert.ok(health !== undefined, "a FULL snapshot carries health");
  return health;
}

function only<K extends CombatEventKind>(rig: Rig, player: ServerPlayer, kind: K): Extract<CombatEvent, { kind: K }> {
  const matching = rig.eventsFor(player, kind);
  assert.equal(matching.length, 1, `expected exactly one event of kind ${kind}, got ${matching.length}`);
  const [event] = matching;
  assert.ok(event !== undefined);
  return event;
}

function report(sequence: number, viewTimeMs: number, cameraOffset: Vec3): ShotReportMessage {
  return { type: ClientMessageType.Shot, sequence, shotIndex: 0, viewTimeMs, cameraOffset };
}

describe("hits", () => {
  it("costs 25 for a body shot and 50 for a headshot, and tells each side what it needs", () => {
    const rig = new Rig(RANGE);
    const { alpha, bravo } = rig;
    rig.look(alpha, aimAt(alpha.state.position, above(bravo.state.position, CHEST)));
    rig.step(new Map([[alpha, Button.Fire | Button.Aim]]));
    // Where alpha fired from: a standing player's feet move by fractions of a
    // millimetre afterwards, as the controller snaps them to the ground.
    const firedFrom = { ...alpha.state.position };
    rig.steps(6, new Map([[alpha, Button.Aim]]));

    const hit = only(rig, alpha, CombatEventKind.Hit);
    // Where it struck is what everyone else is told in the SHOT: on bravo's
    // body, at the height alpha aimed at.
    const { end } = only(rig, bravo, CombatEventKind.Shot);
    assert.deepEqual(hit, {
      kind: CombatEventKind.Hit,
      victimId: bravo.playerId,
      damage: 25,
      zone: HitZone.Body,
      killed: false,
      point: end,
    });
    const { x, y, z } = bravo.state.position;
    assert.ok(Math.hypot(hit.point.x - x, hit.point.z - z) <= HITBOX_CONFIG.bodyRadius + 0.02, "on the body");
    assert.ok(Math.abs(hit.point.y - (y + CHEST)) < 0.1, "at the chest");
    const damaged = only(rig, bravo, CombatEventKind.Damaged);
    assert.equal(damaged.attackerId, alpha.playerId);
    assert.equal(damaged.damage, 25);
    assert.equal(damaged.health, 75);
    assert.deepEqual(damaged.attackerPosition, firedFrom);
    // Everyone is told of the shot, the shooter in the same words (§5.7).
    assert.equal(only(rig, bravo, CombatEventKind.Shot).outcome, ShotOutcome.Player);
    assert.deepEqual(only(rig, alpha, CombatEventKind.Shot), only(rig, bravo, CombatEventKind.Shot));
    assert.equal(rig.eventsFor(bravo, CombatEventKind.Hit).length, 0, "only the shooter sees the hit marker");
    assert.equal(healthOf(rig, bravo), 75);

    rig.events.length = 0;
    rig.look(alpha, aimAt(alpha.state.position, above(bravo.state.position, HITBOX_CONFIG.headHeight)));
    rig.fire(alpha);
    const headshot = only(rig, alpha, CombatEventKind.Hit);
    assert.equal(headshot.zone, HitZone.Head);
    assert.equal(headshot.damage, 50);
    assert.equal(healthOf(rig, bravo), 25);
    assert.equal(healthOf(rig, alpha), MAX_HEALTH, "nobody damages themselves");
  });

  it("finds the head where it is drawn, ahead of the feet along the facing, standing and crouched", () => {
    for (const crouched of [false, true]) {
      const rig = new Rig(RANGE);
      const { alpha, bravo } = rig;
      // Bravo strafes, which turns the body into the run, then stops side-on to
      // alpha: the head's lean is across the line of fire, so a head placed over
      // the feet, or facing any other way, is missed. No aiming, which would
      // turn the body back toward bravo's look.
      rig.steps(SIM_HZ / 2, new Map([[bravo, Button.Right]]));
      const stance = crouched ? Button.Crouch : 0;
      rig.steps(SIM_HZ, new Map([[bravo, stance]]));
      const facing = bravo.state.yaw;
      assert.ok(Math.abs(Math.sin(facing)) > 0.9, `bravo side-on, facing ${facing}`);

      const config = HITBOX_CONFIG;
      const ahead = crouched ? config.crouchHeadForward : config.headForward;
      const feet = bravo.state.position;
      const head = {
        x: feet.x - Math.sin(facing) * ahead,
        y: feet.y + (crouched ? config.crouchHeadHeight : config.headHeight),
        z: feet.z - Math.cos(facing) * ahead,
      };
      rig.look(alpha, aimAt(alpha.state.position, head));
      rig.step(new Map([[alpha, Button.Fire | Button.Aim], [bravo, stance]]));
      rig.steps(6, new Map([[alpha, Button.Aim], [bravo, stance]]));

      const hit = only(rig, alpha, CombatEventKind.Hit);
      assert.equal(hit.zone, HitZone.Head, crouched ? "crouched" : "standing");
      assert.equal(hit.damage, 50);
    }
  });

  it("lets a wall stop every shot", () => {
    const rig = new Rig(WALLED);
    const { alpha, bravo } = rig;
    rig.look(alpha, aimAt(alpha.state.position, above(bravo.state.position, CHEST)));
    rig.steps(60, new Map([[alpha, Button.Fire | Button.Aim]]));

    const shots = rig.eventsFor(bravo, CombatEventKind.Shot);
    assert.equal(shots.length, 12);
    for (const shot of shots) {
      assert.equal(shot.outcome, ShotOutcome.World);
      // Stopped at the wall's near face, not beyond it.
      assert.ok(Math.abs(shot.end.z - -4.8) < 0.05, `ends at the wall, not at z ${shot.end.z}`);
    }
    assert.equal(rig.eventsFor(alpha, CombatEventKind.Hit).length, 0);
    assert.equal(rig.eventsFor(bravo, CombatEventKind.Damaged).length, 0);
    assert.equal(healthOf(rig, bravo), MAX_HEALTH);
  });
});

describe("the weapon is the server's", () => {
  it("fires at 700 rounds a minute, empties the magazine, and fires nothing during a reload", () => {
    const rig = new Rig(RANGE);
    const { alpha, bravo } = rig;
    // Looking away from bravo: nothing to hit.
    rig.look(alpha, { yaw: Math.PI / 2, pitch: 0 });
    const shots = (): number => rig.room.combatDiagnostics.shotsFired;

    rig.steps(60, new Map([[alpha, Button.Fire]]));
    assert.equal(shots(), 12, "1 s of held trigger is twelve rounds");
    let self = rig.snapshot(alpha).self;
    assert.equal(self.magazine, ASSAULT_RIFLE.magazineSize - 12);
    assert.equal(self.shotCounter, 12);

    rig.steps(200, new Map([[alpha, Button.Fire]]));
    assert.equal(shots(), ASSAULT_RIFLE.magazineSize, "an empty magazine fires nothing");
    self = rig.snapshot(alpha).self;
    assert.equal(self.magazine, 0);
    assert.equal(self.reserve, ASSAULT_RIFLE.reserveAmmo);

    rig.step(new Map([[alpha, Button.Reload]]));
    self = rig.snapshot(alpha).self;
    assert.equal(self.weaponState, WeaponStateCode.Reloading);
    rig.steps(60, new Map([[alpha, Button.Fire]]));
    assert.equal(shots(), ASSAULT_RIFLE.magazineSize, "a reload cannot be fired through");

    rig.steps(Math.ceil(ASSAULT_RIFLE.reloadSeconds * SIM_HZ));
    self = rig.snapshot(alpha).self;
    assert.equal(self.magazine, ASSAULT_RIFLE.magazineSize);
    assert.equal(self.reserve, ASSAULT_RIFLE.reserveAmmo - ASSAULT_RIFLE.magazineSize);
    assert.equal(rig.snapshot(bravo).self.magazine, ASSAULT_RIFLE.magazineSize, "each player has their own weapon");
  });

  it("discards a shot report with no shot behind it, and one for a command already applied", () => {
    const rig = new Rig(RANGE);
    const { alpha } = rig;
    rig.steps(3);
    const camera = { x: 0.5, y: 0.2, z: 2 };

    rig.room.storeShotReport(alpha.playerId, report(rig.nextSequence(alpha), rig.timeMs, camera));
    rig.step();
    rig.room.storeShotReport(alpha.playerId, report(1, rig.timeMs, camera));
    assert.equal(rig.room.combatDiagnostics.reportsDiscarded, 2);
    assert.equal(rig.room.combatDiagnostics.shotsFired, 0, "a report creates no shot");
    assert.equal(rig.events.length, 0);
  });
});

describe("death and respawn", () => {
  it("kills at 0 health, blanks the dead player's commands, and respawns them after 3 s", () => {
    const rig = new Rig(RANGE);
    const { alpha, bravo } = rig;
    rig.look(alpha, aimAt(alpha.state.position, above(bravo.state.position, CHEST)));
    for (let i = 0; i < 4; i++) rig.fire(alpha);

    const death = only(rig, alpha, CombatEventKind.Death);
    const toBravo = aimAt(alpha.state.position, above(bravo.state.position, CHEST)).yaw;
    assert.ok(Math.abs(angleDelta(toBravo, death.shotYaw)) < 0.01, "the way the killing round went");
    assert.deepEqual(death, {
      kind: CombatEventKind.Death,
      victimId: bravo.playerId,
      killerId: alpha.playerId,
      headshot: false,
      respawnMs: RESPAWN_DELAY_MS,
      shotYaw: death.shotYaw,
    });
    assert.equal(only(rig, bravo, CombatEventKind.Death).victimId, bravo.playerId, "everyone hears of it");
    assert.equal(rig.eventsFor(alpha, CombatEventKind.Hit).at(-1)?.killed, true);
    const deathTick = rig.tick - 6;

    let snapshot = rig.snapshot(bravo);
    assert.equal(entity(snapshot, bravo).health, 0);
    assert.ok(snapshot.self.respawnMs > 0 && snapshot.self.respawnMs <= RESPAWN_DELAY_MS);

    // Dead: commands are applied and acknowledged, but every button is released.
    rig.events.length = 0;
    const where = { ...bravo.state.position };
    rig.steps(30, new Map([[bravo, Button.Fire | Button.Forward]]));
    snapshot = rig.snapshot(bravo);
    assert.equal(snapshot.ackInputSequence, bravo.acknowledgedSequence);
    assert.equal(bravo.acknowledgedSequence, rig.nextSequence(bravo) - 1);
    assert.ok(Math.hypot(bravo.state.position.x - where.x, bravo.state.position.z - where.z) < 1e-3, "the dead do not walk");
    assert.equal(rig.eventsFor(alpha, CombatEventKind.Shot).length, 0, "nor shoot");

    // And cannot be hit.
    rig.fire(alpha);
    assert.equal(rig.eventsFor(alpha, CombatEventKind.Hit).length, 0);

    while (rig.tick < deathTick + RESPAWN_DELAY_TICKS - 1) rig.step();
    assert.equal(rig.eventsFor(alpha, CombatEventKind.Respawn).length, 0, "not a tick early");
    rig.step();
    const respawn = only(rig, alpha, CombatEventKind.Respawn);
    assert.equal(respawn.playerId, bravo.playerId);
    assert.ok(Math.hypot(respawn.position.x - bravo.state.position.x, respawn.position.z - bravo.state.position.z) < 1e-6);
    snapshot = rig.snapshot(bravo);
    assert.equal(entity(snapshot, bravo).health, MAX_HEALTH);
    assert.equal(snapshot.self.respawnMs, 0);
    assert.equal(snapshot.self.magazine, ASSAULT_RIFLE.magazineSize);
    assert.equal(snapshot.self.reserve, ASSAULT_RIFLE.reserveAmmo);
  });

  it("respawns a player at the spawn furthest from their opponents, not beside their killer", () => {
    // Bravo joins at a spawn 2.2 m from alpha's. Round-robin alone sent the
    // killed bravo straight back there, beside the player who had just killed
    // them; a far spawn stood free.
    const near = { id: "near", position: { x: 2, y: 0.05, z: -1 }, yaw: 0, cover: "none" };
    const far = { id: "far", position: { x: 15, y: 0.05, z: -35 }, yaw: 0, cover: "none" };
    const mid = { id: "mid", position: { x: 0, y: 0.05, z: -10 }, yaw: 0, cover: "none" };
    const [first] = RANGE.spawns;
    assert.ok(first !== undefined);
    const rig = new Rig({ ...RANGE, id: "test-range-spawns", spawns: [first, near, mid, far] });
    const { alpha, bravo } = rig;
    assert.ok(Math.hypot(bravo.state.position.x - 2, bravo.state.position.z + 1) < 0.05, "bravo joined at the near spawn");

    for (let death = 1; death <= 2; death++) {
      rig.look(alpha, aimAt(alpha.state.position, above(bravo.state.position, CHEST)));
      for (let i = 0; i < 4 && !rig.eventsFor(alpha, CombatEventKind.Death).some(() => true); i++) rig.fire(alpha);
      assert.equal(rig.eventsFor(alpha, CombatEventKind.Death).length, 1, `death ${death}`);
      while (rig.eventsFor(alpha, CombatEventKind.Respawn).length === 0) rig.step();
      const from = Math.hypot(bravo.state.position.x - alpha.state.position.x, bravo.state.position.z - alpha.state.position.z);
      assert.ok(
        Math.hypot(bravo.state.position.x - far.position.x, bravo.state.position.z - far.position.z) < 0.05,
        `respawn ${death} at ${JSON.stringify(bravo.state.position)}, ${from.toFixed(2)} m from the killer`,
      );
      rig.events.length = 0;
      // Bravo walks back towards alpha for the next round.
      rig.look(bravo, aimAt(bravo.state.position, above(alpha.state.position, CHEST)));
      for (let i = 0; i < 400 && Math.hypot(bravo.state.position.x - alpha.state.position.x, bravo.state.position.z - alpha.state.position.z) > 4; i++) {
        rig.step(new Map([[bravo, Button.Forward]]));
      }
    }
  });

  it("stands a respawned player on the floor, as a join does", () => {
    const rig = new Rig(RANGE);
    const { alpha, bravo } = rig;
    // Joining lands a player, so alpha stands where anyone stands on this floor;
    // the spawn points sit above it.
    const standing = alpha.state.position.y;
    assert.ok(alpha.state.grounded);
    assert.ok(Math.min(...RANGE.spawns.map((spawn) => spawn.position.y)) - standing > 0.01, "spawns above the floor");

    rig.look(alpha, aimAt(alpha.state.position, above(bravo.state.position, CHEST)));
    for (let i = 0; i < 4; i++) rig.fire(alpha);
    assert.equal(rig.eventsFor(alpha, CombatEventKind.Death).length, 1);
    while (rig.eventsFor(alpha, CombatEventKind.Respawn).length === 0) rig.step();

    // A dead player lies grounded; that must not pass for having landed.
    assert.ok(Math.abs(bravo.state.position.y - standing) < 1e-3, `respawned at ${bravo.state.position.y}, standing ${standing}`);
    assert.equal(bravo.state.grounded, true);
  });

  it("refills a respawned player's magazine and reserve, however much they had spent", () => {
    const rig = new Rig(RANGE);
    const { alpha, bravo } = rig;
    const towardBravo = aimAt(alpha.state.position, above(bravo.state.position, CHEST));
    // Bravo fires the same way, from in front of alpha: away from everyone.
    rig.look(bravo, towardBravo);
    for (let i = 0; i < 5; i++) rig.fire(bravo);
    rig.step(new Map([[bravo, Button.Reload]]));
    rig.steps(Math.ceil(ASSAULT_RIFLE.reloadSeconds * SIM_HZ) + 1);
    for (let i = 0; i < 3; i++) rig.fire(bravo);
    const spent = { magazine: ASSAULT_RIFLE.magazineSize - 3, reserve: ASSAULT_RIFLE.reserveAmmo - 5 };
    let self = rig.snapshot(bravo).self;
    assert.deepEqual({ magazine: self.magazine, reserve: self.reserve }, spent);
    assert.equal(rig.eventsFor(alpha, CombatEventKind.Damaged).length, 0, "nobody was in bravo's way");

    rig.look(alpha, towardBravo);
    for (let i = 0; i < 4; i++) rig.fire(alpha);
    assert.equal(rig.eventsFor(alpha, CombatEventKind.Death).length, 1);
    self = rig.snapshot(bravo).self;
    assert.deepEqual({ magazine: self.magazine, reserve: self.reserve }, spent, "dead, the rifle keeps what it had");

    while (rig.eventsFor(alpha, CombatEventKind.Respawn).length === 0) rig.step();
    self = rig.snapshot(bravo).self;
    assert.equal(self.magazine, ASSAULT_RIFLE.magazineSize);
    assert.equal(self.reserve, ASSAULT_RIFLE.reserveAmmo);
    assert.equal(self.weaponState, WeaponStateCode.Idle);
  });

  it("lets two players who fire on the same tick kill each other", () => {
    const rig = new Rig(RANGE);
    const { alpha, bravo } = rig;
    rig.look(alpha, aimAt(alpha.state.position, above(bravo.state.position, CHEST)));
    rig.look(bravo, aimAt(bravo.state.position, above(alpha.state.position, CHEST)));
    for (let i = 0; i < 3; i++) {
      rig.fire(alpha);
      rig.fire(bravo);
    }
    assert.equal(healthOf(rig, alpha), 25);
    assert.equal(healthOf(rig, bravo), 25);

    rig.step(new Map([[alpha, Button.Fire | Button.Aim], [bravo, Button.Fire | Button.Aim]]));
    const deaths = rig.eventsFor(alpha, CombatEventKind.Death);
    assert.equal(deaths.length, 2);
    assert.deepEqual(
      new Set(deaths.map((event) => `${event.victimId}<-${event.killerId}`)),
      new Set([`${bravo.playerId}<-${alpha.playerId}`, `${alpha.playerId}<-${bravo.playerId}`]),
    );
  });
});

describe("lag compensation", () => {
  /** Bravo strafing at run speed for a second, with alpha watching. */
  function strafing(): Rig {
    const rig = new Rig(RANGE);
    rig.steps(60, new Map([[rig.bravo, Button.Right]]));
    return rig;
  }

  /**
   * Alpha fires one round at where bravo stood `rewindMs` before the shot,
   * reporting that view time, or with no report at all. Returns alpha's hits.
   *
   * The shot is fired on a snapshot tick, so with `rewindMs` a multiple of
   * 50 ms the view time is exactly a recorded snapshot's: `floor(T·1000/60) −
   * 300` is `floor((T − 18)·1000/60)`. What is rewound to is then exactly where
   * alpha aimed, with nothing left to interpolation.
   */
  function shootAt(rig: Rig, rewindMs: number, reported: boolean): CombatEvent[] {
    const { alpha, bravo } = rig;
    const strafe = new Map([[bravo, Button.Right]]);
    while ((rig.tick + 1) % 3 !== 0) rig.step(strafe);
    const shotTimeMs = Math.floor(((rig.tick + 1) * 1000) / SIM_HZ);
    const viewTimeMs = shotTimeMs - rewindMs;
    const seen = rig.bravoAt.get(viewTimeMs);
    assert.ok(seen !== undefined, `a snapshot at ${viewTimeMs} ms`);

    const look = aimAt(alpha.state.position, above(seen, CHEST));
    rig.look(alpha, look);
    if (reported) {
      // The camera the shooter had: the nominal one, for the look as the wire carries it.
      const wire = createInputCommand(0, 0, look.yaw, look.pitch);
      const camera = nominalCameraOffset(wire.yaw, wire.pitch, true, { x: 0, y: 0, z: 0 });
      rig.room.storeShotReport(alpha.playerId, report(rig.nextSequence(alpha), viewTimeMs, camera));
    }
    rig.events.length = 0;
    rig.step(new Map([[alpha, Button.Fire | Button.Aim], [bravo, Button.Right]]));
    assert.equal(rig.timeMs, shotTimeMs);
    assert.equal(rig.room.combatDiagnostics.shotsFired, 1);
    assert.ok(Math.hypot(bravo.state.position.x - seen.x, bravo.state.position.z - seen.z) > 0.6, "bravo has moved on");
    return rig.eventsFor(alpha, CombatEventKind.Hit);
  }

  it("hits a moving target where the shooter saw it", () => {
    assert.equal(shootAt(strafing(), 200, true).length, 1);
  });

  it("resolves an unreported shot in the present, where the target has moved on", () => {
    assert.equal(shootAt(strafing(), 200, false).length, 0);
  });

  it("finds a sprinting player's head where it was drawn, lowered and leaning into the stride", () => {
    const rig = new Rig(RANGE);
    const { alpha, bravo } = rig;
    // Bravo sprints across alpha's line of fire, side-on, for a second.
    rig.look(bravo, { yaw: Math.PI / 2, pitch: 0 });
    const sprint = new Map([[bravo, Button.Forward | Button.Sprint]]);
    rig.steps(SIM_HZ, sprint);
    while ((rig.tick + 1) % 3 !== 0) rig.step(sprint);
    const shotTimeMs = Math.floor(((rig.tick + 1) * 1000) / SIM_HZ);
    const viewTimeMs = shotTimeMs - 200;
    const seen = rig.bravoAt.get(viewTimeMs);
    const motion = rig.bravoMotionAt.get(viewTimeMs);
    assert.ok(seen !== undefined && motion !== undefined, `a snapshot at ${viewTimeMs} ms`);
    const speed = Math.hypot(motion.velocity.x, motion.velocity.z);
    assert.ok(speed >= PLAYER_CONFIG.sprintSpeedThreshold, `bravo sprinting at ${speed} m/s`);
    assert.ok(Math.abs(Math.sin(motion.yaw)) > 0.9, `bravo side-on, facing ${motion.yaw}`);

    // The sprint clip's head, as measured (A-16): lower than standing and further ahead.
    const config = HITBOX_CONFIG;
    const head = {
      x: seen.x - Math.sin(motion.yaw) * config.sprintHeadForward,
      y: seen.y + config.sprintHeadHeight,
      z: seen.z - Math.cos(motion.yaw) * config.sprintHeadForward,
    };
    const look = aimAt(alpha.state.position, head);
    rig.look(alpha, look);
    const wire = createInputCommand(0, 0, look.yaw, look.pitch);
    const camera = nominalCameraOffset(wire.yaw, wire.pitch, true, { x: 0, y: 0, z: 0 });
    rig.room.storeShotReport(alpha.playerId, report(rig.nextSequence(alpha), viewTimeMs, camera));
    rig.step(new Map([[alpha, Button.Fire | Button.Aim], [bravo, Button.Forward | Button.Sprint]]));
    assert.equal(rig.timeMs, shotTimeMs);

    const hit = only(rig, alpha, CombatEventKind.Hit);
    assert.equal(hit.zone, HitZone.Head);
    assert.equal(hit.damage, 50);
  });

  it(`rewinds as far as ${MAX_REWIND_MS} ms and no further`, () => {
    assert.equal(shootAt(strafing(), MAX_REWIND_MS, true).length, 1, "at the limit");
    // Clamped to the limit, by which time bravo was 150 ms further on.
    assert.equal(shootAt(strafing(), MAX_REWIND_MS + 150, true).length, 0, "past it");
  });
});

describe("connections", () => {
  it("keeps health and ammunition across a suspension, and replays nothing", () => {
    const rig = new Rig(RANGE);
    const { alpha, bravo } = rig;
    rig.look(alpha, aimAt(alpha.state.position, above(bravo.state.position, CHEST)));
    rig.fire(alpha);
    assert.equal(healthOf(rig, bravo), 75);

    // Queued but never applied: the connection is gone.
    const sequence = rig.nextSequence(alpha);
    rig.room.storeShotReport(alpha.playerId, report(sequence, rig.timeMs, { x: 0.5, y: 0.2, z: 2 }));
    rig.room.enqueueInput(alpha.playerId, [createInputCommand(sequence, Button.Fire | Button.Aim, 0, 0)]);
    rig.room.suspendPlayer(alpha.playerId);
    const fired = rig.room.combatDiagnostics.shotsFired;
    rig.room.resumePlayer(alpha.playerId, rig.timeMs);
    rig.room.tickOnce(rig.timeMs + 17);
    assert.equal(rig.room.combatDiagnostics.shotsFired, fired, "nothing the old connection sent is fired");
    assert.equal(rig.room.combatDiagnostics.reportsDiscarded, 1);

    const self = rig.room.buildSnapshots(rig.timeMs + 17, rig.timeMs + 17).get(alpha.playerId)?.self;
    assert.equal(self?.magazine, ASSAULT_RIFLE.magazineSize - 1);
    assert.equal(self?.shotCounter, 1);
  });
});
