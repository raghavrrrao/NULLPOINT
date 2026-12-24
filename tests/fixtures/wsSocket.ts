import { WebSocket } from "ws";

import type { SocketLike } from "../../packages/client/src/net/Connection.ts";

/**
 * The client's socket interface over the `ws` package, so the browser client's
 * network code runs unchanged in Node against a real server.
 *
 * `ws` implements the browser's event-handler properties, but its event types
 * carry more than the client's minimal interface declares; this adapter is the
 * one place that difference is bridged.
 */
export function wsSocket(url: string): SocketLike {
  const socket = new WebSocket(url);
  const adapter: SocketLike = {
    get binaryType() {
      return socket.binaryType;
    },
    set binaryType(value: string) {
      socket.binaryType = value === "arraybuffer" ? "arraybuffer" : "nodebuffer";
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
  socket.onmessage = (event) => adapter.onmessage?.({ data: event.data });
  socket.onclose = (event) => adapter.onclose?.({ code: event.code, reason: event.reason });
  socket.onerror = (event) => adapter.onerror?.(event);
  return adapter;
}
