import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * The posing code as it was before it was made cheaper, read from Git: what
 * the profile and the parity check compare with. Everything else is today's.
 */
export const BEFORE = "e461665";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const FILES = ["footGrounding", "weaponHold", "armIK"].map((name) => `packages/client/src/character/${name}.ts`);

/** The former source of a module, given its path or URL, or `null` for one that is not compared. */
export function sourceBefore(module: string): string | null {
  const file = FILES.find((path) => module.replaceAll("\\", "/").endsWith(`/${path}`));
  return file === undefined ? null : execFileSync("git", ["show", `${BEFORE}:${file}`], { cwd: ROOT, encoding: "utf8" });
}
