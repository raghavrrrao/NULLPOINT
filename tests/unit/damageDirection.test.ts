import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { damageDirectionAngle } from "../../packages/client/src/ui/DamageIndicator.ts";

const ORIGIN = { x: 0, y: 0, z: 0 };
const close = (actual: number, expected: number): void =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

describe("damage direction", () => {
  it("points up for an attacker straight ahead, and clockwise round to the right", () => {
    // Yaw 0 looks along −Z, with +X on the right (the camera's convention).
    close(damageDirectionAngle(0, ORIGIN, { x: 0, y: 0, z: -5 }), 0);
    close(damageDirectionAngle(0, ORIGIN, { x: 5, y: 0, z: 0 }), Math.PI / 2);
    close(damageDirectionAngle(0, ORIGIN, { x: -5, y: 0, z: 0 }), -Math.PI / 2);
    close(Math.abs(damageDirectionAngle(0, ORIGIN, { x: 0, y: 0, z: 5 })), Math.PI);
  });

  it("turns with the camera", () => {
    // Yaw π/2 looks along −X, so −X is ahead and −Z is on the right.
    close(damageDirectionAngle(Math.PI / 2, ORIGIN, { x: -5, y: 0, z: 0 }), 0);
    close(damageDirectionAngle(Math.PI / 2, ORIGIN, { x: 0, y: 0, z: -5 }), Math.PI / 2);
  });

  it("measures from the player, and ignores height", () => {
    const player = { x: 10, y: 0, z: 10 };
    close(damageDirectionAngle(0, player, { x: 10, y: 30, z: 4 }), 0);
    close(damageDirectionAngle(0, player, { x: 13, y: -2, z: 10 }), Math.PI / 2);
  });
});
