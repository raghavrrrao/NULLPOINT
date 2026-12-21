/**
 * Shown while the local player is dead: who killed them, and when they come
 * back (`PROJECT.md` pillar 1 — you can always tell who killed you).
 *
 * The countdown is the server's, from each snapshot's self block; between
 * snapshots it runs down locally so it does not stutter. The respawn itself
 * happens when the server says so, whatever the countdown shows.
 */

export interface DeathOverlayElements {
  readonly root: HTMLElement;
  readonly killer: HTMLElement;
  readonly countdown: HTMLElement;
}

export class DeathOverlay {
  private readonly elements: DeathOverlayElements;
  private active = false;
  private remainingMs = 0;
  private shownText = "";

  constructor(elements: DeathOverlayElements) {
    this.elements = elements;
    elements.root.hidden = true;
  }

  get visible(): boolean {
    return this.active;
  }

  get killerText(): string {
    return this.elements.killer.textContent;
  }

  /**
   * @param killerName Already sanitised; set as text, never as markup. Empty
   *                   when unknown — a death seen only in a snapshot.
   */
  show(killerName: string, headshot: boolean, respawnMs: number): void {
    this.active = true;
    this.remainingMs = respawnMs;
    const by = killerName === "" ? "Eliminated" : `Eliminated by ${killerName}`;
    this.elements.killer.textContent = `${by}${headshot ? " · headshot" : ""}`;
    this.shownText = "";
    this.elements.root.hidden = false;
  }

  /** The server's countdown, from the self block. */
  sync(respawnMs: number): void {
    if (this.active) this.remainingMs = respawnMs;
  }

  hide(): void {
    this.active = false;
    this.elements.root.hidden = true;
  }

  update(dt: number): void {
    if (!this.active) return;
    this.remainingMs = Math.max(0, this.remainingMs - dt * 1000);
    const text = this.remainingMs > 0 ? `Respawning in ${(this.remainingMs / 1000).toFixed(1)}` : "Respawning";
    if (text !== this.shownText) {
      this.elements.countdown.textContent = text;
      this.shownText = text;
    }
  }
}
