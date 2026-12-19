import {
  ClientMessageType,
  LIMITS,
  PROTOCOL_VERSION,
  ReasonCode,
  SIM_HZ,
  SNAPSHOT_HZ,
  ServerMessageType,
  checkClientFrameLength,
  closeCodeFor,
  decodeClientMessage,
  encodeServerMessage,
  preflightClientFrame,
  type ServerMessage,
} from "@nullpoint/shared";

import type { Room } from "../rooms/Room.ts";

/** RFC 6455 "normal closure". */
export const NORMAL_CLOSURE = 1000;

/**
 * One client connection's protocol state.
 *
 * Everything a client sends passes through here and is treated as hostile until
 * proven otherwise (`ARCHITECTURE.md` §5.4). The order of checks is the order in
 * `NETWORK_PROTOCOL.md` §6, because which check fires first decides which reason
 * code the client is given.
 *
 * Transport-agnostic on purpose: it is handed bytes and returns frames to send,
 * so it can be driven by a real socket or directly by a test.
 */

/** Token bucket, §6.1. */
class RateLimit {
  private tokens: number;
  private lastRefillMs: number;
  private readonly sustainedPerSecond: number;
  private readonly burst: number;

  constructor(sustainedPerSecond: number, burst: number, nowMs: number) {
    this.sustainedPerSecond = sustainedPerSecond;
    this.burst = burst;
    this.tokens = burst;
    this.lastRefillMs = nowMs;
  }

  take(nowMs: number): boolean {
    const elapsed = Math.max(0, nowMs - this.lastRefillMs) / 1000;
    this.lastRefillMs = nowMs;
    this.tokens = Math.min(this.burst, this.tokens + elapsed * this.sustainedPerSecond);
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

export interface SessionAction {
  /** Frames to send, in order. */
  readonly send: readonly Uint8Array[];
  /** Close the connection after sending, with this code. */
  readonly close?: { readonly code: number; readonly reason: ReasonCode };
}

const NOTHING: SessionAction = { send: [] };

export interface SessionHooks {
  /** Called once the handshake succeeds. Returns the assigned player id. */
  onHandshake(displayName: string): number;
  onLeave(reason: ReasonCode): void;
}

export class Session {
  /** Assigned on a successful handshake; `0` means "not yet identified". */
  private playerId = 0;
  private handshakeComplete = false;
  private rejectedInputs = 0;
  /** Newest `sequence` any `C_INPUT` on this connection has carried. */
  private newestSequence = 0;

  private readonly limits: {
    hello: RateLimit;
    input: RateLimit;
    ping: RateLimit;
    leave: RateLimit;
  };

  private readonly room: Room;
  private readonly hooks: SessionHooks;
  private readonly devAuth: boolean;

  constructor(room: Room, hooks: SessionHooks, devAuth: boolean, nowMs: number) {
    this.room = room;
    this.hooks = hooks;
    this.devAuth = devAuth;
    this.limits = {
      hello: new RateLimit(1, 1, nowMs),
      input: new RateLimit(90, 120, nowMs),
      ping: new RateLimit(4, 8, nowMs),
      leave: new RateLimit(1, 1, nowMs),
    };
  }

  get id(): number {
    return this.playerId;
  }

  get identified(): boolean {
    return this.handshakeComplete;
  }

  get rejectedInputCount(): number {
    return this.rejectedInputs;
  }

  /**
   * Handles one binary frame (§6 step 1, binary-ness, is the transport's).
   *
   * The checks run in exactly the §6 order — framing, type, handshake, length,
   * rate, fields — because the reason code a client receives is decided by which
   * check fires first. The header-only checks run before the full decode so the
   * per-connection ones (handshake, rate) can sit between them where §6 puts
   * them.
   */
  handleFrame(bytes: Uint8Array, nowMs: number, serverTimeMs: number): SessionAction {
    // Steps 2–4: size, non-empty, known client→server type.
    const preflight = preflightClientFrame(bytes);
    if (!preflight.ok) return this.reject(preflight.reason, preflight.detail);
    const type = preflight.message;

    // Step 5: nothing but a handshake is accepted before one has completed —
    // and, per §3, a second handshake is never accepted after one.
    if (!this.handshakeComplete && type !== ClientMessageType.Hello) {
      return this.reject(ReasonCode.ProtocolError, "message before handshake");
    }
    if (this.handshakeComplete && type === ClientMessageType.Hello) {
      return this.reject(ReasonCode.ProtocolError, "second handshake");
    }

    // Step 6: the length matches what the type declares.
    const length = checkClientFrameLength(type, bytes);
    if (!length.ok) {
      this.rejectedInputs += 1;
      return this.reject(length.reason, length.detail);
    }

    // Step 7: charged before the fields are interpreted, so a flood of frames
    // with bad fields still costs tokens and is cut off as a flood.
    if (!this.allow(type, nowMs)) {
      return this.reject(ReasonCode.RateLimited, `rate limit for type 0x${type.toString(16)}`);
    }

    // Step 8: field domains — the full decode.
    const decoded = decodeClientMessage(bytes);
    if (!decoded.ok) {
      if (decoded.reason === ReasonCode.InvalidField || decoded.reason === ReasonCode.BadLength) {
        this.rejectedInputs += 1;
      }
      return this.reject(decoded.reason, decoded.detail);
    }

    const message = decoded.message;
    switch (message.type) {
      case ClientMessageType.Hello:
        return this.handleHello(message.idToken, serverTimeMs);

      case ClientMessageType.Input: {
        // A client may not acknowledge a tick the server has not reached.
        if (message.ackSnapshotTick > this.room.tick) {
          this.rejectedInputs += 1;
          return this.reject(ReasonCode.InvalidField, "ackSnapshotTick is in the future");
        }
        // §4.2 / §6.2: sequences only move forward. Within a message the decoder
        // has already enforced that. Across messages, *overlap* is normal — each
        // message repeats recent commands — so the rule is that a message's
        // newest command may not be older than the newest already received. Over
        // an ordered transport a conforming client can never violate it.
        const newest = message.commands[message.commands.length - 1]?.sequence ?? 0;
        if (newest < this.newestSequence) {
          this.rejectedInputs += 1;
          return this.reject(
            ReasonCode.InvalidField,
            `sequence ${newest} is older than ${this.newestSequence} already received`,
          );
        }
        this.newestSequence = newest;
        this.room.enqueueInput(this.playerId, message.commands);
        return NOTHING;
      }

      case ClientMessageType.Ping:
        return {
          send: [
            encodeServerMessage({
              type: ServerMessageType.Pong,
              clientTimeMs: message.clientTimeMs,
              serverTimeMs,
            }),
          ],
        };

      case ClientMessageType.Leave:
        this.hooks.onLeave(ReasonCode.Normal);
        // §3 and §4.4: a graceful leave closes with the standard 1000, not the
        // 4000-range code that signals the server refused something.
        return { send: [], close: { code: NORMAL_CLOSURE, reason: ReasonCode.Normal } };
    }
  }

  private allow(type: ClientMessageType, nowMs: number): boolean {
    switch (type) {
      case ClientMessageType.Hello:
        return this.limits.hello.take(nowMs);
      case ClientMessageType.Input:
        return this.limits.input.take(nowMs);
      case ClientMessageType.Ping:
        return this.limits.ping.take(nowMs);
      case ClientMessageType.Leave:
        return this.limits.leave.take(nowMs);
    }
  }

  /**
   * Completes the handshake.
   *
   * **Development auth only.** `NETWORK_PROTOCOL.md` §4.1 puts Firebase Admin
   * verification in Phase 7; until then the server accepts a local development
   * token and assigns a throwaway identity. The wire format is identical in both
   * modes — only the check differs — and this path is gated behind a flag that
   * a production start refuses.
   */
  private handleHello(idToken: string, serverTimeMs: number): SessionAction {
    if (!this.devAuth) {
      return this.reject(ReasonCode.AuthFailed, "token verification is not available until Phase 7");
    }
    if (idToken.length === 0 || idToken.length > LIMITS.idTokenMaxBytes) {
      return this.reject(ReasonCode.AuthFailed, "malformed development token");
    }
    // Capacity is checked only once the client has authenticated, so an
    // anonymous connection learns nothing about the room.
    if (this.room.isFull) {
      return this.reject(ReasonCode.RoomFull, "room is full");
    }

    // Throwaway identity. A real display name comes from a verified token.
    const displayName = `dev-${idToken.slice(0, 8)}`;
    this.playerId = this.hooks.onHandshake(displayName);
    this.handshakeComplete = true;

    return {
      send: [
        encodeServerMessage({
          type: ServerMessageType.Welcome,
          protocolVersion: PROTOCOL_VERSION,
          playerId: this.playerId,
          serverTimeMs,
          currentTick: this.room.tick,
          simHz: SIM_HZ,
          snapshotHz: SNAPSHOT_HZ,
        }),
      ],
    };
  }

  /** Sends `S_REJECT` where the connection is still usable, then closes. */
  private reject(reason: ReasonCode, detail: string): SessionAction {
    const frames: Uint8Array[] = [];
    try {
      frames.push(
        encodeServerMessage({ type: ServerMessageType.Reject, reasonCode: reason, detail: fitUtf8(detail, LIMITS.detailMaxBytes) }),
      );
    } catch {
      // Encoding a rejection must never itself break the close path.
    }
    this.hooks.onLeave(reason);
    return { send: frames, close: { code: closeCodeFor(reason), reason } };
  }

  /** Frame for an arbitrary server message. */
  static frame(message: ServerMessage): Uint8Array {
    return encodeServerMessage(message);
  }
}

/**
 * Truncates to at most `maxBytes` of UTF-8 without splitting a character, so a
 * diagnostic detail can never overflow its field (and so be dropped by the
 * encoder's range check along with the rejection it explains).
 */
function fitUtf8(text: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) return text;
  let out = "";
  let used = 0;
  for (const char of text) {
    const size = encoder.encode(char).length;
    if (used + size > maxBytes) break;
    out += char;
    used += size;
  }
  return out;
}
