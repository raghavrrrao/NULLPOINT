import { MAP_TEXTURES, TEXTURE_MAPS } from "../../packages/client/src/world/mapMaterials.ts";

/**
 * The maps' surface textures: which files there are to be, and whether one can
 * be used. They ship as they come, so all there is to do is refuse a wrong one.
 */

/** Width and height of every map texture, px. 1024 on a 2 m tile is the 512 a metre of the Standards. */
export const MAP_TEXTURE_SIZE = 1024;
/** Five sets of three at this size stay within the 25 MB a map may download. */
const MAX_BYTES = 2.5 * 2 ** 20;

export interface MapTextureFile {
  readonly set: string;
  /** Within `assets/source/textures/materials/`. */
  readonly source: string;
  /** Within `assets/build/materials/`. */
  readonly built: string;
}

export function mapTextureFiles(): MapTextureFile[] {
  return Object.keys(MAP_TEXTURES).flatMap((set) =>
    TEXTURE_MAPS.map((map) => ({ set, source: `${set}/${map}.jpg`, built: `${set}-${map}.jpg` })),
  );
}

/** Every reason a texture cannot be used. `credits` is the text of `ASSET_CREDITS.md`. */
export function checkMapTexture(set: string, name: string, file: Uint8Array, credits: string): string[] {
  const problems: string[] = [];
  if (!credits.includes(`assets/source/textures/materials/${set}/`)) problems.push(`${set} has no entry in ASSET_CREDITS.md`);
  const size = jpegSize(file);
  if (size === null) problems.push(`${name} is not a JPEG`);
  else if (size.width !== MAP_TEXTURE_SIZE || size.height !== MAP_TEXTURE_SIZE) {
    problems.push(`${name} is ${size.width} × ${size.height}, not ${MAP_TEXTURE_SIZE}²`);
  }
  if (file.length > MAX_BYTES) problems.push(`${name} is ${(file.length / 2 ** 20).toFixed(1)} MiB, over ${MAX_BYTES / 2 ** 20}`);
  return problems;
}

/** A JPEG's size from its start-of-frame header, or null if it has none. */
export function jpegSize(file: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.length < 4 || view.getUint16(0) !== 0xffd8) return null;
  for (let at = 2; at + 9 <= file.length; ) {
    const marker = view.getUint16(at);
    // SOF0 to SOF15, but for the three in that range that mean something else.
    if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker)) {
      return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    }
    if (marker < 0xff00) return null;
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}
