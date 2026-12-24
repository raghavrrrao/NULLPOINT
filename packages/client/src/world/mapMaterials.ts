/**
 * The materials that map models and boxes may ask for, by name.
 *
 * A model names its material and brings nothing else of it: the client holds
 * one of each, however many models use it. Plain data, so that the asset
 * pipeline can refuse a name that is not here.
 */

/** What a round does to it (`combat/ImpactEffects.ts`). */
export type SurfaceKind = "metal" | "concrete" | "wood";

export interface MapMaterialSpec {
  readonly struck: SurfaceKind;
  readonly roughness: number;
  readonly metalness: number;
  /** Takes its colour from the model's vertices, which must then have one. */
  readonly vertexColours: boolean;
  /** One of {@link MAP_TEXTURES}. The model then needs texture coordinates, in metres. */
  readonly texture?: string;
  /** Laid over the texture, or the colour itself without one. */
  readonly colour?: number;
  /** How strongly it shines by itself. It lights nothing else. */
  readonly glow?: number;
}

export const MAP_MATERIALS: Readonly<Record<string, MapMaterialSpec>> = {
  /** Wood, paint and the like: a whole prop in one draw call, whatever its colours. */
  painted: { struck: "wood", roughness: 0.85, metalness: 0, vertexColours: true },
  /** Worn paint on steel. The texture is nearly white, so the vertices give any colour. */
  "painted-steel": { struck: "metal", roughness: 1, metalness: 0.15, vertexColours: true, texture: "painted-steel" },
  /** Painted sheet, faded rather than chipped: for walls and roofs too large to repeat a pattern of rust. */
  "sheet-steel": { struck: "metal", roughness: 0.8, metalness: 0.1, vertexColours: true, texture: "sheet-steel" },
  /** Cast concrete: walls and blocks. */
  concrete: { struck: "concrete", roughness: 1, metalness: 0, vertexColours: true, texture: "concrete" },
  /** Lamps and lit signs. */
  lamp: { struck: "metal", roughness: 0.6, metalness: 0, vertexColours: false, colour: 0xffe9c4, glow: 1.6 },

  // For whole boxes, which have no vertex colours (`MapDefinition.finishes`).
  asphalt: { struck: "concrete", roughness: 1, metalness: 0, vertexColours: false, texture: "asphalt" },
  "concrete-floor": { struck: "concrete", roughness: 0.9, metalness: 0, vertexColours: false, texture: "concrete-floor" },
  "roof-steel": { struck: "metal", roughness: 0.8, metalness: 0.1, vertexColours: false, texture: "sheet-steel", colour: 0x8b959a },
};

export interface MapTextureSpec {
  /** How much of the world one repeat covers, m. */
  readonly tile: number;
}

/**
 * The texture sets, each a folder in `assets/source/textures/materials/` with a
 * picture for each of {@link TEXTURE_MAPS}.
 */
export const MAP_TEXTURES: Readonly<Record<string, MapTextureSpec>> = {
  asphalt: { tile: 3 },
  concrete: { tile: 2.5 },
  "concrete-floor": { tile: 4 },
  "painted-steel": { tile: 2 },
  "sheet-steel": { tile: 3 },
};

export const TEXTURE_MAPS = ["colour", "normal", "roughness"] as const;
export type TextureMap = (typeof TEXTURE_MAPS)[number];
