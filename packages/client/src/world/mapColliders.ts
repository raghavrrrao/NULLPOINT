import { quaternionFromEulerXY, type ArenaBox } from "@nullpoint/shared";

import type { PhysicsWorld } from "../physics/PhysicsWorld.ts";

/**
 * Gives every solid box of a map its static collider.
 *
 * Separate from `Arena`, which also builds the meshes, so the client's physics
 * world can be built — and compared with the server's — without a renderer.
 * The rotation is the shared one the server uses, so both worlds hold the same
 * box.
 *
 * Ends with a step, as the server's world does: scene queries only see
 * colliders a step has indexed, so without it the character's first tick in a
 * new world has no floor.
 */
export function addMapColliders(physics: PhysicsWorld, geometry: readonly ArenaBox[]): void {
  for (const box of geometry) {
    const [rotationX, rotationY] = box.rotation ?? [0, 0];
    physics.addStaticBox(
      { x: box.position[0], y: box.position[1], z: box.position[2] },
      { x: box.size[0] / 2, y: box.size[1] / 2, z: box.size[2] / 2 },
      quaternionFromEulerXY(rotationX, rotationY),
    );
  }
  physics.step();
}
