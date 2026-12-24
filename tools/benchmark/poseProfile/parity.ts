import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LogLevel, createLogger, setLogLevel } from "../../../packages/shared/src/index.ts";
import { BEFORE, sourceBefore } from "./before.ts";

/**
 * Compares every matrix of every scenario of `poseScenarios.ts` between
 * today's posing code and the former one, and says which bone moves most.
 *
 * Each side runs in a process of its own: `parity.ts` starts the former one.
 */

const log = createLogger("pose-parity");
const HERE = fileURLToPath(import.meta.url);
const OUT = path.join(path.dirname(HERE), "../../../tmp/benchmark/pose");

interface Recorded {
  readonly name: string;
  readonly numbers: number[];
  /** Whose each matrix is. */
  readonly nodes: string[];
  poses: number;
}

async function record(): Promise<Recorded[]> {
  const { SCENARIOS, eachMatrix } = await import("../../../tests/fixtures/poseScenarios.ts");
  const all: Recorded[] = [];
  for (const [name, run] of SCENARIOS) {
    const one: Recorded = { name, numbers: [], nodes: [], poses: 0 };
    await run((chapter, character) => {
      one.poses += 1;
      eachMatrix(character, (elements, node) => {
        one.numbers.push(...elements);
        one.nodes.push(`${node.name}, ${chapter}`);
      });
    });
    all.push(one);
  }
  return all;
}

const fileOf = (index: number): string => path.join(OUT, `parity-before-${index}.bin`);

if (process.argv[2] === "before") {
  let replaced = 0;
  registerHooks({
    load(url, context, next) {
      const source = url.startsWith("file:") ? sourceBefore(fileURLToPath(url)) : null;
      if (source === null) return next(url, context);
      replaced += 1;
      return { format: "module", source: stripTypeScriptTypes(source), shortCircuit: true };
    },
  });
  for (const [i, { numbers }] of (await record()).entries()) writeFileSync(fileOf(i), new Float64Array(numbers));
  if (replaced !== 3) throw new Error(`${replaced} of 3 former modules were loaded`);
} else {
  mkdirSync(OUT, { recursive: true });
  const former = spawnSync(process.execPath, ["--no-warnings", HERE, "before"], { stdio: "inherit" });
  if (former.status !== 0) throw new Error("the former code did not run");
  const now = await record();
  // Loading a figure quietens the log.
  setLogLevel(LogLevel.Info);
  log.info(`now against ${BEFORE}`);
  for (const [i, { name, numbers, nodes, poses }] of now.entries()) {
    const bytes = readFileSync(fileOf(i));
    const before = new Float64Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    let [different, worst, where] = [0, 0, "none"];
    for (const [k, value] of numbers.entries()) {
      if (Object.is(value, before[k])) continue;
      different += 1;
      const off = Math.abs(value - (before[k] ?? Number.NaN));
      if (!(off <= worst)) [worst, where] = [off, nodes[Math.floor(k / 16)] ?? "?"];
    }
    log.info(`${name}: ${poses} poses, ${numbers.length} numbers, ${different} different${different > 0 ? `, at most ${worst} (${where})` : ""}`);
    if (different > 0 || before.length !== numbers.length) process.exitCode = 1;
  }
}
