import {
  RECONNECT_INITIAL_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
  ROOM_FULL_RETRY_DELAY_MS,
  ReasonCode,
} from "@nullpoint/shared";

/** How a connection ended, as far as the client could tell. */
export interface CloseInfo {
  /**
   * The server's reason — from an `S_REJECT` or a 4000-range close code — or
   * one the client assigned itself (a handshake that timed out, a frame it could
   * not decode). `null` means the transport simply went away.
   */
  readonly reason: ReasonCode | null;
  readonly detail: string;
  /** Whether this connection got as far as `S_WELCOME`. */
  readonly established: boolean;
}

export type ReconnectDecision =
  | { readonly retry: true; readonly delayMs: number }
  | { readonly retry: false; readonly why: string };

/**
 * Reasons that reconnecting cannot fix. Retrying any of them would repeat the
 * same failure in a loop:
 *
 * - `Normal` — the session was ended on purpose.
 * - `VersionMismatch` — this build cannot talk to that server; reload.
 * - `AuthFailed` — the same token would be refused again.
 * - `Kicked` — the server asked this client to stay away.
 * - The protocol violations — the server is saying this client is broken, and
 *   it would send the same thing again.
 */
const TERMINAL_REASONS: ReadonlySet<ReasonCode> = new Set<ReasonCode>([
  ReasonCode.Normal,
  ReasonCode.VersionMismatch,
  ReasonCode.AuthFailed,
  ReasonCode.Kicked,
  ReasonCode.ProtocolError,
  ReasonCode.UnknownMessage,
  ReasonCode.BadLength,
  ReasonCode.InvalidField,
  ReasonCode.MessageTooLarge,
  ReasonCode.RateLimited,
]);

/** ±20 % on every delay, so clients dropped together do not return together. */
const JITTER = 0.2;

/**
 * When to try again after a connection ends, and when not to.
 *
 * Exponential backoff — 1 s, 2 s, 4 s … capped at 15 s — with jitter, reset
 * once a connection is established again. A full room is retried no sooner
 * than every 5 s: a slot opens when someone leaves, not because a client asked
 * quickly. `random` is injected so the schedule is testable.
 */
export class ReconnectPolicy {
  private attempt = 0;
  private readonly random: () => number;

  constructor(random: () => number = Math.random) {
    this.random = random;
  }

  /** Consecutive failed attempts since the last established connection. */
  get attempts(): number {
    return this.attempt;
  }

  /** A connection reached `S_WELCOME`: the next failure starts the schedule over. */
  established(): void {
    this.attempt = 0;
  }

  next(close: CloseInfo): ReconnectDecision {
    if (close.reason !== null && TERMINAL_REASONS.has(close.reason)) {
      return { retry: false, why: close.detail };
    }
    const base = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_INITIAL_DELAY_MS * 2 ** this.attempt);
    this.attempt += 1;
    const jittered = base * (1 + JITTER * (2 * this.random() - 1));
    const floor = close.reason === ReasonCode.RoomFull ? ROOM_FULL_RETRY_DELAY_MS : 0;
    return { retry: true, delayMs: Math.round(Math.max(floor, jittered)) };
  }
}

/** Human-readable name for a reason code, for the status banner and the log. */
export function describeReason(reason: ReasonCode | null): string {
  if (reason === null) return "connection lost";
  for (const [name, value] of Object.entries(ReasonCode)) {
    if (value === reason) return name;
  }
  return `reason ${String(reason)}`;
}
