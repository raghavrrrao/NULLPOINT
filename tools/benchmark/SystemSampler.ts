import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";

/** One reading of the whole machine — every program on it, not only the game. */
export interface SystemSample {
  /** Share of all logical processors, 0–100. */
  readonly cpuPercent: number;
  /** The busiest one, 0–100: JavaScript runs on one, so the total hides a full one. */
  readonly busiestCorePercent: number;
  readonly memoryUsedBytes: number;
}

/** From `nvidia-smi`. A field the driver does not report is null. */
export interface GpuSample {
  readonly gpuPercent: number | null;
  readonly memoryUsedMiB: number | null;
  readonly clockMHz: number | null;
  readonly temperatureC: number | null;
}

const INTERVAL_MS = 1000;
const GPU_FIELDS = "utilization.gpu,memory.used,clocks.gr,temperature.gpu";

/** Samples the machine once a second for as long as it runs. */
export class SystemSampler {
  readonly system: SystemSample[] = [];
  readonly gpu: GpuSample[] = [];
  private before = os.cpus();
  private readonly timer: NodeJS.Timeout;
  private readonly smi: ChildProcess;

  constructor() {
    this.timer = setInterval(() => this.sample(), INTERVAL_MS);
    this.smi = spawn("nvidia-smi", [`--query-gpu=${GPU_FIELDS}`, "--format=csv,noheader,nounits", "-l", "1"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    // Not installed: there are no GPU samples, and the report says so.
    this.smi.on("error", () => {});
    this.smi.stdout?.setEncoding("utf8").on("data", (text: string) => {
      for (const line of text.split("\n")) if (line.trim() !== "") this.gpu.push(parseGpuLine(line));
    });
  }

  stop(): void {
    clearInterval(this.timer);
    this.smi.kill();
  }

  private sample(): void {
    const now = os.cpus();
    const busy = now.map((cpu, i) => {
      const was = this.before[i]?.times ?? cpu.times;
      const total = Object.values(cpu.times).reduce((a, b) => a + b, 0) - Object.values(was).reduce((a, b) => a + b, 0);
      return total > 0 ? 100 * (1 - (cpu.times.idle - was.idle) / total) : 0;
    });
    this.before = now;
    this.system.push({
      cpuPercent: busy.reduce((a, b) => a + b, 0) / Math.max(1, busy.length),
      busiestCorePercent: Math.max(0, ...busy),
      memoryUsedBytes: os.totalmem() - os.freemem(),
    });
  }
}

export function parseGpuLine(line: string): GpuSample {
  const [gpuPercent = null, memoryUsedMiB = null, clockMHz = null, temperatureC = null] = line.split(",").map((field) => {
    const value = Number.parseFloat(field);
    return Number.isFinite(value) ? value : null;
  });
  return { gpuPercent, memoryUsedMiB, clockMHz, temperatureC };
}
