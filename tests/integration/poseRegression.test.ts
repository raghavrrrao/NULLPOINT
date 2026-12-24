import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as THREE from "three";

import { FootGrounding } from "../../packages/client/src/character/footGrounding.ts";
import { BoneName } from "../../packages/client/src/character/rig.ts";
import { WeaponHold } from "../../packages/client/src/character/weaponHold.ts";
import { loadShippedFigure } from "../fixtures/characterModel.ts";
import { FRAMES_A_SNAPSHOT, Fingerprint, LIVES, SCENARIOS, localActor, play, remoteActor, type Life } from "../fixtures/poseScenarios.ts";

/**
 * Characters are posed exactly as they were before posing was made cheaper
 * (`docs/pose-performance.md`): the fingerprints were recorded from the code of
 * `e461665`, and a single changed bit in any bone changes one.
 *
 * A failure says that something drawn has moved, not that it is wrong. After a
 * change that is meant to move it — a clip, a stance, the model — look at the
 * character and record the fingerprints anew. To see which bone moves and by
 * how much, run `tools/benchmark/poseProfile/parity.ts`.
 */
const RECORDED: Readonly<Record<string, string>> = {
  "settled stances": "062f2f7501d266963628e5ecfbe8c8c5",
  "settled stances of the placeholder": "ab6cc7ce6e741b2d4dcebdf1732a4983",
  "local player, shot in the front on the run": "51c38110e8f0cf6059566f36b89fedab",
  "remote player, shot in the front on the run": "ead88291ba86de7065caa1b42dbd29e5",
  "local player, shot in the back while aiming up": "9b87cacb3bc592f673e399c80f8562a7",
  "remote player, shot in the back while aiming up": "4163bcea36c0dab48b2852531a44f4c6",
  "local player, shot from the side, crouched and reloading": "f975ea7e79121581517ac82f3f1cc2fe",
  "remote player, shot from the side, crouched and reloading": "b1d12aeca3c331d080b0e68fa8b6b7b0",
};

const lives = Object.entries(LIVES) as [string, Life][];

describe("every bone, to the last bit", () => {
  for (const [name, run] of SCENARIOS) {
    it(name, async () => {
      const seen = new Fingerprint();
      await run((_, character) => seen.add(character));
      assert.ok(seen.poses > 200, `only ${seen.poses} poses`);
      assert.equal(seen.toString(), RECORDED[name]);
    });
  }

  it("several characters at once, each as if alone", async () => {
    const cast = await Promise.all(
      lives.flatMap(([name, life]) => [
        localActor(life).then((actor) => ({ name: `local player, ${name}`, actor })),
        remoteActor(life).then((actor) => ({ name: `remote player, ${name}`, actor })),
      ]),
    );
    const seen = cast.map(() => new Fingerprint());
    play(
      cast.map(({ actor }) => actor),
      (i) => seen[i]?.add(cast[i]?.actor.object ?? new THREE.Object3D()),
    );
    for (const [i, { name }] of cast.entries()) assert.equal(String(seen[i]), RECORDED[name], name);
  });
});

describe("one player on two screens", () => {
  /** What both draw from the same state; on the move their strides are out of step. */
  const SAME = new Set(["standing", "aiming down", "lying", "respawned", "respawned again"]);

  for (const [name, life] of lives) {
    it(name, async () => {
      const [own, other] = [await localActor(life), await remoteActor(life)];
      const apart = new Map<string, number[]>();
      play([own, other], (i, chapter) => {
        if (i === 0) return;
        const gaps = apart.get(chapter) ?? [];
        apart.set(chapter, gaps);
        gaps.push(Math.max(...Object.values(BoneName).map((bone) => own.figure.joint(bone).distanceTo(other.figure.joint(bone)))));
        if (/dying|lying|killed/.test(chapter)) return;
        for (const [who, { figure }] of Object.entries({ own, other })) {
          const { left, right } = figure.pose.gripError();
          assert.ok(Math.max(left, right) < 1e-6, `${who}, ${chapter}: a hand is ${Math.max(left, right)} m off the rifle`);
        }
      });
      let compared = 0;
      for (const [chapter, gaps] of apart) {
        if (!SAME.has(chapter)) continue;
        // Toward the next chapter's first state the other one is already on the move.
        const worst = Math.max(...gaps.slice(0, -FRAMES_A_SNAPSHOT));
        assert.ok(worst < 1e-9, `${chapter}: ${worst} m apart`);
        compared += 1;
      }
      assert.ok(compared >= 3, `only ${compared} chapters compared`);
    });
  }
});

/** The point of it. A count is the same on every machine, unlike a time. */
describe("matrices worked out for one character in a frame", () => {
  for (const [what, prototype, name, most] of [
    ["foot grounding", FootGrounding.prototype, "update", 35],
    ["arm solve", WeaponHold.prototype, "solve", 100],
  ] as const) {
    it(`${what}: at most ${most}`, async () => {
      const figure = await loadShippedFigure();
      const { updateMatrix } = THREE.Object3D.prototype;
      const methods = prototype as unknown as Record<string, (...args: unknown[]) => void>;
      const original = methods[name];
      assert.ok(original !== undefined);
      let inside = false;
      let matrices = 0;
      let calls = 0;
      THREE.Object3D.prototype.updateMatrix = function (this: THREE.Object3D): void {
        if (inside) matrices += 1;
        updateMatrix.call(this);
      };
      methods[name] = function (this: unknown, ...args: unknown[]): void {
        inside = true;
        original.apply(this, args);
        inside = false;
        calls += 1;
      };
      try {
        figure.hold({ aiming: true, up: 20 }, () => {}, 4);
      } finally {
        THREE.Object3D.prototype.updateMatrix = updateMatrix;
        methods[name] = original;
      }
      assert.ok(calls > 0);
      assert.ok(matrices / calls <= most, `${matrices / calls} a call`);
    });
  }
});
