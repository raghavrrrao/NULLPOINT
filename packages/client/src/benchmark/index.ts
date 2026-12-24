import { angleDelta } from "@nullpoint/shared";

import type { Game } from "../core/Game.ts";
import { CourseRunner, turnToward } from "./course.ts";
import { FrameRecorder } from "./FrameRecorder.ts";
import { MARK_PATH, REPORT_PATH, SHOOTING_PITCH, type PageEnvironment, type PageReport, type PageShots, type SceneSample } from "./report.ts";

/**
 * The benchmark's half of the page (`BENCHMARK.md`). Exists only in a bundle
 * built with `--mode benchmark`: `main.ts` reaches it behind a condition that is
 * statically false in every other build.
 *
 * Runs the course by pressing the game's own keys and turning its own camera,
 * records every frame, and hands the numbers to the runner that served the page.
 */

/** How often the course is steered and the scene sampled, ms. Reading the game costs time, so not every frame. */
const LOOK_INTERVAL_MS = 100;
/** Fastest turn, rad/s: a brisk mouse. */
const TURN_RATE = 5;
/** How long to wait for every player to be in view of the server, ms. */
const JOIN_TIMEOUT_MS = 60_000;
/** Longer than the last shots take to reach the server and come back to be shown, ms. */
const LAST_SHOTS_MS = 1000;

/** The part of `Game.inspect()` that is read here. */
interface View {
  readonly mapId: string;
  readonly position: { readonly x: number; readonly z: number };
  readonly cameraYaw: number;
  readonly cameraPitch: number;
  readonly lookSensitivity: { readonly horizontal: number; readonly vertical: number };
  readonly magazine: number;
  readonly shotsFired: number;
  readonly impacts: { readonly marks: number };
  readonly drawCalls: number;
  readonly triangles: number;
  readonly geometries: number;
  readonly textures: number;
  readonly net: {
    readonly spawned: boolean;
    readonly playerId: number;
    readonly remotes: readonly { readonly id: number; readonly hasModel: boolean; readonly shotsShown: number }[];
  } | null;
}

/** Chromium's non-standard heap reading. */
interface HeapPerformance {
  readonly memory?: { readonly usedJSHeapSize: number };
}

export interface Benchmark {
  run(game: Game): Promise<void>;
}

/** Call before the game is created; null unless the address asks for a benchmark. */
export function prepareBenchmark(params: URLSearchParams): Benchmark | null {
  const players = Number(params.get("players"));
  const seconds = Number(params.get("seconds"));
  const warmup = Number(params.get("warmup"));
  if (!(players >= 1) || !(seconds > 0) || !(warmup >= 0)) return null;
  const recorder = new FrameRecorder();
  recorder.install();
  const shooting = params.get("shooting") === "1";
  return { run: (game) => run(game, recorder, players, seconds, warmup, shooting) };
}

async function run(
  game: Game,
  recorder: FrameRecorder,
  players: number,
  seconds: number,
  warmup: number,
  shooting: boolean,
): Promise<void> {
  const canvas = document.querySelector("canvas");
  const gl = canvas?.getContext("webgl2") ?? null;
  if (gl === null) throw new Error("the game has no WebGL2 canvas");
  recorder.attach(gl);
  game.hideOverlay();

  const look = (): View => game.inspect() as unknown as View;
  const joined = await until(() => {
    const { net } = look();
    return net !== null && net.spawned && net.remotes.length === players - 1 && net.remotes.every((r) => r.hasModel);
  }, JOIN_TIMEOUT_MS);

  let invalid = joined ? null : `not every one of the ${players} players appeared`;
  let hidden = document.hidden;
  document.addEventListener("visibilitychange", () => {
    hidden ||= document.hidden;
  });

  const scene: SceneSample[] = [];
  const calculationMs: number[] = [];
  let sampling = false;
  if (shooting && canvas !== null) pretendPointerLock(canvas);
  const start = look();
  const course = new CourseRunner(start.position, false, start.mapId);
  let yaw = start.cameraYaw;
  let target = yaw;
  const steering = window.setInterval(() => {
    const view = look();
    target = course.steer(view.position.x, view.position.z);
    // A window that loses focus lets go of its keys.
    for (const code of ["KeyW", "ShiftLeft"]) window.dispatchEvent(new KeyboardEvent("keydown", { code }));
    if (!sampling) return;
    scene.push(sceneSample(view));
    calculationMs.push(timeCalculation());
    if (!shooting) return;
    canvas?.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
    const reload = view.magazine === 0 ? "keydown" : "keyup";
    window.dispatchEvent(new KeyboardEvent(reload, { code: "KeyR" }));
    game.applyMouseDelta(0, (SHOOTING_PITCH - view.cameraPitch) / view.lookSensitivity.vertical);
  }, LOOK_INTERVAL_MS);
  const { horizontal } = start.lookSensitivity;
  recorder.onFrame = (dt) => {
    const turned = turnToward(yaw, target, TURN_RATE * dt);
    game.applyMouseDelta(-angleDelta(yaw, turned) / horizontal, 0);
    yaw = turned;
  };

  if (invalid === null) {
    await delay(warmup * 1000);
    hidden = document.hidden;
    await mark("start");
    const reached = course.reached;
    sampling = true;
    recorder.start();
    await delay(seconds * 1000);
    recorder.stop();
    sampling = false;
    window.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyR" }));
    await mark("end");
    if (shooting) await delay(LAST_SHOTS_MS);
    if (hidden) invalid = "the window was hidden or minimised during the run";
    else if (course.reached === reached) invalid = "the player did not get round the course";
  }
  window.clearInterval(steering);

  const report: PageReport = {
    players,
    seconds,
    shooting,
    invalid,
    environment: environment(gl),
    frameMs: recorder.frameMs,
    scriptMs: recorder.scriptMs,
    gpuMs: recorder.gpuMs,
    calculationMs,
    shots: shooting ? shotsOf(look()) : null,
    scene,
  };
  const reply = await fetch(REPORT_PATH, { method: "POST", body: JSON.stringify(report) });
  window.location.href = await reply.text();
}

function sceneSample(view: View): SceneSample {
  const { drawCalls, triangles, geometries, textures, impacts } = view;
  const heapBytes = (performance as HeapPerformance).memory?.usedJSHeapSize ?? null;
  return { drawCalls, triangles, geometries, textures, marks: impacts.marks, heapBytes };
}

function shotsOf({ net, shotsFired }: View): PageShots | null {
  if (net === null) return null;
  const others = net.remotes.map(({ id, shotsShown }) => ({ playerId: id, shown: shotsShown }));
  return { playerId: net.playerId, fired: shotsFired, others };
}

/**
 * Has the game take the mouse for captured. A browser captures it only for a
 * person's click, and without it the game takes a click to be asking for that,
 * and does not fire.
 */
function pretendPointerLock(canvas: HTMLCanvasElement): void {
  Object.defineProperty(document, "pointerLockElement", { configurable: true, get: () => canvas });
  document.dispatchEvent(new Event("pointerlockchange"));
}

/** Always the same sum: what it takes changes only with the processor's speed, and what else wants it. */
function timeCalculation(): number {
  const before = performance.now();
  let x = 1;
  for (let i = 0; i < 200_000; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
  }
  const took = performance.now() - before;
  // Never so; used, so that the sum cannot be left out.
  return x === 0 ? Number.NaN : took;
}

function environment(gl: WebGL2RenderingContext): PageEnvironment {
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return {
    userAgent: navigator.userAgent,
    gpu: String(gl.getParameter(info === null ? gl.RENDERER : info.UNMASKED_RENDERER_WEBGL)),
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    drawingBuffer: `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`,
    devicePixelRatio: window.devicePixelRatio,
  };
}

async function mark(point: "start" | "end"): Promise<void> {
  await fetch(MARK_PATH, { method: "POST", body: point });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function until(done: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  while (!done()) {
    if (performance.now() > deadline) return false;
    await delay(LOOK_INTERVAL_MS);
  }
  return true;
}
