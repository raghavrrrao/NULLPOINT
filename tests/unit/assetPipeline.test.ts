import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Document, NodeIO } from "@gltf-transform/core";
import { KHRMeshQuantization } from "@gltf-transform/extensions";

import { parseAssetSpec, type AssetSpec } from "../../tools/asset-pipeline/assetSpec.ts";
import { creditProblem } from "../../tools/asset-pipeline/checkModel.ts";
import { MAP_TEXTURE_SIZE, checkMapTexture, jpegSize, mapTextureFiles } from "../../tools/asset-pipeline/mapTextures.ts";
import { AssetRefused, processModel } from "../../tools/asset-pipeline/processModel.ts";

const SPEC: AssetSpec = { solid: true, size: [1, 2, 3], maxTriangles: 12, thirdParty: false };

interface Flaws {
  readonly scale?: number;
  readonly lift?: number;
  readonly nodeScale?: number;
  readonly turned?: boolean;
  readonly material?: string;
  readonly normals?: boolean;
  /** One grey for every vertex, or none at all. */
  readonly colours?: number | "none";
  readonly spareColours?: boolean;
  readonly texture?: boolean;
  /** Texture coordinates, in metres. */
  readonly coordinates?: boolean;
  /** A second piece of it, in this material. */
  readonly second?: string;
  readonly animated?: boolean;
  /** Written over the finished file's normals. */
  readonly normalLength?: number;
}

/** A 1 × 2 × 3 m block standing on the floor, right but for `flaws`. */
async function block(flaws: Flaws = {}): Promise<Uint8Array> {
  const { scale = 1, lift = 0, nodeScale = 1, material = "painted", normalLength = 1 } = flaws;
  const document = new Document();
  const buffer = document.createBuffer();
  const positions: number[] = [];
  const normals: number[] = [];
  // Each face from its normal and the two directions across it, counter-clockwise from outside.
  for (const axis of [0, 1, 2]) {
    for (const side of [-1, 1]) {
      const corner = (u: number, v: number): void => {
        const at = [0, 0, 0];
        at[axis] = side;
        at[(axis + 1) % 3] = u * side;
        at[(axis + 2) % 3] = v;
        const [x = 0, y = 0, z = 0] = at;
        positions.push((x / 2) * scale, (y + 1) * scale + lift, z * 1.5 * scale);
        normals.push(...[0, 1, 2].map((i) => (i === axis ? side * normalLength : 0)));
      };
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]] as const) corner(u, v);
    }
  }
  const accessor = (values: number[]) => document.createAccessor().setType("VEC3").setArray(new Float32Array(values)).setBuffer(buffer);
  const surface = document.createMaterial(material);
  if (flaws.texture === true) {
    // The eight bytes that begin a PNG, and nothing after: the file is refused for having it.
    const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    surface.setEmissiveTexture(document.createTexture("wood").setImage(image).setMimeType("image/png"));
  }
  const primitive = document.createPrimitive().setAttribute("POSITION", accessor(positions)).setMaterial(surface);
  if (flaws.normals !== false) primitive.setAttribute("NORMAL", accessor(normals));
  const { colours = 0.5 } = flaws;
  if (colours !== "none") primitive.setAttribute("COLOR_0", accessor(positions.map(() => colours)));
  if (flaws.spareColours === true) primitive.setAttribute("COLOR_1", accessor(positions.map(() => 0.5)));
  if (flaws.coordinates === true) {
    const metres = new Float32Array(positions.flatMap((_, i) => (i % 3 === 0 ? [positions[i] ?? 0, positions[i + 2] ?? 0] : [])));
    primitive.setAttribute("TEXCOORD_0", document.createAccessor().setType("VEC2").setArray(metres).setBuffer(buffer));
  }
  const mesh = document.createMesh("block").addPrimitive(primitive);
  if (flaws.second !== undefined) mesh.addPrimitive(primitive.clone().setMaterial(document.createMaterial(flaws.second)));
  const node = document.createNode("block").setMesh(mesh);
  node.setScale([nodeScale, nodeScale, nodeScale]);
  if (flaws.turned === true) node.setRotation([0, 1, 0, 0]);
  if (flaws.animated === true) {
    const times = document.createAccessor().setType("SCALAR").setArray(new Float32Array([0, 1])).setBuffer(buffer);
    const sampler = document.createAnimationSampler().setInput(times).setOutput(accessor([0, 0, 0, 0, 0, 0]));
    const channel = document.createAnimationChannel().setTargetNode(node).setTargetPath("translation").setSampler(sampler);
    document.createAnimation("spin").addSampler(sampler).addChannel(channel);
  }
  document.createScene().addChild(node);
  return new NodeIO().writeBinary(document);
}

async function refusal(glb: Uint8Array, spec: AssetSpec = SPEC): Promise<string> {
  try {
    await processModel(glb, spec);
  } catch (error) {
    assert.ok(error instanceof AssetRefused, String(error));
    return error.message;
  }
  assert.fail("it was accepted");
}

describe("a model through the pipeline", () => {
  it("comes out the size it went in, with what it is on record", async () => {
    const { glb, manifest } = await processModel(await block(), SPEC);
    assert.deepEqual(manifest, { solid: true, min: [-0.5, 0, -1.5], max: [0.5, 2, 1.5], triangles: 12, materials: ["painted"] });
    assert.ok(glb.length < (await block()).length, "no smaller");
  });

  it("comes out the same, byte for byte, every time", async () => {
    const [a, b] = await Promise.all([processModel(await block(), SPEC), processModel(await block(), SPEC)]);
    assert.deepEqual(a.glb, b.glb);
  });

  it("keeps each piece's own material, though only their names differ", async () => {
    const source = await block({ material: "painted-steel", second: "concrete", coordinates: true });
    const { glb, manifest } = await processModel(source, { ...SPEC, maxTriangles: 24 });
    const names = (await new NodeIO().registerExtensions([KHRMeshQuantization]).readBinary(glb))
      .getRoot()
      .listMeshes()
      .flatMap((mesh) => mesh.listPrimitives())
      .map((primitive) => primitive.getMaterial()?.getName());
    assert.deepEqual(names.sort(), ["concrete", "painted-steel"]);
    assert.deepEqual(manifest.materials, ["concrete", "painted-steel"]);
  });

  const refused: readonly (readonly [string, Flaws, RegExp])[] = [
    ["in centimetres", { scale: 100 }, /it is 100\.000 × 200\.000 × 300\.000 m, not 1 × 2 × 3/],
    ["2 cm too large", { scale: 1.02 }, /not 1 × 2 × 3/],
    ["off the floor", { lift: 0.05 }, /origin/],
    ["with a scale left on it", { nodeScale: 0.5, scale: 2 }, /still has a scale/],
    ["with a rotation left on it", { turned: true }, /still has a rotation/],
    ["with a material the game lacks", { material: "Material.001" }, /material "Material\.001"/],
    ["with a material named like a property of every object", { material: "toString" }, /material "toString"/],
    ["without normals", { normals: false }, /no normals/],
    ["without the vertex colours its material takes", { colours: "none" }, /colour from the vertices/],
    ["with its colours lost to white", { colours: 1 }, /plain white/],
    ["with colours where nothing looks", { spareColours: true }, /COLOR_1, which nothing reads/],
    ["without the texture coordinates its material takes", { material: "concrete" }, /no texture coordinates/],
    ["with texture coordinates where nothing looks", { coordinates: true }, /TEXCOORD_0, which nothing reads/],
    ["with textures of its own", { texture: true }, /texture|IMAGE/i],
    ["that is animated", { animated: true }, /animation/],
    ["that breaks the glTF standard", { normalLength: 3 }, /ACCESSOR_VECTOR3_NON_UNIT/],
  ];
  for (const [what, flaws, reason] of refused) {
    it(`is refused ${what}`, async () => {
      assert.match(await refusal(await block(flaws)), reason);
    });
  }

  it("is refused lying down: the size is width, height, depth", async () => {
    assert.match(await refusal(await block(), { ...SPEC, size: [1, 3, 2] }), /not 1 × 3 × 2/);
  });

  it("is refused over its budget of triangles", async () => {
    assert.match(await refusal(await block(), { ...SPEC, maxTriangles: 11 }), /12 triangles, over its budget of 11/);
  });

  it("is refused if it is not a glTF file at all", async () => {
    assert.match(await refusal(new TextEncoder().encode("not a model")), /GLB/);
  });
});

describe("a third-party model", () => {
  it("is refused until ASSET_CREDITS.md names its folder", () => {
    const spec = { ...SPEC, thirdParty: true };
    assert.match(creditProblem("barrel", spec, "| File(s) | `assets/source/models/barrels/` |") ?? "", /ASSET_CREDITS/);
    assert.equal(creditProblem("barrel", spec, "| File(s) | `assets/source/models/barrel/` |"), null);
    assert.equal(creditProblem("barrel", SPEC, ""), null);
  });
});

describe("asset.json", () => {
  it("is read", () => {
    assert.deepEqual(parseAssetSpec(JSON.stringify(SPEC)), SPEC);
  });

  for (const [what, value] of [
    ["a missing field", { solid: true, size: [1, 1, 1], maxTriangles: 5 }],
    ["a misspelt field", { ...SPEC, thirdparty: true }],
    ["a flat size", { ...SPEC, size: [1, 0, 1] }],
    ["a size of two numbers", { ...SPEC, size: [1, 1] }],
    ["a size of four numbers", { ...SPEC, size: [1, 1, 1, 1] }],
    ["no budget", { ...SPEC, maxTriangles: 0 }],
    ["a list", []],
  ] as const) {
    it(`is refused with ${what}`, () => {
      assert.throws(() => parseAssetSpec(JSON.stringify(value)), /asset\.json/);
    });
  }
});

describe("a map's textures", () => {
  /** The start of a JPEG of this size: a header, one table to skip, and the frame. */
  const jpeg = (width: number, height: number): Uint8Array =>
    new Uint8Array([
      0xff, 0xd8,
      0xff, 0xe0, 0, 4, 0, 0,
      0xff, 0xc4, 0, 3, 0,
      0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0,
    ]);
  const credits = "| `assets/source/textures/materials/concrete/` | Concrete |";
  const problems = (file: Uint8Array, set = "concrete"): string => checkMapTexture(set, `${set}/colour.jpg`, file, credits).join("; ");

  it("are three pictures to each set the game has", () => {
    const files = mapTextureFiles();
    assert.equal(files.length % 3, 0);
    assert.ok(files.some(({ source, built }) => source === "concrete/normal.jpg" && built === "concrete-normal.jpg"));
  });

  it("are used if the right size and credited", () => {
    assert.deepEqual(jpegSize(jpeg(640, 480)), { width: 640, height: 480 });
    assert.equal(problems(jpeg(MAP_TEXTURE_SIZE, MAP_TEXTURE_SIZE)), "");
  });

  it("are refused at another size, uncredited, too heavy, or if not a JPEG", () => {
    assert.match(problems(jpeg(2048, 1024)), /2048 × 1024, not 1024²/);
    assert.match(problems(jpeg(1024, 1024), "asphalt"), /asphalt has no entry in ASSET_CREDITS/);
    const heavy = new Uint8Array(3 * 2 ** 20);
    heavy.set(jpeg(1024, 1024));
    assert.match(problems(heavy), /3\.0 MiB, over 2\.5/);
    for (const file of [new Uint8Array(0), new TextEncoder().encode("\x89PNG and more of it"), jpeg(9, 9).slice(0, 14)]) {
      assert.match(problems(file), /not a JPEG/);
    }
  });
});
