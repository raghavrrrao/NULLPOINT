import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { TRIAL_TEXTURES, type TrialCase, type TrialTexture } from "./cases.ts";

/** KTX-Software 4.4.2; `NULLPOINT_KTX` says otherwise. Its options differ between releases. */
const KTX = process.env["NULLPOINT_KTX"] ?? "D:/ktx-software-4.4.2/bin/ktx.exe";
const VERSION = "v4.4.2";

function codec(texture: TrialTexture, test: TrialCase): string[] {
  // ETC1S as Khronos's artist guide sets it for a base colour.
  if (test.etc1sColour && texture.role === "colour") return ["--encode", "basis-lz", "--clevel", "4", "--qlevel", "255"];
  return ["--encode", "uastc", "--uastc-quality", "2", ...(test.rdo ? ["--uastc-rdo", "--uastc-rdo-m"] : []), "--zstd", "18"];
}

/** Encodes one case's files into `folder`, one picture at a time. Returns the seconds each took. */
export async function encodeCase(test: TrialCase, sources: string, folder: string, threads = 1): Promise<Map<string, number>> {
  if (!existsSync(KTX)) throw new Error(`no ktx at ${KTX}; set NULLPOINT_KTX`);
  const version = execFileSync(KTX, ["--version"], { encoding: "utf8" });
  if (!version.includes(VERSION)) throw new Error(`ktx ${VERSION} is needed, this is ${version.trim()}`);
  await mkdir(folder, { recursive: true });

  const seconds = new Map<string, number>();
  for (const texture of TRIAL_TEXTURES) {
    const colour = texture.role === "colour";
    const small = test.limit < 2048 && !texture.name.startsWith("T_Eye");
    const output = path.join(folder, `${texture.name}.ktx2`);
    const started = performance.now();
    execFileSync(KTX, [
      "create",
      "--format",
      `${texture.alpha ? "R8G8B8A8" : "R8G8B8"}_${colour ? "SRGB" : "UNORM"}`,
      "--assign-tf",
      colour ? "srgb" : "linear",
      "--assign-primaries",
      colour ? "bt709" : "none",
      "--generate-mipmap",
      ...(small ? ["--width", String(test.limit), "--height", String(test.limit)] : []),
      ...codec(texture, test),
      "--threads",
      String(threads),
      path.join(sources, `${texture.name}.png`),
      output,
    ]);
    seconds.set(texture.name, (performance.now() - started) / 1000);
    // The rules glTF adds to the format's own.
    execFileSync(KTX, ["validate", "--gltf-basisu", output]);
  }
  return seconds;
}
