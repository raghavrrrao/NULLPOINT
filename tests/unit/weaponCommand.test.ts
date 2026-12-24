import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ASSAULT_RIFLE, secondsPerShot } from "../../packages/shared/src/combat/weapon.ts";
import {
  adoptSelfWeapon,
  refillWeapon,
  selfWeaponOf,
  stepWeaponCommand,
  weaponInputFromButtons,
  weaponStateCode,
  weaponStateFromCode,
} from "../../packages/shared/src/combat/weaponCommand.ts";
import { WeaponState, createWeaponInput, createWeaponRuntime } from "../../packages/shared/src/combat/weaponState.ts";
import { SIM_DT } from "../../packages/shared/src/constants/sim.ts";
import { Button, WeaponStateCode } from "../../packages/shared/src/protocol/constants.ts";

const FIRE = Button.Fire;
const RELOAD = Button.Reload;
const AIM = Button.Aim;

/** Steps a weapon through `count` commands holding `buttons`; returns the shots fired. */
function hold(runtime: ReturnType<typeof createWeaponRuntime>, buttons: number, previous: number, count: number): number {
  let shots = 0;
  let before = previous;
  for (let i = 0; i < count; i++) {
    shots += stepWeaponCommand(runtime, buttons, before, SIM_DT, ASSAULT_RIFLE).shotsFired;
    before = buttons;
  }
  return shots;
}

describe("weapon input from command buttons", () => {
  it("reads a press only on the first command that holds the button", () => {
    const input = createWeaponInput();
    weaponInputFromButtons(FIRE, 0, input);
    assert.equal(input.fireHeld, true);
    assert.equal(input.firePressed, true);
    weaponInputFromButtons(FIRE, FIRE, input);
    assert.equal(input.fireHeld, true);
    assert.equal(input.firePressed, false);
    weaponInputFromButtons(0, FIRE, input);
    assert.equal(input.fireHeld, false);
    assert.equal(input.firePressed, false);
  });

  it("reads reload as a press, never as held", () => {
    const input = createWeaponInput();
    assert.equal(weaponInputFromButtons(RELOAD, 0, input).reloadPressed, true);
    assert.equal(weaponInputFromButtons(RELOAD, RELOAD, input).reloadPressed, false);
    assert.equal(weaponInputFromButtons(RELOAD | FIRE, FIRE, input).reloadPressed, true);
  });

  it("reads aim as held, and ignores movement buttons", () => {
    const input = createWeaponInput();
    weaponInputFromButtons(AIM | Button.Forward | Button.Jump | Button.Sprint, 0, input);
    assert.deepEqual(input, { fireHeld: false, firePressed: false, reloadPressed: false, aimHeld: true });
  });
});

describe("weapon stepped once per command", () => {
  it("fires no more than ceil(RPM / 60) shots in one second of commands", () => {
    const runtime = createWeaponRuntime(ASSAULT_RIFLE);
    const shots = hold(runtime, FIRE, 0, 60);
    assert.ok(shots <= Math.ceil(ASSAULT_RIFLE.fireRateRpm / 60), `${shots} shots in 1 s`);
    // And the full rate: a second of fire is 1 s / interval shots, plus the first.
    assert.equal(shots, Math.floor(1 / secondsPerShot(ASSAULT_RIFLE)) + 1);
  });

  it("never fires more than one shot in a command at this rate", () => {
    const runtime = createWeaponRuntime(ASSAULT_RIFLE);
    for (let i = 0; i < 25; i++) {
      assert.ok(stepWeaponCommand(runtime, FIRE, i === 0 ? 0 : FIRE, SIM_DT, ASSAULT_RIFLE).shotsFired <= 1);
    }
  });

  it("fires nothing from an empty magazine, and does not reload by itself", () => {
    const runtime = createWeaponRuntime(ASSAULT_RIFLE);
    runtime.magazine = 0;
    assert.equal(hold(runtime, FIRE, 0, 120), 0);
    assert.equal(runtime.state, WeaponState.Empty);
    assert.equal(runtime.reserve, ASSAULT_RIFLE.reserveAmmo);
  });

  it("reloads on the reload press and fires nothing until it ends", () => {
    const runtime = createWeaponRuntime(ASSAULT_RIFLE);
    hold(runtime, FIRE, 0, 30);
    const spent = ASSAULT_RIFLE.magazineSize - runtime.magazine;
    assert.ok(spent > 0);

    stepWeaponCommand(runtime, RELOAD, FIRE, SIM_DT, ASSAULT_RIFLE);
    assert.equal(runtime.state, WeaponState.Reloading);
    // The trigger is held down throughout: nothing fires until the reload ends,
    // which takes its full duration, give or take the command it lands in.
    let commands = 0;
    let shots = 0;
    let previous = RELOAD;
    while (runtime.state === WeaponState.Reloading && commands < 1000) {
      shots += stepWeaponCommand(runtime, FIRE, previous, SIM_DT, ASSAULT_RIFLE).shotsFired;
      previous = FIRE;
      commands += 1;
    }
    assert.equal(shots, 0);
    assert.ok(Math.abs(commands - ASSAULT_RIFLE.reloadSeconds / SIM_DT) <= 1, `${commands} commands`);
    assert.equal(runtime.magazine, ASSAULT_RIFLE.magazineSize);
    assert.equal(runtime.reserve, ASSAULT_RIFLE.reserveAmmo - spent);
  });

  it("starts no reload while reload is only held", () => {
    const runtime = createWeaponRuntime(ASSAULT_RIFLE);
    hold(runtime, FIRE, 0, 10);
    hold(runtime, RELOAD, RELOAD, 10);
    assert.notEqual(runtime.state, WeaponState.Reloading);
  });

  it("leaves both weapon clocks exactly representable as f32", () => {
    const runtime = createWeaponRuntime(ASSAULT_RIFLE);
    let previous = 0;
    const pattern = [FIRE, FIRE, FIRE, 0, FIRE, RELOAD, 0, 0, FIRE, FIRE];
    for (let i = 0; i < 400; i++) {
      const buttons = pattern[i % pattern.length] ?? 0;
      stepWeaponCommand(runtime, buttons, previous, SIM_DT, ASSAULT_RIFLE);
      previous = buttons;
      assert.equal(Math.fround(runtime.cooldown), runtime.cooldown);
      assert.equal(Math.fround(runtime.reloadRemaining), runtime.reloadRemaining);
    }
  });
});

describe("the weapon on the wire", () => {
  it("maps every weapon state to a code and back", () => {
    for (const state of Object.values(WeaponState)) assert.equal(weaponStateFromCode(weaponStateCode(state)), state);
    assert.equal(weaponStateCode(WeaponState.Idle), WeaponStateCode.Idle);
    assert.equal(weaponStateCode(WeaponState.Reloading), WeaponStateCode.Reloading);
  });

  it("continues identically from an adopted self block", () => {
    // The server's weapon, mid-burst and then mid-reload; at every command the
    // client takes its self block and must then step in lockstep with it.
    const server = createWeaponRuntime(ASSAULT_RIFLE);
    const pattern = [FIRE, FIRE, FIRE, FIRE, 0, RELOAD, FIRE, FIRE, 0, AIM | FIRE];
    let previous = 0;
    for (let i = 0; i < 300; i++) {
      const client = createWeaponRuntime(ASSAULT_RIFLE);
      adoptSelfWeapon(client, selfWeaponOf(server, 0));
      const buttons = pattern[i % pattern.length] ?? 0;
      const serverShots = stepWeaponCommand(server, buttons, previous, SIM_DT, ASSAULT_RIFLE).shotsFired;
      const clientShots = stepWeaponCommand(client, buttons, previous, SIM_DT, ASSAULT_RIFLE).shotsFired;
      previous = buttons;
      assert.equal(clientShots, serverShots, `command ${i}`);
      assert.deepEqual(selfWeaponOf(client, 0), selfWeaponOf(server, 0), `command ${i}`);
    }
  });

  it("carries the respawn countdown in the self block", () => {
    assert.equal(selfWeaponOf(createWeaponRuntime(ASSAULT_RIFLE), 2500).respawnMs, 2500);
  });

  it("refills for a respawn but keeps counting shots", () => {
    const runtime = createWeaponRuntime(ASSAULT_RIFLE);
    hold(runtime, FIRE, 0, 40);
    stepWeaponCommand(runtime, RELOAD, FIRE, SIM_DT, ASSAULT_RIFLE);
    const fired = runtime.shotsFired;
    refillWeapon(runtime, ASSAULT_RIFLE);
    assert.equal(runtime.magazine, ASSAULT_RIFLE.magazineSize);
    assert.equal(runtime.reserve, ASSAULT_RIFLE.reserveAmmo);
    assert.equal(runtime.state, WeaponState.Idle);
    assert.equal(runtime.reloadRemaining, 0);
    assert.equal(runtime.cooldown, 0);
    assert.equal(runtime.shotsFired, fired);
  });
});
