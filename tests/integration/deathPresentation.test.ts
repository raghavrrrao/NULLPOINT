import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import * as THREE from "three";

import { BoneName } from "../../packages/client/src/character/rig.ts";
import { Player } from "../../packages/client/src/entities/Player.ts";
import { PhysicsWorld } from "../../packages/client/src/physics/PhysicsWorld.ts";
import { RESPAWN_DELAY_MS, SIM_HZ, type Vec3 } from "../../packages/shared/src/index.ts";
import { apart, joints, rifleBottom, skinExtent, spine, twisted } from "../fixtures/bodyProbe.ts";
import { loadShippedFigure, type Figure } from "../fixtures/characterModel.ts";
import { KEYS, RemoteStage, assetOf, type Act } from "../fixtures/remoteCharacter.ts";

/**
 * How a death is drawn: the first two-browser playtest found it "not
 * sufficiently different from the player's normal pose".
 *
 * The server's own room does the killing. The rounds all travel along −x, so
 * which side they strike depends on the way the target faces.
 */

const { aim, crouch, forward, jump } = KEYS;
const DEGREES = Math.PI / 180;
const second = SIM_HZ;
const FRAME = 1 / SIM_HZ;
const where = ({ x, y, z }: Readonly<Vec3>): THREE.Vector3 => new THREE.Vector3(x, y, z);

/** How the target stands when the round arrives. */
const KILLED: Readonly<Record<string, Act>> = {
  "from the front": { buttons: aim, yaw: -90 * DEGREES },
  "from behind": { buttons: aim, yaw: 90 * DEGREES },
  "from the right": { buttons: aim, yaw: 0 },
  "from the left": { buttons: aim, yaw: 180 * DEGREES },
  crouched: { buttons: crouch | aim, yaw: -60 * DEGREES },
  running: { buttons: forward, yaw: 0 },
};

let stage: RemoteStage | null = null;

afterEach(() => {
  stage?.dispose();
  stage = null;
});

async function killed(act: Act): Promise<RemoteStage> {
  stage = await RemoteStage.create();
  stage.play(second, act);
  stage.kill(act);
  return stage;
}

/** The local player's own character, on the same ground, killed the same way. */
async function ownCharacter(yaw: number): Promise<{ player: Player; figure: Figure; done: () => void }> {
  const physics = await PhysicsWorld.create();
  const figure = await loadShippedFigure();
  const player = new Player(physics, assetOf(figure), { x: 0, y: 0, z: 0 });
  player.setWeaponGrips({ right: figure.rifle.gripRight, left: figure.rifle.gripLeft });
  player.state.yaw = yaw;
  player.state.grounded = true;
  player.snapTo();
  return { player, figure, done: () => player.dispose() };
}

describe("a death, on every screen", () => {
  it("leaves the victim's own character lying as the others see it", async () => {
    for (const degrees of [-90, 90, 0]) {
      const yaw = degrees * DEGREES;
      const seen = await killed({ buttons: aim, yaw });
      const own = await ownCharacter(yaw);
      const { player, figure } = own;
      const input = { aiming: true, sprinting: false, aimYaw: yaw, aimPitch: 0, bodyYaw: yaw, recoilPitch: 0, crouchBlend: 0 };
      for (let i = 0; i < second; i++) {
        player.render(1, FRAME);
        player.applyWeaponPose(input, FRAME);
      }
      player.showDeath(seen.deaths[0]?.shotYaw ?? Number.NaN);
      player.render(1, FRAME, true);
      for (let i = 0; i < 1.5 * second; i++) {
        // The mouse still moves; the body must not.
        player.render(1, FRAME, true);
        player.applyWeaponPose({ ...input, aimYaw: yaw + i, aimPitch: 0.5 }, FRAME);
      }
      figure.actor.updateMatrixWorld(true);
      player.object.updateMatrixWorld(true);
      seen.play(1.5 * second);
      const here = new Map([...joints(seen.figure)].map(([name, p]) => [name, p.sub(where(seen.remote.position))]));
      assert.ok(apart(joints(figure), here) < 0.02, `${degrees}°: ${apart(joints(figure), here).toFixed(3)} m apart`);
      assert.equal(player.deathFall, 1);
      assert.equal(seen.remote.deathFall, 1);

      // And both are up again as if nothing had happened.
      player.render(1, FRAME);
      player.applyWeaponPose(input, FRAME);
      player.object.updateMatrixWorld(true);
      assert.equal(player.deathFall, 0);
      assert.ok(skinExtent(figure).top > 1.6);
      assert.ok(figure.pose.gripError().right < 0.01);
      own.done();
      seen.dispose();
      stage = null;
    }
  });

  it("keeps the body out of a wall it is thrown at, sliding the feet back instead", async () => {
    for (const wall of [0.5, 0.9, 1.4]) {
      stage = await RemoteStage.create((_from, direction, distance) => (direction.x < 0 ? Math.min(wall, distance) : distance));
      const act = { buttons: aim, yaw: -90 * DEGREES };
      stage.play(second, act);
      stage.kill(act);
      const { x } = stage.remote.position;
      stage.play(1.2 * second);
      const reach = x - stage.figure.joint(BoneName.Head).x;
      assert.ok(reach < wall, `the head is ${(reach - wall).toFixed(2)} m into a wall ${wall} m away`);
      assert.ok(spine(stage.figure).x < -0.8, "still lying the way it was thrown");
      stage.dispose();
      stage = null;
    }
  });
});

describe("a death, as others see it", () => {
  for (const [how, act] of Object.entries(KILLED)) {
    it(`${how}: reacts at once, falls the way the round went, and lies on the floor`, async () => {
      const seen = await killed(act);
      const { figure } = seen;
      const standing = joints(figure);
      // How far the body, which may trail the aim, was turned from the round's way: 0 is struck square in the back.
      const turned = Math.acos(Math.cos(seen.remote.yaw - (seen.deaths[0]?.shotYaw ?? Number.NaN))) / DEGREES;
      seen.play(0.2 * second);
      assert.ok(apart(standing, joints(figure)) > 0.12, `barely moved in 0.2 s: ${apart(standing, joints(figure)).toFixed(3)} m`);

      seen.play(1.0 * second);
      const along = spine(figure);
      assert.ok(along.x < -0.8, `lies along the round, not (${along.x.toFixed(2)}, ${along.y.toFixed(2)}, ${along.z.toFixed(2)})`);
      const up = figure.facing(BoneName.Chest);
      if (how === "from behind") assert.ok(turned < 60);
      if (how === "from the front") assert.ok(turned > 120);
      if (turned < 60) assert.ok(up < -60, `on the face, not ${up.toFixed(0)}° up`);
      else if (turned > 85) assert.ok(up > 60, `on the back, not ${up.toFixed(0)}° up`);
      const { bottom, top } = skinExtent(figure);
      assert.ok(bottom > -0.04, `${(-bottom * 100).toFixed(1)} cm into the floor`);
      assert.ok(bottom < 0.03, `${(bottom * 100).toFixed(1)} cm above the floor`);
      assert.ok(top < 0.65, `${top.toFixed(2)} m high: not lying down`);
    });
  }

  it("never puts the body or the rifle through the floor on the way down", async () => {
    for (const act of Object.values(KILLED)) {
      const seen = await killed(act);
      for (let i = 0; i < 15; i++) {
        seen.play(4);
        const { bottom } = skinExtent(seen.figure);
        assert.ok(bottom > -0.06, `body ${(-bottom * 100).toFixed(1)} cm under, frame ${i * 4}`);
        const rifle = rifleBottom(seen.figure);
        assert.ok(rifle > -0.03, `rifle ${(-rifle * 100).toFixed(1)} cm under, frame ${i * 4}`);
      }
      seen.dispose();
      stage = null;
    }
  });

  it("brings the rifle down with it, in the right hand", async () => {
    for (const act of Object.values(KILLED)) {
      const seen = await killed(act);
      let was = seen.figure.rifle.root.getWorldPosition(new THREE.Vector3());
      for (let i = 0; i < 1.2 * second; i++) {
        seen.play(1);
        const now = seen.figure.rifle.root.getWorldPosition(new THREE.Vector3());
        assert.ok(now.distanceTo(was) < 0.12, `the rifle jumped ${now.distanceTo(was).toFixed(2)} m in a frame`);
        was = now;
        const { right } = seen.figure.pose.gripError();
        assert.ok(right < 0.03, `the hand is ${(right * 100).toFixed(1)} cm from the grip at frame ${i}`);
      }
      assert.ok(was.y < 0.15, `the rifle rests ${was.y.toFixed(2)} m up`);
      // The support hand has let go.
      assert.ok(seen.figure.pose.gripError().left > 0.1);
      seen.dispose();
      stage = null;
    }
  });

  it("lies still until the respawn, wherever the dead player looks", async () => {
    const seen = await killed({ buttons: aim, yaw: -90 * DEGREES });
    seen.play(1.2 * second, { yaw: -90 * DEGREES });
    const lying = joints(seen.figure);
    let frames = 0;
    for (let i = 0; seen.remote.dead && i < 5 * second; i++) {
      assert.ok(apart(lying, joints(seen.figure)) < 0.01, `moved ${apart(lying, joints(seen.figure)).toFixed(3)} m, frame ${i}`);
      seen.play(1, { yaw: i * 3 * DEGREES, pitch: Math.sin(i / 9) });
      frames += 1;
    }
    assert.ok(!seen.remote.dead, "respawned");
    assert.ok(Math.abs(frames / second + 1.2 - RESPAWN_DELAY_MS / 1000) < 0.1, `dead for ${frames / second + 1.2} s`);
  });

  it("comes back standing exactly as someone who never died", async () => {
    for (const buttons of [0, aim, forward]) {
      const seen = await killed({ buttons: aim, yaw: 0 });
      for (let i = 0; seen.remote.dead && i < 5 * second; i++) seen.play(1, { buttons });
      const { bottom, top } = skinExtent(seen.figure);
      assert.ok(top - bottom > 1.6, `up at once: ${(top - bottom).toFixed(2)} m tall`);
      // Whole cycles of every clip later, only the pose is left to differ.
      const fresh = await RemoteStage.create();
      seen.play(3 * second, { buttons });
      fresh.play(3 * second, { buttons });
      const grips = seen.figure.pose.gripError();
      assert.ok(grips.right < 0.01 && grips.left < 0.03, `hands ${JSON.stringify(grips)} m off the rifle`);
      if (buttons !== forward) {
        const at = (s: RemoteStage) =>
          new Map([...joints(s.figure)].map(([name, p]) => [name, p.sub(where(s.remote.position))]));
        assert.ok(apart(at(seen), at(fresh)) < 0.05, `${apart(at(seen), at(fresh)).toFixed(3)} m from a fresh one`);
        assert.ok(twisted(seen.figure, fresh.figure) < 5, `a bone is ${twisted(seen.figure, fresh.figure).toFixed(1)}° off`);
        // Standing holds these still, and the mixer writes only what changes.
        assert.ok(twisted(seen.figure, fresh.figure, [BoneName.ThighL, BoneName.ThighR]) < 0.5);
      } else {
        assert.equal(seen.remote.animationClip, "RUN");
        // The lean of a run, which its clip holds still.
        assert.ok(twisted(seen.figure, fresh.figure, [BoneName.Spine]) < 1);
      }
      fresh.dispose();
      seen.dispose();
      stage = null;
    }
  });

  it("dies again as it did the first time", async () => {
    const act = { buttons: aim, yaw: -90 * DEGREES };
    const seen = await killed(act);
    for (let i = 0; seen.remote.dead && i < 5 * second; i++) seen.play(1, act);
    seen.play(second, act);
    seen.kill(act);
    seen.play(1.2 * second);
    assert.ok(spine(seen.figure).x < -0.8);
    assert.ok(Math.abs(skinExtent(seen.figure).bottom) < 0.04);
  });

  it("killed in the air, falls with the body to the ground", async () => {
    stage = await RemoteStage.create();
    const act = { buttons: aim, yaw: -90 * DEGREES };
    stage.play(second, act);
    // Three rounds, then the last as they leave the ground.
    stage.kill({ ...act, press: jump });
    stage.play(1.5 * second);
    assert.ok(Math.abs(skinExtent(stage.figure).bottom) < 0.04);
  });

  it("is already lying, on its back, for someone who arrives after it", async () => {
    stage = await RemoteStage.create();
    stage.hearsDeaths = false;
    stage.drawing = false;
    const act = { buttons: aim, yaw: 0 };
    stage.play(second, act);
    stage.kill(act);
    stage.drawing = true;
    stage.play(1);
    assert.ok(stage.remote.dead);
    assert.ok(skinExtent(stage.figure).top < 0.65, "lies there from the first frame it is drawn");
    stage.play(1.2 * second);
    // Nobody told this client where the round came from: backward, off −z.
    assert.ok(spine(stage.figure).z > 0.8);
  });
});
