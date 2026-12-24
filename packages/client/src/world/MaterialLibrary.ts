import * as THREE from "three";

import { MAP_MATERIALS, type MapMaterialSpec, type TextureMap } from "./mapMaterials.ts";

export type TextureSet = Readonly<Record<TextureMap, THREE.Texture>>;

/**
 * A map's materials: one of each, made when first asked for, and shared by its
 * models and its boxes. Owns them and the textures it was given.
 */
export class MaterialLibrary {
  private readonly textures: ReadonlyMap<string, TextureSet>;
  private readonly materials = new Map<string, THREE.MeshStandardMaterial>();

  /** @param textures Loaded sets by name. A material whose set is missing is drawn without. */
  constructor(textures: ReadonlyMap<string, TextureSet> = new Map()) {
    this.textures = textures;
  }

  get(name: string): THREE.MeshStandardMaterial {
    const existing = this.materials.get(name);
    if (existing !== undefined) return existing;
    const spec = Object.hasOwn(MAP_MATERIALS, name) ? MAP_MATERIALS[name] : undefined;
    if (spec === undefined) throw new Error(`no map material "${name}"`);
    const material = this.create(name, spec);
    this.materials.set(name, material);
    return material;
  }

  private create(name: string, spec: MapMaterialSpec): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({
      name,
      roughness: spec.roughness,
      metalness: spec.metalness,
      vertexColors: spec.vertexColours,
    });
    if (spec.colour !== undefined) material.color.set(spec.colour);
    if (spec.glow !== undefined) material.emissive.copy(material.color).multiplyScalar(spec.glow);
    const set = spec.texture === undefined ? undefined : this.textures.get(spec.texture);
    if (set !== undefined) {
      material.map = set.colour;
      material.normalMap = set.normal;
      material.roughnessMap = set.roughness;
    }
    return material;
  }

  dispose(): void {
    for (const material of this.materials.values()) material.dispose();
    for (const set of this.textures.values()) for (const texture of Object.values(set)) texture.dispose();
  }
}
