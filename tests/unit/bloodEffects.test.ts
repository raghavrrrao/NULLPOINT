import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as THREE from "three";

import { CombatEventKind, ShotOutcome, type CombatEvent, type Vec3 } from "../../packages/shared/src/index.ts";
import { BloodEffects } from "../../packages/client/src/combat/BloodEffects.ts";
import { NetworkCombat, type NetworkCombatOptions } from "../../packages/client/src/core/NetworkCombat.ts";

const FRAME = 1 / 60;
const AT: Vec3 = { x: 3, y: 1.2, z: -8 };
const ALONG: Vec3 = { x: 0, y: 0, z: -1 };

/** Where the drops are drawn. */
function drops(blood: BloodEffects): THREE.Vector3[] {
  const found: THREE.Vector3[] = [];
  blood.group.traverse((object) => {
    if (!(object instanceof THREE.InstancedMesh)) return;
    const mesh: THREE.InstancedMesh = object;
    const matrix = new THREE.Matrix4();
    const scale = new THREE.Vector3();
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      if (scale.setFromMatrixScale(matrix).x > 0) found.push(new THREE.Vector3().setFromMatrixPosition(matrix));
    }
  });
  return found;
}

/** The mist, by how wide each puff is drawn, m. */
function mist(blood: BloodEffects): { at: THREE.Vector3; width: number }[] {
  const found: { at: THREE.Vector3; width: number }[] = [];
  blood.group.traverse((object) => {
    if (object instanceof THREE.Sprite && object.visible && object.scale.x > 0) {
      found.push({ at: object.position.clone(), width: object.scale.x });
    }
  });
  return found;
}

function lasts(lethal: boolean): number {
  const blood = new BloodEffects();
  blood.splash(AT, ALONG, lethal);
  let seconds = 0;
  while (blood.activeCount > 0 && seconds < 5) {
    blood.update(FRAME);
    seconds += FRAME;
  }
  return seconds;
}

describe("blood", () => {
  it("starts where the round struck", () => {
    const blood = new BloodEffects();
    assert.equal(blood.activeCount, 0);
    blood.splash(AT, ALONG, false);
    blood.update(FRAME);
    const at = new THREE.Vector3(AT.x, AT.y, AT.z);
    assert.ok(drops(blood).length > 0 && mist(blood).length === 1);
    for (const drop of [...drops(blood), ...mist(blood).map((puff) => puff.at)]) {
      assert.ok(drop.distanceTo(at) < 0.2, `${drop.distanceTo(at).toFixed(2)} m off`);
    }
  });

  it("is more, but still brief, for a lethal hit", () => {
    const widest = (lethal: boolean): { drops: number; width: number } => {
      const blood = new BloodEffects();
      blood.splash(AT, ALONG, lethal);
      let width = 0;
      blood.update(FRAME);
      const count = drops(blood).length;
      for (let i = 0; i < 60; i++) {
        width = Math.max(width, ...mist(blood).map((puff) => puff.width));
        blood.update(FRAME);
      }
      return { drops: count, width };
    };
    const hit = widest(false);
    const kill = widest(true);
    assert.ok(kill.drops >= 2 * hit.drops, `${kill.drops} drops against ${hit.drops}`);
    assert.ok(kill.width >= 1.5 * hit.width);
    // Nothing near the size of a player, so nobody hides behind it.
    assert.ok(hit.width <= 0.35 && kill.width <= 0.7, `${hit.width} and ${kill.width} m`);
    assert.ok(lasts(false) <= 0.5, `${lasts(false)} s`);
    assert.ok(lasts(true) <= 0.9, `${lasts(true)} s`);
  });

  it("never grows with the shooting: eight players firing without a miss", () => {
    const blood = new BloodEffects();
    const objects = (): number => {
      let count = 0;
      blood.group.traverse(() => (count += 1));
      return count;
    };
    const before = objects();
    let most = 0;
    // 700 rounds a minute each, for ten seconds.
    for (let i = 0; i < 600; i++) {
      for (let shot = 0; shot < 8; shot++) if ((i + shot) % 5 === 0) blood.splash(AT, ALONG, i % 40 === 0);
      blood.update(FRAME);
      most = Math.max(most, blood.activeCount);
    }
    assert.equal(objects(), before);
    assert.ok(most <= 200, `${most} at once`);
    for (let i = 0; i < 60; i++) blood.update(FRAME);
    assert.equal(blood.activeCount, 0, "and nothing is left behind");
  });

  it("takes a round with no direction, and never draws a NaN", () => {
    const blood = new BloodEffects();
    blood.splash(AT, { x: 0, y: 0, z: 0 }, true);
    for (let i = 0; i < 10; i++) {
      blood.update(FRAME);
      for (const { x, y, z } of drops(blood)) assert.ok(Number.isFinite(x + y + z));
    }
  });
});

interface Splash {
  readonly point: Vec3;
  readonly lethal: boolean;
}

/** `NetworkCombat` with player 1 at the keyboard, 2 and 3 in sight, and everything it draws written down. */
function combatView(): { combat: NetworkCombat; splashes: Splash[]; falls: string[]; tracers: () => number } {
  const splashes: Splash[] = [];
  const falls: string[] = [];
  let tracers = 0;
  const remote = (id: number) => ({
    playerId: id,
    position: { x: id, y: 0, z: 0 },
    showShot: () => (tracers += 1),
    showDeath: (yaw: number) => falls.push(`${id}:${yaw}`),
  });
  const quiet = new Proxy({}, { get: () => () => undefined });
  const options = {
    session: { playerId: 1, remotes: new Map() },
    physics: quiet,
    player: { position: { x: 0, y: 0, z: 0 }, state: { position: { x: 0, y: 0, z: 0 } }, showDeath: (yaw: number) => falls.push(`1:${yaw}`) },
    weapon: quiet,
    prediction: quiet,
    combatHud: quiet,
    health: quiet,
    damage: quiet,
    death: quiet,
    effects: quiet,
    blood: { splash: (point: Vec3, _along: Vec3, lethal: boolean) => splashes.push({ point: { ...point }, lethal }) },
    remotes: new Map([2, 3].map((id) => [id, remote(id)])),
  };
  return { combat: new NetworkCombat(options as unknown as NetworkCombatOptions), splashes, falls, tracers: () => tracers };
}

const shot = (outcome: number, serverTimeMs = 1000, shooterId = 2): CombatEvent => ({
  kind: CombatEventKind.Shot,
  shooterId,
  serverTimeMs,
  end: AT,
  outcome,
});
const death = (killerId: number, victimId: number, shotYaw = 0.5): CombatEvent => ({
  kind: CombatEventKind.Death,
  victimId,
  killerId,
  headshot: false,
  respawnMs: 3000,
  shotYaw,
});

describe("who is shown blood, and when", () => {
  it("the shooter: where the server says the round struck, as soon as it says so", () => {
    const { combat, splashes } = combatView();
    const hit = { kind: CombatEventKind.Hit, victimId: 2, damage: 25, zone: 1, point: AT } as const;
    combat.event({ ...hit, killed: false });
    assert.deepEqual(splashes, [{ point: AT, lethal: false }]);
    combat.event({ ...hit, killed: true });
    assert.deepEqual(splashes[1], { point: AT, lethal: true });
  });

  it("everyone else, the victim included: with the shot that did it", () => {
    const { combat, splashes, tracers } = combatView();
    combat.event(shot(ShotOutcome.Player));
    combat.frame(FRAME, 999, 0);
    assert.deepEqual(splashes, [], "not before the shot is drawn");
    combat.frame(FRAME, 1000, 0);
    assert.deepEqual(splashes, [{ point: AT, lethal: false }]);
    assert.equal(tracers(), 1);
  });

  it("nobody, for a shot that struck the map or nothing", () => {
    const { combat, splashes, tracers } = combatView();
    combat.event(shot(ShotOutcome.World));
    combat.event(shot(ShotOutcome.Miss));
    combat.frame(FRAME, 1000, 0);
    assert.equal(tracers(), 2);
    assert.deepEqual(splashes, []);
  });

  it("marks only the round that killed as the lethal one", () => {
    const { combat, splashes } = combatView();
    // Two shooters on one tick; the second one's round is the end of player 1.
    combat.event(shot(ShotOutcome.Player, 950, 3));
    combat.event(shot(ShotOutcome.Player, 1000, 2));
    combat.event(shot(ShotOutcome.Player, 1000, 3));
    combat.event(death(3, 1));
    combat.frame(FRAME, 1000, 0);
    assert.deepEqual(splashes.map((splash) => splash.lethal), [false, false, true]);
  });

  it("tells the body that fell, and no other, which way the round went", () => {
    const { combat, falls } = combatView();
    combat.event(death(2, 1, 0.5));
    combat.event(death(1, 3, -1.25));
    assert.deepEqual(falls, ["1:0.5", "3:-1.25"]);
  });
});
