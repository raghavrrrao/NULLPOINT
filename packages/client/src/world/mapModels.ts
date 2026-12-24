import type * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

import { createLogger } from "@nullpoint/shared";

import type { Placement } from "../map/types.ts";

const log = createLogger("map-models");

/**
 * What `npm run assets` built, by file. The bundler emits each with a hashed
 * name; the pipeline has already refused any that would not do.
 */
const BUILT: Readonly<Record<string, string>> = import.meta.glob("../../../../assets/build/*.glb", {
  query: "?url",
  import: "default",
  eager: true,
});

const URL_BY_SLUG = new Map(
  Object.entries(BUILT).map(([file, url]) => [file.replace(/^.*\//, "").replace(/\.glb$/, ""), url]),
);

/**
 * Loads every model that `placements` use, once each, before play starts.
 *
 * One that fails is left out, and the boxes it would cover are drawn as they
 * are without it: a missing model costs its looks, never the round.
 */
export async function loadMapModels(placements: readonly Placement[]): Promise<ReadonlyMap<string, THREE.Object3D>> {
  const loader = new GLTFLoader();
  const models = new Map<string, THREE.Object3D>();
  await Promise.all(
    [...new Set(placements.map((placement) => placement.model))].map(async (slug) => {
      const url = URL_BY_SLUG.get(slug);
      try {
        if (url === undefined) throw new Error("not built; run npm run assets");
        models.set(slug, (await loader.loadAsync(url)).scene);
      } catch (error) {
        log.error(`model ${slug} is not drawn`, error);
      }
    }),
  );
  return models;
}
