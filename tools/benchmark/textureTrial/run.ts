import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, type Page } from "@playwright/test";
import { build } from "vite";

import { createLogger } from "../../../packages/shared/src/index.ts";
import { TRIAL_CASES, TRIAL_TEXTURES, type TrialCase } from "./cases.ts";
import { encodeCase } from "./encode.ts";
import type { Loading, Trial } from "./page.ts";
import { compare } from "./quality.ts";

/**
 * `npm run benchmark:ktx2 -- png | encode | sizes | load | quality` — the texture trial of
 * `docs/texture-compression.md`. All it writes goes to `tmp/benchmark/textures`;
 * the PNG originals are only read. Close everything that draws first.
 */

const log = createLogger("ktx2-trial");
const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = path.join(HERE, "../../..");
const SOURCES = path.join(ROOT, "assets/source/textures");
const OUT = path.join(ROOT, "tmp/benchmark/textures");
const PAGE = path.join(OUT, "page");
/** Sets loaded after the first for the memory reading, and fresh browsers for each case. */
const MORE = 4;
const ROUNDS = 8;
const TYPES: Readonly<Record<string, string>> = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".png": "image/png" };

const median = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;
const spread = (values: readonly number[], digits = 0): string =>
  `${median(values).toFixed(digits)} (${Math.min(...values).toFixed(digits)}–${Math.max(...values).toFixed(digits)})`;

async function buildPage(): Promise<void> {
  const shared = path.join(ROOT, "packages/shared/src");
  await build({
    root: HERE,
    base: "/",
    configFile: false,
    logLevel: "error",
    resolve: { alias: [{ find: /^@nullpoint\/shared$/, replacement: `${shared}/index.ts` }, { find: /^@nullpoint\/shared\//, replacement: `${shared}/` }] },
    assetsInclude: ["**/*.gltf", "**/*.bin"],
    build: { outDir: PAGE, emptyOutDir: true, target: "es2023", chunkSizeWarningLimit: 4096 },
  });
}

async function serve(): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const base = pathname.startsWith("/files/") ? OUT : PAGE;
    const file = path.join(base, pathname === "/" ? "index.html" : decodeURIComponent(pathname));
    readFile(file).then(
      (body) => response.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" }).end(body),
      () => response.writeHead(404).end(),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

async function withPage<T>(origin: string, act: (page: Page) => Promise<T>): Promise<T> {
  const browser = await chromium.launch({ args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--force_high_performance_gpu"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    page.on("pageerror", (error) => log.error(error.message));
    await page.goto(origin);
    await page.waitForFunction(() => "trial" in window);
    return await act(page);
  } finally {
    await browser.close();
  }
}

const inPage = <T>(page: Page, source: (trial: Trial) => T | Promise<T>): Promise<T> =>
  page.evaluate(`(${source.toString()})(window.trial)`) as Promise<T>;
const loadCase = (page: Page, test: TrialCase, watch: boolean): Promise<Loading> =>
  page.evaluate(([chosen, watched]) => (window as unknown as { trial: Trial }).trial.load(chosen, watched), [test, watch] as const);

function cardMemory(): number {
  const out = execFileSync("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits"], { encoding: "utf8" });
  return Number(out.trim().split("\n")[0]);
}

const FILES = path.join(OUT, "files");

/** The PNG cases: the originals, the same halved by the browser, and what the game loads. */
async function png(origin: string): Promise<void> {
  await mkdir(path.join(FILES, "A"), { recursive: true });
  await mkdir(path.join(FILES, "B"), { recursive: true });
  for (const { name } of TRIAL_TEXTURES) await copyFile(path.join(SOURCES, `${name}.png`), path.join(FILES, "A", `${name}.png`));
  await mkdir(path.join(FILES, "G"), { recursive: true });
  for (const { name } of TRIAL_TEXTURES) {
    const folder = name.startsWith("T_Eye") ? SOURCES : path.join(ROOT, "assets/build/textures");
    await copyFile(path.join(folder, `${name}.png`), path.join(FILES, "G", `${name}.png`));
  }
  await withPage(origin, async (page) => {
    for (const { name } of TRIAL_TEXTURES) {
      const target = path.join(FILES, "B", `${name}.png`);
      if (name.startsWith("T_Eye")) await copyFile(path.join(SOURCES, `${name}.png`), target);
      else {
        const small = await page.evaluate((chosen) => (window as unknown as { trial: Trial }).trial.shrink(chosen, 1024), name);
        await writeFile(target, Buffer.from(small, "base64"));
      }
    }
  });
}

/** Cases may be encoded by several processes at once: each writes its own folder. */
async function encode(ids: readonly string[], threads: number): Promise<void> {
  for (const test of TRIAL_CASES.filter(({ id, file }) => file === "ktx2" && ids.includes(id))) {
    const seconds = [...(await encodeCase(test, SOURCES, path.join(FILES, test.id), threads)).values()];
    log.info(`${test.id} ${test.name}, ${threads} thread(s): ${seconds.reduce((sum, s) => sum + s, 0).toFixed(1)} s [${seconds.map((s) => s.toFixed(1)).join(" ")}]`);
  }
}

async function sizes(): Promise<void> {
  for (const test of TRIAL_CASES) {
    const bytes = await Promise.all(TRIAL_TEXTURES.map(async ({ name }) => (await stat(path.join(FILES, test.id, `${name}.${test.file}`))).size));
    log.info(`${test.id} ${test.name}: ${(bytes.reduce((sum, size) => sum + size, 0) / 2 ** 20).toFixed(2)} MiB [${bytes.map((size) => (size / 2 ** 20).toFixed(2)).join(" ")}]`);
  }
}

interface Run {
  readonly first: Loading;
  readonly secondMs: number;
  /** What one more set adds. The page's own buffers, whenever they are made, are in neither. */
  readonly card: number;
}

async function load(origin: string, cases: readonly TrialCase[]): Promise<void> {
  const runs = new Map<string, Run[]>();
  for (let round = 0; round < ROUNDS; round++) {
    // A different order each round, so that drift does not favour a case.
    const from = round % cases.length;
    for (const test of [...cases.slice(from), ...cases.slice(0, from)]) {
      const run = await withPage(origin, async (page): Promise<Run> => {
        if (round === 0 && test === cases[0]) log.info(await inPage(page, (trial) => trial.gpu()));
        await page.waitForTimeout(500);
        // Every other round watches for pauses instead of timing.
        const first = await loadCase(page, test, round % 2 === 1);
        await page.waitForTimeout(700);
        const one = cardMemory();
        const second = await loadCase(page, test, false);
        for (let more = 1; more < MORE; more++) await loadCase(page, test, false);
        await page.waitForTimeout(700);
        if (round === 0) log.info(`${test.id}: three.js formats ${await inPage(page, (trial) => trial.formats())}`);
        return { first, secondMs: second.ms, card: (cardMemory() - one) / MORE };
      });
      runs.set(test.id, [...(runs.get(test.id) ?? []), run]);
    }
  }
  for (const test of cases) {
    const of = runs.get(test.id) ?? [];
    const timed = of.filter((run) => run.first.pauseMs === null).map((run) => run.first.ms);
    const pauses = of.flatMap((run) => run.first.pauseMs ?? []);
    log.info(
      `${test.id} ${test.name}: ${spread(of.map((run) => run.card), 1)} MiB a set; first load ${spread(timed)} ms, ` +
        `second ${spread(of.map((run) => run.secondMs))} ms; longest pause ${spread(pauses)} ms`,
    );
  }
}

async function quality(origin: string, cases: readonly TrialCase[]): Promise<void> {
  await mkdir(path.join(OUT, "pictures"), { recursive: true });
  const originals = new Map<string, Uint8Array>();
  for (const test of cases) {
    await withPage(origin, async (page) => {
      await loadCase(page, test, false);
      for (const texture of TRIAL_TEXTURES) {
        const size = texture.name.startsWith("T_Eye") ? 256 : 2048;
        const encoded = await page.evaluate(([name, side]) => (window as unknown as { trial: Trial }).trial.pixels(name, side), [texture.name, size] as const);
        const pixels = new Uint8Array(Buffer.from(encoded, "base64"));
        const original = originals.get(texture.name);
        if (original === undefined) originals.set(texture.name, pixels);
        else {
          const { psnr, angle } = compare(texture, original, pixels);
          log.info(`${test.id} ${texture.name}: ${psnr.toFixed(1)} dB${angle === null ? "" : `, ${angle.mean.toFixed(2)}° on average, worst 1 % over ${angle.worstPercent.toFixed(1)}°`}`);
        }
      }
      for (const [view, distance] of [["body", 5], ["body", 2], ["face", 1], ["face", 0.5], ["back", 0.8]] as const) {
        await page.evaluate(([chosen, metres]) => (window as unknown as { trial: Trial }).trial.draw(chosen, metres), [view, distance] as const);
        await page.screenshot({ path: path.join(OUT, "pictures", `${view}-${distance}m-${test.id}.png`) });
        if (test.id !== "G") continue;
        // The game's own character, for whether its files reach the right materials.
        await page.evaluate(([chosen, metres]) => (window as unknown as { trial: Trial }).trial.draw(chosen, metres, true), [view, distance] as const);
        await page.screenshot({ path: path.join(OUT, "pictures", `${view}-${distance}m-game.png`) });
      }
    });
  }
}

const IN_PAGE: Readonly<Record<string, (origin: string, cases: readonly TrialCase[]) => Promise<void>>> = { png, load, quality };
const [step = "", ids = "ABCDEFG", threads = "1"] = process.argv.slice(2);
const act = IN_PAGE[step];
if (step === "encode") await encode([...ids], Number(threads));
else if (step === "sizes") await sizes();
else if (act === undefined) {
  log.error("which step? png, encode [cases] [threads], sizes, load [cases] or quality [cases, A first]");
  process.exitCode = 1;
} else {
  await buildPage();
  const { server, origin } = await serve();
  try {
    await act(origin, TRIAL_CASES.filter(({ id }) => ids.includes(id)));
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
