import { damp } from "@nullpoint/shared";

/**
 * The interim death presentation, shared by the local player and everyone
 * else: the whole character topples backward about its feet. Procedural until
 * the character has a death clip.
 *
 * The root's rotation order must be "YXZ" — facing first, then the topple about
 * the character's own right axis.
 */

/** How quickly a killed player topples, per second of exponential approach. */
const FALL_RATE = 9;

/** The topple after this frame: towards flat while dead, standing at once otherwise — a respawn appears standing, not getting up. */
export function nextFall(fall: number, dead: boolean, dt: number): number {
  return dead ? damp(fall, 1, FALL_RATE, dt) : 0;
}

/** The root's pitch for a topple of `fall` (0 standing, 1 on its back), radians. */
export function toppleAngle(fall: number): number {
  return fall * (Math.PI / 2);
}
