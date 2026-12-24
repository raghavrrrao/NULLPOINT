import { MAX_HEALTH, clamp, type Vec3 } from "@nullpoint/shared";

/**
 * Which way a hit came from: an arc around the crosshair pointing toward the
 * attacker, fading over a second, and a red edge vignette scaled by how much
 * the hit took.
 *
 * The arc keeps pointing at where the attacker stood when they fired as the
 * player turns, so turning toward the arc turns toward the shooter.
 */

/** How long one arc lasts, seconds. */
const ARC_SECONDS = 1;
/** How long the vignette lasts, seconds. */
const VIGNETTE_SECONDS = 0.6;
/** Arcs shown at once; a further hit replaces the oldest. */
const ARC_COUNT = 4;

/**
 * The screen angle of `to` as seen from `from` facing `yaw`, radians:
 * 0 straight ahead (up on screen), growing clockwise, so π/2 is to the right.
 *
 * Yaw follows the camera's convention: yaw 0 looks along −Z, and a positive
 * yaw turns toward −X.
 */
export function damageDirectionAngle(yaw: number, from: Readonly<Vec3>, to: Readonly<Vec3>): number {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const ahead = -Math.sin(yaw) * dx - Math.cos(yaw) * dz;
  const right = Math.cos(yaw) * dx - Math.sin(yaw) * dz;
  return Math.atan2(right, ahead);
}

interface Arc {
  readonly element: HTMLElement;
  readonly source: Vec3;
  remaining: number;
}

export interface DamageIndicatorElements {
  /** Holds the arcs; each is created here, centred on the crosshair. */
  readonly arcs: HTMLElement;
  readonly vignette: HTMLElement;
}

export class DamageIndicator {
  private readonly elements: DamageIndicatorElements;
  private readonly arcs: Arc[] = [];
  private next = 0;
  private vignetteRemaining = 0;
  private vignetteStrength = 0;
  private shown = 0;
  private lastAngle = 0;

  constructor(elements: DamageIndicatorElements, document: Document) {
    this.elements = elements;
    for (let i = 0; i < ARC_COUNT; i++) {
      const element = document.createElement("div");
      element.className = "damage-arc";
      element.style.opacity = "0";
      elements.arcs.append(element);
      this.arcs.push({ element, source: { x: 0, y: 0, z: 0 }, remaining: 0 });
    }
    elements.vignette.style.opacity = "0";
  }

  /** Hits shown since construction: observable where a fading opacity is not. */
  get count(): number {
    return this.shown;
  }

  /** The newest arc's angle, radians, as last drawn. For the development hooks. */
  get angle(): number {
    return this.lastAngle;
  }

  show(attackerPosition: Readonly<Vec3>, damage: number): void {
    const arc = this.arcs[this.next];
    this.next = (this.next + 1) % ARC_COUNT;
    if (arc === undefined) return;
    arc.source.x = attackerPosition.x;
    arc.source.y = attackerPosition.y;
    arc.source.z = attackerPosition.z;
    arc.remaining = ARC_SECONDS;
    this.shown += 1;
    // Several quick hits stack toward full strength rather than resetting it.
    this.vignetteStrength = clamp(this.vignetteStrength * 0.5 + damage / (MAX_HEALTH * 0.5), 0.25, 1);
    this.vignetteRemaining = VIGNETTE_SECONDS;
  }

  clear(): void {
    for (const arc of this.arcs) {
      arc.remaining = 0;
      arc.element.style.opacity = "0";
    }
    this.vignetteRemaining = 0;
    this.vignetteStrength = 0;
    this.elements.vignette.style.opacity = "0";
  }

  /**
   * @param position The local player's position.
   * @param yaw      The camera's yaw.
   */
  update(position: Readonly<Vec3>, yaw: number, dt: number): void {
    let newest = -1;
    for (const arc of this.arcs) {
      if (arc.remaining <= 0) continue;
      arc.remaining = Math.max(0, arc.remaining - dt);
      const angle = damageDirectionAngle(yaw, position, arc.source);
      if (arc.remaining > newest) {
        newest = arc.remaining;
        this.lastAngle = angle;
      }
      arc.element.style.transform = `rotate(${angle.toFixed(3)}rad)`;
      arc.element.style.opacity = (arc.remaining / ARC_SECONDS).toFixed(2);
    }
    if (this.vignetteRemaining > 0) {
      this.vignetteRemaining = Math.max(0, this.vignetteRemaining - dt);
      if (this.vignetteRemaining === 0) this.vignetteStrength = 0;
      this.elements.vignette.style.opacity = (
        (this.vignetteRemaining / VIGNETTE_SECONDS) *
        this.vignetteStrength
      ).toFixed(2);
    }
  }
}
