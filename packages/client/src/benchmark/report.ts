/** What a benchmark page sends the runner (`tools/benchmark`) when it is done. */
export interface PageReport {
  readonly players: number;
  readonly seconds: number;
  /** Whether everyone fired throughout. */
  readonly shooting: boolean;
  /** Set when the run cannot be used, saying why. */
  readonly invalid: string | null;
  readonly environment: PageEnvironment;
  /** Between one frame and the next, ms. */
  readonly frameMs: readonly number[];
  /** Spent in the page's own code per frame, ms: simulation, networking and issuing the draws. */
  readonly scriptMs: readonly number[];
  /** Spent by the GPU per frame, ms. Empty where the browser cannot time it. */
  readonly gpuMs: readonly number[];
  /** The same sum, timed ten times a second between frames, ms: how fast the processor was running. */
  readonly calculationMs: readonly number[];
  /** What the page knows of the shots fired. Null unless everyone was to fire. */
  readonly shots: PageShots | null;
  /** What was drawn, ten times a second. */
  readonly scene: readonly SceneSample[];
}

export interface PageShots {
  readonly playerId: number;
  /** The page's own player's, as predicted. */
  readonly fired: number;
  /** Everyone else's, as shown. */
  readonly others: readonly { readonly playerId: number; readonly shown: number }[];
}

export interface PageEnvironment {
  readonly userAgent: string;
  /** The GPU the browser really used, which on a laptop with two is worth checking. */
  readonly gpu: string;
  readonly viewport: string;
  readonly drawingBuffer: string;
  readonly devicePixelRatio: number;
}

export interface SceneSample {
  readonly drawCalls: number;
  readonly triangles: number;
  readonly geometries: number;
  readonly textures: number;
  /** Bullet marks on the map. */
  readonly marks: number;
  /** JavaScript heap in use, bytes. Null outside Chromium. */
  readonly heapBytes: number | null;
}

/** Everyone fires this far below level, rad: at the map around them, and not at each other. */
export const SHOOTING_PITCH = 0.35;

/** Served by the runner beside the page. */
export const MARK_PATH = "/benchmark/mark";
export const REPORT_PATH = "/benchmark/report";
