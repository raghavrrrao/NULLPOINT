import { CAMERA_CONFIG } from "@nullpoint/shared";

const RATE = CAMERA_CONFIG.releaseRate;
/** Room that appears faster than this in one frame is an edge clearing, not a wall receding, m. */
const EDGE = 0.2;

/**
 * A length the walls take from the camera and give back.
 *
 * Taken no faster than the speed it is told: the target already allows for what
 * is coming, and the exact limit is applied after it ({@link cut}). Given back by
 * a critically damped spring starting from rest, so the camera neither jolts as
 * an obstruction clears nor overshoots where it is going.
 *
 * When an edge clears it is held for up to `CAMERA_CONFIG.holdTime` first, or
 * until {@link letGo}. A player aiming past a pillar brings its edge in and out
 * of the way with every small correction, and the camera would pump in and out
 * with it.
 */
export class Give {
  private length: number;
  /** How fast it is being given back, per second. */
  private speed = 0;
  private lastTarget = 0;
  /** Time left before it starts to be given back, s. */
  private hold = 0;
  private edgeCleared = false;

  constructor(length: number) {
    this.length = length;
  }

  get value(): number {
    return this.length;
  }

  /** Whether the last {@link toward} found that an edge had just got out of the way. */
  get justCleared(): boolean {
    return this.edgeCleared;
  }

  /** Stops waiting: the edge is not coming back. */
  letGo(): void {
    this.hold = 0;
  }

  /** Sets it outright, at rest. */
  reset(length: number): void {
    this.length = length;
    this.lastTarget = length;
    this.speed = 0;
    this.hold = 0;
  }

  /** Moves toward `target` for `dt` seconds, shortening at no more than `closingSpeed`, m/s. */
  toward(target: number, closingSpeed: number, dt: number): void {
    this.edgeCleared = target - this.lastTarget > EDGE;
    if (this.edgeCleared) this.hold = CAMERA_CONFIG.holdTime;
    this.lastTarget = target;
    if (target <= this.length) {
      this.cut(Math.max(target, this.length - closingSpeed * dt));
      return;
    }
    if (this.hold > 0) {
      this.hold -= dt;
      this.speed = 0;
      return;
    }
    const drift = this.speed + RATE * (this.length - target);
    const length = this.after(target, dt);
    this.speed = (this.speed - RATE * drift * dt) * Math.exp(-RATE * dt);
    this.length = length;
  }

  /** What it will have been given back to in `time` seconds, on the way to `target`. */
  after(target: number, time: number): number {
    if (target <= this.length) return target;
    time -= this.hold;
    if (time <= 0) return this.length;
    const gap = this.length - target;
    const drift = this.speed + RATE * gap;
    return target + (gap + drift * time) * Math.exp(-RATE * time);
  }

  /** Shortens to `length` at once. Never lengthens. */
  cut(length: number): void {
    if (length > this.length) return;
    this.length = length;
    this.speed = 0;
  }
}
