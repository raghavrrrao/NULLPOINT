/**
 * `assets/source/models/<slug>/asset.json`: what an asset is meant to be, for
 * the pipeline to hold its model to.
 */
export interface AssetSpec {
  /** Stands for collision boxes, rather than being decoration. */
  readonly solid: boolean;
  /** Width, height and depth, m. */
  readonly size: readonly [number, number, number];
  readonly maxTriangles: number;
  /** Not made for this project, so it needs its entry in `ASSET_CREDITS.md`. */
  readonly thirdParty: boolean;
}

const KEYS: readonly string[] = ["solid", "size", "maxTriangles", "thirdParty"];

export function parseAssetSpec(json: string): AssetSpec {
  const value: unknown = JSON.parse(json);
  if (typeof value !== "object" || value === null) throw new Error("asset.json: not an object");
  const extra = Object.keys(value).filter((key) => !KEYS.includes(key));
  if (extra.length > 0) throw new Error(`asset.json: unknown ${extra.join(", ")}`);

  const { solid, size, maxTriangles, thirdParty } = value as Partial<Record<keyof AssetSpec, unknown>>;
  if (typeof solid !== "boolean" || typeof thirdParty !== "boolean") {
    throw new Error("asset.json: solid and thirdParty are true or false");
  }
  if (typeof maxTriangles !== "number" || !(maxTriangles > 0)) throw new Error("asset.json: maxTriangles is a count");
  const [x, y, z, ...more] = Array.isArray(size) ? (size as unknown[]) : [];
  if (!isLength(x) || !isLength(y) || !isLength(z) || more.length > 0) {
    throw new Error("asset.json: size is [width, height, depth] in metres");
  }
  return { solid, size: [x, y, z], maxTriangles, thirdParty };
}

function isLength(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}
