import { MAX_HEALTH, clamp } from "@nullpoint/shared";

/**
 * The local player's health: a bar, its number, and a trailing "ghost" that
 * shows how much the last hit took (`PROJECT_STATUS.md` Phase 9, HUD
 * direction — Phase 5 builds only the combat elements in that style).
 *
 * Shows what the server says and nothing else. Health is never predicted: a
 * client cannot know it was hit until the server tells it.
 */

/** Below this the bar turns to the danger colour and pulses. */
export const LOW_HEALTH = 30;
/** How long the ghost holds before it starts to drain, seconds. */
const GHOST_HOLD_SECONDS = 0.35;
/** How fast the ghost drains once it starts, health per second. */
const GHOST_DRAIN_PER_SECOND = 90;

export interface HealthHudElements {
  readonly root: HTMLElement;
  readonly fill: HTMLElement;
  readonly ghost: HTMLElement;
  readonly value: HTMLElement;
}

export class HealthHud {
  private readonly elements: HealthHudElements;
  private health = MAX_HEALTH;
  private ghost = MAX_HEALTH;
  private ghostHold = 0;
  private shownText = "";
  private shownFill = -1;
  private shownGhost = -1;
  private shownLow = false;

  constructor(elements: HealthHudElements) {
    this.elements = elements;
  }

  get value(): number {
    return this.health;
  }

  setVisible(visible: boolean): void {
    this.elements.root.hidden = !visible;
  }

  /** The server's word on the local player's health. */
  set(health: number): void {
    const next = clamp(Math.round(health), 0, MAX_HEALTH);
    if (next < this.health) this.ghostHold = GHOST_HOLD_SECONDS;
    else this.ghost = next; // Healing — a respawn — needs no trail.
    this.health = next;
  }

  /** Once per rendered frame; touches the DOM only when something changed. */
  update(dt: number): void {
    if (this.ghost > this.health) {
      if (this.ghostHold > 0) this.ghostHold = Math.max(0, this.ghostHold - dt);
      else this.ghost = Math.max(this.health, this.ghost - GHOST_DRAIN_PER_SECOND * dt);
    }

    const text = String(this.health);
    if (text !== this.shownText) {
      this.elements.value.textContent = text;
      this.shownText = text;
    }
    const fill = Math.round((this.health / MAX_HEALTH) * 1000) / 10;
    if (fill !== this.shownFill) {
      this.elements.fill.style.width = `${fill}%`;
      this.shownFill = fill;
    }
    const ghost = Math.round((this.ghost / MAX_HEALTH) * 1000) / 10;
    if (ghost !== this.shownGhost) {
      this.elements.ghost.style.width = `${ghost}%`;
      this.shownGhost = ghost;
    }
    const low = this.health > 0 && this.health < LOW_HEALTH;
    if (low !== this.shownLow) {
      this.elements.root.classList.toggle("low", low);
      this.shownLow = low;
    }
  }
}
