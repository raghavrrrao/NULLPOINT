import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

import { createLogger } from "../../packages/shared/src/index.ts";

/**
 * `npm run benchmark:textures` — what the character's textures take on the
 * graphics card, and how long they take to get there. Explained in
 * `docs/texture-compression.md`.
 *
 * It uploads them as three.js does, without the game, and reads the card's own
 * memory counter. The compressed cases carry noise in place of a picture: the
 * card sets aside the same space whatever is in it, so the memory is real, and
 * nothing is said about quality, file size or transcoding.
 *
 * NVIDIA only. Close everything that draws first: the counter is the whole card's.
 */

const log = createLogger("textures");
const TEXTURES = fileURLToPath(new URL("../../assets/source/textures/", import.meta.url));
/** The smaller copies the game loads; what is not here it loads from `TEXTURES`. */
const BUILT = fileURLToPath(new URL("../../assets/build/textures/", import.meta.url));
const shipped = (name: string): string => path.join(existsSync(path.join(BUILT, name)) ? BUILT : TEXTURES, name);
/** What the shipped character uses (`client/src/character/characterAssets.ts`). */
const FILES: readonly string[] = [
  "T_Superhero_Male_Dark.png",
  "T_Superhero_Male_Normal.png",
  "T_Superhero_Male_Roughness.png",
  "T_Hair_1_BaseColor.png",
  "T_Hair_1_Normal.png",
  "T_Eye_Brown.png",
  "T_Eye_Normal.png",
];
/** Sets uploaded at once, so that the whole stands well clear of the counter's noise. */
const COPIES = 4;
const ROUNDS = 3;
const ORIGIN = "http://textures.test";
const MIB = 2 ** 20;

type Kind = "rgba8" | "bc7" | "bc1";
interface Case {
  readonly name: string;
  readonly kind: Kind;
  /** Longest side allowed, pixels. */
  readonly limit: number;
  /** The files the game loads, instead of the originals. */
  readonly shipped?: boolean;
}
const CASES: readonly Case[] = [
  { name: "PNG, the originals", kind: "rgba8", limit: 2048 },
  { name: "PNG, as the game loads", kind: "rgba8", limit: 2048, shipped: true },
  { name: "BC7 (KTX2)", kind: "bc7", limit: 2048 },
  { name: "BC7 (KTX2), at most 1024", kind: "bc7", limit: 1024 },
  { name: "BC1", kind: "bc1", limit: 2048 },
];

interface Upload {
  readonly bytes: number;
  /** The PNG files themselves, one set. */
  readonly fileBytes: number;
  readonly decodeMs: number;
  readonly uploadMs: number;
  readonly renderer: string;
  readonly formats: readonly string[];
}

const median = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;

function cardMemory(): number {
  const out = execFileSync("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits"], { encoding: "utf8" });
  return Number(out.trim().split("\n")[0]);
}

/** Runs in the page: uploads every file `copies` times, draws each once, and leaves them there. */
async function upload({ kind, limit, files, copies }: { kind: Kind; limit: number; files: readonly string[]; copies: number }): Promise<Upload> {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { powerPreference: "high-performance" });
  if (gl === null) throw new Error("no WebGL 2");
  const bptc = gl.getExtension("EXT_texture_compression_bptc");
  const s3tc = gl.getExtension("WEBGL_compressed_texture_s3tc");
  if (bptc === null || s3tc === null) throw new Error("the card lacks BC7 or BC1");
  const program = gl.createProgram();
  const shader = (type: number, source: string): void => {
    const created = gl.createShader(type);
    if (created === null) throw new Error("no shader");
    gl.shaderSource(created, source);
    gl.compileShader(created);
    gl.attachShader(program, created);
  };
  shader(gl.VERTEX_SHADER, "#version 300 es\nvoid main(){vec2 p=vec2(gl_VertexID%2,gl_VertexID/2)*4.-1.;gl_Position=vec4(p,0,1);}");
  shader(gl.FRAGMENT_SHADER, "#version 300 es\nprecision highp float;uniform sampler2D t;out vec4 o;void main(){o=texture(t,gl_FragCoord.xy/300.);}");
  gl.linkProgram(program);
  gl.useProgram(program);
  /** Waits for the card: nothing before it can still be under way after it. */
  const settle = (): void => {
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  };
  settle();

  /** The file, or a smaller PNG made of it, which is not timed. */
  const load = async (file: string): Promise<Blob> => {
    const blob = await (await fetch(file)).blob();
    const image = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    if (image.width <= limit) return blob;
    // Kept off the card, whose memory is what is being measured.
    const small = new OffscreenCanvas(limit, limit);
    const context = small.getContext("2d", { willReadFrequently: true });
    if (context === null) throw new Error("no 2D canvas");
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, limit, limit);
    image.close();
    return small.convertToBlob({ type: "image/png" });
  };
  const blobs = await Promise.all(files.map(load));
  let [bytes, decodeMs, uploadMs] = [0, 0, 0];
  for (let copy = 0; copy < copies; copy++) {
    for (const blob of blobs) {
      const started = performance.now();
      const image = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
      const decoded = performance.now();
      const { width, height } = image;
      const levels = Math.floor(Math.log2(Math.max(width, height))) + 1;
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      if (kind === "rgba8") {
        decodeMs += decoded - started;
        gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, width, height);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.generateMipmap(gl.TEXTURE_2D);
        settle();
        uploadMs += performance.now() - decoded;
        for (let level = 0; level < levels; level++) bytes += Math.max(1, width >> level) * Math.max(1, height >> level) * 4;
      } else {
        const format = kind === "bc7" ? bptc.COMPRESSED_RGBA_BPTC_UNORM_EXT : s3tc.COMPRESSED_RGB_S3TC_DXT1_EXT;
        const blocks = Array.from({ length: levels }, (_, level) => {
          const size = Math.ceil(Math.max(1, width >> level) / 4) * Math.ceil(Math.max(1, height >> level) / 4) * (kind === "bc7" ? 16 : 8);
          return new Uint8Array(size).map((_, i) => (i * 2654435761) >>> 24);
        });
        const ready = performance.now();
        gl.texStorage2D(gl.TEXTURE_2D, levels, format, width, height);
        for (const [level, data] of blocks.entries()) {
          gl.compressedTexSubImage2D(gl.TEXTURE_2D, level, 0, 0, Math.max(1, width >> level), Math.max(1, height >> level), format, data);
          bytes += data.length;
        }
        settle();
        uploadMs += performance.now() - ready;
      }
      image.close();
      const error = gl.getError();
      if (error !== gl.NO_ERROR) throw new Error(`WebGL error ${error}`);
    }
  }
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  // Kept alive: a collected context would give the memory back before it is read.
  Object.assign(window, { gl });
  return {
    bytes,
    fileBytes: blobs.reduce((sum, blob) => sum + blob.size, 0),
    decodeMs,
    uploadMs,
    renderer: info === null ? "unknown" : String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)),
    formats: (gl.getSupportedExtensions() ?? []).filter((name) => /compress/i.test(name)),
  };
}

interface Result extends Upload {
  readonly cardMib: number;
}

async function measure({ kind, limit, shipped: built = false }: Case): Promise<Result> {
  const browser = await chromium.launch({ args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--force_high_performance_gpu"] });
  try {
    const page = await browser.newPage();
    await page.route(`${ORIGIN}/**`, async (route) => {
      const name = new URL(route.request().url()).pathname.slice(1);
      if (!FILES.includes(name)) return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
      return route.fulfill({ contentType: "image/png", path: built ? shipped(name) : path.join(TEXTURES, name) });
    });
    await page.goto(ORIGIN);
    // A context of its own first, so that starting WebGL is not counted.
    await page.evaluate(upload, { kind, limit, files: FILES.slice(-1), copies: 1 });
    await page.waitForTimeout(1500);
    const before = cardMemory();
    const uploaded = await page.evaluate(upload, { kind, limit, files: FILES, copies: COPIES });
    await page.waitForTimeout(1500);
    return { ...uploaded, cardMib: cardMemory() - before };
  } finally {
    await browser.close();
  }
}

const results = new Map<string, Result[]>();
for (let round = 1; round <= ROUNDS; round++) {
  // A different order each round, so that drift does not favour a case.
  const order = [...CASES.slice(round - 1), ...CASES.slice(0, round - 1)];
  for (const test of order) {
    const result = await measure(test);
    results.set(test.name, [...(results.get(test.name) ?? []), result]);
  }
}

const first = results.get(CASES[0]?.name ?? "")?.[0];
log.info(`${first?.renderer ?? "?"}; compressed formats: ${first?.formats.join(", ") ?? "?"}`);
log.info(`one character's ${FILES.length} textures; ${ROUNDS} rounds of ${COPIES} sets, medians (each round's memory in brackets)`);
for (const test of CASES) {
  const runs = results.get(test.name) ?? [];
  const per = (pick: (run: Result) => number): number => median(runs.map(pick)) / COPIES;
  log.info(
    `${test.name}: ${per((r) => r.cardMib).toFixed(1)} MiB on the card (${runs.map((r) => (r.cardMib / COPIES).toFixed(1)).join(", ")}), ` +
      `${(per((r) => r.bytes) / MIB).toFixed(1)} by calculation; ` +
      (test.kind === "rgba8" ? `decode ${per((r) => r.decodeMs).toFixed(0)} ms, ${(median(runs.map((r) => r.fileBytes)) / MIB).toFixed(1)} MiB of PNG, ` : "") +
      `upload ${per((r) => r.uploadMs).toFixed(0)} ms`,
  );
}
const sizes = await Promise.all(FILES.map(async (name) => (await stat(shipped(name))).size));
log.info(`files the game loads: ${(sizes.reduce((a, b) => a + b, 0) / MIB).toFixed(2)} MiB`);
