import { expect, test, type Page } from "@playwright/test";

import { MAP01_GEOMETRY, MAP01_METRICS } from "../../packages/client/src/map/map01.ts";
import { CAMERA_CONFIG } from "../../packages/shared/src/constants/camera.ts";

import {
  ConsoleWatcher,
  MOUSE_SENSITIVITY,
  aimAt,
  damagePlayer,
  engagePointerLock,
  expectEventually,
  findBot,
  findTarget,
  frames,
  healPlayer,
  recordFrames,
  snapshot,
  type GameSnapshot,
  startGame,
  teleport,
} from "./helpers.ts";

/**
 * MAP 01 — "Substation".
 *
 * These assert that the map is *playable*, not that it looks a particular way:
 * the climbs are climbable, the boundary holds, the spawns are on solid ground,
 * and the existing camera, combat and bot systems work inside it.
 *
 * Every test loads the map explicitly rather than relying on the default, so a
 * future change of default cannot quietly turn these into tests of something
 * else. One test does the opposite on purpose, and checks the default is MAP01.
 */

const MAP = "MAP01";
const BOT = "BOT_ALPHA";

/** Camera yaw 0 looks along −Z, so this is "face north". */
async function faceNorth(page: Page): Promise<void> {
  for (let i = 0; i < 4; i++) {
    const state = await snapshot(page);
    const delta = Math.atan2(Math.sin(state.cameraYaw), Math.cos(state.cameraYaw));
    if (Math.abs(delta) < 0.01) break;
    await page.evaluate((dx) => {
      (
        window as unknown as { __NULLPOINT__: { applyMouseDelta(a: number, b: number): void } }
      ).__NULLPOINT__.applyMouseDelta(dx as number, 0);
    }, delta / MOUSE_SENSITIVITY);
    await frames(page, 3);
  }
}

/** Holds forward for `count` frames and reports the highest point reached. */
async function walkNorth(page: Page, count: number): Promise<number> {
  await faceNorth(page);
  await page.keyboard.down("w");
  const samples = await recordFrames(page, count);
  await page.keyboard.up("w");
  await frames(page, 15);
  return Math.max(...samples.map((s) => s.position.y));
}

/**
 * Runs north from `at` with `keys` held until on the deck, or for `maxFrames`,
 * and reports the highest point seen.
 *
 * Stops on arrival: the player is there within 35 frames, and what follows is
 * only time spent pushing against the railing — on a software renderer, half of
 * the test's time limit.
 */
async function climbToDeck(page: Page, at: [number, number, number], keys: string[], maxFrames: number): Promise<number> {
  await teleport(page, at[0], at[1], at[2]);
  await frames(page, 25);
  await faceNorth(page);
  for (const key of keys) await page.keyboard.down(key);
  let highest = -Infinity;
  for (let i = 0; i < maxFrames && highest <= MAP01_METRICS.deckHeight - 0.2; i += CLIMB_STRETCH) {
    const samples = await recordFrames(page, CLIMB_STRETCH);
    highest = Math.max(highest, ...samples.map((s) => s.position.y));
  }
  for (const key of keys) await page.keyboard.up(key);
  return highest;
}

/** Frames recorded between two looks at whether the climb is done. */
const CLIMB_STRETCH = 10;

test.describe("map 01 loads", () => {
  test("is the game default and loads without errors", async ({ page }) => {
    const watcher = new ConsoleWatcher(page);

    // No `?map=` — this is what a player gets on opening the game.
    await page.goto("/");
    await page.waitForFunction(
      () => (window as unknown as { __NULLPOINT__?: { ready?: boolean } }).__NULLPOINT__?.ready === true,
      undefined,
      { timeout: 30_000 },
    );
    await page.evaluate(() => {
      (window as unknown as { __NULLPOINT__: { hideOverlay(): void } }).__NULLPOINT__.hideOverlay();
    });
    await frames(page, 30);

    const state = await snapshot(page);
    expect(state.mapId).toBe("MAP01");
    expect(state.mapName).toBe("Substation");
    expect(watcher.errors, `console errors: ${watcher.errors.join(" | ")}`).toEqual([]);
    expect(watcher.failedRequests).toEqual([]);
  });

  test("spawns the player on solid ground rather than inside geometry", async ({ page }) => {
    await startGame(page, MAP);
    const state = await snapshot(page);

    expect(state.spawnCount).toBeGreaterThanOrEqual(4);
    expect(state.grounded).toBe(true);
    expect(state.position.y).toBeLessThan(0.2);

    // Spawned inside a wall, the controller ejects the capsule and the player
    // ends up somewhere the map never asked for.
    const spawn = state.spawns.find((s) => s.id === state.spawnId);
    expect(spawn).toBeDefined();
    if (spawn !== undefined) {
      expect(
        Math.hypot(state.position.x - spawn.position.x, state.position.z - spawn.position.z),
      ).toBeLessThan(1);
    }
  });

  test("every spawn point stands on open floor", async ({ page }) => {
    await startGame(page, MAP);
    const { spawns } = await snapshot(page);
    expect(spawns.length).toBeGreaterThanOrEqual(4);

    for (const spawn of spawns) {
      await teleport(page, spawn.position.x, spawn.position.y, spawn.position.z);
      await frames(page, 30);
      const state = await snapshot(page);

      expect(state.grounded, `${spawn.id} should be standing`).toBe(true);
      expect(state.position.y, `${spawn.id} should be at floor level`).toBeLessThan(0.3);
      expect(
        Math.hypot(state.position.x - spawn.position.x, state.position.z - spawn.position.z),
        `${spawn.id} should not be inside geometry`,
      ).toBeLessThan(1);
    }
  });

  test("loads its targets and its bot", async ({ page }) => {
    await startGame(page, MAP);
    const state = await snapshot(page);

    for (const id of ["M01_CLOSE", "M01_MID", "M01_LONG", "M01_HIGH", "M01_COVER", "M01_FLANK", "M01_MOVER"]) {
      const target = findTarget(state, id);
      expect(target.health, `${id} should load at full health`).toBe(target.maxHealth);
    }
    expect(findTarget(state, "M01_MOVER").moving).toBe(true);

    const bot = findBot(state, BOT);
    expect(bot.alive).toBe(true);
    expect(bot.health).toBe(bot.maxHealth);
  });
});

test.describe("map 01 traversal", () => {
  test("the east stairs can be walked and sprinted up", async ({ page }) => {
    await startGame(page, MAP);
    await engagePointerLock(page);

    expect(await climbToDeck(page, [13, 0.6, 2], ["w"], 130), "walking should reach the deck").toBeGreaterThan(
      MAP01_METRICS.deckHeight - 0.2,
    );
    expect(
      await climbToDeck(page, [13, 0.6, 3], ["Shift", "w"], 130),
      "sprinting should reach the deck too",
    ).toBeGreaterThan(MAP01_METRICS.deckHeight - 0.2);
  });

  test("the west ramp can be walked up", async ({ page }) => {
    await startGame(page, MAP);
    await engagePointerLock(page);

    await teleport(page, -13, 0.6, 2);
    await frames(page, 25);
    expect(await walkNorth(page, 130)).toBeGreaterThan(MAP01_METRICS.deckHeight - 0.2);
  });

  test("the player can cross the map, jumping and crouching on the way", async ({ page }) => {
    await startGame(page, MAP);
    await engagePointerLock(page);

    await teleport(page, 0, 0.6, 16);
    await frames(page, 25);
    const start = await snapshot(page);

    await faceNorth(page);
    await page.keyboard.down("w");
    // Sampled across the run, not at one instant: the entry band has cover in
    // it, so whether the character is still moving at any chosen frame depends
    // on where it happens to have got to.
    const crossing = await recordFrames(page, 50);
    expect(
      crossing.some((s) => s.movementState === "RUN" || s.movementState === "WALK"),
      "the player should get moving",
    ).toBe(true);

    await page.keyboard.press("Space");
    const airborne = await expectEventually(page, "airborne", (s) => !s.grounded, 150);
    expect(airborne.position.y).toBeGreaterThan(0.15);
    await expectEventually(page, "landed", (s) => s.grounded, 300);

    await page.keyboard.down("Control");
    await expectEventually(page, "crouched", (s) => s.crouching, 200);
    await page.keyboard.up("Control");
    await page.keyboard.up("w");

    const end = await snapshot(page);
    expect(Math.abs(end.position.z - start.position.z), "should have travelled").toBeGreaterThan(5);
  });

  test("the boundary keeps the player inside the map", async ({ page }) => {
    await startGame(page, MAP);
    await engagePointerLock(page);
    const { mapBounds } = await snapshot(page);

    await teleport(page, 0, 0.6, -16);
    await frames(page, 20);
    await faceNorth(page);
    await page.keyboard.down("w");
    await frames(page, 90);
    await page.keyboard.up("w");

    const state = await snapshot(page);
    expect(state.position.z, "the north wall must hold").toBeGreaterThan(mapBounds.z[0]);
    expect(state.position.x).toBeGreaterThan(mapBounds.x[0]);
    expect(state.position.x).toBeLessThan(mapBounds.x[1]);
  });
});

/**
 * How far the camera is from the nearest piece of solid geometry, m, or how
 * deep inside it (negative). Axis-aligned boxes only; the one rotated box is
 * the ramp, which none of these routes goes near.
 */
function clearance(camera: readonly number[]): number {
  let nearest = Infinity;
  for (const box of MAP01_GEOMETRY) {
    if (box.rotation !== undefined) continue;
    // Per axis: how far beyond the box's face the camera is (negative inside).
    const offsets = [0, 1, 2].map(
      (axis) => Math.abs((camera[axis] ?? 0) - (box.position[axis] ?? 0)) - (box.size[axis] ?? 0) / 2,
    );
    const outside = offsets.map((offset) => Math.max(offset, 0));
    const inside = Math.max(...offsets);
    const distance = inside > 0 ? Math.hypot(...outside) : inside;
    nearest = Math.min(nearest, distance);
  }
  return nearest;
}

/** Holds `keys` for `count` frames from `at`, facing north, and records every frame. */
async function route(page: Page, at: [number, number, number], keys: string[], count: number): Promise<GameSnapshot[]> {
  await teleport(page, at[0], at[1], at[2]);
  await faceNorth(page);
  await frames(page, 20);
  for (const key of keys) await page.keyboard.down(key);
  const samples = await recordFrames(page, count);
  for (const key of keys) await page.keyboard.up(key);
  return samples;
}

test.describe("map 01 camera", () => {
  test("keeps its distance with a wall at the right shoulder", async ({ page }) => {
    const watcher = new ConsoleWatcher(page);
    await startGame(page, MAP);

    // North along the east route wall, whose face is at x = 16.3: close enough
    // that the 0.55 m shoulder offset reaches into it. Starting far enough north
    // that the entry cover (z ≥ 12.9) is beyond the boom's reach behind.
    const walk = await route(page, [15.8, 0.6, 8.5], ["w"], 60);
    // North of z = 0 the stairs close in on the wall's end and there is no room
    // for the boom. How far 60 frames go depends on the renderer: to there and
    // beyond, on a slow one. `tests/integration/map01Slit.test.ts` has that passage.
    const samples = walk.filter((s) => s.position.z > 0);
    const first = samples[0];
    const last = samples.at(-1);
    expect(first !== undefined && last !== undefined).toBe(true);
    if (first === undefined || last === undefined) return;
    expect(first.position.z - last.position.z, "the route was walked").toBeGreaterThan(3);
    expect(Math.min(...samples.map((s) => s.position.x)), "hugging the wall").toBeGreaterThan(15.6);

    // Regression: the boom started at the shoulder point unchecked. Inside the
    // wall, the boom sweep found no room at all, and the camera sat in the
    // character's head — and in the wall — for the whole walk.
    expect(Math.min(...samples.map((s) => s.cameraBoom)), "nothing is behind, so no compression").toBeGreaterThan(3.0);
    expect(Math.max(...samples.map((s) => s.cameraOffAim)), "and no tilt").toBeLessThan(0.001);
    // For as long as the wall is there: it ends at z = -2, and a player who walks
    // on has the camera swing out over the open floor behind its end.
    const besideWall = walk.filter((s) => s.cameraPosition[2] > -2);
    expect(Math.max(...besideWall.map((s) => s.cameraPosition[0])), "camera stays this side of the wall").toBeLessThan(16.3);
    // For the whole walk, the passage and beyond included.
    expect(Math.min(...walk.map((s) => clearance(s.cameraPosition))), "camera clear of every surface, m").toBeGreaterThan(
      CAMERA_CONFIG.near,
    );
    expect(watcher.errors).toEqual([]);
  });

  test("never enters geometry while strafing across the arena into a wall", async ({ page }) => {
    await startGame(page, MAP);

    // East along z = 1.4: behind the medium cover and the pillars' lane, and
    // on into the east route wall, which ends at the right shoulder.
    const samples = await route(page, [-10, 0.6, 1.4], ["d"], 90);
    const last = samples.at(-1);
    expect(last !== undefined && last.position.x > 15.5, "reached the wall").toBe(true);

    const worst = Math.min(...samples.map((s) => clearance(s.cameraPosition)));
    // The near plane is 0.1 m; anything closer shows the inside of the wall.
    expect(worst, "closest approach to any surface, m").toBeGreaterThan(CAMERA_CONFIG.near);
    // Pressed against the wall at the end, the boom still has its length.
    expect(last?.cameraBoom ?? 0).toBeGreaterThan(3.0);
  });

  test("holds its distance in the open, compresses at cover, and recovers", async ({ page }) => {
    await startGame(page, MAP);
    await engagePointerLock(page);

    await teleport(page, 0, 0.6, 8);
    await frames(page, 40);
    const open = await snapshot(page);
    expect(open.cameraBoom).toBeGreaterThan(3.0);
    expect(open.cameraOffAim).toBeLessThan(0.001);

    // Hard against the full-height entry wall.
    await teleport(page, -14.5, 0.6, 12);
    await frames(page, 45);
    const blocked = await snapshot(page);
    expect(blocked.cameraBoom, "the boom must compress near cover").toBeLessThan(open.cameraBoom);

    await teleport(page, 0, 0.6, 8);
    await frames(page, 70);
    const recovered = await snapshot(page);
    expect(recovered.cameraBoom, "and ease back out").toBeGreaterThan(3.0);
    expect(recovered.cameraOffAim).toBeLessThan(0.001);
  });

  test("never places the camera outside the boundary", async ({ page }) => {
    await startGame(page, MAP);
    await engagePointerLock(page);
    const { mapBounds } = await snapshot(page);

    await teleport(page, 0, 0.6, 18.6);
    await frames(page, 50);
    const state = await snapshot(page);

    expect(state.cameraPosition[2], "camera must stay inside the south wall").toBeLessThan(
      mapBounds.z[1] + 0.5,
    );
  });

  test("survives the stairs and the deck edge", async ({ page }) => {
    const watcher = new ConsoleWatcher(page);
    await startGame(page, MAP);
    await engagePointerLock(page);

    await teleport(page, 13, 0.6, 2);
    await frames(page, 25);
    await walkNorth(page, 130);

    const onDeck = await snapshot(page);
    expect(onDeck.position.y).toBeGreaterThan(MAP01_METRICS.deckHeight - 0.2);
    expect(onDeck.cameraBoom, "never fully collapsed").toBeGreaterThan(0.2);
    expect(onDeck.cameraPosition[1], "never underground").toBeGreaterThan(0);
    expect(watcher.errors).toEqual([]);
  });
});

/** Ample for the moving target to cross (0.7 s of its 7 s cycle), at 60 frames a second. */
const MOVER_PASSES_FRAMES = 90;

test.describe("map 01 combat", () => {
  test("targets can be engaged at short and long range", async ({ page }) => {
    await startGame(page, MAP);
    await engagePointerLock(page);

    const cases: Array<[string, { x: number; z: number }]> = [
      ["M01_CLOSE", { x: -6, z: 11 }],
      ["M01_LONG", { x: 0, z: 6 }],
    ];

    for (const [id, from] of cases) {
      await healPlayer(page);
      await teleport(page, from.x, 0.6, from.z);
      await frames(page, 25);

      const before = findTarget(await snapshot(page), id);
      await page.mouse.down({ button: "right" });
      await aimAt(page, before.position.x, before.position.y, before.position.z);
      // M01_MOVER slides across the line to the far target, and covers it for a
      // tenth of its cycle. A player waits for it to pass, and so does this.
      await expectEventually(
        page,
        `${id} should be visible from (${from.x}, ${from.z})`,
        (s) => s.aimTargetId === id,
        MOVER_PASSES_FRAMES,
      );

      await page.mouse.down({ button: "left" });
      await frames(page, 8);
      await page.mouse.up({ button: "left" });
      await page.mouse.up({ button: "right" });

      expect(findTarget(await snapshot(page), id).health, `${id} should take damage`).toBeLessThan(
        before.health,
      );
    }
  });

  test("the bot engages the player, and can be shot back at", async ({ page }) => {
    await startGame(page, MAP);
    await engagePointerLock(page);
    await healPlayer(page);

    // The open centre, in front of the bot's spawn.
    await teleport(page, 0, 0.6, 2);
    const engaged = await expectEventually(
      page,
      "bot engages",
      (s) => findBot(s, BOT).state === "ENGAGE" && findBot(s, BOT).lineOfSight,
      300,
    );
    expect(engaged.playerHealth).toBeGreaterThan(0);

    await expectEventually(page, "player takes damage", (s) => s.playerHealth < s.playerMaxHealth, 400);

    const bot = findBot(await snapshot(page), BOT);
    await page.mouse.down({ button: "right" });
    await aimAt(page, bot.position.x, bot.position.y + 1.1, bot.position.z);
    await page.mouse.down({ button: "left" });
    const damaged = await expectEventually(
      page,
      "bot takes damage",
      (s) => findBot(s, BOT).health < findBot(s, BOT).maxHealth,
      300,
    );
    await page.mouse.up({ button: "left" });
    await page.mouse.up({ button: "right" });

    expect(findBot(damaged, BOT).health).toBeLessThan(findBot(damaged, BOT).maxHealth);
  });

  test("the player dies and respawns at a map spawn point", async ({ page }) => {
    await startGame(page, MAP);
    await healPlayer(page);
    await teleport(page, 0, 0.6, 16);
    await frames(page, 25);

    await damagePlayer(page, 999);
    expect((await snapshot(page)).playerAlive).toBe(false);

    const alive = await expectEventually(page, "respawn", (s) => s.playerAlive, 600);
    const spawn = alive.spawns.find((s) => s.id === alive.spawnId);
    expect(spawn).toBeDefined();
    if (spawn !== undefined) {
      expect(
        Math.hypot(alive.position.x - spawn.position.x, alive.position.z - spawn.position.z),
      ).toBeLessThan(3);
    }
  });

  test("does not collapse the frame rate or the draw-call budget", async ({ page }) => {
    await startGame(page, MAP);
    await engagePointerLock(page);

    // The busiest view: centre of the map looking north up the long lane.
    await teleport(page, 0, 0.6, 10);
    await frames(page, 40);
    const samples = await recordFrames(page, 40);

    // Headless software WebGL runs far below the real target, so this guards
    // against a collapse. The 60 FPS figure is measured in real Chrome.
    expect(Math.min(...samples.map((s) => s.fps))).toBeGreaterThan(3);
    expect(samples[samples.length - 1]?.drawCalls ?? 0).toBeLessThan(400);
  });
});
