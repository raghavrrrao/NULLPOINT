import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";

import { MARK_PATH, REPORT_PATH, type PageReport, type PageShots } from "../../packages/client/src/benchmark/report.ts";
import { GameServer } from "../../packages/server/src/net/gameServer.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";
import {
  IRON_VEIL_GAMEPLAY,
  LogLevel,
  MAP01_GAMEPLAY,
  MAX_PLAYERS_PER_ROOM,
  createLogger,
  setLogLevel,
  type GameplayMap,
} from "../../packages/shared/src/index.ts";
import { formatReport, type Machine, type ScenarioResult } from "./report.ts";
import { ScriptedPlayer } from "./ScriptedPlayer.ts";
import { shotFault, tallyShots, type ShotTally } from "./shots.ts";
import { SystemSampler } from "./SystemSampler.ts";

/**
 * `npm run benchmark` — the procedure is in `BENCHMARK.md`.
 *
 * Builds the client as a player would get it, serves it, and for each player
 * count starts a fresh game server with that many players less one running the
 * course. The page opened by hand is the last. It measures itself, reports back
 * and is sent on to the next count.
 */

const log = createLogger("benchmark");
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BUNDLE = path.join(ROOT, "tmp/benchmark/client");
const RESULTS = path.join(ROOT, "tmp/benchmark/results");
/**
 * Between one player's first shot and the next's, commands. Not a whole number
 * of shots apart, so everyone fires at once but no two on the same tick for long.
 */
const STAGGER_COMMANDS = 4;
/** Nobody can fire for longer: the server gives a player their magazines once in a life. */
const SHOOTING_SECONDS = 20;
const MAX_REPORT_BYTES = 32 * 1024 * 1024;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".gltf": "model/gltf+json",
  ".glb": "model/gltf-binary",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
};

/** Every map with a course to run (`benchmark/course.ts`). */
const MAPS: readonly GameplayMap[] = [MAP01_GAMEPLAY, IRON_VEIL_GAMEPLAY];

interface Options {
  readonly map: GameplayMap;
  readonly players: readonly number[];
  readonly seconds: number;
  readonly warmup: number;
  readonly port: number;
  readonly shooting: boolean;
}

function options(): Options {
  const { values } = parseArgs({
    options: {
      map: { type: "string", default: MAP01_GAMEPLAY.id },
      players: { type: "string", default: "1,2,4,8" },
      seconds: { type: "string", default: "60" },
      warmup: { type: "string", default: "10" },
      port: { type: "string", default: "5190" },
      shooting: { type: "boolean", default: false },
    },
  });
  const map = MAPS.find(({ id }) => id === values.map.toUpperCase());
  if (map === undefined) throw new Error(`--map takes ${MAPS.map(({ id }) => id).join(" or ")}`);
  const players = values.players.split(",").map(Number);
  if (!players.every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_PLAYERS_PER_ROOM)) {
    throw new Error(`--players takes counts from 1 to ${MAX_PLAYERS_PER_ROOM}, such as 1,8`);
  }
  const [seconds, warmup, port] = [Number(values.seconds), Number(values.warmup), Number(values.port)];
  if (!(seconds > 0) || !(warmup >= 0) || !Number.isInteger(port)) throw new Error("--seconds, --warmup and --port take numbers");
  if (values.shooting && seconds > SHOOTING_SECONDS) {
    throw new Error(`--shooting takes at most --seconds ${SHOOTING_SECONDS}: after that the ammunition runs out`);
  }
  return { map, players, seconds, warmup, port, shooting: values.shooting };
}

/** One player count: its game server, its scripted players and what the machine was doing. */
class Scenario {
  private readonly world: ServerWorld;
  private readonly server: GameServer;
  private readonly runners: ScriptedPlayer[] = [];
  private sampler: SystemSampler | null = null;

  private readonly shooting: boolean;

  private constructor(map: GameplayMap, origin: string, shooting: boolean) {
    this.shooting = shooting;
    this.world = new ServerWorld(map);
    this.server = new GameServer(this.world, { port: 0, devAuth: true, allowedOrigins: [origin] });
  }

  static async start({ map, shooting }: Options, players: number, origin: string): Promise<{ scenario: Scenario; url: string }> {
    const scenario = new Scenario(map, origin, shooting);
    const url = `ws://127.0.0.1:${await scenario.server.ready()}`;
    scenario.server.start();
    for (let i = 1; i < players; i++) scenario.runners.push(new ScriptedPlayer(url, i, map.id));
    return { scenario, url };
  }

  mark(point: string): void {
    if (point !== "start") {
      this.sampler?.stop();
      for (const runner of this.runners) runner.holdFire();
      return;
    }
    this.sampler = new SystemSampler();
    if (this.shooting) for (const [i, runner] of this.runners.entries()) runner.shoot((i + 1) * STAGGER_COMMANDS);
  }

  async finish(page: PageReport): Promise<ScenarioResult> {
    this.sampler?.stop();
    const shots = page.shots === null ? null : this.tally(page.shots);
    const fault = shots === null ? null : shotFault(shots, page.players);
    for (const runner of this.runners) runner.close();
    await this.server.stop();
    this.world.dispose();
    return { page: { ...page, invalid: page.invalid ?? fault }, shots, system: this.sampler?.system ?? [], gpu: this.sampler?.gpu ?? [] };
  }

  private tally(page: PageShots): ShotTally {
    return tallyShots(
      page,
      this.runners.map(({ id, shotsSeen }) => ({ playerId: id, seen: shotsSeen })),
      this.server.combatDiagnostics.shotsFired,
    );
  }
}

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk as Uint8Array);
    size += bytes.length;
    if (size > MAX_REPORT_BYTES) throw new Error("report too large");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function startPage(options: Options): string {
  const minutes = Math.ceil((options.players.length * (options.seconds + options.warmup + 10)) / 60);
  return `<!doctype html><meta charset="utf-8"><title>NULLPOINT benchmark</title>
<body style="font:18px/1.6 system-ui;max-width:40em;margin:4em auto;padding:0 1em">
<h1>NULLPOINT benchmark</h1>
<p>About ${minutes} minutes on ${options.map.name}, for ${options.players.join(", ")} players in turn.</p>
<ol><li>Close other programs, and plug the laptop in.</li><li>Press F11 for full screen.</li>
<li>Click Start, then leave the mouse, keyboard and window alone until the report appears.</li></ol>
<p>This browser draws with: <strong id="gpu">unknown</strong><br>
On a laptop with two GPUs, check that it is the one to be measured. <code>BENCHMARK.md</code> §1 says how to change it.</p>
<p><a id="start" href="/next" style="font-size:1.4em">Start</a></p>
<script>
  // Asked for as the game asks, so the answer is the game's.
  const gl = document.createElement("canvas").getContext("webgl2", { powerPreference: "high-performance" });
  const info = gl && gl.getExtension("WEBGL_debug_renderer_info");
  if (info) document.getElementById("gpu").textContent = gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
</script></body>`;
}

async function main(): Promise<void> {
  const chosen = options();
  const origin = `http://127.0.0.1:${chosen.port}`;
  const machine: Machine = {
    cpu: os.cpus()[0]?.model.trim() ?? "unknown",
    logicalProcessors: os.cpus().length,
    memoryGiB: os.totalmem() / 1024 ** 3,
    os: `${os.version()} ${os.release()}`,
    memoryUsedBeforeBytes: os.totalmem() - os.freemem(),
  };
  const commit = `${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain") === "" ? "" : " with uncommitted changes"}`;

  log.info("building the client");
  await build({
    root: path.join(ROOT, "packages/client"),
    mode: "benchmark",
    logLevel: "warn",
    build: { outDir: BUNDLE, emptyOutDir: true },
  });
  await initPhysics();
  // A line for every join and leave would only be in the way.
  setLogLevel(LogLevel.Warn);

  const results: ScenarioResult[] = [];
  let current: Scenario | null = null;
  let report = "";

  const next = async (): Promise<string> => {
    const players = chosen.players[results.length];
    if (players === undefined) return "/done";
    const { scenario, url } = await Scenario.start(chosen, players, origin);
    current = scenario;
    const query = new URLSearchParams({
      map: chosen.map.id,
      server: url,
      name: "benchmark",
      players: String(players),
      seconds: String(chosen.seconds),
      warmup: String(chosen.warmup),
      ...(chosen.shooting ? { shooting: "1" } : {}),
    });
    return `/?${query.toString()}`;
  };

  const save = async (): Promise<void> => {
    const takenAt = new Date().toISOString();
    report = formatReport(results, machine, takenAt, commit, chosen.map.id);
    await mkdir(RESULTS, { recursive: true });
    const file = path.join(RESULTS, takenAt.replaceAll(":", "-").slice(0, 19));
    await writeFile(`${file}.md`, report);
    await writeFile(`${file}.json`, JSON.stringify({ takenAt, commit, machine, results }));
    process.stdout.write(`\n${report}\nSaved to ${file}.md and .json\n`);
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? "/", origin);
    const reply = (status: number, type: string, content: string | Buffer): void => {
      // Isolated, the page gets the browser's finest clock.
      response.writeHead(status, {
        "content-type": type,
        "cache-control": "no-store",
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-embedder-policy": "require-corp",
      });
      response.end(content);
    };

    if (request.method === "POST") {
      if (request.headers.origin !== origin || current === null) return reply(403, "text/plain", "");
      const text = await body(request);
      if (url.pathname === MARK_PATH) {
        current.mark(text);
        return reply(200, "text/plain", "");
      }
      if (url.pathname !== REPORT_PATH) return reply(404, "text/plain", "");
      const scenario: Scenario = current;
      current = null;
      const result = await scenario.finish(JSON.parse(text) as PageReport);
      results.push(result);
      process.stdout.write(`${result.page.players} player(s): ${result.page.invalid ?? "measured"}\n`);
      const following = await next();
      if (following === "/done") await save();
      return reply(200, "text/plain", following);
    }

    if (url.pathname === "/start") return reply(200, "text/html", startPage(chosen));
    if (url.pathname === "/next") {
      if (current !== null || results.length > 0) return reply(409, "text/plain", "Already started. Run npm run benchmark again.");
      response.writeHead(302, { location: await next() });
      response.end();
      return;
    }
    if (url.pathname === "/done") {
      reply(200, "text/plain; charset=utf-8", report);
      // The page has its report; there is nothing left to serve.
      http.close();
      http.closeIdleConnections();
      return;
    }
    const file = path.join(BUNDLE, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname));
    if (!file.startsWith(BUNDLE + path.sep)) return reply(404, "text/plain", "");
    const content = await readFile(file).catch(() => null);
    if (content === null) return reply(404, "text/plain", "");
    reply(200, CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream", content);
  };

  const http = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      log.error("request failed", error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  http.listen(chosen.port, "127.0.0.1", () => {
    process.stdout.write(`\nOpen ${origin}/start in Chrome. Ctrl+C stops.\n\n`);
  });
}

main().catch((error: unknown) => {
  log.error("benchmark failed", error);
  process.exitCode = 1;
});
