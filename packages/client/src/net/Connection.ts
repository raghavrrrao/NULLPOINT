import {
  PROTOCOL_VERSION,
  ReasonCode,
  SIM_HZ,
  SNAPSHOT_HZ,
  ServerMessageType,
  CLIENT_HANDSHAKE_TIMEOUT_MS,
  ClientMessageType,
  closeCodeFor,
  decodeServerMessage,
  encodeClientMessage,
  truncateUtf8,
  type ClientMessage,
  type ServerMessage,
  type WelcomeMessage,
} from "@nullpoint/shared";

import type { CloseInfo } from "./ReconnectPolicy.ts";

/**
 * The part of the browser `WebSocket` this client uses.
 *
 * Declared structurally so the connection runs unchanged against the browser's
 * socket and, in the Node integration tests, against the `ws` package's — which
 * implements the same event-handler properties.
 */
export interface SocketLike {
  binaryType: string;
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: ((event: { readonly code: number; readonly reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export type SocketFactory = (url: string) => SocketLike;

/**
 * A timer this far past due ran on a page that had stalled — building,
 * rendering, or in the background — so what it measured was the page.
 */
const LATE_TIMER_MS = 500;
/** How long a handshake timeout that ran late waits again, for a welcome already queued. */
const HANDSHAKE_GRACE_MS = 1000;

/** Timer functions, injected so a test can drive them. */
export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface ConnectionHandlers {
  onWelcome(welcome: WelcomeMessage): void;
  /** Every message after the welcome, with its size on the wire. */
  onMessage(message: ServerMessage, bytes: number): void;
  /** Called exactly once per connection, however it ends. */
  onClose(info: CloseInfo): void;
}

/** `WebSocket.OPEN`. Not read from the global, which Node test hosts may lack. */
const OPEN = 1;
/** Standard close codes this client sends. */
const NORMAL_CLOSURE = 1000;

/**
 * One WebSocket connection, from the handshake to the close.
 *
 * Decodes every inbound frame with the shared codec and refuses to go on past
 * one it cannot decode, exactly as the server does with the client's. Before
 * `S_WELCOME` only `S_WELCOME` or `S_REJECT` is acceptable; a version the
 * client does not speak ends the session (`NETWORK_PROTOCOL.md` §3).
 *
 * It does not reconnect — `NetworkSession` decides that from the
 * {@link CloseInfo} it reports.
 */
export class Connection {
  private readonly socket: SocketLike;
  private readonly handlers: ConnectionHandlers;
  private readonly timers: Timers;
  private readonly now: () => number;
  private handshakeTimer: unknown = null;
  private welcomed = false;
  private closed = false;
  /** Set when the server or this client named a reason before the socket closed. */
  private reason: ReasonCode | null = null;
  private detail = "";
  private sentBytes = 0;

  /**
   * @param resumeToken From this client's last welcome: asks the server for the
   *                    player it was issued for (`NETWORK_PROTOCOL.md` §3.1).
   */
  constructor(
    url: string,
    idToken: string,
    createSocket: SocketFactory,
    timers: Timers,
    now: () => number,
    handlers: ConnectionHandlers,
    resumeToken?: Uint8Array,
  ) {
    this.handlers = handlers;
    this.timers = timers;
    this.now = now;
    this.socket = createSocket(url);
    this.socket.binaryType = "arraybuffer";

    this.socket.onopen = () => {
      this.send({
        type: ClientMessageType.Hello,
        protocolVersion: PROTOCOL_VERSION,
        idToken,
        ...(resumeToken === undefined ? {} : { resumeToken }),
      });
    };
    this.socket.onmessage = (event) => this.receive(event.data);
    this.socket.onclose = (event) => this.finish(event.code, event.reason);
    // An error is always followed by a close, which is where it is reported.
    this.socket.onerror = () => undefined;

    this.armHandshakeTimeout(CLIENT_HANDSHAKE_TIMEOUT_MS);
  }

  /**
   * The timeout is the server's to answer within, so time the page itself was
   * stalled does not count: one that runs late waits briefly again, letting a
   * welcome that arrived meanwhile be read first. Only a timeout that runs on
   * time, on a page that is awake, gives up.
   */
  private armHandshakeTimeout(ms: number): void {
    const due = this.now() + ms;
    this.handshakeTimer = this.timers.setTimeout(() => {
      this.handshakeTimer = null;
      if (this.welcomed) return;
      if (this.now() - due > LATE_TIMER_MS) this.armHandshakeTimeout(HANDSHAKE_GRACE_MS);
      else this.abort(ReasonCode.HandshakeTimeout, "no welcome from the server");
    }, ms);
  }

  get established(): boolean {
    return this.welcomed && !this.closed;
  }

  /** Bytes this connection has sent, payload only. */
  get bytesSent(): number {
    return this.sentBytes;
  }

  /** Encodes and sends; quietly does nothing once the socket is not open. */
  send(message: ClientMessage): number {
    if (this.closed || this.socket.readyState !== OPEN) return 0;
    const frame = encodeClientMessage(message);
    this.socket.send(frame);
    this.sentBytes += frame.byteLength;
    return frame.byteLength;
  }

  /**
   * Ends the session on purpose: says goodbye if it can, then closes. Whether
   * the goodbye was sent is returned — without it the server keeps the player
   * for resumption (`NETWORK_PROTOCOL.md` §3.1).
   */
  leave(): boolean {
    if (this.closed) return false;
    const saidGoodbye = this.welcomed && this.send({ type: ClientMessageType.Leave }) > 0;
    this.reason = ReasonCode.Normal;
    this.detail = "left";
    this.socket.close(NORMAL_CLOSURE, "leave");
    return saidGoodbye;
  }

  private receive(data: unknown): void {
    if (this.closed) return;
    if (!(data instanceof ArrayBuffer)) {
      this.abort(ReasonCode.ProtocolError, "server sent a non-binary frame");
      return;
    }
    const bytes = new Uint8Array(data);
    const result = decodeServerMessage(bytes);
    if (!result.ok) {
      this.abort(result.reason, `undecodable server frame: ${result.detail}`);
      return;
    }
    const message = result.message;

    if (message.type === ServerMessageType.Reject) {
      // The server closes right after; the reason is kept for that close.
      this.reason = message.reasonCode;
      this.detail = message.detail;
      return;
    }

    if (!this.welcomed) {
      if (message.type !== ServerMessageType.Welcome) {
        this.abort(ReasonCode.ProtocolError, `expected a welcome, got message 0x${message.type.toString(16)}`);
        return;
      }
      if (message.protocolVersion !== PROTOCOL_VERSION) {
        this.abort(
          ReasonCode.VersionMismatch,
          `server speaks protocol ${message.protocolVersion}, this client ${PROTOCOL_VERSION}`,
        );
        return;
      }
      // The simulation and snapshot rates are compiled into both sides; a server
      // running others would desynchronise prediction on every tick.
      if (message.simHz !== SIM_HZ || message.snapshotHz !== SNAPSHOT_HZ) {
        this.abort(
          ReasonCode.VersionMismatch,
          `server runs ${message.simHz} Hz / ${message.snapshotHz} Hz, this client ${SIM_HZ} / ${SNAPSHOT_HZ}`,
        );
        return;
      }
      this.welcomed = true;
      this.clearHandshakeTimer();
      this.handlers.onWelcome(message);
      return;
    }

    if (message.type === ServerMessageType.Welcome) {
      this.abort(ReasonCode.ProtocolError, "second welcome on one connection");
      return;
    }
    this.handlers.onMessage(message, bytes.byteLength);
  }

  /** The client gives up on the connection itself, with its own reason. */
  private abort(reason: ReasonCode, detail: string): void {
    if (this.closed) return;
    this.reason = reason;
    this.detail = detail;
    // A close reason may be at most 123 bytes of UTF-8.
    this.socket.close(closeCodeFor(reason), truncateUtf8(detail, 120));
    // Some hosts deliver the close event late or never for a client-initiated
    // close of a socket that never opened; report it now.
    this.finish(closeCodeFor(reason), detail);
  }

  private finish(code: number, closeReason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.clearHandshakeTimer();
    this.socket.onopen = null;
    this.socket.onmessage = null;
    this.socket.onclose = null;

    let reason = this.reason;
    let detail = this.detail;
    if (reason === null) {
      const fromCode = code - 4000;
      if (code >= 4000 && code <= 4999 && isReasonCode(fromCode)) {
        reason = fromCode;
        detail = closeReason;
      } else if (code === NORMAL_CLOSURE) {
        reason = ReasonCode.Normal;
        detail = closeReason === "" ? "closed by the server" : closeReason;
      } else {
        detail = `transport closed (${code})`;
      }
    }
    this.handlers.onClose({ reason, detail, established: this.welcomed });
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer !== null) {
      this.timers.clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }
}

const REASON_VALUES: ReadonlySet<number> = new Set(Object.values(ReasonCode));

function isReasonCode(value: number): value is ReasonCode {
  return REASON_VALUES.has(value);
}
