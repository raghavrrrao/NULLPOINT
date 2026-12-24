import * as THREE from "three";

import { createLogger } from "@nullpoint/shared";

import type { MapDefinition } from "../map/types.ts";
import type { TextureSet } from "./MaterialLibrary.ts";
import { MAP_MATERIALS, MAP_TEXTURES, type MapTextureSpec, type TextureMap } from "./mapMaterials.ts";

const log = createLogger("map-textures");

/** What `npm run assets` built, by file, as `mapModels.ts` has the models. */
const BUILT: Readonly<Record<string, string>> = import.meta.glob("../../../../assets/build/materials/*.jpg", {
  query: "?url",
  import: "default",
  eager: true,
});

const URL_BY_FILE = new Map(Object.entries(BUILT).map(([file, url]) => [file.replace(/^.*\//, ""), url]));

/** Floors are seen almost edge-on, where without this they blur a few metres ahead. */
const ANISOTROPY = 8;

/**
 * Loads the textures that a map's models and boxes use, once each, before play
 * starts. A set that fails is left out: its surfaces are then drawn plain.
 */
export async function loadMapTextures(
  map: MapDefinition,
  models: ReadonlyMap<string, THREE.Object3D>,
): Promise<ReadonlyMap<string, TextureSet>> {
  const used = new Set<string>(Object.values(map.finishes ?? {}));
  for (const model of models.values()) {
    model.traverse((node) => {
      if (node instanceof THREE.Mesh) used.add((node.material as THREE.Material).name);
    });
  }
  const names = new Set<string>();
  for (const material of used) {
    const texture = MAP_MATERIALS[material]?.texture;
    if (texture !== undefined) names.add(texture);
  }

  const loader = new THREE.TextureLoader();
  const sets = new Map<string, TextureSet>();
  await Promise.all(
    [...names].map(async (name) => {
      const spec = MAP_TEXTURES[name];
      try {
        if (spec === undefined) throw new Error("not in MAP_TEXTURES");
        const [colour, normal, roughness] = await Promise.all([
          load(loader, name, "colour", spec),
          load(loader, name, "normal", spec),
          load(loader, name, "roughness", spec),
        ]);
        sets.set(name, { colour, normal, roughness });
      } catch (error) {
        log.error(`texture ${name} is not drawn`, error);
      }
    }),
  );
  return sets;
}

async function load(loader: THREE.TextureLoader, name: string, map: TextureMap, spec: MapTextureSpec): Promise<THREE.Texture> {
  const url = URL_BY_FILE.get(`${name}-${map}.jpg`);
  if (url === undefined) throw new Error("not built; run npm run assets");
  const texture = await loader.loadAsync(url);
  texture.name = `${name}-${map}`;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.setScalar(1 / spec.tile);
  texture.anisotropy = ANISOTROPY;
  // Only the colours are a picture; the other two are measurements.
  if (map === "colour") texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
