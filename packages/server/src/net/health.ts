import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * The health report served at `GET /health`.
 *
 * JSON, because it is out-of-band diagnostics, which `ARCHITECTURE.md` §7
 * permits — no gameplay ever travels over HTTP. It carries counts and timings
 * only: no player ids, names or addresses, so exposing it reveals nothing about
 * who is connected.
 */
export interface HealthReport {
  /** `failed` after a tick threw; the endpoint then answers 503. */
  readonly status: "ok" | "failed";
  readonly protocolVersion: number;
  readonly uptimeSeconds: number;
  /** Configured simulation rate. */
  readonly simHz: number;
  /** Achieved rate over the last complete measurement window; `0` before the first. */
  readonly measuredTickHz: number;
  readonly tick: number;
  readonly rooms: number;
  readonly players: number;
  readonly connections: number;
  readonly lastTickMs: number;
  readonly worstTickMs: number;
  /** Simulation time discarded by the catch-up clamp since start, ms. */
  readonly droppedMs: number;
}

export const HEALTH_PATH = "/health";

/**
 * Answers plain HTTP requests on the game port.
 *
 * WebSocket upgrades never reach this — `ws` takes them first — so this only
 * ever sees ordinary requests, and anything but the health path is a 404.
 */
export function handleHttpRequest(
  request: IncomingMessage,
  response: ServerResponse,
  report: () => HealthReport,
): void {
  // Only the path matters; the base is a placeholder that URL parsing requires.
  const path = new URL(request.url ?? "/", "http://localhost").pathname;

  if (path !== HEALTH_PATH) {
    respond(response, 404, { error: "not found" });
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("Allow", "GET, HEAD");
    respond(response, 405, { error: "method not allowed" });
    return;
  }
  const body = report();
  // A failed server answers 503 so a monitor that only reads the status code
  // still sees it; the body says why.
  respond(response, body.status === "ok" ? 200 : 503, body, request.method === "HEAD");
}

function respond(response: ServerResponse, status: number, body: unknown, headOnly = false): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
  });
  response.end(headOnly ? undefined : text);
}
