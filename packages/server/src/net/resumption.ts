import { randomBytes } from "node:crypto";

import { RESUME_TOKEN_BYTES } from "@nullpoint/shared";

/**
 * How long a player whose connection dropped is kept for that client to come
 * back, ms (`NETWORK_PROTOCOL.md` §3.1, `PROJECT.md` A-9).
 *
 * Longer than the minute a browser may leave a hidden tab's timers unrun, so a
 * tab that was put away and frozen can still return to its own player. Not much
 * longer: until it runs out the player stands in the world and holds a place.
 */
export const RESUME_GRACE_MS = 120_000;

interface Entry {
  readonly playerId: number;
  /** Set while the player's connection is gone: when they are given up on. */
  suspendedUntilMs: number | null;
}

/**
 * Resume tokens: who may take back a player whose connection dropped.
 *
 * Every welcome issues a fresh random token for that player, replacing any
 * before it. While the player is connected their token resumes nothing; once
 * the connection is gone without a goodbye they are **suspended**, and a hello
 * carrying the token within the grace takes them back — once, after which the
 * token is spent.
 *
 * A token is a bearer secret: 128 random bits, never logged. Until Phase 7 it
 * is the only thing tying a returning client to its player; from then a resume
 * must also come from the same verified account (`PROJECT.md` A-9).
 */
export class ResumeTokens {
  /** Keyed by the token, hex-encoded. */
  private readonly entries = new Map<string, Entry>();
  /** Each player's current token, so a new one replaces it. */
  private readonly tokenOf = new Map<number, string>();
  private readonly graceMs: number;
  private readonly random: (bytes: number) => Uint8Array;

  constructor(graceMs = RESUME_GRACE_MS, random: (bytes: number) => Uint8Array = randomBytes) {
    this.graceMs = graceMs;
    this.random = random;
  }

  /** Players currently suspended. */
  get suspendedCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) if (entry.suspendedUntilMs !== null) count += 1;
    return count;
  }

  /** A new token for `playerId`, voiding any earlier one. */
  issue(playerId: number): Uint8Array {
    this.forget(playerId);
    let token: Uint8Array;
    let key: string;
    // 128 random bits do not collide in practice; the loop only makes it certain.
    do {
      token = Uint8Array.from(this.random(RESUME_TOKEN_BYTES));
      key = hex(token);
    } while (this.entries.has(key));
    this.entries.set(key, { playerId, suspendedUntilMs: null });
    this.tokenOf.set(playerId, key);
    return token;
  }

  /** The player's connection is gone; keep them for the grace. */
  suspend(playerId: number, nowMs: number): void {
    const key = this.tokenOf.get(playerId);
    const entry = key === undefined ? undefined : this.entries.get(key);
    if (entry !== undefined) entry.suspendedUntilMs = nowMs + this.graceMs;
  }

  /**
   * The suspended player this token resumes, or `null` — for no token, an
   * unknown or spent one, one past its grace, or one whose player is still
   * connected. On success the token is spent; the caller issues the next.
   */
  claim(token: Uint8Array | undefined, nowMs: number): number | null {
    if (token === undefined || token.byteLength !== RESUME_TOKEN_BYTES) return null;
    const key = hex(token);
    const entry = this.entries.get(key);
    if (entry === undefined || entry.suspendedUntilMs === null || nowMs >= entry.suspendedUntilMs) return null;
    this.forget(entry.playerId);
    return entry.playerId;
  }

  /** Suspended players whose grace has run out, now forgotten. The caller removes them. */
  expire(nowMs: number): number[] {
    const expired: number[] = [];
    for (const entry of this.entries.values()) {
      if (entry.suspendedUntilMs !== null && nowMs >= entry.suspendedUntilMs) expired.push(entry.playerId);
    }
    for (const playerId of expired) this.forget(playerId);
    return expired;
  }

  /** The player is gone for good; their token resumes nothing. */
  forget(playerId: number): void {
    const key = this.tokenOf.get(playerId);
    if (key === undefined) return;
    this.tokenOf.delete(playerId);
    this.entries.delete(key);
  }
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}
