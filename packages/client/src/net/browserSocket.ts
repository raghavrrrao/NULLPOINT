import type { SocketFactory, SocketLike, Timers } from "./Connection.ts";

/**
 * The browser's `WebSocket` behind the client's minimal socket interface.
 *
 * The DOM's event types carry more than the client declares it uses; this is
 * the one place the two are bridged, so the network code itself stays testable
 * in Node against the same interface.
 */
export const browserSocket: SocketFactory = (url: string): SocketLike => {
  const socket = new WebSocket(url);
  const adapter: SocketLike = {
    get binaryType() {
      return socket.binaryType;
    },
    set binaryType(value: string) {
      socket.binaryType = value === "blob" ? "blob" : "arraybuffer";
    },
    get readyState() {
      return socket.readyState;
    },
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: (data: Uint8Array) => socket.send(data),
    close: (code?: number, reason?: string) => socket.close(code, reason),
  };
  socket.onopen = (event) => adapter.onopen?.(event);
  socket.onmessage = (event: MessageEvent<unknown>) => adapter.onmessage?.({ data: event.data });
  socket.onclose = (event) => adapter.onclose?.({ code: event.code, reason: event.reason });
  socket.onerror = (event) => adapter.onerror?.(event);
  return adapter;
};

function handle(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

export const browserTimers: Timers = {
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (value) => window.clearTimeout(handle(value)),
  setInterval: (callback, ms) => window.setInterval(callback, ms),
  clearInterval: (value) => window.clearInterval(handle(value)),
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Validates a `?server=` value.
 *
 * **Loopback only.** The server is local-only until Phase 10 (`PROJECT.md`
 * Q13), and how a client finds a real server is open (Q14). Refusing anything
 * else now matters later: from Phase 7 `C_HELLO` carries a Firebase ID token,
 * and a crafted link must not be able to send that token to someone else's
 * server.
 */
export function parseServerUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`?server=${raw} is not a URL`);
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error(`?server= must be a ws:// or wss:// URL, not ${url.protocol}`);
  }
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error(`?server= must be on this machine (localhost); ${url.hostname} is not`);
  }
  return url;
}
