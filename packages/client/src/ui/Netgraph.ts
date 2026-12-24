import { MAX_PLAYERS_PER_ROOM } from "@nullpoint/shared";

import type { PredictionStats } from "../net/Predictor.ts";
import type { NetDiagnostics } from "../net/NetworkSession.ts";

export interface NetgraphData {
  readonly net: NetDiagnostics;
  readonly prediction: PredictionStats;
  /** Remote players by playback mode this frame. */
  readonly playback: { readonly interpolate: number; readonly extrapolate: number; readonly hold: number };
  /** Distance between the drawn and simulated local player, metres. */
  readonly correctionOffset: number;
}

const UPDATE_INTERVAL_MS = 100;

function kb(bytesPerSecond: number): string {
  return `${(bytesPerSecond / 1024).toFixed(1)} kB/s`;
}

/**
 * The network diagnostics overlay, toggled with F4.
 *
 * **SEC-8.** Player names appear here, so the panel is written with
 * `textContent` and nothing else: the browser treats the string as text, never
 * as markup. There is no `innerHTML` anywhere in this file, by design.
 *
 * Rebuilt at 10 Hz, like the debug HUD; faster is unreadable and costs layout.
 */
export class Netgraph {
  private readonly element: HTMLElement;
  private lastUpdateMs = Number.NEGATIVE_INFINITY;

  constructor(element: HTMLElement) {
    this.element = element;
  }

  get visible(): boolean {
    return !this.element.hidden;
  }

  toggle(): void {
    this.element.hidden = !this.element.hidden;
    this.lastUpdateMs = Number.NEGATIVE_INFINITY;
  }

  update(data: NetgraphData, nowMs: number): void {
    if (this.element.hidden || nowMs - this.lastUpdateMs < UPDATE_INTERVAL_MS) return;
    this.lastUpdateMs = nowMs;
    this.element.textContent = Netgraph.format(data);
  }

  /** The panel's text. Static so it can be tested without a DOM. */
  static format(data: NetgraphData): string {
    const { net, prediction, playback } = data;
    const lines = [
      `NET  ${net.status}  ·  player ${net.playerId}  ·  ${net.mapId}`,
      `rtt ${net.rttMs.toFixed(0)} ms  ±${net.jitterMs.toFixed(1)}  (last ${net.latestRttMs.toFixed(0)})`,
      `snap ${net.snapshotsPerSecond.toFixed(0)}/s  in ${kb(net.bytesInPerSecond)}  out ${kb(net.bytesOutPerSecond)}`,
      `interp ${net.interpolationDelayMs.toFixed(0)} ms  arrival jitter ${net.snapshotJitterMs.toFixed(1)} ms`,
      `remote  lerp ${playback.interpolate}  extrap ${playback.extrapolate}  hold ${playback.hold}`,
      `pred  ok ${prediction.confirmed}  fix ${prediction.corrected}  reset ${prediction.resets}  pending ${prediction.pending}`,
      `err ${prediction.lastError.toFixed(3)} m  worst ${prediction.worstError.toFixed(3)} m  drawn ${data.correctionOffset.toFixed(3)} m`,
      `delta ${net.snapshots.deltas}  full ${net.snapshots.full}  lost-base ${net.snapshots.missingBaseline}  ack ${net.ackTick}`,
      `seq ${net.latestSequence}  dropped ${net.droppedCommands}  reconnects ${Math.max(0, net.connections - 1)} (resumed ${net.resumes})`,
      `players ${net.players.length}/${MAX_PLAYERS_PER_ROOM}`,
    ];
    for (const player of net.players) {
      lines.push(`  ${String(player.id).padStart(2)}  ${player.name}${player.local ? "  (you)" : ""}`);
    }
    return lines.join("\n");
  }
}

/**
 * The connection banner: shown whenever the client is not connected, with the
 * reason. Text only, for the same reason as the netgraph — the detail can carry
 * text the server chose.
 */
export class ConnectionBanner {
  private readonly element: HTMLElement;
  private shown = "";

  constructor(element: HTMLElement) {
    this.element = element;
  }

  update(net: Pick<NetDiagnostics, "status" | "statusDetail" | "nextAttemptInMs">): void {
    let text = "";
    if (net.status === "connecting") text = "Connecting to server";
    else if (net.status === "reconnecting") text = "Connection lost — reconnecting";
    else if (net.status === "disconnected") text = "Disconnected";
    if (text !== "") {
      if (net.statusDetail !== "") text += `\n${net.statusDetail}`;
      if (net.nextAttemptInMs > 0) text += `\nretrying in ${Math.ceil(net.nextAttemptInMs / 1000)} s`;
    }
    if (text === this.shown) return;
    this.shown = text;
    this.element.hidden = text === "";
    this.element.textContent = text;
    this.element.dataset["status"] = net.status;
  }
}
