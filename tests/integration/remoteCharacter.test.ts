import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { ASSAULT_RIFLE, HEADSHOT_MULTIPLIER, HitZone, SIM_HZ } from "../../packages/shared/src/index.ts";
import { KEYS, RemoteStage, type Act } from "../fixtures/remoteCharacter.ts";

/**
 * Other players are hit where they are drawn (A-16).
 *
 * A shooter puts the crosshair on the character on their own screen; the server
 * decides by volumes it places from recorded states. Whether the two agree
 * depends on how a *remote* player is drawn, which is not how the local one is:
 * from snapshots, a tenth of a second behind, by other code. Only the local
 * player used to be measured (`tests/e2e/hitbox.spec.ts`), while everyone else
 * was drawn with their head up to 13 cm from where the server looked for it.
 */

const { forward, back, right, sprint, crouch, aim, walk, jump, fire, reload } = KEYS;
const DEGREES = Math.PI / 180;

interface Seen extends Act {
  /** The clip that shows the target really is doing it. */
  readonly clip: string;
}

/** What a player can be seen doing for more than a moment. Looking down is positive. */
const HELD: Readonly<Record<string, Seen>> = {
  standing: { clip: "IDLE" },
  aiming: { buttons: aim, clip: "IDLE" },
  walking: { buttons: forward | walk, clip: "WALK" },
  running: { buttons: forward, clip: "RUN" },
  sprinting: { buttons: forward | sprint, clip: "SPRINT" },
  "aiming on the move": { buttons: forward | aim, clip: "WALK" },
  "strafing, aimed": { buttons: right | aim, clip: "WALK" },
  "backing away": { buttons: back, clip: "RUN" },
  crouched: { buttons: crouch, clip: "CROUCH_IDLE" },
  "crouched, aiming": { buttons: crouch | aim, clip: "CROUCH_IDLE" },
  "crouched, moving": { buttons: crouch | forward, clip: "CROUCH_MOVE" },
  "aiming as far up as the camera goes": { buttons: aim, pitch: -58 * DEGREES, clip: "IDLE" },
  "aiming as far down as the camera goes": { buttons: aim, pitch: 66 * DEGREES, clip: "IDLE" },
  "crouched, aiming far up": { buttons: crouch | aim, pitch: -58 * DEGREES, clip: "CROUCH_IDLE" },
  "crouched, aiming far down": { buttons: crouch | aim, pitch: 66 * DEGREES, clip: "CROUCH_IDLE" },
};

/** As the local player is held to, at a level aim. Bent double, the neck carries the head a little further. */
const TOLERANCE = 0.04;
const TOLERANCE_BENT = 0.065;

/**
 * What a player changes from and to, and for how long afterwards a round at the
 * head as drawn may miss from some side, s. A crouch changes the volumes at
 * once, with its flag, and a body takes a moment. A change of pace costs nothing:
 * someone who dodges must not be harder to hit than they look.
 */
const CHANGES: Readonly<Record<string, { from: Act; to: Act; most: number; turnBack?: true }>> = {
  "jumping and landing": { from: {}, to: { press: jump }, most: 0 },
  "jumping and landing at a walk": { from: { buttons: forward | walk }, to: { buttons: forward | walk, press: jump }, most: 0 },
  "jumping and landing at a run": { from: { buttons: forward }, to: { buttons: forward, press: jump }, most: 0 },
  "jumping and landing at a sprint": { from: { buttons: forward | sprint }, to: { buttons: forward | sprint, press: jump }, most: 0 },
  "jumping and landing in a crouch": { from: {}, to: { buttons: crouch, press: jump }, most: 0.2 },
  "crouching down": { from: {}, to: { buttons: crouch }, most: 0.2 },
  "standing up": { from: { buttons: crouch }, to: {}, most: 0.2 },
  "starting to run": { from: {}, to: { buttons: forward }, most: 0 },
  "stopping from a run": { from: { buttons: forward }, to: {}, most: 0 },
  "turning back at a run": { from: { buttons: forward }, to: { buttons: forward }, most: 0, turnBack: true },
  "starting to sprint": { from: {}, to: { buttons: forward | sprint }, most: 0 },
  "stopping from a sprint": { from: { buttons: forward | sprint }, to: {}, most: 0 },
  "turning back at a sprint": { from: { buttons: forward | sprint }, to: { buttons: forward | sprint }, most: 0, turnBack: true },
  "slowing from a sprint to a run": { from: { buttons: forward | sprint }, to: { buttons: forward }, most: 0 },
  "firing, then reloading": { from: { buttons: fire }, to: { press: reload }, most: 0 },
};

const middle = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;

describe("another player, on a shooter's screen", () => {
  let stage: RemoteStage;

  before(async () => {
    stage = await RemoteStage.create();
  });
  after(() => {
    stage.dispose();
  });

  /**
   * Turns the target to face across the middle of the field and settles it into
   * `act`. It jumps first: running can leave the feet a few centimetres into the
   * floor and stop them now and then (`PROJECT_STATUS.md`, known limitations),
   * most of all along the map's own axes.
   */
  function settle(act: Act): number {
    const yaw = (stage.target.state.position.z > 0 ? 0 : Math.PI) + 0.35;
    stage.play(70, { yaw, press: jump });
    stage.play(60, { yaw, ...act });
    return yaw;
  }

  for (const [name, { clip, ...act }] of Object.entries(HELD)) {
    it(`${name}: takes headshots on the head and body shots on the chest`, () => {
      const offsets: number[] = [];
      const wrong: string[] = [];
      const yaw = settle(act);
      let frame = 0;
      stage.play(60, { yaw, ...act }, () => {
        if (frame++ % 5 !== 0 || stage.remote.animationClip !== clip) return;
        offsets.push(stage.headOffset().off);
        stage.shootAt(stage.headDrawn()).forEach(({ zone, damage }, side) => {
          // From straight behind a crouch the back is in the way, and stops the round first.
          const covered = stage.isBehind(side) && clip.startsWith("CROUCH") && zone === HitZone.Body;
          if (covered || (zone === HitZone.Head && damage === ASSAULT_RIFLE.damage * HEADSHOT_MULTIPLIER)) return;
          wrong.push(`a round at the head from side ${side} did ${damage}`);
        });
        stage.shootAt(stage.chestDrawn()).forEach(({ zone, damage }, side) => {
          if (zone !== HitZone.Body || damage !== ASSAULT_RIFLE.damage) wrong.push(`a round at the chest from side ${side} did ${damage}`);
        });
      });

      assert.ok(offsets.length >= 9, `the target was seen doing it in ${offsets.length} of 12 frames`);
      const off = middle(offsets);
      const bent = Math.abs(act.pitch ?? 0) > 0.6;
      assert.ok(off <= (bent ? TOLERANCE_BENT : TOLERANCE), `the head is ${(off * 100).toFixed(1)} cm off its volume`);
      assert.deepEqual(wrong, []);
    });
  }

  it("fires from a raised rifle, even at a sprint", () => {
    // Carried at a sprint, the rifle points across the body. Fired from there,
    // rounds left a barrel 40° off the way they went.
    const sprinting = forward | sprint;
    const yaw = settle({ buttons: sprinting });
    const carried = stage.rifleOff(yaw);
    assert.ok(carried.barrel > 25, `carried ${carried.barrel.toFixed(0)}° off the aim`);

    // Four rounds in, a tenth of a second of which is still to be seen.
    stage.play(26, { yaw, buttons: sprinting | fire });
    let barrel = 0;
    let muzzle = 0;
    stage.play(30, { yaw, buttons: sprinting | fire }, () => {
      const off = stage.rifleOff(yaw);
      barrel = Math.max(barrel, off.barrel);
      muzzle = Math.max(muzzle, off.muzzle);
    });
    assert.equal(stage.remote.animationClip, "SPRINT");
    assert.ok(barrel < 20, `the barrel points ${barrel.toFixed(0)}° off the shot`);
    assert.ok(muzzle < 0.55, `the muzzle is ${(muzzle * 100).toFixed(0)} cm from where the shot starts`);

    stage.play(80, { yaw, buttons: sprinting });
    assert.ok(stage.rifleOff(yaw).barrel > 25, "carried again once the firing stops");
  });

  for (const [name, { from, to, most, turnBack }] of Object.entries(CHANGES)) {
    it(`${name}: never costs a round at the chest, nor for long one at the head`, () => {
      const yaw = settle(from) + (turnBack === true ? Math.PI : 0);
      let lostHead = 0;
      let lostChest = 0;
      let worst = 0;
      stage.play(100, { yaw, ...to }, () => {
        worst = Math.max(worst, stage.headOffset().off);
        if (stage.shootAt(stage.headDrawn()).some(({ zone }) => zone === HitZone.None)) lostHead += 1;
        if (stage.shootAt(stage.chestDrawn()).some(({ zone }) => zone === HitZone.None)) lostChest += 1;
      });
      assert.equal(lostChest, 0, `rounds at the chest missed in ${lostChest} frames`);
      const seconds = lostHead / SIM_HZ;
      assert.ok(seconds <= most, `rounds at the head missed for ${seconds.toFixed(2)} s; it was up to ${(worst * 100).toFixed(1)} cm off its volume`);
    });
  }
});
