import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createLogger } from "../../packages/shared/src/index.ts";
import { parseAssetSpec } from "./assetSpec.ts";
import { creditProblem } from "./checkModel.ts";
import { decodePng, encodePng } from "./png.ts";
import { checkMapTexture, mapTextureFiles } from "./mapTextures.ts";
import { AssetRefused, processModel } from "./processModel.ts";
import { halve, RUNTIME_TEXTURES, RUNTIME_TEXTURE_SIZE } from "./runtimeTextures.ts";

/**
 * `npm run assets` — checks every model in `assets/source/models/<slug>/` and
 * builds what the game loads, then the smaller copies of the character's
 * textures and the maps' surfaces. `-- --check` only checks.
 *
 * Needs Node and nothing else: `model.glb` is committed, so only changing a
 * model takes Blender. The game's own build runs this first.
 */

const log = createLogger("assets");
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SOURCES = path.join(ROOT, "assets/source/models");
const BUILD = path.join(ROOT, "assets/build");
const TEXTURES = path.join(ROOT, "assets/source/textures");
const BUILT_TEXTURES = path.join(BUILD, "textures");
const MATERIALS = path.join(TEXTURES, "materials");
const BUILT_MATERIALS = path.join(BUILD, "materials");
const MANIFESTS = path.join(ROOT, "assets/manifest");

async function runAsset(slug: string, checkOnly: boolean): Promise<void> {
  const folder = path.join(SOURCES, slug);
  const spec = parseAssetSpec(await readFile(path.join(folder, "asset.json"), "utf8"));
  const uncredited = creditProblem(slug, spec, await readFile(path.join(ROOT, "ASSET_CREDITS.md"), "utf8"));
  if (uncredited !== null) throw new AssetRefused([uncredited]);
  const source = await readFile(path.join(folder, "model.glb"));
  const { glb, manifest } = await processModel(source, spec);
  if (!checkOnly) {
    await writeFile(path.join(BUILD, `${slug}.glb`), glb);
    await writeFile(path.join(MANIFESTS, `${slug}.json`), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  const kb = (bytes: number): string => (bytes / 1024).toFixed(1);
  log.info(`${slug}: ${manifest.triangles} triangles, ${kb(source.length)} kB made ${kb(glb.length)} kB`);
}

async function runTextures(checkOnly: boolean): Promise<void> {
  const credits = await readFile(path.join(ROOT, "ASSET_CREDITS.md"), "utf8");
  const manifest: Record<string, { size: number; pixels: string }> = {};
  let [before, after] = [0, 0];
  for (const { name, colour } of RUNTIME_TEXTURES) {
    if (!credits.includes(`\`${name}.png\``)) throw new AssetRefused([`${name} has no entry in ASSET_CREDITS.md`]);
    const source = await readFile(path.join(TEXTURES, `${name}.png`));
    const picture = halve(decodePng(source), colour);
    if (picture.width !== RUNTIME_TEXTURE_SIZE || picture.height !== RUNTIME_TEXTURE_SIZE) {
      throw new AssetRefused([`${name} comes out ${picture.width} × ${picture.height}, not ${RUNTIME_TEXTURE_SIZE}²`]);
    }
    const file = encodePng(picture);
    // Of the pixels, not the file: another version of zlib may pack the same ones differently.
    manifest[name] = { size: picture.width, pixels: createHash("sha256").update(picture.pixels).digest("hex") };
    if (!checkOnly) await writeFile(path.join(BUILT_TEXTURES, `${name}.png`), file);
    before += source.length;
    after += file.length;
  }
  if (!checkOnly) await writeFile(path.join(MANIFESTS, "character-textures.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const mib = (bytes: number): string => (bytes / 2 ** 20).toFixed(2);
  log.info(`${RUNTIME_TEXTURES.length} character textures at ${RUNTIME_TEXTURE_SIZE}²: ${mib(before)} MiB made ${mib(after)} MiB`);
}

/** The maps' surfaces, which are used as they come: checked, then copied. */
async function runMapTextures(checkOnly: boolean): Promise<void> {
  const credits = await readFile(path.join(ROOT, "ASSET_CREDITS.md"), "utf8");
  const problems: string[] = [];
  let bytes = 0;
  const files = mapTextureFiles();
  for (const { set, source, built } of files) {
    const file = await readFile(path.join(MATERIALS, source));
    problems.push(...checkMapTexture(set, source, file, credits));
    bytes += file.length;
    if (!checkOnly && problems.length === 0) await writeFile(path.join(BUILT_MATERIALS, built), file);
  }
  if (problems.length > 0) throw new AssetRefused(problems);
  log.info(`${files.length} map textures: ${(bytes / 2 ** 20).toFixed(2)} MiB`);
}

const checkOnly = process.argv.includes("--check");
await mkdir(BUILT_TEXTURES, { recursive: true });
await mkdir(BUILT_MATERIALS, { recursive: true });
const folders = (await readdir(SOURCES, { withFileTypes: true })).filter((entry) => entry.isDirectory());
for (const { name } of folders) {
  try {
    await runAsset(name, checkOnly);
  } catch (error) {
    log.error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
for (const run of [runTextures, runMapTextures]) {
  try {
    await run(checkOnly);
  } catch (error) {
    log.error(`textures: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
