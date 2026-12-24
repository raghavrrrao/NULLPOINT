import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NetworkCombat, type NetworkCombatOptions } from "../../packages/client/src/core/NetworkCombat.ts";
import type { PredictedShot } from "../../packages/client/src/net/WeaponPrediction.ts";
import {
  CombatEventKind,
  ShotOutcome,
  createInputCommand,
  type CombatEvent,
  type Vec3,
} from "../../packages/shared/src/index.ts";

/** What a shooter's own page draws of their shots, and on whose word (`NETWORK_PROTOCOL.md` §5.7). */

const LOCAL = 1;
const FRAME = 1 / 60;

/** `NetworkCombat` with player 1 at the keyboard, before a wall 10 m off, and all that it draws written down. */
function view() {
  const drawn: string[] = [];
  const marks: Vec3[] = [];
  const quiet = new Proxy({}, { get: () => () => undefined });
  let counter = 0;
  const options = {
    session: { playerId: LOCAL, reportShot: () => drawn.push("reported") },
    physics: { castRay: (_from: Vec3, direction: Vec3) => (direction.z < 0 ? { distance: 10 / -direction.z } : null) },
    player: { position: { x: 0, y: 0, z: 0 }, state: { position: { x: 0, y: 0, z: 0 }, crouching: false } },
    weapon: {
      playStepSounds: () => undefined,
      presentShot: (_end: Vec3, struckMap: boolean) => drawn.push(struckMap ? "shot at the map" : "shot"),
      markShot: (end: Vec3) => marks.push({ ...end }),
    },
    prediction: {
      predict: (_command: unknown, fired: PredictedShot[]) => {
        counter += 1;
        fired.push({ sequence: counter, shotIndex: 0, shotCounter: counter, aiming: true });
      },
      reset: () => undefined,
    },
    combatHud: quiet,
    health: quiet,
    damage: quiet,
    death: quiet,
    effects: quiet,
    blood: { splash: () => drawn.push("blood") },
    remotes: new Map([
      [2, { playerId: 2, object: { visible: false }, position: { x: 3, y: 0, z: 0 }, showShot: () => drawn.push("another's shot") }],
    ]),
  };
  const combat = new NetworkCombat(options as unknown as NetworkCombatOptions);
  return { combat, drawn, marks, fire: () => combat.predict(createInputCommand(1, 0, 0, 0), { x: 0.4, y: 1.7, z: 2 }) };
}

const shot = (end: Vec3, outcome: number, shooterId = LOCAL): CombatEvent => ({
  kind: CombatEventKind.Shot,
  shooterId,
  serverTimeMs: 1000,
  end,
  outcome,
});

describe("the marks of a player's own shots", () => {
  it("are not made by prediction, however long the server takes, nor for a shot it never fired", () => {
    const { combat, drawn, marks, fire } = view();
    fire();
    assert.deepEqual(drawn, ["shot at the map", "reported"], "seen at once");
    for (let t = 0; t < 3000; t += 16) combat.frame(FRAME, t, 0);
    assert.deepEqual(marks, []);
  });

  it("are where the server says, and not where the shot was predicted", () => {
    const { combat, marks, fire } = view();
    fire();
    const end = { x: 1.25, y: 0.5, z: -9 };
    combat.event(shot(end, ShotOutcome.World));
    assert.deepEqual(marks, [end]);
  });

  it("come with nothing else: the shot was drawn when it was fired", () => {
    const { combat, drawn, marks, fire } = view();
    fire();
    const before = [...drawn];
    combat.event(shot({ x: 0, y: 1, z: -10 }, ShotOutcome.World));
    for (let t = 0; t < 3000; t += 16) combat.frame(FRAME, t, 0);
    assert.deepEqual(drawn, before);
    assert.equal(marks.length, 1, "once");
  });

  it("are not made where the server says it struck a player, or nothing, though predicted to strike the map", () => {
    const { combat, drawn, marks, fire } = view();
    const end = { x: 0, y: 1, z: -5 };
    fire();
    combat.event(shot(end, ShotOutcome.Player));
    combat.event({ kind: CombatEventKind.Hit, victimId: 2, damage: 25, zone: 1, killed: false, point: end });
    fire();
    combat.event(shot(end, ShotOutcome.Miss));
    combat.frame(FRAME, 1000, 0);
    assert.deepEqual(marks, []);
    assert.equal(drawn.filter((what) => what === "blood").length, 1, "blood from the hit alone");
  });

  it("are not confused with another player's, which are drawn whole when their time comes", () => {
    const { combat, drawn, marks } = view();
    combat.event(shot({ x: 0, y: 1, z: -10 }, ShotOutcome.World, 2));
    combat.frame(FRAME, 1000, 0);
    assert.deepEqual([drawn, marks], [["another's shot"], []]);
  });

  it("are simply missing with a server that does not send a shooter their own shots", () => {
    const { combat, drawn, marks, fire } = view();
    fire();
    combat.event({ kind: CombatEventKind.Hit, victimId: 2, damage: 25, zone: 1, killed: false, point: { x: 0, y: 1, z: -5 } });
    combat.frame(FRAME, 1000, 0);
    assert.deepEqual(marks, []);
    assert.deepEqual(drawn, ["shot at the map", "reported", "blood"], "all the rest is as ever");
  });
});
