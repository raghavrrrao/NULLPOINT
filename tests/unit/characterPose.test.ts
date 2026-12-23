import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import * as THREE from "three";

import { CAMERA_CONFIG, HitboxGait, PLAYER_CONFIG, SHOT_MUZZLE_OFFSET, headCentre, shotPivot, vec3 } from "../../packages/shared/src/index.ts";
import { measureBodyLandmarks } from "../../packages/client/src/character/bodyLandmarks.ts";
import { LocomotionClip } from "../../packages/client/src/character/clips.ts";
import { BoneName } from "../../packages/client/src/character/rig.ts";
import { createPlaceholderFigure, loadShippedFigure, type Figure, type Stance } from "../fixtures/characterModel.ts";

/**
 * How the drawn character holds the rifle and carries itself.
 *
 * Everything is measured on the shipped model, off its skin and its joints. Bone
 * rotations are not: the same number leans one skeleton back and another
 * forward, which is how players came to be drawn bowing when they looked up.
 */

const STANCES: Readonly<Record<string, Stance>> = {
  hip: {},
  aiming: { aiming: true },
  crouched: { crouched: true, clip: LocomotionClip.CrouchIdle },
  "crouched, aiming": { crouched: true, aiming: true, clip: LocomotionClip.CrouchIdle },
  running: { clip: LocomotionClip.Run, gait: HitboxGait.Run },
  sprinting: { sprinting: true, clip: LocomotionClip.Sprint, gait: HitboxGait.Sprint },
  "sprinting, firing": { clip: LocomotionClip.Sprint, gait: HitboxGait.Sprint },
};
const DEGREES = 180 / Math.PI;
/** From as far down as the camera goes to as far up, degrees above the horizon. */
const PITCHES = [-Math.round(CAMERA_CONFIG.maxPitch * DEGREES), -50, -25, 0, 25, 50, -Math.round(CAMERA_CONFIG.minPitch * DEGREES)];
/** How far the aim gets from where the body faces before the feet turn after it, degrees. */
const TWIST = {
  aimed: Math.round(PLAYER_CONFIG.aimYawLimit * DEGREES),
  carried: Math.round(PLAYER_CONFIG.hipYawLimit * DEGREES),
  // Running sideways, the body faces the way it runs.
  moving: 90,
};

let shipped: Figure;

before(async () => {
  shipped = await loadShippedFigure();
});

/** Every stance over the whole range of pitch, and as far round as the body lets the aim get before it turns. */
function everywhere(see: (where: string, stance: Stance) => void): void {
  for (const [name, stance] of Object.entries(STANCES)) {
    const most = stance.aiming === true ? TWIST.aimed : stance.gait === undefined ? TWIST.carried : TWIST.moving;
    for (const up of PITCHES) {
      for (const left of [-most, 0, most]) {
        shipped.hold({ ...stance, up, left }, () => see(`${name}, aiming ${up}° up and ${left}° left`, stance));
      }
    }
  }
}

describe("holding the rifle", () => {
  it("rests the trigger hand on the pistol grip and closes it round it", () => {
    everywhere((where) => {
      const palm = shipped.handMiddle("right");
      const grip = shipped.riflePart("pistol grip");
      const gap = grip.distance(palm);
      assert.ok(gap > 0.01 && gap < 0.04, `${where}: the hand's middle is ${(gap * 100).toFixed(1)} cm from the grip`);
      for (const finger of ["middle", "ring", "pinky"]) {
        assert.ok(grip.between(palm, shipped.point(`${finger}_04_leaf_r`)), `${where}: the ${finger} finger is not round the grip`);
      }
    });
  });

  it("holds the handguard from below with the other", () => {
    everywhere((where) => {
      const palm = shipped.handMiddle("left");
      const guard = shipped.riflePart("handguard");
      const gap = guard.distance(palm);
      assert.ok(gap > 0.01 && gap < 0.04, `${where}: the hand's middle is ${(gap * 100).toFixed(1)} cm from the handguard`);
      assert.ok(shipped.rifle.root.worldToLocal(palm.clone()).y < 0.06, `${where}: the hand is above the barrel's line`);
      for (const finger of ["index", "middle", "ring", "pinky"]) {
        assert.ok(guard.between(palm, shipped.point(`${finger}_04_leaf_l`)), `${where}: the ${finger} finger is not round the handguard`);
      }
    });
  });

  it("folds the elbows the way elbows fold", () => {
    everywhere((where) => {
      for (const side of ["left", "right"] as const) {
        const { fold, sideways } = shipped.elbow(side);
        assert.ok(sideways < 3, `${where}: the ${side} elbow is bent ${sideways.toFixed(0)}° sideways`);
        assert.ok(fold > 5 && fold < 150, `${where}: the ${side} elbow is folded ${fold.toFixed(0)}°`);
      }
    });
  });

  it("asks nothing of a wrist that a wrist cannot do", () => {
    everywhere((where) => {
      for (const side of ["left", "right"] as const) {
        const bend = shipped.wrist(side);
        assert.ok(bend < 80, `${where}: the ${side} wrist is bent ${bend.toFixed(0)}°`);
      }
    });
    for (const [name, stance] of Object.entries(STANCES)) {
      shipped.hold(stance, () => {
        for (const side of ["left", "right"] as const) {
          const bend = shipped.wrist(side);
          assert.ok(bend < 45, `${name}, aiming level: the ${side} wrist is bent ${bend.toFixed(0)}°`);
        }
      });
    }
  });
});

describe("the rifle and the shot", () => {
  it("points the barrel along the aim, from near where the server fires", () => {
    for (const [name, stance] of Object.entries(STANCES)) {
      if (stance.aiming !== true) continue;
      for (const up of PITCHES) {
        shipped.hold({ ...stance, up }, () => {
          const pitch = up / DEGREES;
          const forward = new THREE.Vector3(0, Math.sin(pitch), -Math.cos(pitch));
          const barrel = new THREE.Vector3(0, 0, -1).applyQuaternion(shipped.rifle.root.getWorldQuaternion(new THREE.Quaternion()));
          assert.ok(barrel.angleTo(forward) * DEGREES < 1, `${name}, aiming ${up}° up: the barrel is ${(barrel.angleTo(forward) * DEGREES).toFixed(1)}° off`);
          // Bent double over a steep aim the drawn rifle swings with the shoulders; the server's muzzle does not.
          if (Math.abs(up) > 30) return;
          const { x, y, z } = shotPivot(vec3(), stance.crouched === true, vec3());
          const fired = new THREE.Vector3(x + SHOT_MUZZLE_OFFSET.right, y, z)
            .addScaledVector(new THREE.Vector3(0, Math.cos(pitch), Math.sin(pitch)), SHOT_MUZZLE_OFFSET.up)
            .addScaledVector(forward, SHOT_MUZZLE_OFFSET.forward);
          const off = fired.distanceTo(shipped.rifle.muzzle.getWorldPosition(new THREE.Vector3()));
          assert.ok(off < 0.4, `${name}, aiming ${up}° up: the muzzle is drawn ${(off * 100).toFixed(0)} cm from where shots start`);
        });
      }
    }
  });
});

describe("the character", () => {
  it("keeps its proportions: a pose turns joints and nothing else", () => {
    const joints: THREE.Object3D[] = [];
    shipped.rig.root.traverse((object) => {
      if (object instanceof THREE.Bone) joints.push(object);
    });
    assert.ok(joints.length > 60, `${joints.length} joints`);
    // Foot grounding raises and lowers the whole body by its hips.
    const hips = shipped.rig.bones[BoneName.Hips];
    const size = (joint: THREE.Object3D): string => JSON.stringify([joint === hips ? null : joint.position.toArray(), joint.scale.toArray()]);
    const before = joints.map(size);
    everywhere((where) => {
      joints.forEach((joint, i) => {
        assert.equal(size(joint), before[i], `${where}: ${joint.name} was moved or resized`);
      });
    });
  });
});

describe("looking up and down", () => {
  for (const figure of ["shipped", "placeholder"] as const) {
    const get = (): Figure => (figure === "shipped" ? shipped : createPlaceholderFigure());

    it(`turns the ${figure} character's face and chest the way it aims, and says so`, () => {
      const drawn = get();
      for (const [name, stance] of Object.entries(STANCES)) {
        const at = (up: number): { face: number; chest: number; torsoPitch: number; headPitch: number } => {
          let seen = { face: 0, chest: 0, torsoPitch: 0, headPitch: 0 };
          drawn.hold({ ...stance, up }, () => {
            seen = {
              face: drawn.facing(BoneName.Head),
              chest: drawn.facing(BoneName.Chest),
              torsoPitch: drawn.pose.torsoPitch,
              headPitch: drawn.pose.headPitch,
            };
          });
          return seen;
        };
        const [up, level, down] = [at(45), at(0), at(-45)];
        const angles = `${name}: up ${JSON.stringify(up)}, level ${JSON.stringify(level)}, down ${JSON.stringify(down)}`;
        assert.ok(up.face > level.face + 5 && down.face < level.face - 5, `the face, ${angles}`);
        assert.ok(up.chest > level.chest + 1 && down.chest < level.chest - 1, `the chest, ${angles}`);
        // What the browser tests read must be what is drawn.
        for (const seen of [up, level, down]) {
          assert.ok(Math.abs(seen.torsoPitch - ((seen.chest - level.chest) * Math.PI) / 180) < 1e-3, `torsoPitch, ${angles}`);
          assert.ok(Math.abs(seen.headPitch - (seen.face * Math.PI) / 180) < 1e-3, `headPitch, ${angles}`);
        }
      }
    });

    it(`throws the ${figure} character's shoulders back when the rifle kicks`, () => {
      const drawn = get();
      const chest = (recoil: number): number => {
        let facing = 0;
        drawn.hold({ aiming: true, recoil }, () => (facing = drawn.facing(BoneName.Chest)));
        return facing;
      };
      assert.ok(chest(5) > chest(0) + 1, `${chest(5).toFixed(1)}° against ${chest(0).toFixed(1)}°`);
    });
  }

  it("looks ahead, not at the floor, when the aim is level", () => {
    for (const [name, stance] of Object.entries(STANCES)) {
      const seen: number[] = [];
      shipped.hold(stance, () => seen.push(shipped.facing(BoneName.Head)), 12);
      const lowest = Math.min(...seen);
      assert.ok(lowest > -25, `${name}: the face points ${lowest.toFixed(0)}° from the horizon`);
    }
  });
});

describe("the head and its hit volume (A-16)", () => {
  it("stay together in every stance, wherever the player aims", () => {
    for (const [name, stance] of Object.entries(STANCES)) {
      const sphere = headCentre(
        { feet: vec3(), crouched: stance.crouched === true, yaw: 0, gait: stance.gait ?? HitboxGait.Upright },
        vec3(),
      );
      for (const up of PITCHES) {
        const offsets: { x: number; y: number; z: number }[] = [];
        shipped.hold(
          { ...stance, up },
          () => {
            const body = measureBodyLandmarks(shipped.actor, shipped.rig);
            assert.ok(body !== null);
            offsets.push({ x: body.headCentre.right - sphere.x, y: body.headCentre.up - sphere.y, z: -body.headCentre.forward - sphere.z });
          },
          stance.gait === undefined ? 1 : 12,
        );
        // Over a stride the head bobs about the volume, which stands still.
        const middle = (axis: "x" | "y" | "z"): number => offsets.map((o) => o[axis]).sort((a, b) => a - b)[Math.floor(offsets.length / 2)] ?? NaN;
        const off = Math.hypot(middle("x"), middle("y"), middle("z"));
        const most = Math.abs(up) > 50 ? 0.065 : Math.abs(up) > 30 ? 0.05 : 0.04;
        assert.ok(off <= most, `${name}, aiming ${up}° up: the head is ${(off * 100).toFixed(1)} cm off its volume`);
      }
    }
  });
});
