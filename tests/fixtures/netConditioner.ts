import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { WebSocket, WebSocketServer, type RawData } from "ws";

/**
 * A WebSocket relay that makes the network worse, for tests.
 *
 * Sits between a browser and the game server, delays every message by a fixed
 * one-way latency in each direction, and drops a seeded fraction of the
 * messages that a lossy transport could lose.
 *
 * **The loss model is message-level, and deliberately so.** WebSocket runs on
 * TCP, which never loses a message — real packet loss shows up as delay. But the
 * protocol is designed not to *depend* on that (`NETWORK_PROTOCOL.md` §4.2 input
 * redundancy, §5.3 delta baselines and their acknowledgements), and the only
 * way to prove those mechanisms work is to take messages away. Only the
 * streaming types are dropped — `C_INPUT`, `C_PING`, `S_SNAPSHOT`, `S_PONG` —
 * because the rest (handshake, roster) are specified as reliable.
 *
 * Order is preserved in each direction, as TCP would.
 */

const DROPPABLE: ReadonlySet<number> = new Set([0x02, 0x03, 0x83, 0x84]);

export interface ConditionerOptions {
  /** Where the real server is, e.g. `ws://127.0.0.1:12345`. */
  readonly target: string;
  /** Added in each direction, ms; the round trip grows by twice this. */
  readonly oneWayDelayMs: number;
  /** Fraction of droppable messages lost, 0..1. */
  readonly dropRate: number;
  readonly seed: number;
}

export interface ConditionerStats {
  /** Connections the relay has accepted — one per client connection attempt. */
  connections: number;
  forwarded: number;
  dropped: number;
  droppedByType: Record<string, number>;
}

/** Small, seedable PRNG, so a failing loss pattern can be reproduced. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toBytes(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/** Close codes a peer may send; the reserved ones mean the transport just died. */
function sendable(code: number): boolean {
  return code === 1000 || (code >= 1001 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999);
}

export class NetConditioner {
  readonly stats: ConditionerStats = { connections: 0, forwarded: 0, dropped: 0, droppedByType: {} };
  private readonly http: Server;
  private readonly wss: WebSocketServer;
  private readonly options: ConditionerOptions;
  private readonly random: () => number;
  private readonly sockets = new Set<WebSocket>();
  private readonly timers = new Set<NodeJS.Timeout>();
  private boundPort = 0;

  private constructor(options: ConditionerOptions) {
    this.options = options;
    this.random = mulberry32(options.seed);
    this.http = createServer();
    this.wss = new WebSocketServer({ server: this.http });
    this.wss.on("connection", (client) => this.relay(client));
  }

  static async start(options: ConditionerOptions): Promise<NetConditioner> {
    const conditioner = new NetConditioner(options);
    await new Promise<void>((resolve) => conditioner.http.listen(0, "127.0.0.1", resolve));
    conditioner.boundPort = (conditioner.http.address() as AddressInfo).port;
    return conditioner;
  }

  get url(): string {
    return `ws://127.0.0.1:${this.boundPort}`;
  }

  async close(): Promise<void> {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    for (const socket of this.sockets) socket.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await new Promise<void>((resolve) => this.http.close(() => resolve()));
  }

  private relay(client: WebSocket): void {
    this.stats.connections += 1;
    const upstream = new WebSocket(this.options.target);
    this.sockets.add(client);
    this.sockets.add(upstream);
    const pending: Buffer[] = [];
    const toServer = this.lane(() => upstream);
    const toClient = this.lane(() => client);

    client.on("message", (data) => {
      const bytes = toBytes(data);
      if (upstream.readyState === WebSocket.OPEN) toServer(bytes);
      else pending.push(bytes);
    });
    upstream.on("open", () => {
      for (const bytes of pending.splice(0)) toServer(bytes);
    });
    upstream.on("message", (data) => toClient(toBytes(data)));

    const mirrorClose = (from: WebSocket, to: WebSocket) => (code: number, reason: Buffer) => {
      this.sockets.delete(from);
      // The close follows the messages already in flight, as it would on TCP.
      this.after(this.options.oneWayDelayMs, () => {
        if (to.readyState === WebSocket.CLOSED || to.readyState === WebSocket.CLOSING) return;
        if (sendable(code)) to.close(code, reason);
        else to.terminate();
        this.sockets.delete(to);
      });
    };
    client.on("close", mirrorClose(client, upstream));
    upstream.on("close", mirrorClose(upstream, client));
    client.on("error", () => client.terminate());
    upstream.on("error", () => upstream.terminate());
  }

  /** One direction: delayed, in order, with seeded loss. */
  private lane(target: () => WebSocket): (bytes: Buffer) => void {
    let lastDueMs = 0;
    return (bytes) => {
      const type = bytes[0] ?? 0;
      if (DROPPABLE.has(type) && this.random() < this.options.dropRate) {
        this.stats.dropped += 1;
        const key = `0x${type.toString(16)}`;
        this.stats.droppedByType[key] = (this.stats.droppedByType[key] ?? 0) + 1;
        return;
      }
      const now = Date.now();
      const due = Math.max(lastDueMs, now + this.options.oneWayDelayMs);
      lastDueMs = due;
      this.after(due - now, () => {
        const socket = target();
        if (socket.readyState !== WebSocket.OPEN) return;
        socket.send(bytes);
        this.stats.forwarded += 1;
      });
    };
  }

  private after(ms: number, callback: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      callback();
    }, ms);
    this.timers.add(timer);
  }
}
