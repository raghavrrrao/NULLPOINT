import { Button, WeaponStateCode } from "../protocol/constants.ts";
import type { SelfState } from "../protocol/messages.ts";
import type { WeaponDefinition } from "./weapon.ts";
import {
  WeaponState,
  createWeaponInput,
  stepWeapon,
  type WeaponInput,
  type WeaponRuntime,
  type WeaponTickResult,
} from "./weaponState.ts";

/**
 * The weapon as networked play runs it: one step per command, driven by the
 * command's buttons and nothing else (`NETWORK_PROTOCOL.md` §4.2.2).
 *
 * The server steps every player's weapon through here to decide what they
 * fired; the shooting client steps its own through here to predict it. Like
 * movement (`sim/command.ts`), anything the step read that was not on the wire
 * would be a guaranteed misprediction, so the presses the weapon needs are
 * derived from consecutive commands' held bits rather than sent.
 */

/** Fills `out` with what a command asks of the weapon, given the command applied before it. */
export function weaponInputFromButtons(buttons: number, previousButtons: number, out: WeaponInput): WeaponInput {
  out.fireHeld = (buttons & Button.Fire) !== 0;
  out.firePressed = out.fireHeld && (previousButtons & Button.Fire) === 0;
  out.reloadPressed = (buttons & Button.Reload) !== 0 && (previousButtons & Button.Reload) === 0;
  out.aimHeld = (buttons & Button.Aim) !== 0;
  return out;
}

const scratchInput = createWeaponInput();

/**
 * Advances a weapon by one command.
 *
 * The weapon's two running clocks are rounded to `f32` afterwards, on both
 * sides, so the snapshot's self block (`f32` on the wire) carries them exactly
 * and a client adopting it continues from precisely the server's weapon.
 */
export function stepWeaponCommand(
  runtime: WeaponRuntime,
  buttons: number,
  previousButtons: number,
  dt: number,
  definition: WeaponDefinition,
): WeaponTickResult {
  const result = stepWeapon(runtime, weaponInputFromButtons(buttons, previousButtons, scratchInput), dt, definition);
  runtime.cooldown = Math.fround(runtime.cooldown);
  runtime.reloadRemaining = Math.fround(runtime.reloadRemaining);
  return result;
}

/** Refills a weapon for a respawn. The shot count carries on, so spread never repeats. */
export function refillWeapon(runtime: WeaponRuntime, definition: WeaponDefinition): void {
  runtime.state = WeaponState.Idle;
  runtime.magazine = definition.magazineSize;
  runtime.reserve = definition.reserveAmmo;
  runtime.cooldown = 0;
  runtime.reloadRemaining = 0;
  runtime.aiming = false;
  runtime.timeSinceShot = Number.POSITIVE_INFINITY;
}

export function weaponStateCode(state: WeaponState): WeaponStateCode {
  switch (state) {
    case WeaponState.Idle:
      return WeaponStateCode.Idle;
    case WeaponState.Firing:
      return WeaponStateCode.Firing;
    case WeaponState.Reloading:
      return WeaponStateCode.Reloading;
    case WeaponState.Empty:
      return WeaponStateCode.Empty;
  }
}

export function weaponStateFromCode(code: WeaponStateCode): WeaponState {
  switch (code) {
    case WeaponStateCode.Idle:
      return WeaponState.Idle;
    case WeaponStateCode.Firing:
      return WeaponState.Firing;
    case WeaponStateCode.Reloading:
      return WeaponState.Reloading;
    case WeaponStateCode.Empty:
      return WeaponState.Empty;
  }
}

/** The wire form of a weapon, for the snapshot's self block. */
export function selfWeaponOf(runtime: Readonly<WeaponRuntime>, respawnMs: number): SelfState {
  return {
    magazine: runtime.magazine,
    reserve: runtime.reserve,
    weaponState: weaponStateCode(runtime.state),
    cooldown: runtime.cooldown,
    reloadRemaining: runtime.reloadRemaining,
    shotCounter: runtime.shotsFired,
    respawnMs,
  };
}

/** Puts a weapon into the state a self block describes: the client's reconciliation. */
export function adoptSelfWeapon(runtime: WeaponRuntime, self: Readonly<SelfState>): void {
  runtime.magazine = self.magazine;
  runtime.reserve = self.reserve;
  runtime.state = weaponStateFromCode(self.weaponState);
  runtime.cooldown = self.cooldown;
  runtime.reloadRemaining = self.reloadRemaining;
  runtime.shotsFired = self.shotCounter;
}
