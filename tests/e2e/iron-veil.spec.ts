import { expect, test, type Page } from "@playwright/test";

import { IRON_VEIL } from "../../packages/client/src/map/ironVeil.ts";
import { HITBOX_CONFIG, IRON_VEIL_GAMEPLAY, MAX_HEALTH, PLAYER_CONFIG } from "../../packages/shared/src/index.ts";
import {
  ConsoleWatcher,
  aimAt,
  applyMouseDelta,
  engagePointerLock,
  expectEventually,
  frames,
  pixelsFor,
  settle,
  snapshot,
  startGame,
  teleport,
} from "./helpers.ts";
import { LocalServer, joinGame, netState, remoteNamed, requireRemote, untilNet, type JoinedPage } from "./netHelpers.ts";

/**
 * IRON VEIL in the browser: that it loads whole, that what is drawn is what
 * stops a player, and that two players meet the same walls the server does.
 *
 * Where a player can and cannot go is `tests/integration/ironVeil.test.ts`,
 * over the whole map; here it is the page that is on trial.
 */

const MAP = IRON_VEIL_GAMEPLAY.id;
// The two-player test's server runs in this process: see `multiplayer-combat.spec.ts`.
test.use({ trace: { mode: "retain-on-failure", screenshots: false } });

// These read positions and diagnostics, never pixels, and this map costs the
// software renderer eight times what MAP01 does at 1280 × 720 (0.88 s a frame
// against 0.10 s, 2026-12-24); on a GTX 1650 it is 4.6 ms against 2.9 ms. The
// size is `openPage`'s.
test.use({ viewport: { width: 480, height: 270 } });

const CHEST = (HITBOX_CONFIG.bodyBottom + HITBOX_CONFIG.bodyTop) / 2;

async function faceNorth(page: Page): Promise<void> {
  for (let i = 0; i < 4; i++) {
    const { cameraYaw } = await snapshot(page);
    const off = Math.atan2(Math.sin(cameraYaw), Math.cos(cameraYaw));
    if (Math.abs(off) < 0.01) break;
    await applyMouseDelta(page, pixelsFor(off), 0);
    await frames(page, 3);
  }
}

/**
 * Puts the player down at `at` facing north, and holds forward until they have
 * gone `past` that z, and on for some frames: what stopped them must hold them.
 */
async function walkNorth(page: Page, at: [number, number, number], past: number): Promise<{ y: number; z: number }> {
  await teleport(page, ...at);
  await settle(page);
  await faceNorth(page);
  await page.keyboard.down("w");
  await expectEventually(page, `the player to walk north past z ${past}`, (state) => state.position.z < past);
  await frames(page, 10);
  const { position } = await snapshot(page);
  await page.keyboard.up("w");
  return position;
}

test("loads with every model, texture and spawn it names", async ({ page }) => {
  const watcher = new ConsoleWatcher(page);
  await startGame(page, MAP);
  await expectEventually(page, "the player to stand", (state) => state.grounded);

  const state = await snapshot(page);
  expect(state.mapId).toBe(MAP);
  expect(state.mapName).toBe(IRON_VEIL_GAMEPLAY.name);
  expect(state.spawnCount).toBe(IRON_VEIL_GAMEPLAY.spawns.length);
  // A model that did not load leaves its boxes drawn as grey boxes.
  const expected = IRON_VEIL.placements.flatMap(({ covers }) => covers);
  expect([...state.dressedBoxes].sort()).toEqual([...expected].sort());
  expect(watcher.errors, `console errors: ${watcher.errors.join(" | ")}`).toEqual([]);
  expect(watcher.failedRequests).toEqual([]);
});

test("lets a player in where a door is drawn", async ({ page }) => {
  await startGame(page, MAP);
  const inside = await walkNorth(page, [-12, 1.1, 0], -4);
  expect(inside.z, "through the loading bay into the warehouse").toBeLessThan(-4);
  expect(inside.y).toBeGreaterThan(0.9);
});

test("stops a player where a wall or a container is drawn", async ({ page }) => {
  await startGame(page, MAP);
  const radius = PLAYER_CONFIG.radius;

  const atWall = await walkNorth(page, [-8, 1.1, 0], -2 + radius + 0.1);
  expect(atWall.z, "against the front wall, whose face is at z −2").toBeGreaterThan(-2 + radius - 0.01);
  expect(atWall.z).toBeLessThan(-2 + radius + 0.1);

  const atContainer = await walkNorth(page, [-6, 0.1, 12], 9.72 + radius + 0.1);
  expect(atContainer.z, "against the container, whose side is at z 9.72").toBeGreaterThan(9.72 + radius - 0.01);
  expect(atContainer.z).toBeLessThan(9.72 + radius + 0.1);
});

test("throws sparks off a container, and leaves the marks on it", async ({ page }) => {
  await startGame(page, MAP);
  await teleport(page, -6, 0.1, 12.6);
  await settle(page);
  expect(await engagePointerLock(page)).toBe(true);
  // At the middle of the container's long side, three metres off.
  await faceNorth(page);
  await page.mouse.down();
  await expectEventually(page, "sparks", (state) => state.impacts.sparks > 0);
  await page.mouse.up();
  const after = await expectEventually(page, "the sparks to die", ({ impacts }) => impacts.sparks === 0 && impacts.puffs === 0);
  expect(after.impacts.lastKind).toBe("metal");
  expect(after.impacts.marks).toBeGreaterThan(0);
  // On the steel, whose ribs are within 5 cm of the box, and facing the shooter.
  expect(Math.abs((after.impacts.lastMark?.point[2] ?? 0) - 9.72)).toBeLessThan(0.06);
  expect(after.impacts.lastMark?.normal[2]).toBeGreaterThan(0.3);
});

test.describe("two players", () => {
  test.setTimeout(240_000);

  let live: LocalServer | null = null;
  const pages: JoinedPage[] = [];

  test.afterEach(async () => {
    for (const joined of pages.splice(0)) await joined.context.close();
    await live?.stop();
    live = null;
  });

  test("join it on a server, and its walls stop a shot between their spawns", async ({ browser }) => {
    const server = await LocalServer.start(0, IRON_VEIL_GAMEPLAY);
    live = server;
    // Together: the pages share one software renderer, and one that is already
    // playing has its frames queued ahead of all that the other loads.
    const [alpha, bravo] = await Promise.all([
      joinGame(browser, "alpha", server.url, MAP),
      joinGame(browser, "bravo", server.url, MAP),
    ]);
    pages.push(alpha, bravo);
    await untilNet(alpha.page, "alpha to see bravo armed", (_, net) => remoteNamed(net, "bravo")?.hasRifle === true);
    await untilNet(bravo.page, "bravo to see alpha armed", (_, net) => remoteNamed(net, "alpha")?.hasRifle === true);
    expect((await netState(alpha.page)).net.mapId).toBe(MAP);

    // No spawn is in sight of another (`ironVeil.test.ts`), so there is always
    // something solid between them.
    expect(await engagePointerLock(alpha.page)).toBe(true);
    const seen = requireRemote((await netState(alpha.page)).net, "bravo").position;
    await aimAt(alpha.page, seen.x, seen.y + CHEST, seen.z);
    await alpha.page.mouse.down();
    await untilNet(alpha.page, "alpha to fire", (_, net) => net.combat.weapon.shotsFired >= 5);
    await alpha.page.mouse.up();
    await untilNet(bravo.page, "bravo to see the shots", (_, net) => requireRemote(net, "alpha").shotsShown >= 5);
    expect(server.server.combatDiagnostics.shotsFired).toBeGreaterThanOrEqual(5);
    expect(server.server.combatDiagnostics.shotsHit).toBe(0);

    // Bravo marks where the server says each round stopped, alpha where it
    // predicted it, once the server has confirmed the shot: the same places.
    const fired = (await netState(alpha.page)).net.combat.weapon.shotsFired;
    const atBravo = await untilNet(bravo.page, "bravo to see them all", (_, seen) => requireRemote(seen, "alpha").shotsShown >= fired);
    const { marks } = atBravo.state.impacts;
    const { state: atAlpha } = await untilNet(alpha.page, "alpha's shots to be confirmed", (state) => state.impacts.marks >= marks);
    const [mine, theirs] = [atAlpha.impacts.lastMark, atBravo.state.impacts.lastMark];
    if (mine === null || theirs === null) throw new Error("a round left no mark");
    expect(atBravo.state.impacts.marks).toBe(atAlpha.impacts.marks);
    expect(Math.hypot(...mine.point.map((value, axis) => value - (theirs.point[axis] ?? Infinity)))).toBeLessThan(0.05);
    expect((await netState(bravo.page)).net.combat.health).toBe(MAX_HEALTH);

    for (const joined of pages) expect([...joined.console.errors, ...joined.console.failedRequests]).toEqual([]);
  });
});
