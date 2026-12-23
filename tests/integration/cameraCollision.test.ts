import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
  ASSAULT_RIFLE,
  CAMERA_CONFIG,
  HITBOX_CONFIG,
  HitboxGait,
  MAP01_GAMEPLAY,
  clampCameraOffset,
  createRandom,
  createShotResult,
  headCentre,
  resolveShot,
  shotPivot,
  viewDirection,
  type Vec3,
} from "../../packages/shared/src/index.ts";
import { PhysicsWorld } from "../../packages/client/src/physics/PhysicsWorld.ts";
import { CameraSweeps } from "../../packages/client/src/render/cameraSweeps.ts";
import { addMapColliders } from "../../packages/client/src/world/mapColliders.ts";
import { CameraRig, type CameraFrame, type Play } from "../fixtures/cameraRig.ts";

/**
 * The third-person camera around Map 01's real walls.
 *
 * From the developer's first two-browser playtest (2026-12-22): near walls and
 * obstacles the camera swung overhead, filled the screen with the character and
 * jumped about. Each test here is a spot or a move that did it.
 */

const DEGREES = 180 / Math.PI;
/** The most the camera may move within the view in one 60 Hz frame, m: 13 m/s, a quick dolly rather than a cut. */
const SMOOTH = 0.22;
/** The furthest a corner of the near plane reaches at 16:9, m. Closer to a wall than this, the view cuts into it. */
const NEAR_PLANE_REACH = 0.18;

/** Where a player ends up with something at their back, or beside them. */
const SPOTS = {
  open: { x: 0, y: 0.05, z: 9 },
  /** Flat against the south wall, whose face is at z 19.5. */
  wallBehind: { x: 0, y: 0.05, z: 19.13 },
  /** In the south-east corner: walls behind and to the right. */
  corner: { x: 23.13, y: 0.05, z: 19.13 },
  /** Against the north face of the west pillar. */
  pillarBehind: { x: -3.6, y: 0.05, z: -1.17 },
  /** Beside the east route wall, whose face is at x 16.2. */
  wallAtRight: { x: 15.83, y: 0.05, z: 5 },
  /** Against the north face of the entry band's 1 m cover. */
  lowCoverBehind: { x: 0, y: 0.05, z: 11.03 },
} as const satisfies Record<string, Vec3>;

const STANCES: readonly (readonly [string, Play])[] = [
  ["standing", {}],
  ["aiming", { aim: true }],
  ["crouched", { crouch: true }],
];

let current: CameraRig | null = null;

async function at(feet: Readonly<Vec3>, yaw = 0, pitch = 0.05): Promise<CameraRig> {
  current = await CameraRig.create(MAP01_GAMEPLAY, feet, yaw, pitch);
  return current;
}

afterEach(() => {
  current?.dispose();
  current = null;
});

function last(frames: readonly CameraFrame[]): CameraFrame {
  const frame = frames.at(-1);
  assert.ok(frame !== undefined);
  return frame;
}

const most = (frames: readonly CameraFrame[], of: (frame: CameraFrame) => number): number => Math.max(...frames.map(of));
const least = (frames: readonly CameraFrame[], of: (frame: CameraFrame) => number): number => Math.min(...frames.map(of));

/** What must hold on every frame, whatever the walls do. */
function assertSound(frames: readonly CameraFrame[], what: string): void {
  const turned = most(frames, (frame) => frame.offAim) * DEGREES;
  assert.ok(turned < 0.01, `${what}: the view turned ${turned.toFixed(1)}° away from the player's aim`);
  const closest = least(frames, (frame) => frame.clearance);
  assert.ok(closest > NEAR_PLANE_REACH, `${what}: the camera came within ${closest.toFixed(3)} m of a surface`);
}

function assertSmooth(frames: readonly CameraFrame[], what: string): void {
  const jump = most(frames, (frame) => frame.reframed);
  assert.ok(jump < SMOOTH, `${what}: the camera jumped ${jump.toFixed(2)} m in one frame`);
}

/**
 * For falls: only the boom. The camera trails a sudden change of the feet's
 * height on purpose, and in the player's view that counts as movement too.
 */
function assertNoZoom(frames: readonly CameraFrame[], what: string): void {
  const steps = frames.slice(1).map((frame, i) => Math.abs(frame.boom - (frames[i]?.boom ?? frame.boom)));
  const most = Math.max(...steps);
  assert.ok(most < SMOOTH, `${what}: the boom changed ${most.toFixed(2)} m in one frame`);
}

describe("camera near walls: the aim", () => {
  for (const [name, feet] of Object.entries(SPOTS)) {
    it(`never turns the view away from the aim (${name})`, async () => {
      const player = await at(feet);
      assertSound([...player.play(60), ...player.play(60, { aim: true }), ...player.play(60, { crouch: true })], name);
    });
  }

  it("fires at what the crosshair is on, in every stance, beside every wall", async () => {
    // The same shared function the server resolves a shot with, given what a
    // command and a shot report carry. No spread: this is about the line.
    const steady = { ...ASSAULT_RIFLE, hipSpread: 0, aimSpread: 0 };
    let atPointBlank = 0;
    for (const [name, feet] of Object.entries(SPOTS)) {
      const player = await at(feet);
      for (const [stance, play] of STANCES) {
        const frame = last(player.play(90, play));
        const pivot = shotPivot(frame.feet, frame.crouching, { x: 0, y: 0, z: 0 });
        const offset = { x: frame.camera.x - pivot.x, y: frame.camera.y - pivot.y, z: frame.camera.z - pivot.z };
        const shot = resolveShot(
          {
            shooterId: 1,
            feet: frame.feet,
            crouching: frame.crouching,
            yaw: frame.yaw,
            pitch: frame.pitch,
            aiming: play.aim ?? false,
            cameraOffset: clampCameraOffset(offset, { x: 0, y: 0, z: 0 }),
            shotCounter: 1,
          },
          [],
          player.castStatic,
          steady,
          createShotResult(),
        );
        // What is under the crosshair: the centre of the picture as drawn.
        const look = player.view.getWorldDirection(player.view.position.clone());
        const seen = player.castStatic(frame.camera, look, 200);
        assert.ok(seen !== null, `${name}, ${stance}: the crosshair is on the map`);
        // The rifle is pressed into something: the shot is spent where it is.
        if (shot.distance === 0) {
          atPointBlank++;
          continue;
        }
        const target = look.multiplyScalar(seen).add(player.view.position);
        const muzzle = target.clone().set(shot.muzzle.x, shot.muzzle.y, shot.muzzle.z);
        const end = target.clone().set(shot.end.x, shot.end.y, shot.end.z);
        const line = end.clone().sub(muzzle).normalize();
        const off = target.clone().sub(muzzle).cross(line).length();
        assert.ok(off < 0.05, `${name}, ${stance}: the shot passes ${off.toFixed(2)} m from the crosshair`);
        // And gets there, unless there is cover in front that the camera sees
        // over and the lower muzzle does not, as crouched or down the sights.
        if (stance !== "standing") continue;
        const miss = end.distanceTo(target);
        assert.ok(miss < 0.05, `${name}, ${stance}: the shot landed ${miss.toFixed(2)} m from the crosshair`);
      }
      player.dispose();
      current = null;
    }
    // Only crouched at the pillar, with the 1 m cover in front of it.
    assert.equal(atPointBlank, 1);
  });

  it("looks past the head when a wall takes the shoulder offset", async () => {
    const player = await at(SPOTS.wallAtRight);
    for (const [stance, play] of STANCES) {
      const frame = last(player.play(90, play));
      const head = headCentre(
        { feet: frame.feet, crouched: frame.crouching, yaw: frame.yaw, gait: HitboxGait.Upright },
        { x: 0, y: 0, z: 0 },
      );
      const look = viewDirection(frame.yaw, frame.pitch, { x: 0, y: 0, z: 0 });
      const to = { x: head.x - frame.camera.x, y: head.y - frame.camera.y, z: head.z - frame.camera.z };
      const along = to.x * look.x + to.y * look.y + to.z * look.z;
      const off = Math.hypot(to.x - look.x * along, to.y - look.y * along, to.z - look.z * along);
      const gap = off - HITBOX_CONFIG.headRadius;
      assert.ok(gap > 0.05, `${stance}: the crosshair passes ${gap.toFixed(2)} m from the head`);
    }
  });
});

describe("camera near walls: closing in", () => {
  it("keeps its distance over low cover behind a crouched player, instead of climbing overhead", async () => {
    const player = await at(SPOTS.lowCoverBehind);
    const frames = player.play(120, { crouch: true });
    assertSound(frames, "crouching");
    assertSmooth(frames, "crouching");
    const settled = last(frames);
    assert.ok(settled.crouching);
    const behind = settled.camera.z - settled.feet.z;
    assert.ok(behind > CAMERA_CONFIG.distance * 0.9, `${behind.toFixed(2)} m behind the player`);
    const above = settled.camera.y - settled.feet.y;
    assert.ok(above > 1.2 && above < 2.2, `${above.toFixed(2)} m above the player's feet`);
  });

  it("closes in steadily as the player backs into a wall, and stays out of it", async () => {
    const player = await at({ x: 0, y: 0.05, z: 15 });
    const frames = player.play(80, { forward: -1 });
    assertSound(frames, "backing up");
    assertSmooth(frames, "backing up");
    assert.ok(last(frames).boom < 0.6, `ended ${last(frames).boom.toFixed(2)} m from the pivot`);
  });

  const moves: readonly [string, Vec3, number, Play][] = [
    ["strafing past a pillar", { x: -8, y: 0.05, z: -1.6 }, 0, { right: 1 }],
    ["sprinting past a pillar", { x: 0.5, y: 0.05, z: -1.2 }, 0, { forward: 0.6, right: 1, sprint: true }],
    ["running past the entry cover", { x: -19, y: 0.05, z: 12.2 }, 0, { right: 1 }],
    ["walking out from behind a route wall", { x: 17.6, y: 0.05, z: 9 }, Math.PI / 2, { right: 1 }],
  ];
  for (const [what, feet, yaw, play] of moves) {
    it(`sees the wall coming: ${what}`, async () => {
      const player = await at(feet, yaw);
      const frames = player.play(110, play);
      assertSound(frames, what);
      assertSmooth(frames, what);
      assert.ok(least(frames, (frame) => frame.boom) < 2.5, "a wall did come between");
    });
  }

  it("closes in at an even pace, not in bursts", async () => {
    // It only looks ahead a few times, so an edge is found all at once. Taken as
    // it comes, the camera would lunge at each new find and stop again.
    for (const [what, feet, yaw, play] of moves.filter(([name]) => /strafing|route wall/.test(name))) {
      const player = await at(feet, yaw);
      const frames = player.play(110, play);
      const closest = least(frames, (frame) => frame.boom);
      const wayIn = frames.slice(0, frames.findIndex((frame) => frame.boom === closest) + 1);
      const speeds = wayIn.slice(1).map((frame, i) => (frame.boom - (wayIn[i]?.boom ?? frame.boom)) * 60);
      let stops = 0;
      let state: "waiting" | "closing" | "stopped" = "waiting";
      for (const speed of speeds) {
        if (speed < -4) {
          if (state === "stopped") stops += 1;
          state = "closing";
        } else if (speed > -1 && state === "closing") state = "stopped";
      }
      assert.ok(stops <= 1, `${what}: stopped and started ${stops} times on the way in`);
      player.dispose();
      current = null;
    }
  });

  it("sees the wall coming: turning the view into a pillar", async () => {
    // Half a turn in a second, with the pillar at one shoulder.
    const player = await at(SPOTS.pillarBehind, Math.PI / 2);
    player.play(20);
    const frames = player.play(60, { turn: -Math.PI / 60 });
    assertSound(frames, "turning");
    assertSmooth(frames, "turning");
    assert.ok(least(frames, (frame) => frame.boom) < 1, "the pillar did come between");
  });

  it("stays smooth while the player looks all the way up and down, whatever is behind or beside them", async () => {
    const tilt = 2 / 60;
    for (const [name, feet] of Object.entries({ ...SPOTS, blockBehind: { x: -7.5, y: 0.05, z: 1.4 } })) {
      for (const [stance, play] of STANCES) {
        const player = await at(feet);
        player.play(60, play);
        const down = player.play(36, { ...play, tilt });
        const up = player.play(68, { ...play, tilt: -tilt });
        const back = player.play(34, { ...play, tilt });
        assert.equal(last(down).pitch, CAMERA_CONFIG.maxPitch, "as far down as it goes");
        assert.equal(last(up).pitch, CAMERA_CONFIG.minPitch, "as far up as it goes");
        const frames = [...down, ...up, ...back];
        assertSound(frames, `${name}, ${stance}`);
        assertSmooth(frames, `${name}, ${stance}`);
        player.dispose();
        current = null;
      }
    }
  });

  it("takes an unhurried turn against a wall without a cut, whichever way it starts", async () => {
    // A quarter turn in 0.8 s, gathering speed and losing it as a hand moves a
    // mouse. Touching a wall, three degrees of turn are all there is between
    // full distance and half; a much quicker turn does cut (PROJECT_STATUS.md).
    const turned = (part: number): number => part ** 3 * (10 - 15 * part + 6 * part ** 2) * (Math.PI / 2);
    for (let start = 0; start < 16; start++) {
      for (const way of [1, -1]) {
        const player = await at(SPOTS.wallBehind, (start * Math.PI) / 8);
        player.play(45);
        const frames: CameraFrame[] = [];
        for (let i = 0; i < 48; i++) frames.push(...player.play(1, { turn: way * (turned((i + 1) / 48) - turned(i / 48)) }));
        const what = `from ${start * 22.5}°, turning ${way > 0 ? "left" : "right"}`;
        assertSound(frames, what);
        const jump = most(frames, (frame) => frame.reframed);
        assert.ok(jump < 0.5, `${what}: the camera jumped ${jump.toFixed(2)} m in one frame`);
        player.dispose();
        current = null;
      }
    }
  });

  it("fades the character out as a wall presses the camera against them, and only then", async () => {
    const player = await at(SPOTS.open);
    player.play(30);
    assert.equal(player.camera.characterOpacity, 1, "solid in the open");
    player.dispose();

    const backing = await at({ x: 0, y: 0.05, z: 15 });
    let previous = 1;
    let between = 0;
    for (let i = 0; i < 100; i++) {
      const frame = last(backing.play(1, { forward: -1 }));
      const opacity = backing.camera.characterOpacity;
      assert.ok(opacity <= previous + 1e-6, `flickered back to ${opacity.toFixed(2)} on the way in`);
      if (frame.boom > 1.5) assert.equal(opacity, 1, `faded with ${frame.boom.toFixed(2)} m of room`);
      if (opacity > 0 && opacity < 1) between += 1;
      previous = opacity;
    }
    assert.equal(previous, 0, "gone once there is no room for them");
    assert.ok(between >= 3, `faded over ${between} frames`);
    backing.play(120, { forward: 1 });
    assert.equal(backing.camera.characterOpacity, 1, "solid again once clear");
  });

  it("aims in and out against a wall without lurching", async () => {
    const player = await at(SPOTS.wallBehind);
    player.play(30);
    const frames = [...player.play(40, { aim: true }), ...player.play(60)];
    assertSound(frames, "aiming");
    assertSmooth(frames, "aiming");
  });
});

describe("camera near walls: holding still", () => {
  it("does not pump in and out while the player aims past the edge of a pillar", async () => {
    // Corrections of a few degrees, once or twice a second, with the pillar's
    // edge coming in and out of the way. The first may bring the camera in;
    // after that it must stay put.
    for (const yaw of [40, 45, 50, 55, 60]) {
      for (const [sway, perSecond] of [[1, 1], [3, 1], [3, 2]] as const) {
        const player = await at(SPOTS.pillarBehind, yaw / DEGREES);
        player.play(20);
        const angle = (tick: number): number => (sway / DEGREES) * Math.sin((2 * Math.PI * perSecond * tick) / 60);
        const frames: CameraFrame[] = [];
        for (let i = 0; i < 300; i++) frames.push(...player.play(1, { turn: angle(i + 1) - angle(i) }));
        const what = `aiming ${sway}° either side of ${yaw}°, ${perSecond} times a second`;
        assertSound(frames, what);
        const settled = frames.slice(60);
        const range = most(settled, (frame) => frame.boom) - least(settled, (frame) => frame.boom);
        assert.ok(range < 0.5, `${what}: the boom went in and out by ${range.toFixed(2)} m`);
        player.dispose();
        current = null;
      }
    }
  });
});

describe("camera near walls: recovery", () => {
  it("eases back out to its full distance once the way is clear", async () => {
    const player = await at(SPOTS.wallBehind);
    player.play(40);
    const frames = player.play(150, { forward: 1 });
    assertSound(frames, "walking out");
    assertSmooth(frames, "walking out");
    let previous = 0;
    for (const frame of frames) {
      assert.ok(frame.boom >= previous - 0.01, "never back in on the way out");
      previous = frame.boom;
    }
    assert.ok(last(frames).boom > CAMERA_CONFIG.distance * 0.99, `recovered to ${last(frames).boom.toFixed(2)} m`);
  });

  it("starts gently and is settled within a second and a half when a wall ends abruptly", async () => {
    const player = await at(SPOTS.pillarBehind);
    player.play(40);
    // Out sideways, from pressed against the pillar to nothing behind at all,
    // and stop there: the other pillar is further along.
    const frames = [...player.play(35, { right: 1 }), ...player.play(90)];
    assertSound(frames, "stepping out");
    assertSmooth(frames, "stepping out");
    const clear = frames.findIndex((frame) => frame.boom > 1);
    assert.ok(clear >= 0, "it did come clear");
    const settled = frames.findIndex((frame) => frame.boom > CAMERA_CONFIG.distance * 0.98);
    assert.ok(settled >= 0 && settled - clear < 90, `settled ${settled - clear} frames after coming clear`);
  });

  it("lets go as soon as the player has moved on from the edge", async () => {
    // The wait is for a player who stays there and aims past it.
    const player = await at({ x: 3.6, y: 0.05, z: -1.17 });
    player.play(40);
    const frames = player.play(120, { right: 1 });
    assertSound(frames, "running out");
    const leaving = frames.findIndex((frame) => frame.boom > 0.75);
    assert.ok(leaving >= 0 && leaving < 40, `on its way out ${leaving} frames after the player set off`);
  });

  it("returns to the same framing it had before the wall", async () => {
    const player = await at(SPOTS.open);
    // Relative to the feet: the floor's boxes meet a few millimetres out of
    // true, so standing in the same place is not standing at the same height.
    const framing = (frame: CameraFrame): number[] => [
      frame.boom,
      frame.camera.x - frame.feet.x,
      frame.camera.y - frame.feet.y,
      frame.camera.z - frame.feet.z,
    ];
    const before = framing(last(player.play(30)));
    // Crouching here puts the entry cover in the way of the camera.
    const crouched = last(player.play(40, { crouch: true }));
    assert.ok(crouched.camera.y - crouched.feet.y > CAMERA_CONFIG.crouchPivotHeight + 0.3, "the cover did matter");
    const after = framing(last(player.play(120)));
    after.forEach((value, i) => assert.ok(Math.abs(value - (before[i] ?? NaN)) < 0.01, `${after} was ${before}`));
  });
});

describe("camera near walls: slopes, steps and everything else", () => {
  it("learns which way a surface faces from a sweep, even a sloping one", async () => {
    // The look-ahead slides along walls by this normal, and Rapier documents it
    // as local to the box that was hit. It is not: on the ramp the two differ.
    const physics = await PhysicsWorld.create();
    addMapColliders(physics, MAP01_GAMEPLAY.geometry);
    const down = physics.sweepSphere({ x: -13, y: 4, z: -5 }, { x: 0, y: -1, z: 0 }, 0.2, 4);
    const ramp = MAP01_GAMEPLAY.geometry.find((box) => box.name === "m01-ramp");
    assert.ok(down !== null && ramp?.rotation !== undefined);
    const [slope] = ramp.rotation;
    assert.ok(slope > 0.3, "the ramp does slope");
    assert.ok(Math.abs(down.normal.x) < 1e-3);
    assert.ok(Math.abs(down.normal.y - Math.cos(slope)) < 1e-3, `normal y ${down.normal.y}`);
    assert.ok(Math.abs(down.normal.z - Math.sin(slope)) < 1e-3, `normal z ${down.normal.z}`);
    physics.dispose();
  });

  it("is not thrown out and back by a jump in front of cover", async () => {
    // From the top of a jump the camera could see over the 2 m block at the
    // player's back. Letting out for it meant being cut back in on landing.
    for (const z of [1.4, 0.4]) {
      const player = await at({ x: -7.5, y: 0.05, z });
      player.play(30);
      const frames = [...player.play(70, { jump: true }), ...player.play(60)];
      assertSound(frames, "jumping");
      assertNoZoom(frames, "jumping");
      assert.ok(most(frames, (frame) => frame.feet.y) > 1.2, "the camera's pivot did rise well above the block");
      player.dispose();
      current = null;
    }
  });

  it("follows a drop off the deck without a cut", async () => {
    const player = await at({ x: 0, y: 3.05, z: -10 }, Math.PI);
    const frames = player.play(130, { forward: 1 });
    assert.ok(last(frames).feet.y < 0.1, "the player did drop");
    assertSound(frames, "dropping");
    assertNoZoom(frames, "dropping");
  });

  it("sees the edge of the deck coming up behind a player who falls off its side", async () => {
    // Looking round on the way down, so that the edge comes between them.
    const falls: readonly [string, Vec3, number, number][] = [
      ["east", { x: 14.6, y: 3.05, z: -13 }, -90, 0.35],
      ["west", { x: -14.6, y: 3.05, z: -13 }, 65, 0.05],
      ["south", { x: 2, y: 3.05, z: -10.6 }, 180, 0.35],
    ];
    for (const [side, feet, yaw, pitch] of falls) {
      const player = await at(feet, yaw / DEGREES, pitch);
      const frames = player.play(100, { forward: 1, aim: true, turn: -0.9 / 60 });
      assert.ok(last(frames).feet.y < 0.1, `${side}: the player did fall`);
      assertSound(frames, `falling off the ${side} side`);
      const jump = Math.max(...frames.slice(1).map((frame, i) => Math.abs(frame.boom - (frames[i]?.boom ?? frame.boom))));
      assert.ok(jump < 0.3, `falling off the ${side} side: the boom changed ${jump.toFixed(2)} m in one frame`);
      player.dispose();
      current = null;
    }
  });

  it("stops short of a surface it has not reached yet", async () => {
    // One just past where the camera wants to be must count already. Unseen
    // until touched, it would take the whole padding back in a single frame.
    const physics = await PhysicsWorld.create();
    addMapColliders(physics, MAP01_GAMEPLAY.geometry);
    const sweeps = new CameraSweeps(physics);
    const from = { x: 0, y: 1.5, z: 17 };
    const wall = 19.5;
    for (let wanted = 1.5; wanted < 3; wanted += 0.01) {
      const left = wall - from.z - sweeps.clear(from, { x: 0, y: 0, z: 1 }, wanted);
      const kept = CAMERA_CONFIG.collisionRadius + CAMERA_CONFIG.collisionPadding;
      assert.ok(left > kept - 1e-3, `asked for ${wanted.toFixed(2)} m it stops ${left.toFixed(3)} m from the wall`);
    }
    physics.dispose();
  });

  it("stays off the ramp and steady while climbing it, whichever way it looks", async () => {
    for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const player = await at({ x: -13, y: 0.05, z: 1.5 });
      const climb = player.play(70, { forward: 1 });
      assertSound(climb, "climbing");
      player.play(20);
      const turned = player.play(45, { turn: yaw / 45 });
      assertSound(turned, `looking ${(yaw * DEGREES).toFixed(0)}° from the climb`);
      assertSmooth(turned, `looking ${(yaw * DEGREES).toFixed(0)}° from the climb`);
      player.dispose();
      current = null;
    }
  });

  it("holds the rules through a minute and a half of play", async () => {
    // Seeded, so a failure is the same failure every time: running, strafing,
    // sprinting, jumping, crouching, aiming and looking about, all over the map.
    const random = createRandom(20261222);
    const between = (low: number, high: number): number => low + (high - low) * random();
    const starts: Vec3[] = [
      { x: -14.5, y: 0.05, z: 16 },
      { x: 20.5, y: 0.05, z: 6 },
      { x: -7, y: 0.05, z: 0 },
      { x: 0, y: 3.05, z: -14 },
      { x: 6, y: 0.05, z: -6 },
      { x: 0, y: 0.05, z: 9 },
    ];
    let seenComing = 0;
    let surprises = 0;
    let frames = 0;
    for (const start of starts) {
      const player = await at(start, between(-Math.PI, Math.PI));
      for (let played = 0; played < 900; ) {
        const ticks = Math.floor(between(15, 75));
        const heading = random();
        const stretch = player.play(ticks, {
          forward: heading < 0.55 ? 1 : heading < 0.7 ? -1 : 0,
          right: random() < 0.3 ? 1 : random() < 0.4 ? -1 : 0,
          sprint: random() < 0.25,
          crouch: random() < 0.12,
          aim: random() < 0.25,
          jump: random() < 0.08,
          // Up to 2.7 rad/s: looking about, not flicking.
          turn: random() < 0.6 ? between(-0.045, 0.045) : 0,
          tilt: between(-0.004, 0.004),
        });
        assertSound(stretch, `seeded play from ${start.x}, ${start.z}`);
        // A wall that turns up within a third of a second of a change of mind
        // cannot be seen coming. It is cut to: inside it would be worse.
        seenComing += stretch.filter((frame, i) => i >= 20 && frame.reframed > 0.6).length;
        surprises += stretch.filter((frame, i) => i < 20 && frame.reframed > 1).length;
        frames += stretch.length;
        played += ticks;
      }
      player.dispose();
      current = null;
    }
    assert.ok(frames > 5400);
    assert.equal(seenComing, 0, `the camera jumped at a wall it could see coming ${seenComing} times in ${frames} frames`);
    assert.ok(surprises <= 1, `the camera cut in by more than a metre ${surprises} times in ${frames} frames`);
  });
});
