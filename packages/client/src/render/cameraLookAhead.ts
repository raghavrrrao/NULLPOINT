import { CAMERA_CONFIG, PLAYER_CONFIG, clamp, type Vec3 } from "@nullpoint/shared";

import type { Give } from "./cameraGive.ts";
import { DOWN, UP, type CameraSweeps } from "./cameraSweeps.ts";

const config = CAMERA_CONFIG;

/** How many times it looks into the look-ahead: every third of a metre at a run. */
const LOOKS = 8;
/** The boom shortens by more than this from one look to the next when an edge comes between them, m. */
const EDGE = 0.2;
/** Halvings that time an edge, to about a hundredth of a second. */
const HALVINGS = 3;
/** How much faster than its closing speed the boom may go for a wall it saw late. */
const HURRY = 1.5;
/** Less headroom than this is not worth rising into, m. */
const SLIGHT = 0.02;
/** As far down as it is worth looking for the ground, m. */
const DEEP = 5;
/** Feet further than this above the ground are in the air, m. */
const AIRBORNE = 0.1;

/** The framing the camera wants, before the walls have their say. */
export interface Framing {
  /** The character's feet. */
  readonly feet: Readonly<Vec3>;
  /**
   * The look pivot. It trails the character and eases into a crouch, so where it
   * would be may already be inside something the character has gone round or under.
   */
  readonly pivot: Readonly<Vec3>;
  /** Height above the ground the pivot settles at, m. */
  readonly pivotHeight: number;
  /** Where the player looks, radians. */
  readonly yaw: number;
  readonly pitch: number;
  /** Offset to the right of the pivot, m. Positive. */
  readonly shoulder: number;
  /** Boom length back from the shoulder, m. */
  readonly distance: number;
  /** Highest the camera may rise above the pivot, m. */
  readonly maxRise: number;
}

/** How the view is moving: what lets the camera see a wall before it arrives. */
export interface ViewMotion {
  /** The character's velocity across the ground, m/s. */
  readonly x: number;
  readonly z: number;
  /** How fast the pivot rises, m/s: negative in a fall, a landing or a crouch. */
  readonly y: number;
  /** How fast the view turns, radians per second. */
  readonly yawRate: number;
  readonly pitchRate: number;
}

/** How far the camera may go each way from the pivot: up, then right, then back, m. */
export interface Room {
  rise: number;
  shoulder: number;
  distance: number;
}

/** 0 to 1 with a gentle start and a gentle end. */
function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * What the camera should be easing toward: what the walls allow now, and
 * whatever they are about to stop allowing, with the time left spent getting
 * there.
 *
 * It asks what the walls will allow over the next `CAMERA_CONFIG.lookAhead`
 * seconds if the player keeps doing what they are doing, so a pillar is closed in
 * on over that time rather than in the one frame it arrives in.
 */
export class CameraLookAhead {
  private readonly sweeps: CameraSweeps;
  private readonly boom: Give;
  private readonly shoulder: Give;

  private readonly target: Room = { rise: 0, shoulder: 0, distance: 0 };
  private closing = config.closingSpeed;

  // Scratch: this runs every frame and must not allocate.
  private readonly now: Room = { rise: 0, shoulder: 0, distance: 0 };
  private readonly then: Room = { rise: 0, shoulder: 0, distance: 0 };
  private readonly later: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly heading: Vec3 = { x: 0, y: 0, z: 0 };
  /** The lowest the pivot can come to from here: riding above the ground below the character. */
  private lowest = 0;
  /** What pulls it there, m/s²: gravity in the air, nothing on the ground. */
  private pull = 0;

  /** `boom` and `shoulder` are where the camera is now. They are only read. */
  constructor(sweeps: CameraSweeps, boom: Give, shoulder: Give) {
    this.sweeps = sweeps;
    this.boom = boom;
    this.shoulder = shoulder;
  }

  /** Where the camera should be easing to, as of the last {@link look}. */
  get wanted(): Readonly<Room> {
    return this.target;
  }

  /** How fast the boom may close in on it, m/s. */
  get closingSpeed(): number {
    return this.closing;
  }

  /**
   * Looks from `pivot` along the view, now and ahead. `body` is a point inside
   * the character, straight above their feet.
   */
  look(framing: Framing, motion: ViewMotion, pivot: Readonly<Vec3>, body: Readonly<Vec3>): void {
    const { target, now, then } = this;
    this.probe(framing, pivot, framing.yaw, framing.pitch, 0, 0, now);
    target.rise = now.rise;
    target.shoulder = now.shoulder;
    target.distance = now.distance;
    this.closing = config.closingSpeed;

    const speed = Math.hypot(motion.x, motion.y, motion.z);
    const turning = Math.hypot(motion.yawRate, motion.pitchRate);
    if (speed < 0.1 && turning < 0.05) return;
    const ground = this.groundBelow(body);
    this.lowest = ground + framing.pivotHeight;
    this.pull = framing.feet.y - ground > AIRBORNE ? Math.abs(PLAYER_CONFIG.gravity) : 0;
    // A fast turn looks less far into the future, so that it never looks at
    // walls the view may well stop short of.
    const horizon = Math.min(config.lookAhead, config.lookAheadTurn / Math.max(turning, 1e-6));

    let before = now.distance;
    for (let i = 1; i <= LOOKS; i++) {
      const time = (horizon * i) / LOOKS;
      this.probeAt(framing, motion, pivot, time);
      this.allowFor(time / horizon);
      const { distance } = then;
      // Seen late, as when the player has only just begun to turn: hurry, so
      // that less of it is left to be cut.
      const needed = (this.boom.value - distance) / time;
      this.closing = clamp(needed, this.closing, config.closingSpeed * HURRY);
      if (before - distance > EDGE) this.timeEdge(framing, motion, pivot, time, horizon, before);
      before = distance;
    }
  }

  /**
   * Finds when, since the look before the one at `blocked` seconds, the boom
   * stops having `before` to itself. Without it the approach goes in bursts, one
   * each time another look finds the same edge.
   */
  private timeEdge(
    framing: Framing,
    motion: ViewMotion,
    pivot: Readonly<Vec3>,
    blocked: number,
    horizon: number,
    before: number,
  ): void {
    let clear = blocked - horizon / LOOKS;
    for (let i = 0; i < HALVINGS; i++) {
      const middle = (clear + blocked) / 2;
      this.probeAt(framing, motion, pivot, middle);
      if (before - this.then.distance > EDGE) {
        blocked = middle;
        this.allowFor(middle / horizon);
      } else clear = middle;
    }
  }

  /** Folds what `then` allows into the target, with `share` of the look-ahead left before it does. */
  private allowFor(share: number): void {
    const left = smoothstep(share);
    const { target, then } = this;
    target.distance = Math.min(target.distance, then.distance + (config.distance - then.distance) * left);
    target.shoulder = Math.min(target.shoulder, then.shoulder + (config.aimShoulderOffset - then.shoulder) * left);
    target.rise = Math.max(target.rise, then.rise * (1 - left));
  }

  /** What the walls will allow `time` seconds on, if the player keeps this up. Written to `then`. */
  private probeAt(framing: Framing, motion: ViewMotion, pivot: Readonly<Vec3>, time: number): void {
    this.travel(motion, pivot, time);
    this.probe(
      framing,
      this.later,
      framing.yaw + motion.yawRate * time,
      clamp(framing.pitch + motion.pitchRate * time, config.minPitch, config.maxPitch),
      time,
      config.lookAheadMargin,
      this.then,
    );
  }

  /**
   * How far the walls would let the camera go from `pivot`, looking along `yaw`
   * and `pitch`, `time` seconds from now.
   */
  private probe(
    framing: Framing,
    pivot: Readonly<Vec3>,
    yaw: number,
    pitch: number,
    time: number,
    margin: number,
    out: Room,
  ): void {
    const { sweeps } = this;
    sweeps.aim(yaw, pitch);
    // The boom starts from the shoulder the camera will have got back to by
    // then, not from the one it would like.
    const offset = this.shoulder.after(framing.shoulder, time);
    out.rise = 0;
    out.shoulder = sweeps.shoulder(pivot, 0, config.aimShoulderOffset, margin);
    out.distance = sweeps.boom(pivot, 0, Math.min(out.shoulder, offset), margin);
    if (out.shoulder >= framing.shoulder && out.distance >= framing.distance) return;

    // Something is in the way. Would the view from above it be better?
    const ceiling = sweeps.clear(pivot, UP, framing.maxRise);
    if (ceiling < SLIGHT) return;
    const shoulder = sweeps.shoulder(pivot, ceiling, config.aimShoulderOffset, margin);
    const distance = sweeps.boom(pivot, ceiling, Math.min(shoulder, offset), margin);
    const gained = Math.min(distance, framing.distance) - Math.min(out.distance, framing.distance);
    const lost = framing.shoulder - Math.min(shoulder, framing.shoulder);
    // Worth rising for the boom it saves, or to see over the head the shoulder
    // offset no longer clears. In proportion, so that neither switches on.
    const worth = Math.max(clamp(gained / config.riseGain, 0, 1), clamp(lost / framing.shoulder, 0, 1));
    out.rise = ceiling * worth;
    out.shoulder += (shoulder - out.shoulder) * worth;
    out.distance += (distance - out.distance) * worth;
  }

  /** Height of the ground under the character, m; a long way down if there is none. */
  private groundBelow(body: Readonly<Vec3>): number {
    const hit = this.sweeps.sweep(body, DOWN, DEEP);
    return body.y - config.collisionRadius - (hit === null ? DEEP : hit.distance);
  }

  /**
   * Where the pivot will be `time` seconds on, written to `later`. It goes round
   * whatever it brushes against, as the character does: stopping there instead
   * would hide the wall that is waiting past the corner.
   */
  private travel(motion: ViewMotion, pivot: Readonly<Vec3>, time: number): void {
    const { heading, later, sweeps } = this;
    later.x = pivot.x;
    // Down with a fall, but no further than the ground lets it. Never up: rising
    // only makes room, and by the time it has, the look from here will say so.
    const fallen = motion.y * time - (this.pull * time * time) / 2;
    later.y = Math.min(pivot.y, Math.max(pivot.y + fallen, this.lowest));
    later.z = pivot.z;
    const speed = Math.hypot(motion.x, motion.z);
    if (speed < 1e-3) return;

    heading.x = motion.x / speed;
    heading.z = motion.z / speed;
    const margin = config.lookAheadMargin;
    const distance = speed * time;
    const hit = sweeps.sweep(later, heading, distance, margin);
    const reached = hit === null ? distance : hit.distance;
    later.x += heading.x * reached;
    later.z += heading.z * reached;
    if (hit === null) return;

    // Stand off from the wall itself, not back along the way: at a shallow angle
    // that would leave the camera all but touching it, and seem to have no room.
    const { normal } = hit;
    later.x += normal.x * (config.collisionPadding - margin);
    later.z += normal.z * (config.collisionPadding - margin);
    const into = heading.x * normal.x + heading.z * normal.z;
    const alongX = heading.x - normal.x * into;
    const alongZ = heading.z - normal.z * into;
    const along = Math.hypot(alongX, alongZ);
    if (along < 0.05) return;
    heading.x = alongX / along;
    heading.z = alongZ / along;
    const slid = sweeps.clear(later, heading, (distance - reached) * along, margin);
    later.x += heading.x * slid;
    later.z += heading.z * slid;
  }
}
