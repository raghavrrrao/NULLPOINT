import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { chromium, type CDPSession, type Page } from "@playwright/test";
import { build } from "vite";

import { MARK_PATH, REPORT_PATH, type PageReport } from "../../../packages/client/src/benchmark/report.ts";
import { GameServer } from "../../../packages/server/src/net/gameServer.ts";
import { ServerWorld, initPhysics } from "../../../packages/server/src/sim/world.ts";
import { LogLevel, MAP01_GAMEPLAY, createLogger, setLogLevel } from "../../../packages/shared/src/index.ts";
import { ScriptedPlayer } from "../ScriptedPlayer.ts";
import { sourceBefore } from "./before.ts";
import type { Part, Probe } from "./probe.ts";

/**
 * `npm run benchmark:pose -- <run> …` — where the page's own code spends its
 * time, by part and player count. A run is `probe:players[:before]`:
 *
 * - `off:8`    no probe: what the game costs by itself
 * - `time:8`   time in each part
 * - `count:8`  matrices worked out in each part (slower: its times mean nothing)
 * - `cpu:8`    Chrome's own sampling profiler instead of the probe, as a check
 * - `off:8:before`  the same with the former posing code (`before.ts`)
 *
 * The page is the benchmark's: MAP01, the same course, an NVIDIA card. Close
 * everything else first.
 */

const log = createLogger("pose-profile");
const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = path.join(HERE, "../../..");
const OUT = path.join(ROOT, "tmp/benchmark/pose");
const bundleOf = (before: boolean): string => path.join(OUT, before ? "page-before" : "page");
const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".wasm": "application/wasm",
  ".png": "image/png",
};

interface Run {
  readonly name: string;
  readonly probe: string;
  readonly players: number;
  readonly before: boolean;
}
interface CpuProfile {
  readonly nodes: readonly { id: number; callFrame: { functionName: string; url: string }; children?: number[] }[];
  readonly samples: readonly number[];
  readonly timeDeltas: readonly number[];
}
interface Measured extends Run {
  readonly report: PageReport;
  readonly parts: readonly [string, Part][];
  readonly profile: CpuProfile | null;
}

async function buildPage(before: boolean): Promise<void> {
  let replaced = 0;
  const probe = path.join(HERE, "probe.ts").replaceAll("\\", "/");
  await build({
    root: path.join(ROOT, "packages/client"),
    mode: "benchmark",
    logLevel: "error",
    // Names kept, for Chrome's profiler.
    build: { outDir: bundleOf(before), emptyOutDir: true, minify: false, sourcemap: false },
    plugins: [
      {
        name: "probe-first",
        transform: (code, id) => (id.replaceAll("\\", "/").endsWith("/packages/client/src/main.ts") ? `import ${JSON.stringify(probe)};\n${code}` : null),
      },
      {
        name: "former-posing",
        enforce: "pre",
        load(id) {
          const source = before ? sourceBefore(id) : null;
          if (source !== null) replaced += 1;
          return source;
        },
      },
    ],
  });
  if (before && replaced !== 3) throw new Error(`${replaced} of 3 former modules were built in`);
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

const readProbe = (page: Page): Promise<[string, Part][]> => page.evaluate(() => (window as unknown as { poseProbe: Probe }).poseProbe.read());
const resetProbe = (page: Page): Promise<void> => page.evaluate(() => (window as unknown as { poseProbe: Probe }).poseProbe.reset());

async function measure(run: Run, seconds: number, warmup: number): Promise<Measured> {
  const world = new ServerWorld(MAP01_GAMEPLAY);
  const browser = await chromium.launch({ args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--force_high_performance_gpu"] });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on("pageerror", (error) => log.error(error.message));
  let cdp: CDPSession | null = null;
  if (run.probe === "cpu") {
    cdp = await page.context().newCDPSession(page);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
  }

  let parts: [string, Part][] = [];
  let profile: CpuProfile | null = null;
  let finished: (report: PageReport) => void = () => {};
  const report = new Promise<PageReport>((resolve) => (finished = resolve));
  /** The page waits for the answer before it starts, and after it stops. */
  const mark = async (point: string): Promise<void> => {
    if (point === "start") {
      await resetProbe(page);
      await cdp?.send("Profiler.start");
    } else {
      parts = await readProbe(page);
      if (cdp !== null) profile = (await cdp.send("Profiler.stop")).profile as CpuProfile;
    }
  };

  const http = createServer((request, response) => {
    // Isolated, the page gets the browser's finest clock.
    const headers = { "Cache-Control": "no-store", "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const answer = async (): Promise<void> => {
      if (request.method === "POST") {
        const text = await body(request);
        if (pathname === MARK_PATH) await mark(text);
        else if (pathname === REPORT_PATH) finished(JSON.parse(text) as PageReport);
        response.writeHead(200, headers).end("about:blank");
        return;
      }
      const file = path.join(bundleOf(run.before), pathname === "/" ? "index.html" : decodeURIComponent(pathname));
      const content = await readFile(file).catch(() => null);
      response.writeHead(content === null ? 404 : 200, { ...headers, "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
      response.end(content ?? "");
    };
    answer().catch((error: unknown) => {
      log.error("request failed", error);
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const server = new GameServer(world, { port: 0, devAuth: true, allowedOrigins: [origin] });
  const url = `ws://127.0.0.1:${await server.ready()}`;
  server.start();
  const others = Array.from({ length: run.players - 1 }, (_, i) => new ScriptedPlayer(url, i + 1));
  try {
    const query = new URLSearchParams({
      map: MAP01_GAMEPLAY.id,
      server: url,
      name: "profile",
      players: String(run.players),
      seconds: String(seconds),
      warmup: String(warmup),
      probe: run.probe,
    });
    await page.goto(`${origin}/?${query.toString()}`);
    const page_ = await report;
    if (page_.invalid !== null) throw new Error(page_.invalid);
    if (!page_.environment.gpu.includes("NVIDIA")) log.warn(`drawn by ${page_.environment.gpu}`);
    return { ...run, report: page_, parts, profile };
  } finally {
    await browser.close();
    for (const other of others) other.close();
    await server.stop();
    world.dispose();
    http.close();
    http.closeAllConnections();
  }
}

const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
const quantile = (values: readonly number[], q: number): number => [...values].sort((a, b) => a - b)[Math.floor(values.length * q)] ?? Number.NaN;

function show({ name, probe, report, parts, profile }: Measured): void {
  const { scriptMs, frameMs, gpuMs } = report;
  log.info(
    `${name}: page's code ${mean(scriptMs).toFixed(3)} ms mean, ${quantile(scriptMs, 0.5).toFixed(2)} median, ${quantile(scriptMs, 0.95).toFixed(2)} p95; ` +
      `frame ${mean(frameMs).toFixed(1)} ms; GPU ${gpuMs.length > 0 ? mean(gpuMs).toFixed(2) : "?"} ms; ${scriptMs.length} frames`,
  );
  const frames = parts.find(([label]) => label === "frame")?.[1].calls ?? 1;
  for (const [label, part] of [...parts].sort((a, b) => b[1].ownMs - a[1].ownMs)) {
    log.info(
      `    ${label.padEnd(18)} ${(part.calls / frames).toFixed(2).padStart(6)} a frame` +
        (probe === "count"
          ? ` ${(part.matrices / frames).toFixed(1).padStart(8)} matrices a frame, ${(part.matrices / part.calls).toFixed(1)} a call`
          : ` ${(part.totalMs / frames).toFixed(3).padStart(8)} ms with what it calls ${(part.ownMs / frames).toFixed(3).padStart(8)} ms own`),
    );
  }
  if (profile !== null) showProfile(profile, scriptMs.length);
}

/** Self time by function, a frame. */
function showProfile({ nodes, samples, timeDeltas }: CpuProfile, frames: number): void {
  const names = new Map(nodes.map(({ id, callFrame }) => [id, callFrame.functionName || "(anonymous)"]));
  const own = new Map<string, number>();
  for (const [i, id] of samples.entries()) {
    const name = names.get(id) ?? "?";
    own.set(name, (own.get(name) ?? 0) + (timeDeltas[i] ?? 0) / 1000);
  }
  for (const [name, ms] of [...own].sort((a, b) => b[1] - a[1]).slice(0, 32)) log.info(`    ${(ms / frames).toFixed(3)} ms  ${name}`);
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { seconds: { type: "string", default: "12" }, warmup: { type: "string", default: "4" } },
});
const runs = positionals.map((name): Run => {
  const [probe = "off", players = "8", version = "now"] = name.split(":");
  if (version !== "now" && version !== "before") throw new Error(`${name}: now or before`);
  return { name, probe, players: Number(players), before: version === "before" };
});
if (runs.length === 0) throw new Error("which runs? such as off:8 time:8");
for (const before of new Set(runs.map((run) => run.before))) await buildPage(before);
await initPhysics();
setLogLevel(LogLevel.Warn);
const measured: Measured[] = [];
for (const run of runs) measured.push(await measure(run, Number(values.seconds), Number(values.warmup)));
setLogLevel(LogLevel.Info);
for (const result of measured) show(result);
await mkdir(OUT, { recursive: true });
await writeFile(path.join(OUT, `${new Date().toISOString().replaceAll(":", "-").slice(0, 19)}.json`), JSON.stringify(measured));
