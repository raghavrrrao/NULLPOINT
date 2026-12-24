import { Logger, NodeIO, PropertyType } from "@gltf-transform/core";
import { KHRMeshQuantization } from "@gltf-transform/extensions";
import { dedup, prune, quantize, weld } from "@gltf-transform/functions";
import validator from "gltf-validator";

import type { AssetSpec } from "./assetSpec.ts";
import { checkModel, type ModelFacts } from "./checkModel.ts";

/** `assets/manifest/<slug>.json`: what the built model is, for the maps to be checked against. */
export interface AssetManifest extends ModelFacts {
  readonly solid: boolean;
}

/** Longest side from which a model's positions are stored finer, m. */
const LARGE = 10;

export interface BuiltModel {
  readonly glb: Uint8Array;
  readonly manifest: AssetManifest;
}

/** An asset that cannot be used, with every reason at once. */
export class AssetRefused extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(problems.join("; "));
    this.name = "AssetRefused";
    this.problems = problems;
  }
}

/**
 * One model through the pipeline: held to the glTF standard and to its spec,
 * then welded, stripped of what is unused and stored compactly.
 */
export async function processModel(source: Uint8Array, spec: AssetSpec): Promise<BuiltModel> {
  const invalid = await standardProblems(source);
  if (invalid.length > 0) throw new AssetRefused(invalid);

  const io = new NodeIO().registerExtensions([KHRMeshQuantization]);
  const document = await io.readBinary(source);
  // Its warnings would be of texture coordinates left unpacked, which those in metres have to be.
  document.setLogger(new Logger(Logger.Verbosity.ERROR));
  const { facts, problems } = checkModel(document, spec);
  if (problems.length > 0) throw new AssetRefused(problems);

  await document.transform(
    // Never the materials: only their names tell them apart, and it does not look at names.
    dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH] }),
    weld(),
    // Its attributes are kept: the shared material that reads them is not in the file.
    prune({ keepAttributes: true }),
    // three.js reads these without a decoder. 14 bits is 0.1 mm on a 1.5 m crate, but 3 mm on a 46 m chimney.
    quantize({ quantizePosition: Math.max(...spec.size) > LARGE ? 16 : 14, quantizeNormal: 8, quantizeColor: 8 }),
  );
  const glb = await io.writeBinary(document);

  // What ships is held to the standard too, not only what came in.
  const broken = await standardProblems(glb);
  if (broken.length > 0) throw new AssetRefused(broken.map((problem) => `once optimised: ${problem}`));
  const round = (v: readonly [number, number, number]): [number, number, number] => [tidy(v[0]), tidy(v[1]), tidy(v[2])];
  return { glb, manifest: { solid: spec.solid, ...facts, min: round(facts.min), max: round(facts.max) } };
}

/** Tenths of a millimetre, and never a negative zero. */
function tidy(value: number): number {
  return Math.round(value * 1e4) / 1e4 + 0;
}

/** What Khronos's validator says is wrong: its errors and its warnings. */
async function standardProblems(glb: Uint8Array): Promise<string[]> {
  const { issues } = await validator.validateBytes(glb, { format: "glb" });
  const WARNING = 1;
  return issues.messages
    .filter((message) => message.severity <= WARNING)
    .map((message) => `${message.code}${message.pointer === undefined ? "" : ` at ${message.pointer}`}: ${message.message}`);
}
