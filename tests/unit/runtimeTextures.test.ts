import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { crc32, deflateSync } from "node:zlib";

import { decodePng, encodePng, type Picture } from "../../tools/asset-pipeline/png.ts";
import { halve, RUNTIME_TEXTURES, RUNTIME_TEXTURE_SIZE } from "../../tools/asset-pipeline/runtimeTextures.ts";

const ROOT = new URL("../../", import.meta.url);

/** Smooth in places and noisy in others, so that the encoder uses every filter. */
function picture(channels: Picture["channels"], width = 64, height = 48): Picture {
  const pixels = Uint8Array.from({ length: width * height * channels }, (_, i) => {
    const y = Math.floor(i / (width * channels));
    return y % 3 === 0 ? Math.imul(i + 1, 2654435761) >>> 24 : i * (y % 5) + y * 3;
  });
  return { width, height, channels, pixels };
}

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length);
  out.write(type, 4, "latin1");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** A PNG of one channel, 4 wide, whose five rows use the five filters, all differences 1. */
function everyFilter(): Buffer {
  const header = Uint8Array.from([0, 0, 0, 4, 0, 0, 0, 5, 8, 0, 0, 0, 0]);
  const rows = Uint8Array.from([0, 1, 2, 3, 4].flatMap((filter) => [filter, 1, 1, 1, 1]));
  return Buffer.concat([encodePng(picture(1)).subarray(0, 8), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array())]);
}

describe("the pipeline's PNGs", () => {
  for (const channels of [1, 3, 4] as const) {
    it(`come back as they were, ${channels} channel(s)`, () => {
      const original = picture(channels);
      assert.deepEqual(decodePng(encodePng(original)), original);
    });
  }

  it("are read by the standard's five filters", () => {
    // Worked out by hand from the PNG specification, §9.
    assert.deepEqual([...decodePng(everyFilter()).pixels], [1, 1, 1, 1, 1, 2, 3, 4, 2, 3, 4, 5, 2, 3, 4, 5, 3, 4, 5, 6]);
  });

  it("are refused when damaged or of a kind not supported", () => {
    const file = encodePng(picture(3));
    const damaged = Buffer.from(file);
    damaged[60] = (damaged[60] ?? 0) ^ 1;
    assert.throws(() => decodePng(damaged), /damaged/);
    assert.throws(() => decodePng(file.subarray(0, file.length - 40)), /damaged/);
    assert.throws(() => decodePng(file.subarray(1)), /not a PNG/);
    const palette = chunk("IHDR", Uint8Array.from([0, 0, 0, 4, 0, 0, 0, 4, 8, 3, 0, 0, 0]));
    assert.throws(() => decodePng(Buffer.concat([file.subarray(0, 8), palette])), /only 8-bit/);
  });
});

describe("halving a texture", () => {
  const pixels = (colour: boolean): number[] =>
    [...halve({ width: 4, height: 2, channels: 1, pixels: Uint8Array.from([0, 0, 10, 20, 255, 255, 30, 40]) }, colour).pixels];

  it("averages numbers as they are, and colours as light", () => {
    assert.deepEqual(pixels(false), [128, 25]);
    // Half the light of white is 188 in sRGB, not 128.
    assert.equal(pixels(true)[0], 188);
  });

  it("refuses an odd size", () => {
    assert.throws(() => halve(picture(3, 5, 4), false), /cannot be halved/);
  });

  it("makes of the originals exactly what the committed manifest says", async () => {
    const manifest: unknown = JSON.parse(await readFile(new URL("assets/manifest/character-textures.json", ROOT), "utf8"));
    const made: Record<string, unknown> = {};
    for (const { name, colour } of RUNTIME_TEXTURES) {
      const half = halve(decodePng(await readFile(new URL(`assets/source/textures/${name}.png`, ROOT))), colour);
      made[name] = { size: half.width, pixels: createHash("sha256").update(half.pixels).digest("hex") };
      assert.equal(half.height, RUNTIME_TEXTURE_SIZE);
    }
    assert.deepEqual(made, manifest);
  });
});
