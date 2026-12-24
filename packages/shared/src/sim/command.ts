/**
 * The one translation between what a client sends and what the simulation runs.
 *
 * A predicting client must simulate an input exactly as the server will, and
 * the server only ever sees the wire form: a button bitfield and quantised
 * angles. So the client builds the wire command first and then simulates *that*
 * — through this function, the same one the server calls. Anything the
 * simulation reads that is not on the wire would be a guaranteed misprediction.
 */

import { Button } from "../protocol/constants.ts";
import { decodePitch, decodeYaw, encodePitch, encodeYaw } from "../protocol/quantise.ts";
import type { InputCommand } from "../protocol/messages.ts";
import type { MoveIntent } from "../types/index.ts";

/** Movement buttons for an intent. Fire and Reload are the weapon's, not the motor's, and are passed in. */
export function buttonsFromIntent(intent: Readonly<MoveIntent>, fire = false, reload = false): number {
  let buttons = 0;
  if (intent.forward > 0) buttons |= Button.Forward;
  if (intent.forward < 0) buttons |= Button.Back;
  if (intent.right < 0) buttons |= Button.Left;
  if (intent.right > 0) buttons |= Button.Right;
  if (intent.jump) buttons |= Button.Jump;
  if (intent.crouch) buttons |= Button.Crouch;
  if (intent.sprint) buttons |= Button.Sprint;
  if (intent.walk) buttons |= Button.Walk;
  if (intent.aim) buttons |= Button.Aim;
  if (fire) buttons |= Button.Fire;
  if (reload) buttons |= Button.Reload;
  return buttons;
}

/** The yaw the server will decode from `yaw`, radians. */
export function quantisedYaw(yaw: number): number {
  return decodeYaw(encodeYaw(yaw));
}

/** The pitch the server will decode from `pitch`, radians. */
export function quantisedPitch(pitch: number): number {
  return decodePitch(encodePitch(pitch));
}

/** A command as it will arrive at the server: angles already through quantisation. */
export function createInputCommand(sequence: number, buttons: number, yaw: number, pitch: number): InputCommand {
  return { sequence, buttons, yaw: quantisedYaw(yaw), pitch: quantisedPitch(pitch) };
}

/**
 * The command a dead player's command is applied as (`NETWORK_PROTOCOL.md`
 * §4.2.2): every button released, only the look direction kept. The server
 * applies it and the client predicts it, so a dead player stands still on
 * both sides.
 */
export function releasedCommand(command: Readonly<InputCommand>): InputCommand {
  return { sequence: command.sequence, buttons: 0, yaw: command.yaw, pitch: command.pitch };
}

/**
 * Fills `out` with the intent a command means.
 *
 * `aimSpeedMultiplier` is the carried weapon's aimed movement speed. It is a
 * parameter, not a lookup, so the movement simulation still knows nothing about
 * weapons; both sides pass the same value because both carry the same weapon
 * until the roster exists (`PROJECT.md` Q4).
 */
export function intentFromCommand(
  command: Readonly<InputCommand>,
  aimSpeedMultiplier: number,
  out: MoveIntent,
): MoveIntent {
  const b = command.buttons;
  out.forward = (b & Button.Forward ? 1 : 0) - (b & Button.Back ? 1 : 0);
  out.right = (b & Button.Right ? 1 : 0) - (b & Button.Left ? 1 : 0);
  out.cameraYaw = command.yaw;
  out.sprint = (b & Button.Sprint) !== 0;
  out.walk = (b & Button.Walk) !== 0;
  out.crouch = (b & Button.Crouch) !== 0;
  out.aim = (b & Button.Aim) !== 0;
  out.jump = (b & Button.Jump) !== 0;
  out.speedMultiplier = out.aim ? aimSpeedMultiplier : 1;
  return out;
}

/**
 * The intent for a tick with no command: the last one held, minus anything that
 * moves or jumps. Crouch, aim and facing persist, so a player who stops sending
 * does not stand up or turn.
 */
export function idleIntent(last: Readonly<MoveIntent>, out: MoveIntent): MoveIntent {
  if (out !== last) Object.assign(out, last);
  out.forward = 0;
  out.right = 0;
  out.jump = false;
  return out;
}
