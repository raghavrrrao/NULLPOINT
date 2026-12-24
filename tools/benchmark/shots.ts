import type { PageShots } from "../../packages/client/src/benchmark/report.ts";

/** What one scripted player was told by the server. */
export interface Witness {
  readonly playerId: number | null;
  /** Shots by who fired. */
  readonly seen: ReadonlyMap<number, number>;
}

export interface ShotTally {
  /** Every shot the server resolved. */
  readonly total: number;
  /** The page's own player first. */
  readonly players: readonly { readonly playerId: number; readonly server: number; readonly page: number }[];
}

/**
 * Sets what the page showed beside what the server did, player by player. Where
 * no scripted player was told of someone's shots, as when there are none, theirs
 * are what is left of the total.
 */
export function tallyShots(page: PageShots, witnesses: readonly Witness[], total: number): ShotTally {
  const seen = new Map<number, number>();
  for (const witness of witnesses) {
    for (const [id, count] of witness.seen) seen.set(id, Math.max(seen.get(id) ?? 0, count));
  }
  const known = [{ playerId: page.playerId, shown: page.fired }, ...page.others];
  const accounted = [...seen.values()].reduce((sum, count) => sum + count, 0);
  const unseen = known.filter(({ playerId }) => !seen.has(playerId));
  return {
    total,
    players: known.map(({ playerId, shown }) => ({
      playerId,
      server: seen.get(playerId) ?? (unseen.length === 1 ? total - accounted : 0),
      page: shown,
    })),
  };
}

/** Why a run with everyone firing cannot be used, or null if everyone did and the page showed it all. */
export function shotFault({ total, players }: ShotTally, expected: number): string | null {
  if (players.length !== expected) return `the page knew of ${players.length} of the ${expected} players`;
  const idle = players.filter(({ server }) => server === 0);
  if (idle.length > 0) return `by the server's count, ${idle.length} of the ${expected} players never fired`;
  const sum = players.reduce((all, { server }) => all + server, 0);
  if (sum !== total) return `the server resolved ${total} shots but told of ${sum}`;
  const wrong = players.find(({ server, page }) => server !== page);
  if (wrong !== undefined) return `player ${wrong.playerId} fired ${wrong.server} shots and the page had ${wrong.page}`;
  // Everyone fires for as long: far fewer than the most means one of them hardly did.
  const most = Math.max(...players.map(({ server }) => server));
  const few = players.find(({ server }) => server < most / 2);
  if (few !== undefined) return `player ${few.playerId} fired only ${few.server} shots, and another ${most}`;
  return null;
}
