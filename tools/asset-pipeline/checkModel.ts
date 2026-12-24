import { getBounds, type Accessor, type Document, type Node, type Primitive } from "@gltf-transform/core";

import { MAP_MATERIALS } from "../../packages/client/src/world/mapMaterials.ts";
import type { AssetSpec } from "./assetSpec.ts";

/** How far a model may be from the size and place it is meant to have, m. */
export const SIZE_TOLERANCE = 0.01;

export interface ModelFacts {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly triangles: number;
  readonly materials: readonly string[];
}

/** All that a model's vertices may carry; anything else would be paid for and never read. */
const ATTRIBUTES: readonly string[] = ["POSITION", "NORMAL", "COLOR_0", "TEXCOORD_0"];

/** Why an asset may not be used as far as its licence goes, or null. `credits` is the text of `ASSET_CREDITS.md`. */
export function creditProblem(slug: string, spec: AssetSpec, credits: string): string | null {
  if (!spec.thirdParty || credits.includes(`assets/source/models/${slug}/`)) return null;
  return "it is third-party and has no entry in ASSET_CREDITS.md";
}

/** What a model is, and every reason it cannot be used. */
export function checkModel(document: Document, spec: AssetSpec): { facts: ModelFacts; problems: string[] } {
  const root = document.getRoot();
  const problems: string[] = [];

  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  if (scene === undefined || root.listMeshes().length === 0) {
    return { facts: { min: [0, 0, 0], max: [0, 0, 0], triangles: 0, materials: [] }, problems: ["it has no mesh"] };
  }

  for (const node of root.listNodes()) problems.push(...nodeProblems(node));
  if (root.listSkins().length > 0 || root.listAnimations().length > 0) problems.push("it has a skeleton or an animation");
  if (root.listTextures().length > 0) problems.push("it carries textures; those belong to the shared materials");

  let triangles = 0;
  const primitives = root.listMeshes().flatMap((mesh) => mesh.listPrimitives());
  for (const primitive of primitives) {
    problems.push(...primitiveProblems(primitive));
    triangles += (primitive.getIndices()?.getCount() ?? primitive.getAttribute("POSITION")?.getCount() ?? 0) / 3;
  }
  if (triangles > spec.maxTriangles) problems.push(`it has ${triangles} triangles, over its budget of ${spec.maxTriangles}`);

  const materials = [...new Set(primitives.map((primitive) => primitive.getMaterial()?.getName() ?? ""))].sort();
  for (const name of materials) {
    if (!Object.hasOwn(MAP_MATERIALS, name)) problems.push(`its material "${name}" is not one the game has`);
  }

  const { min, max } = getBounds(scene);
  problems.push(...boundsProblems(min, max, spec));
  return { facts: { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]], triangles, materials }, problems };
}

function nodeProblems(node: Node): string[] {
  const near = (value: number, wanted: number): boolean => Math.abs(value - wanted) < 1e-4;
  const problems: string[] = [];
  if (!node.getScale().every((s) => near(s, 1))) problems.push(`"${node.getName()}" still has a scale; apply it`);
  if (!near(Math.abs(node.getRotation()[3]), 1)) problems.push(`"${node.getName()}" still has a rotation; apply it`);
  return problems;
}

function primitiveProblems(primitive: Primitive): string[] {
  const problems: string[] = [];
  // glTF's TRIANGLES.
  if (primitive.getMode() !== 4) problems.push("it is not all triangles");
  if (primitive.getAttribute("NORMAL") === null) problems.push("it has no normals");
  const material = primitive.getMaterial()?.getName() ?? "";
  const spec = Object.hasOwn(MAP_MATERIALS, material) ? MAP_MATERIALS[material] : undefined;
  const textured = spec?.texture !== undefined;
  if (textured && primitive.getAttribute("TEXCOORD_0") === null) {
    problems.push("its material has a texture, and its vertices no texture coordinates");
  }
  const unread = primitive.listSemantics().filter((name) => !ATTRIBUTES.includes(name) || (name === "TEXCOORD_0" && !textured));
  if (unread.length > 0) problems.push(`its vertices carry ${unread.join(", ")}, which nothing reads`);

  if (spec?.vertexColours === true) {
    const colours = primitive.getAttribute("COLOR_0");
    if (colours === null) problems.push("its material takes its colour from the vertices, and they have none");
    else if (isWhite(colours)) problems.push("its vertices are all plain white; the export lost their colours");
  }
  return problems;
}

function isWhite(colours: Accessor): boolean {
  for (let i = 0; i < colours.getCount(); i++) {
    if (colours.getElement(i, []).some((channel) => channel < 0.999)) return false;
  }
  return true;
}

/** The size asked for, standing on the floor about its own middle. */
function boundsProblems(min: readonly number[], max: readonly number[], spec: AssetSpec): string[] {
  const problems: string[] = [];
  const size = max.map((value, axis) => value - (min[axis] ?? 0));
  if (size.some((value, axis) => Math.abs(value - (spec.size[axis] ?? 0)) > SIZE_TOLERANCE)) {
    problems.push(`it is ${size.map((v) => v.toFixed(3)).join(" × ")} m, not ${spec.size.join(" × ")}`);
  }
  const [x0 = 0, y0 = 0, z0 = 0] = min;
  const [x1 = 0, , z1 = 0] = max;
  if ([(x0 + x1) / 2, y0, (z0 + z1) / 2].some((value) => Math.abs(value) > SIZE_TOLERANCE)) {
    problems.push("its origin is not at the middle of its foot");
  }
  return problems;
}
