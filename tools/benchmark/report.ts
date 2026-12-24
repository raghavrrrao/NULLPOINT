import type { PageReport } from "../../packages/client/src/benchmark/report.ts";
import type { ShotTally } from "./shots.ts";
import { distribution, frameRate, type Distribution } from "./stats.ts";
import type { GpuSample, SystemSample } from "./SystemSampler.ts";

/** Everything recorded for one player count. */
export interface ScenarioResult {
  readonly page: PageReport;
  /** Null unless everyone was to fire. */
  readonly shots: ShotTally | null;
  readonly system: readonly SystemSample[];
  readonly gpu: readonly GpuSample[];
}

export interface Machine {
  readonly cpu: string;
  readonly logicalProcessors: number;
  readonly memoryGiB: number;
  readonly os: string;
  readonly memoryUsedBeforeBytes: number;
}

/** Renderers that draw on the CPU: their numbers say nothing about a graphics card. */
export function isSoftwareRenderer(gpu: string): boolean {
  return /swiftshader|llvmpipe|basic render|software/i.test(gpu);
}

const MIB = 1024 * 1024;

function known(values: readonly (number | null)[]): number[] {
  return values.filter((value) => value !== null);
}

function figures(samples: readonly number[], digits: number, pick: (d: Distribution) => readonly number[]): string {
  const result = distribution(samples);
  return result === null ? "not available" : pick(result).map((value) => value.toFixed(digits)).join(" / ");
}

const spread = (d: Distribution): readonly number[] => [d.mean, d.p50, d.p95, d.p99, d.max];
const meanAndMax = (d: Distribution): readonly number[] => [d.mean, d.max];

/** The report as Markdown, one column for each player count. */
export function formatReport(results: readonly ScenarioResult[], machine: Machine, takenAt: string, commit: string, mapId = "MAP01"): string {
  const environment = results[0]?.page.environment;
  if (environment === undefined) return "No results.\n";

  const row = (name: string, cell: (result: ScenarioResult) => string): string =>
    `| ${name} | ${results.map(cell).join(" | ")} |`;
  const rate = (cell: (r: NonNullable<ReturnType<typeof frameRate>>) => string) => (result: ScenarioResult): string => {
    const value = frameRate(result.page.frameMs);
    return value === null ? "not available" : cell(value);
  };
  const percent = (share: number): string => `${(share * 100).toFixed(1)} %`;

  const lines = [
    `# Benchmark, ${takenAt}`,
    "",
    ...(isSoftwareRenderer(environment.gpu)
      ? ["> **Software-rendered.** Drawn by the CPU. Not a measurement of any graphics card.", ""]
      : []),
    ...results.flatMap(({ page }) => (page.invalid === null ? [] : [`> **${page.players} players: not valid** — ${page.invalid}.`, ""])),
    `- Commit: ${commit}`,
    `- GPU used by the browser: ${environment.gpu}`,
    `- CPU: ${machine.cpu}, ${machine.logicalProcessors} logical processors`,
    `- Memory: ${machine.memoryGiB.toFixed(1)} GiB, ${(machine.memoryUsedBeforeBytes / MIB).toFixed(0)} MiB in use before the first run`,
    // Windows gives the nominal frequency whatever the load, on the machine this was made for.
    "- Processor frequency: not reliably reported by the system; see the processor speed row",
    `- System: ${machine.os}`,
    `- Browser: ${environment.userAgent}`,
    `- Window ${environment.viewport}, drawn at ${environment.drawingBuffer} (device pixel ratio ${environment.devicePixelRatio})`,
    `- ${mapId}, ${results[0]?.page.seconds ?? 0} s for each player count${results[0]?.page.shooting === true ? ", everyone firing" : ""}`,
    "",
    row("", ({ page }) => `${page.players} player${page.players === 1 ? "" : "s"}`),
    `| --- | ${results.map(() => "---").join(" | ")} |`,
    row("FPS, average", rate((r) => r.average.toFixed(1))),
    row("FPS, 1 % low", rate((r) => r.onePercentLow.toFixed(1))),
    row("Frames slower than 60 Hz", rate((r) => percent(r.over60Hz))),
    row("Frames slower than 30 Hz", rate((r) => percent(r.over30Hz))),
    row("Frame time, ms: mean / p50 / p95 / p99 / max", ({ page }) => figures(page.frameMs, 1, spread)),
    row("Page's own code, ms: mean / p50 / p95 / p99 / max", ({ page }) => figures(page.scriptMs, 2, spread)),
    row("Processor speed: the same sum, ms: mean / p50 / p95 / p99 / max", ({ page }) => figures(page.calculationMs, 2, spread)),
    ...(results.some(({ shots }) => shots !== null)
      ? [
          row("Shots, by the server: all / each player", ({ shots }) =>
            shots === null ? "none" : `${shots.total} / ${shots.players.map(({ server }) => server).join(", ")}`,
          ),
          row("Shots, by the page: all / each player", ({ shots }) =>
            shots === null
              ? "none"
              : `${shots.players.reduce((sum, { page }) => sum + page, 0)} / ${shots.players.map(({ page }) => page).join(", ")}`,
          ),
        ]
      : []),
    row("GPU time, ms: mean / p50 / p95 / p99 / max", ({ page }) => figures(page.gpuMs, 2, spread)),
    row("Draw calls: mean / max", ({ page }) => figures(page.scene.map((s) => s.drawCalls), 0, meanAndMax)),
    row("Triangles: mean / max", ({ page }) => figures(page.scene.map((s) => s.triangles), 0, meanAndMax)),
    row("Geometries / textures held", ({ page }) => {
      const last = page.scene.at(-1);
      return last === undefined ? "not available" : `${last.geometries} / ${last.textures}`;
    }),
    row("Bullet marks: mean / max", ({ page }) => figures(page.scene.map((s) => s.marks), 0, meanAndMax)),
    row("JavaScript heap, MiB: mean / max", ({ page }) =>
      figures(known(page.scene.map((s) => s.heapBytes)).map((bytes) => bytes / MIB), 0, meanAndMax),
    ),
    row("Whole machine, CPU %: mean / max", ({ system }) => figures(system.map((s) => s.cpuPercent), 0, meanAndMax)),
    row("Whole machine, busiest processor %: mean / max", ({ system }) =>
      figures(system.map((s) => s.busiestCorePercent), 0, meanAndMax),
    ),
    row("Whole machine, memory in use, MiB: mean / max", ({ system }) =>
      figures(system.map((s) => s.memoryUsedBytes / MIB), 0, meanAndMax),
    ),
    row("NVIDIA GPU %: mean / max", ({ gpu }) => figures(known(gpu.map((s) => s.gpuPercent)), 0, meanAndMax)),
    row("NVIDIA memory in use, MiB: mean / max", ({ gpu }) => figures(known(gpu.map((s) => s.memoryUsedMiB)), 0, meanAndMax)),
    row("NVIDIA clock, MHz: mean / max", ({ gpu }) => figures(known(gpu.map((s) => s.clockMHz)), 0, meanAndMax)),
    row("NVIDIA temperature, °C: mean / max", ({ gpu }) => figures(known(gpu.map((s) => s.temperatureC)), 0, meanAndMax)),
  ];
  return `${lines.join("\n")}\n`;
}
