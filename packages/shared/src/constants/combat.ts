/**
 * Combat tuning (Phase 5). One source of truth for the client's prediction and
 * the server's authority.
 *
 * The weapon's own numbers — damage, fire rate, ammunition, range, falloff,
 * spread — stay in its `WeaponDefinition` (`combat/weapon.ts`). These are the
 * rules around it: how much a player can take, where a shot can land on them,
 * and how far the server will look back in time for them. The decisions behind
 * each are recorded in `PROJECT.md` (Q4–Q7, decided 2026-12-21).
 *
 * Units follow `CLAUDE.md` §5: metres, seconds, radians; network times in ms.
 */

import { SIM_HZ } from "./sim.ts";

/** Health every player spawns with. No regeneration, no pickups (Q7). */
export const MAX_HEALTH = 100;

/** Damage multiplier for a hit on the head hitbox. */
export const HEADSHOT_MULTIPLIER = 2;

/** Time from death to the server respawning the player (Assumption A-13), ms. */
export const RESPAWN_DELAY_MS = 3000;
/** The same, in simulation ticks, which is what the server counts. */
export const RESPAWN_DELAY_TICKS = Math.round((RESPAWN_DELAY_MS / 1000) * SIM_HZ);

/**
 * Furthest back in time the server rewinds other players to resolve a shot, ms.
 *
 * A shot is resolved against the world as the shooter was drawing it
 * (`viewTimeMs`), so that what they saw on screen is what they hit. Clamping the
 * rewind bounds the cost of that to the victim: they can be hit at most this
 * long after reaching cover. A shot needs a rewind of the shooter's whole round
 * trip plus the interpolation delay (100 ms, more with jitter) plus up to a
 * frame and the room's queue, so 300 ms covers a round trip of roughly
 * 150–180 ms in full (`ARCHITECTURE.md` §5.5).
 */
export const MAX_REWIND_MS = 300;

/**
 * The two hitboxes of a player, relative to their feet.
 *
 * A vertical body capsule over the feet, and a head sphere ahead of them along
 * the body's facing, where the drawn head is. So a rewind needs the position,
 * facing and crouch flag — all in every snapshot — never an animation pose.
 * They are analytic and live only here: nothing about them enters Rapier, whose
 * broad phase must hold the static map and nothing else (`ServerWorld`).
 *
 * Measured against the drawn character (A-16): standing, aiming and crouched,
 * idle. Moving poses differ by a few centimetres.
 */
export interface HitboxConfig {
  /** Head sphere radius, m. */
  readonly headRadius: number;
  /** Head sphere centre above the feet, standing, m. */
  readonly headHeight: number;
  /** Head sphere centre above the feet, crouched, m. */
  readonly crouchHeadHeight: number;
  /** Head sphere centre ahead of the feet along the body's facing, standing, m. */
  readonly headForward: number;
  /** The same, crouched, m. */
  readonly crouchHeadForward: number;
  /** Head sphere centre above the feet and ahead of them in the run clip, m. */
  readonly runHeadHeight: number;
  readonly runHeadForward: number;
  /** The same in the sprint clip, m. */
  readonly sprintHeadHeight: number;
  readonly sprintHeadForward: number;
  /** Body capsule radius, m. */
  readonly bodyRadius: number;
  /** Lower end of the body capsule's centre line above the feet, m. */
  readonly bodyBottom: number;
  /** Upper end of the body capsule's centre line above the feet, standing, m. */
  readonly bodyTop: number;
  /** The same, crouched, m. */
  readonly crouchBodyTop: number;
}

export const HITBOX_CONFIG: HitboxConfig = {
  // 1.51–1.77 m standing: the head of a 1.8 m figure.
  headRadius: 0.13,
  headHeight: 1.64,
  // Measured on the shipped model (A-16, `tests/e2e/hitbox.spec.ts`): the head
  // mesh is 0.25 m tall, and its centre sits at 1.64 m and 0.14–0.16 m ahead of
  // the feet standing or aiming — the rifle carry leans the upper body forward —
  // and at 1.265 m and 0.32 m ahead crouched.
  crouchHeadHeight: 1.265,
  headForward: 0.15,
  crouchHeadForward: 0.32,
  // The run and sprint clips lean into the stride: the head's median centre
  // over each clip, which bobs ±3–4 cm about it.
  runHeadHeight: 1.555,
  runHeadForward: 0.21,
  sprintHeadHeight: 1.49,
  sprintHeadForward: 0.27,
  // Feet to 1.58 m standing, to 1.26 m crouched: the centre line ends at the
  // chest joint (1.30 m, 0.98 m crouched). The body capsule is wider than a
  // torso so that arms and the rifle-holding shoulder count as body.
  bodyRadius: 0.28,
  bodyBottom: 0.28,
  bodyTop: 1.3,
  crouchBodyTop: 0.98,
};

/**
 * Where a shot starts, relative to the shooter.
 *
 * The server cannot see the shooter's animated rifle, so the muzzle it fires
 * from is a nominal one: the look pivot (feet + camera pivot height) plus this
 * offset in the aim frame — right, up and forward of the view. The client's
 * visible muzzle is a few centimetres away from it, which changes nothing at
 * any range a hit is decided by.
 *
 * Shots are traced from the pivot to this point first, so a player pressed up
 * against a wall shoots the wall, not through it.
 */
export const SHOT_MUZZLE_OFFSET = { right: 0.2, up: -0.2, forward: 0.8 } as const;

/**
 * Furthest a shooter's reported camera may be from their look pivot, m.
 *
 * The camera is the client's (it collides and smooths there, never on the
 * server), so each shot reports it as an offset (`C_SHOT`). Its real reach is
 * the 3.5 m boom with the 0.78 m aiming shoulder offset, plus the pivot's
 * follow lag (≤ 0.45 m vertically, ~0.4 m behind a sprint) and the crouch
 * transition: a little over 5 m. A client clamps what it reports to this; the
 * server refuses anything beyond it as `REASON_INVALID_FIELD`.
 */
export const CAMERA_REPORT_MAX_REACH = 6;

/** Gap kept between a wall and a reported camera pulled in front of it, m. */
export const CAMERA_WALL_PADDING = 0.05;
