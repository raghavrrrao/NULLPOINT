import * as THREE from "three";

/**
 * Draws the player's own character and rifle see-through, for when a wall has
 * pushed the camera so close that they would otherwise fill the view.
 *
 * Dithered (`alphaHash`) rather than blended: a blended body shows its own far
 * side and its limbs through itself, in whatever order they happen to be
 * drawn. Here every pixel is either the character or what is behind them.
 * Shadows do not fade, so the character still stands on the ground.
 *
 * Only this player's copy fades, and only on this screen: remote players have
 * materials of their own, and nothing here reaches the simulation.
 */
export class CharacterFade {
  private readonly materials = new Set<THREE.Material>();
  private applied = 1;

  /** @param character What to fade: the body, with the rifle already in its hands. */
  constructor(character: THREE.Object3D) {
    character.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const own: THREE.Material | THREE.Material[] = node.material;
      for (const material of Array.isArray(own) ? own : [own]) {
        // The muzzle flash is blended already, and stays as bright as ever.
        if (material.transparent) continue;
        // On from the start: turning it on needs a different shader, and
        // compiling that would stall the very frame a wall arrives in.
        material.alphaHash = true;
        this.materials.add(material);
      }
    });
  }

  /** @param opacity 1 solid, 0 not drawn at all. */
  apply(opacity: number): void {
    if (opacity === this.applied) return;
    this.applied = opacity;
    for (const material of this.materials) material.opacity = opacity;
  }

  /** The opacity the character was last drawn with. Development hook. */
  get opacity(): number {
    return this.applied;
  }
}
