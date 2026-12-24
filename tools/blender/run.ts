import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createLogger } from "../../packages/shared/src/index.ts";

/**
 * `npm run blender -- <script.py> [arguments]` — runs a Blender Python script
 * without Blender's window, and fails if the script does.
 *
 * Every run starts from Blender's factory settings, so a model depends on its
 * script alone and not on how somebody's Blender is set up. Scripts read their
 * arguments after `--` in `sys.argv`.
 */

const log = createLogger("blender");
const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Where the developer's machine has it; `NULLPOINT_BLENDER` says otherwise. */
const DEFAULT_BLENDER = "D:/blender-5.2-lts/blender.exe";
/** The release line every model is made with: another may export differently. */
const VERSION = [5, 2] as const;
/** Long for one prop, short enough that a script stuck in a loop is noticed. */
const TIMEOUT_MS = 10 * 60 * 1000;

const CHECK_VERSION =
  `import bpy; assert bpy.app.version[:2] == (${VERSION.join(", ")}), ` +
  `f"Blender ${VERSION.join(".")} is needed, this is {bpy.app.version_string}"`;

function run(script: string, args: readonly string[]): Promise<number> {
  const blender = process.env["NULLPOINT_BLENDER"] ?? DEFAULT_BLENDER;
  if (!existsSync(blender)) throw new Error(`no Blender at ${blender}; set NULLPOINT_BLENDER to its blender.exe`);
  const file = path.resolve(ROOT, script);
  if (!existsSync(file)) throw new Error(`no script at ${file}`);

  // Blender takes its arguments in order: the exit code has to be set before
  // anything that can fail.
  const child = spawn(
    blender,
    ["--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1"].concat(
      ["--python-expr", CHECK_VERSION, "--python", file, "--"],
      args,
    ),
    { cwd: ROOT, stdio: "inherit", timeout: TIMEOUT_MS },
  );
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (signal !== null) log.error(`stopped by ${signal}; a script has ${TIMEOUT_MS / 60_000} minutes`);
      resolve(code ?? 1);
    });
  });
}

const [script, ...args] = process.argv.slice(2);
if (script === undefined) {
  log.error("which script? npm run blender -- tools/blender/check.py");
  process.exitCode = 1;
} else {
  try {
    process.exitCode = await run(script, args);
  } catch (error) {
    log.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
