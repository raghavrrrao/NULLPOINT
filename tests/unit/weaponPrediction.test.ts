import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { WeaponPrediction, type PredictedShot } from "../../packages/client/src/net/WeaponPrediction.ts";
import { ASSAULT_RIFLE, FireMode, type WeaponDefinition } from "../../packages/shared/src/combat/weapon.ts";
import { refillWeapon, selfWeaponOf, stepWeaponCommand } from "../../packages/shared/src/combat/weaponCommand.ts";
import { createWeaponRuntime, type WeaponRuntime } from "../../packages/shared/src/combat/weaponState.ts";
import { SIM_DT } from "../../packages/shared/src/constants/sim.ts";
import { Button } from "../../packages/shared/src/protocol/constants.ts";
import type { InputCommand } from "../../packages/shared/src/protocol/messages.ts";

const FIRE = Button.Fire;
const RELOAD = Button.Reload;

function command(sequence: number, buttons: number): InputCommand {
  return { sequence, buttons, yaw: 0, pitch: 0 };
}

/**
 * The server's side of one player's weapon: applies commands in order, once
 * each, and can be dead. What `CombatSystem` does, without the rest of it.
 */
class ServerWeapon {
  readonly runtime: WeaponRuntime;
  private readonly definition: WeaponDefinition;
  private previous = 0;
  applied = 0;
  respawnMs = 0;
  readonly shotCounters: number[] = [];

  constructor(definition: WeaponDefinition = ASSAULT_RIFLE) {
    this.definition = definition;
    this.runtime = createWeaponRuntime(definition);
  }

  apply(next: InputCommand): void {
    const previous = this.previous;
    this.previous = next.buttons;
    this.applied = next.sequence;
    if (this.respawnMs > 0) return;
    const before = this.runtime.shotsFired;
    const fired = stepWeaponCommand(this.runtime, next.buttons, previous, SIM_DT, this.definition).shotsFired;
    for (let i = 0; i < fired; i++) this.shotCounters.push(before + i + 1);
  }

  self(): ReturnType<typeof selfWeaponOf> {
    return selfWeaponOf(this.runtime, this.respawnMs);
  }
}

/** Fire held in bursts, a reload, and idle gaps: everything the weapon does. */
function buttonsAt(i: number): number {
  if (i % 70 === 50) return RELOAD;
  return i % 23 < 15 ? FIRE : 0;
}

describe("weapon prediction", () => {
  it("predicts every shot the server fires, behind a lagging acknowledgement", () => {
    const client = new WeaponPrediction();
    const server = new ServerWeapon();
    const sent: InputCommand[] = [];
    const shots: PredictedShot[] = [];
    const lag = 7;
    for (let sequence = 1; sequence <= 600; sequence++) {
      const next = command(sequence, buttonsAt(sequence));
      client.predict(next, shots);
      sent.push(next);
      const due = sent[sequence - 1 - lag];
      if (due !== undefined) server.apply(due);
      if (sequence % 3 === 0 && server.applied > 0) client.reconcile(server.applied, server.self());
    }
    for (const rest of sent.slice(sent.length - lag)) server.apply(rest);
    client.reconcile(server.applied, server.self());

    assert.equal(client.stats.corrected, 0);
    assert.ok(client.stats.confirmed > 100);
    assert.deepEqual(
      shots.map((shot) => shot.shotCounter),
      server.shotCounters,
      "the same shots, with the same spread seeds",
    );
    assert.deepEqual(selfWeaponOf(client.runtime, 0), server.self());
  });

  it("keeps predicting from the first snapshot, and through stalls that repeat an acknowledgement", () => {
    // A real session acknowledges nothing (0) until the server applies the
    // first command, and repeats an acknowledgement whenever the server goes a
    // snapshot without input from the player, then catches up two a tick.
    const client = new WeaponPrediction();
    const server = new ServerWeapon();
    const arrived: InputCommand[] = [];
    const shots: PredictedShot[] = [];
    const lag = 7;
    const sent: InputCommand[] = [];
    let acknowledgedTwice = 0;
    let lastAck = -1;
    for (let sequence = 1; sequence <= 600; sequence++) {
      const next = command(sequence, buttonsAt(sequence));
      client.predict(next, shots);
      sent.push(next);
      const due = sent[sequence - 1 - lag];
      if (due !== undefined) arrived.push(due);
      const stalled = sequence % 50 >= 20 && sequence % 50 < 26;
      if (!stalled) {
        for (let i = 0; i < 2 && arrived.length > 0; i++) {
          const head = arrived.shift();
          if (head !== undefined) server.apply(head);
          if (arrived.length <= 1) break;
        }
      }
      if (sequence % 3 === 0) {
        if (server.applied === lastAck) acknowledgedTwice += 1;
        lastAck = server.applied;
        client.reconcile(server.applied, server.self());
      }
    }
    for (const rest of [...arrived, ...sent.slice(sent.length - lag)]) server.apply(rest);
    client.reconcile(server.applied, server.self());

    assert.ok(acknowledgedTwice >= 10, `${acknowledgedTwice} repeated acknowledgements`);
    assert.equal(client.stats.corrected, 0);
    assert.ok(client.stats.replayed > 1000, `${client.stats.replayed} commands replayed`);
    assert.deepEqual(
      shots.map((shot) => shot.shotCounter),
      server.shotCounters,
      "the same shots, with the same spread seeds",
    );
    assert.deepEqual(selfWeaponOf(client.runtime, 0), server.self());
  });

  it("numbers each shot with its command and its place in it", () => {
    const client = new WeaponPrediction();
    const shots: PredictedShot[] = [];
    for (let sequence = 1; sequence <= 12; sequence++) client.predict(command(sequence, FIRE), shots);
    assert.ok(shots.length >= 2);
    assert.equal(shots[0]?.sequence, 1);
    for (const shot of shots) assert.equal(shot.shotIndex, 0);
    assert.deepEqual(
      shots.map((shot) => shot.shotCounter),
      shots.map((_, index) => index + 1),
    );
  });

  it("fires nothing while the server says the player is dead, and again once respawned", () => {
    const client = new WeaponPrediction();
    const server = new ServerWeapon();
    const shots: PredictedShot[] = [];
    let sequence = 0;
    const step = (buttons: number): void => {
      sequence += 1;
      const next = command(sequence, buttons);
      client.predict(next, shots);
      server.apply(next);
    };
    step(FIRE);
    server.respawnMs = 3000;
    client.reconcile(server.applied, server.self());
    assert.equal(client.dead, true);
    const before = shots.length;
    for (let i = 0; i < 30; i++) step(FIRE);
    assert.equal(shots.length, before, "a dead player's weapon does not run");

    server.respawnMs = 0;
    refillWeapon(server.runtime, ASSAULT_RIFLE);
    client.reconcile(server.applied, server.self());
    assert.equal(client.dead, false);
    for (let i = 0; i < 30; i++) step(FIRE);
    assert.ok(shots.length > before);
    assert.equal(client.runtime.magazine, server.runtime.magazine);
  });

  it("is corrected when the server's weapon differs, and replays from it", () => {
    const client = new WeaponPrediction();
    const shots: PredictedShot[] = [];
    for (let sequence = 1; sequence <= 10; sequence++) client.predict(command(sequence, FIRE), shots);
    // The server ran out of rounds at command 4: the five later commands the
    // client has sent must fire nothing either.
    const server = createWeaponRuntime(ASSAULT_RIFLE);
    server.magazine = 0;
    server.reserve = 0;
    client.reconcile(4, selfWeaponOf(server, 0));
    assert.equal(client.stats.corrected, 1);
    assert.equal(client.stats.replayed, 6);
    assert.equal(client.runtime.magazine, 0);
    assert.equal(client.runtime.shotsFired, 0);
  });

  it("ignores an acknowledgement older than one already taken", () => {
    const client = new WeaponPrediction();
    const shots: PredictedShot[] = [];
    for (let sequence = 1; sequence <= 10; sequence++) client.predict(command(sequence, FIRE), shots);
    const server = createWeaponRuntime(ASSAULT_RIFLE);
    client.reconcile(8, selfWeaponOf(server, 0));
    const magazine = client.runtime.magazine;
    server.magazine = 3;
    client.reconcile(5, selfWeaponOf(server, 0));
    assert.equal(client.runtime.magazine, magazine);
  });

  it("reads the first command after a reset as following none", () => {
    // A semi-automatic weapon fires only on a press, which makes the edge visible.
    const semi: WeaponDefinition = { ...ASSAULT_RIFLE, fireMode: FireMode.SemiAutomatic };
    const client = new WeaponPrediction(semi);
    const shots: PredictedShot[] = [];
    client.predict(command(1, FIRE), shots);
    client.predict(command(2, FIRE), shots);
    assert.equal(shots.length, 1, "holding does not fire again");
    client.reset();
    client.runtime.cooldown = 0;
    client.predict(command(1, FIRE), shots);
    assert.equal(shots.length, 2, "the server reads a new connection's first command as a press");
  });
});
