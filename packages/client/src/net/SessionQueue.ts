import type { CombatEvent, PlayerSnapshotState, SelfState } from "@nullpoint/shared";

import type { NetworkListener, QueuedEvent } from "./sessionTypes.ts";

/**
 * Combat events held for the game loop at most. They are cosmetic — the state
 * they announce arrives in snapshots as well — so while the page is in the
 * background, and nothing takes them, the oldest are dropped rather than kept
 * without limit.
 */
export const MAX_QUEUED_COMBAT_EVENTS = 256;

type RosterEvent = Extract<QueuedEvent, { kind: "start" | "end" | "join" | "leave" }>;

/**
 * What the network session has heard and the game has not yet been told, in
 * arrival order, kept bounded while nobody drains it.
 *
 * While the page is in the background the game loop — which drains this —
 * does not run at all, but messages keep arriving. Roster changes are rare and
 * all kept. The local player's state comes twenty times a second and only the
 * newest matters: reconciling against it gives the same result as reconciling
 * against every one before it in turn. Combat events are capped.
 */
export class SessionQueue {
  private readonly events: QueuedEvent[] = [];
  private combat = 0;
  private dropped = 0;

  /** Combat events thrown away unread, since construction. */
  get droppedCombatEvents(): number {
    return this.dropped;
  }

  get length(): number {
    return this.events.length;
  }

  roster(event: RosterEvent): void {
    this.events.push(event);
  }

  /**
   * The local player's newest server state. Replaces one still waiting unless
   * a roster change came between them — combat events do not count, so a fight
   * in a background tab cannot make the states pile up.
   */
  local(ack: number, state: PlayerSnapshotState, self: SelfState): void {
    for (let index = this.events.length - 1; index >= 0; index--) {
      const kind = this.events[index]?.kind;
      if (kind === "combat") continue;
      if (kind === "local") this.events.splice(index, 1);
      break;
    }
    this.events.push({ kind: "local", ack, state, self });
  }

  /** A combat event, dropping the oldest held one past {@link MAX_QUEUED_COMBAT_EVENTS}. */
  combatEvent(event: CombatEvent): void {
    if (this.combat >= MAX_QUEUED_COMBAT_EVENTS) {
      const oldest = this.events.findIndex((queued) => queued.kind === "combat");
      if (oldest >= 0) {
        this.events.splice(oldest, 1);
        this.combat -= 1;
        this.dropped += 1;
      }
    }
    this.events.push({ kind: "combat", event });
    this.combat += 1;
  }

  /** Hands every event to `listener` in arrival order; with no listener, discards them. */
  drain(listener: NetworkListener | null): void {
    while (this.events.length > 0) {
      const event = this.events.shift();
      if (event === undefined) continue;
      if (event.kind === "combat") this.combat -= 1;
      if (listener === null) continue;
      switch (event.kind) {
        case "start":
          listener.onSessionStart(event.playerId);
          break;
        case "end":
          listener.onSessionEnd();
          break;
        case "join":
          listener.onPlayerJoin(event.playerId, event.name);
          break;
        case "leave":
          listener.onPlayerLeave(event.playerId);
          break;
        case "local":
          listener.onLocalState(event.ack, event.state, event.self);
          break;
        case "combat":
          listener.onCombat(event.event);
          break;
      }
    }
  }
}
