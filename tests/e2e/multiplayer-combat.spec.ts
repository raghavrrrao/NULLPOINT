import { expect, test, type Page } from "@playwright/test";

import {
  ASSAULT_RIFLE,
  HEADSHOT_MULTIPLIER,
  HITBOX_CONFIG,
  HitZone,
  MAX_HEALTH,
  TRAINING_GAMEPLAY,
} from "../../packages/shared/src/index.ts";
import { LOW_HEALTH } from "../../packages/client/src/ui/HealthHud.ts";
import { aimAt, applyMouseDelta, engagePointerLock, frames, pixelsFor } from "./helpers.ts";
import {
  LocalServer,
  horizontalDistance,
  joinGame,
  netState,
  remoteNamed,
  requireRemote,
  untilNet,
  type CombatInspect,
  type JoinedPage,
} from "./netHelpers.ts";

/**
 * Phase 5 — combat between real browsers, against the real server.
 *
 * The server runs the training map: open ground at the spawn for a clear line
 * of fire, and the firing range's 2 m wall to hide behind. Each player is a
 * separate browser context. What a shot did is only ever read from the pages'
 * development hooks — the server's events as each client received them — and
 * from the server's own counters; never from pixels, never after a fixed wait
 * (`CLAUDE.md` §9).
 */

test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);
// The server runs in this test's process, so what the trace recorder does here
// is time the tick loop loses. Two pages' screencasts were most of it: the hits
// test took 47 s untraced and ran out of its 240 s traced (2026-12-21). A
// failure's trace keeps its actions and page snapshots, without the screencast.
test.use({ trace: { mode: "retain-on-failure", screenshots: false } });

const CHEST = (HITBOX_CONFIG.bodyBottom + HITBOX_CONFIG.bodyTop) / 2;
const SPAWN = TRAINING_GAMEPLAY.spawns[0]?.position ?? { x: 0, y: 0, z: 0 };

let server: LocalServer | null = null;
let pages: JoinedPage[] = [];

async function start(): Promise<LocalServer> {
  server = await LocalServer.start(0, TRAINING_GAMEPLAY);
  return server;
}

async function join(name: string, live: LocalServer, browser: Parameters<typeof joinGame>[0]): Promise<JoinedPage> {
  const joined = await joinGame(browser, name, live.url, TRAINING_GAMEPLAY.id);
  pages.push(joined);
  return joined;
}

test.afterEach(async () => {
  for (const joined of pages.splice(0)) await joined.context.close();
  await server?.stop();
  server = null;
});

async function combat(page: Page): Promise<CombatInspect> {
  return (await netState(page)).net.combat;
}

/**
 * What could explain a correction, for a failure message: where the room
 * departed from a client's commands, the page's connections, and the
 * server's combat counters. The server runs in this test's own process, so a
 * stall of the process shows as time its tick loop dropped.
 */
async function departureReport(live: LocalServer, page: Page): Promise<string> {
  const room = live.server.diagnostics;
  const health = live.server.health();
  const net = (await netState(page)).net;
  return JSON.stringify({
    serverDroppedMs: health.droppedMs,
    worstTickMs: health.worstTickMs,
    idleRuns: room.idleRuns,
    queueOverflows: room.queueOverflows,
    inputGaps: room.inputGaps,
    heldTicks: room.heldTicks,
    catchUpCommands: room.catchUpCommands,
    connections: net.connections,
    resumes: net.resumes,
    movement: net.prediction,
    combat: live.server.combatDiagnostics,
  });
}

/**
 * A weapon correction is right only where the room departed from the client's
 * commands, as a movement one is (`multiplayer.spec.ts`, `NETWORK_PROTOCOL.md`
 * §5.3). On a page and a server that keep up there are no departures, and this
 * is exactly `corrected === 0`. The numbers are kept with the result.
 */
async function expectOnlyExplainedWeaponCorrections(
  live: LocalServer,
  page: Page,
  corrected: number,
  note = "",
): Promise<void> {
  const departed = live.departures;
  const droppedMs = Math.round(live.server.health().droppedMs);
  test.info().annotations.push({
    type: "weapon corrections",
    description: `${corrected} corrections, ${departed} departures; the server dropped ${droppedMs} ms`,
  });
  expect(corrected, `${note}${await departureReport(live, page)}`).toBeLessThanOrEqual(departed);
}

/** Both pages see the other, armed. */
async function seeEachOther(alpha: JoinedPage, bravo: JoinedPage): Promise<void> {
  await untilNet(alpha.page, "alpha to see bravo armed", (_, net) => remoteNamed(net, "bravo")?.hasRifle === true);
  await untilNet(bravo.page, "bravo to see alpha armed", (_, net) => remoteNamed(net, "alpha")?.hasRifle === true);
}

/** Holds `key` until `arrived` holds, then waits for the player to stand still. */
async function walk(page: Page, key: string, description: string, arrived: (p: { x: number; z: number }) => boolean): Promise<void> {
  await page.keyboard.down(key);
  await untilNet(page, description, (state) => arrived(state.position));
  await page.keyboard.up(key);
  await untilNet(page, `${description}: stopped`, (state) => state.speed < 0.05);
}

/** Points `shooter`'s crosshair at the chest of `target` as `shooter` draws them. */
async function aimAtChest(shooter: Page, target: string): Promise<void> {
  const seen = requireRemote((await netState(shooter)).net, target).position;
  await aimAt(shooter, seen.x, seen.y + CHEST, seen.z);
}

/**
 * One click: one press edge, so exactly one round.
 *
 * Pressed and released within one task of the page, through the game's own
 * listeners. The game keeps a press released before its next tick
 * (`InputManager`), so the trigger is down for exactly one tick. Two Playwright
 * calls cannot promise that: a page that stalls between them holds the trigger
 * down, and the rifle is automatic — one such stall fired six rounds.
 */
async function clickOnce(page: Page): Promise<void> {
  await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    if (canvas === null) throw new Error("no canvas");
    canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    canvas.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  });
  await frames(page, 2);
}

/**
 * Fires exactly `count` rounds, one click each. A click inside the rifle's
 * cooldown fires nothing — as it would for a player — so each is repeated
 * until the round it was for has gone.
 */
async function fireRounds(page: Page, count: number): Promise<void> {
  const target = (await combat(page)).weapon.shotsFired + count;
  for (let clicks = 0; (await combat(page)).weapon.shotsFired < target; clicks++) {
    if (clicks >= 4 * count) throw new Error(`${count} rounds not fired in ${clicks} clicks`);
    await clickOnce(page);
  }
}

/** What one hit does at close range: the body's damage, doubled on the head. */
function oneHit(combat: CombatInspect): number {
  return ASSAULT_RIFLE.damage * (combat.lastHit?.zone === HitZone.Head ? HEADSHOT_MULTIPLIER : 1);
}

/**
 * Fires single rounds at `target` until the server reports one hit. Single
 * rounds, so a test that wants the victim alive cannot overshoot into a kill.
 */
async function hitOnce(shooter: Page, target: string): Promise<CombatInspect> {
  const before = (await combat(shooter)).hits;
  for (let attempt = 0; attempt < 6; attempt++) {
    await aimAtChest(shooter, target);
    await clickOnce(shooter);
    try {
      return await untilNetCombat(shooter, "the server to report the hit", (c) => c.hits > before, 40);
    } catch {
      // Spread can miss at the hip: aim again and fire another.
    }
  }
  throw new Error(`no hit on ${target} in six rounds`);
}

async function untilNetCombat(
  page: Page,
  description: string,
  predicate: (combat: CombatInspect) => boolean,
  attempts = 300,
): Promise<CombatInspect> {
  return (await untilNet(page, description, (_, net) => predicate(net.combat), attempts)).net.combat;
}

function healthText(page: Page): Promise<string> {
  return page.getByTestId("health-value").innerText();
}

function consoleErrors(joined: JoinedPage, allowConnectionErrors = false): string[] {
  return joined.console.errors.filter(
    (message) => !(allowConnectionErrors && /WebSocket connection to .* failed/.test(message)),
  );
}

/** One drawn frame of a player's screen: how red its edges are, and what the health bar says. */
interface ScreenFrame {
  tint: number;
  health: number;
  low: boolean;
}

/** Keeps every frame the page draws from now on. A flash lasts 0.6 s: asked for, it would be missed. */
async function recordScreen(page: Page): Promise<void> {
  await page.evaluate(() => {
    const find = (id: string): Element => {
      const element = document.querySelector(`[data-testid="${id}"]`);
      if (element === null) throw new Error(`no ${id}`);
      return element;
    };
    const [vignette, bar, value] = [find("damage-vignette"), find("health"), find("health-value")];
    const kept: ScreenFrame[] = [];
    (window as unknown as { __screen__: ScreenFrame[] }).__screen__ = kept;
    const keep = (): void => {
      kept.push({
        tint: Number(getComputedStyle(vignette).opacity),
        health: Number(value.textContent),
        low: bar.classList.contains("low"),
      });
      requestAnimationFrame(keep);
    };
    requestAnimationFrame(keep);
  });
}

function recordedScreen(page: Page): Promise<ScreenFrame[]> {
  return page.evaluate(() => (window as unknown as { __screen__: ScreenFrame[] }).__screen__);
}

/** Bravo steps 5 m out in front of the spawn, into alpha's line of fire. */
async function bravoStepsOut(bravo: JoinedPage): Promise<void> {
  const from = (await netState(bravo.page)).state.position;
  await walk(bravo.page, "w", "bravo to step 5 m out", (p) => horizontalDistance(p, from) > 5);
}

test("each player's hits land on the other, as the server decides, and each sees it", async ({ browser }) => {
  const live = await start();
  const alpha = await join("alpha", live, browser);
  const bravo = await join("bravo", live, browser);
  await seeEachOther(alpha, bravo);
  await bravoStepsOut(bravo);
  expect(await engagePointerLock(alpha.page), "pointer lock for the mouse button").toBe(true);

  // ---- Alpha's Shift+F3 view: both players' volumes, bravo's where bravo is drawn ----
  await alpha.page.keyboard.press("Shift+F3");
  await frames(alpha.page, 2);
  const viewed = await netState(alpha.page);
  const drawn = requireRemote(viewed.net, "bravo");
  const { volumes } = viewed.state.hitboxes;
  expect(volumes.length, "alpha's and bravo's").toBe(2);
  const bravoVolume = volumes.find((v) => horizontalDistance(v, drawn.position) < 1e-3 && Math.abs(v.y - drawn.position.y) < 1e-3);
  expect(bravoVolume, `a volume at bravo's drawn feet — ${JSON.stringify({ volumes, drawn: drawn.position })}`).toBeDefined();
  expect(Math.abs((bravoVolume?.yaw ?? Number.NaN) - drawn.yaw), "turned as bravo is drawn").toBeLessThan(1e-6);
  await alpha.page.keyboard.press("Shift+F3");

  // ---- Alpha shoots bravo ----
  const shooter = await hitOnce(alpha.page, "bravo");
  const bravoId = (await netState(bravo.page)).net.playerId;
  expect(shooter.lastHit?.victimId).toBe(bravoId);
  expect(shooter.hitMarkers).toBeGreaterThanOrEqual(1);
  await frames(alpha.page, 10);
  const landed = await combat(alpha.page);
  // Exactly one hit: 25 on the body, 50 on the head, at this range.
  expect(landed.hits).toBe(1);
  const dealt = landed.damageDealt;
  expect(dealt).toBe(oneHit(landed));
  expect(landed.blood, "one hit, one splash, and none for a miss before it").toEqual({ hits: 1, kills: 0 });

  const victim = await untilNetCombat(bravo.page, "bravo's health to fall", (c) => c.health === MAX_HEALTH - dealt);
  expect(victim.damageTaken).toBe(dealt);
  expect(victim.lastDamaged?.attackerId).toBe((await netState(alpha.page)).net.playerId);
  expect(await healthText(bravo.page)).toBe(String(MAX_HEALTH - dealt));
  expect(victim.damageArcs).toBeGreaterThanOrEqual(1);
  // Alpha is behind bravo, who faces away down the lane.
  expect(Math.abs(victim.damageAngle)).toBeGreaterThan(2.3);
  const { shotsFired } = (await combat(alpha.page)).weapon;
  await untilNet(bravo.page, "bravo to see alpha's shot", (_, net) => requireRemote(net, "alpha").shotsShown >= shotsFired);
  expect((await combat(bravo.page)).blood, "the victim sees the same").toEqual({ hits: 1, kills: 0 });
  await untilNet(alpha.page, "alpha to see bravo's health", (_, net) => requireRemote(net, "bravo").health === MAX_HEALTH - dealt);

  // Alpha's ammunition, predicted, is the server's.
  const after = await combat(alpha.page);
  expect(after.weapon.magazine).toBe(ASSAULT_RIFLE.magazineSize - after.weapon.shotsFired);
  expect(live.server.combatDiagnostics.shotsFired).toBe(after.weapon.shotsFired);
  await expectOnlyExplainedWeaponCorrections(live, alpha.page, after.weaponPrediction.corrected);

  // ---- And the other way round ----
  await applyMouseDelta(bravo.page, pixelsFor(Math.PI), 0);
  await frames(bravo.page, 4);
  expect(await engagePointerLock(bravo.page)).toBe(true);
  const back = await hitOnce(bravo.page, "alpha");
  await frames(bravo.page, 10);
  const answered = await combat(bravo.page);
  expect(answered.hits).toBe(1);
  const returned = answered.damageDealt;
  expect(returned).toBe(oneHit(answered));
  expect(back.lastHit?.victimId).toBe((await netState(alpha.page)).net.playerId);
  const struck = await untilNetCombat(alpha.page, "alpha's health to fall", (c) => c.health === MAX_HEALTH - returned);
  expect(struck.damageTaken).toBe(returned);
  expect(await healthText(alpha.page)).toBe(String(MAX_HEALTH - returned));
  // Bravo is in front of alpha.
  expect(Math.abs(struck.damageAngle)).toBeLessThan(0.8);

  expect(consoleErrors(alpha)).toEqual([]);
  expect(consoleErrors(bravo)).toEqual([]);
});

test("a kill: the victim sees who killed them and a countdown, then respawns whole", async ({ browser }) => {
  const live = await start();
  const alpha = await join("alpha", live, browser);
  const bravo = await join("bravo", live, browser);
  await seeEachOther(alpha, bravo);
  await bravoStepsOut(bravo);

  // Bravo first spends from the magazine and the reserve — into the floor
  // ahead, away from alpha — so that the respawn has both to refill.
  expect(await engagePointerLock(bravo.page)).toBe(true);
  await applyMouseDelta(bravo.page, 0, pixelsFor(0.6));
  await fireRounds(bravo.page, 3);
  await bravo.page.keyboard.press("r");
  await untilNetCombat(
    bravo.page,
    "bravo's reload to finish",
    (c) => c.weapon.state !== "RELOADING" && c.weapon.magazine === ASSAULT_RIFLE.magazineSize,
    600,
  );
  await fireRounds(bravo.page, 2);
  await expect(bravo.page.getByTestId("ammo")).toHaveText(
    `${ASSAULT_RIFLE.magazineSize - 2} / ${ASSAULT_RIFLE.reserveAmmo - 3}`,
  );

  expect(await engagePointerLock(alpha.page)).toBe(true);
  await aimAtChest(alpha.page, "bravo");
  await alpha.page.mouse.down({ button: "left" });
  const killer = await untilNetCombat(alpha.page, "alpha's kill", (c) => c.kills >= 1);
  await alpha.page.mouse.up({ button: "left" });
  expect(killer.killMarkers).toBeGreaterThanOrEqual(1);
  expect(killer.blood, "a splash for every hit, and the bigger one once").toEqual({ hits: killer.hits - 1, kills: 1 });

  const dead = await untilNetCombat(bravo.page, "bravo's death screen", (c) => c.deathVisible);
  expect(dead.dead).toBe(true);
  expect(dead.health).toBe(0);
  expect(dead.deathText).toMatch(/^Eliminated by alpha/);
  await expect(bravo.page.getByTestId("death-overlay")).toBeVisible();
  await expect(bravo.page.getByTestId("death-killer")).toHaveText(/^Eliminated by alpha/);
  await expect(bravo.page.getByTestId("death-countdown")).toHaveText(/^Respawning/);
  await untilNet(alpha.page, "alpha to see bravo down", (_, net) => requireRemote(net, "bravo").dead);
  const lying = await untilNet(alpha.page, "alpha to see bravo fall", (_, net) => {
    const { dead: gone, fall } = requireRemote(net, "bravo");
    return !gone || fall > 0.9;
  });
  expect(requireRemote(lying.net, "bravo").fall).toBeGreaterThan(0.9);
  // Bravo sees their own character fall as alpha sees it — not standing, rifle
  // up, behind the death panel. (Found in the Phase 5 screenshots.)
  const fallen = await untilNet(bravo.page, "bravo's own character to fall", (state, net) => !net.combat.dead || state.playerFall > 0.9);
  if (fallen.net.combat.dead) expect(fallen.state.playerFall).toBeGreaterThan(0.9);
  else throw new Error("bravo respawned before their own character was seen to fall");

  expect(fallen.net.combat.blood, "bravo sees the same splashes").toEqual(killer.blood);

  // Dead, bravo cannot move or fire, whatever the keys say.
  const fell = (await netState(bravo.page)).state.position;
  await bravo.page.keyboard.down("w");
  await frames(bravo.page, 8);
  const still = await netState(bravo.page);
  await bravo.page.keyboard.up("w");
  // How many frames fit in the 3 s depends on the renderer; check while it lasts.
  if (still.net.combat.dead) expect(horizontalDistance(still.state.position, fell)).toBeLessThan(0.05);

  // The server brings bravo back, whole, at a spawn.
  const back = await untilNetCombat(bravo.page, "bravo to respawn", (c) => !c.dead && !c.deathVisible, 600);
  expect(back.health).toBe(MAX_HEALTH);
  expect(back.respawns).toBe(1);
  expect(back.weapon.magazine).toBe(ASSAULT_RIFLE.magazineSize);
  expect(back.weapon.reserve).toBe(ASSAULT_RIFLE.reserveAmmo);
  await expect(bravo.page.getByTestId("ammo")).toHaveText(`${ASSAULT_RIFLE.magazineSize} / ${ASSAULT_RIFLE.reserveAmmo}`);
  await expect(bravo.page.getByTestId("death-overlay")).toBeHidden();
  expect(await healthText(bravo.page)).toBe(String(MAX_HEALTH));
  await untilNet(alpha.page, "alpha to see bravo up", (_, net) => {
    const seen = requireRemote(net, "bravo");
    return !seen.dead && seen.health === MAX_HEALTH && seen.fall === 0;
  });
  const respawned = (await netState(bravo.page)).state.position;
  expect(horizontalDistance(respawned, SPAWN)).toBeLessThan(3);
  // A respawn is a new life at a spawn: standing at once, not getting up.
  expect((await netState(bravo.page)).state.playerFall).toBe(0);

  expect(consoleErrors(alpha)).toEqual([]);
  expect(consoleErrors(bravo)).toEqual([]);
});

test("the screen flashes red for a hit and at no other time, through a death and back", async ({ browser }) => {
  // From the first playtest: the edges of the screen were red, hit or not.
  const live = await start();
  const alpha = await join("alpha", live, browser);
  const bravo = await join("bravo", live, browser);
  await seeEachOther(alpha, bravo);
  await recordScreen(bravo.page);
  await bravoStepsOut(bravo);
  expect(await engagePointerLock(alpha.page)).toBe(true);

  const vignette = bravo.page.getByTestId("damage-vignette");
  const bar = bravo.page.getByTestId("health");
  await expect(vignette).toHaveCSS("opacity", "0");
  await expect(bar).not.toHaveClass(/low/);

  // Down to the last quarter, letting the flash die away after each hit.
  let health = MAX_HEALTH;
  while (health > ASSAULT_RIFLE.damage) {
    await hitOnce(alpha.page, "bravo");
    health = (await untilNetCombat(bravo.page, "bravo's health to fall", (c) => c.health < health)).health;
    await expect(vignette).toHaveCSS("opacity", "0");
  }
  expect(health).toBe(ASSAULT_RIFLE.damage);
  // Low on health with nobody shooting: the bar says so, the screen does not.
  await expect(bar).toHaveClass(/low/);
  await frames(bravo.page, 20);
  await expect(bar).toHaveClass(/low/);
  await expect(vignette).toHaveCSS("opacity", "0");

  await hitOnce(alpha.page, "bravo");
  await untilNetCombat(bravo.page, "bravo's death", (c) => c.dead);
  const { damaged } = await untilNetCombat(bravo.page, "bravo to respawn", (c) => !c.dead && !c.deathVisible && c.respawns === 1, 600);
  await frames(bravo.page, 20);
  await expect(vignette).toHaveCSS("opacity", "0");
  await expect(bar).not.toHaveClass(/low/);
  expect(await healthText(bravo.page)).toBe(String(MAX_HEALTH));

  // Every frame bravo was shown, in order.
  const shown = await recordedScreen(bravo.page);
  let flashes = 0;
  shown.forEach((frame, i) => {
    const previous = shown[i - 1] ?? frame;
    const told = `frame ${i} of ${shown.length}: ${JSON.stringify(previous)}, then ${JSON.stringify(frame)}`;
    if (frame.health === MAX_HEALTH) expect(frame.tint, `red at full health, ${told}`).toBe(0);
    if (frame.tint > previous.tint) {
      flashes += 1;
      expect(frame.health, `redder without a hit, ${told}`).toBeLessThan(previous.health);
    }
    expect(frame.low, told).toBe(frame.health > 0 && frame.health < LOW_HEALTH);
  });
  expect(flashes, "a flash for every hit").toBe(damaged);
  expect(shown.some((frame) => frame.low && frame.tint === 0), "low health without the red").toBe(true);
  expect(consoleErrors(alpha)).toEqual([]);
  expect(consoleErrors(bravo)).toEqual([]);
});

test("ammunition and reload stay in step with the server", async ({ browser }) => {
  const live = await start();
  const alpha = await join("alpha", live, browser);
  expect(await engagePointerLock(alpha.page)).toBe(true);
  // Into the floor ahead: nobody is hit.
  await applyMouseDelta(alpha.page, 0, pixelsFor(0.6));
  await alpha.page.mouse.down({ button: "left" });
  await untilNetCombat(alpha.page, "the magazine to run dry", (c) => c.weapon.magazine === 0);
  await alpha.page.mouse.up({ button: "left" });
  await frames(alpha.page, 10);
  expect(live.server.combatDiagnostics.shotsFired).toBe(ASSAULT_RIFLE.magazineSize);
  const emptied = await combat(alpha.page);

  await alpha.page.keyboard.press("r");
  await untilNetCombat(alpha.page, "the reload to start", (c) => c.weapon.state === "RELOADING");
  const reloaded = await untilNetCombat(
    alpha.page,
    "the reload to finish",
    (c) => c.weapon.state !== "RELOADING" && c.weapon.magazine === ASSAULT_RIFLE.magazineSize,
    600,
  );
  expect(reloaded.weapon.reserve).toBe(ASSAULT_RIFLE.reserveAmmo - ASSAULT_RIFLE.magazineSize);
  await expect(alpha.page.getByTestId("ammo")).toHaveText(
    `${ASSAULT_RIFLE.magazineSize} / ${ASSAULT_RIFLE.reserveAmmo - ASSAULT_RIFLE.magazineSize}`,
  );
  // Every snapshot through all of it agreed with the prediction.
  await frames(alpha.page, 10);
  const settled = await combat(alpha.page);
  await expectOnlyExplainedWeaponCorrections(
    live,
    alpha.page,
    settled.weaponPrediction.corrected,
    `${emptied.weaponPrediction.corrected} by the empty magazine; `,
  );
  expect(settled.weaponPrediction.confirmed).toBeGreaterThan(20);
  expect(consoleErrors(alpha)).toEqual([]);
});

test("the controls hint covers neither the health nor the ammunition", async ({ browser }) => {
  // Found in the Phase 5 screenshots: the hint and the health bar shared the
  // bottom-left corner, so the hint's text ran under the bar and its number.
  // Checked at the project's 1280 × 720 and at 960 × 540, where the hint wraps
  // to two lines; the suite's 480 × 270 pages are sized for frame rate, and no
  // layout fits the whole hint there.
  const live = await start();
  const alpha = await join("alpha", live, browser);
  const page = alpha.page;
  await expect(page.getByTestId("health")).toBeVisible();
  for (const viewport of [{ width: 1280, height: 720 }, { width: 960, height: 540 }]) {
    await page.setViewportSize(viewport);
    await frames(page, 2);
    const boxes = await page.evaluate(() =>
      ["controls-hint", "health", "ammo", "crosshair"].map((id) => {
        const box = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
        return { id, left: box?.left ?? 0, right: box?.right ?? 0, top: box?.top ?? 0, bottom: box?.bottom ?? 0 };
      }),
    );
    const [hint, ...others] = boxes;
    if (hint === undefined) throw new Error("no controls hint");
    expect(hint.bottom - hint.top, "the hint is laid out").toBeGreaterThan(0);
    for (const other of others) {
      const overlaps = hint.left < other.right && other.left < hint.right && hint.top < other.bottom && other.top < hint.bottom;
      expect(overlaps, `${viewport.width}×${viewport.height}: hint ${JSON.stringify(hint)} over ${JSON.stringify(other)}`).toBe(false);
    }
  }
});

test("a wall between them stops every shot", async ({ browser }) => {
  const live = await start();
  const alpha = await join("alpha", live, browser);
  const bravo = await join("bravo", live, browser);
  await seeEachOther(alpha, bravo);

  // Bravo backs past the firing range's near wall (x 1.5…9.5 at z 20.8, 2 m
  // high), round its open end, and stands behind it.
  const from = (await netState(bravo.page)).state.position;
  await walk(bravo.page, "s", "bravo to back past the wall", (p) => p.z > 23);
  await walk(bravo.page, "d", "bravo to step behind the wall", (p) => p.x > from.x + 4.5);
  const hidden = (await netState(bravo.page)).state.position;
  expect(hidden.x).toBeGreaterThan(3);
  expect(hidden.x).toBeLessThan(8.5);
  expect(hidden.z).toBeGreaterThan(22);
  expect(hidden.z).toBeLessThan(25.8);
  await untilNet(alpha.page, "alpha to see bravo there", (_, net) => horizontalDistance(requireRemote(net, "bravo").position, hidden) < 0.05);

  expect(await engagePointerLock(alpha.page)).toBe(true);
  const firedBefore = live.server.combatDiagnostics.shotsFired;
  await aimAtChest(alpha.page, "bravo");
  await fireRounds(alpha.page, 5);
  await untilNet(bravo.page, "bravo to see the shots", (_, net) => requireRemote(net, "alpha").shotsShown >= 5);
  expect(live.server.combatDiagnostics.shotsFired - firedBefore, await departureReport(live, alpha.page)).toBe(5);
  const shooter = await combat(alpha.page);
  const target = await combat(bravo.page);
  expect(shooter.hits).toBe(0);
  expect(shooter.hitMarkers).toBe(0);
  expect(target.damaged).toBe(0);
  expect([shooter.blood, target.blood], "no blood for a miss").toEqual([{ hits: 0, kills: 0 }, { hits: 0, kills: 0 }]);
  expect(target.health).toBe(MAX_HEALTH);
  expect(live.server.combatDiagnostics.shotsHit).toBe(0);
});

test("a frozen page comes back with no shot, damage or round duplicated", async ({ browser }) => {
  const live = await start();
  const alpha = await join("alpha", live, browser);
  const bravo = await join("bravo", live, browser);
  await seeEachOther(alpha, bravo);
  await bravoStepsOut(bravo);
  expect(await engagePointerLock(alpha.page)).toBe(true);
  await hitOnce(alpha.page, "bravo");
  await frames(alpha.page, 10);
  const before = await combat(alpha.page);
  const firedBefore = live.server.combatDiagnostics.shotsFired;
  expect(firedBefore).toBe(before.weapon.shotsFired);
  const bravoHealth = (await untilNetCombat(bravo.page, "bravo hit", (c) => c.health === MAX_HEALTH - before.damageDealt)).health;

  const cdp = await alpha.context.newCDPSession(alpha.page);
  await cdp.send("Debugger.enable");
  const halted = new Promise((resolve) => cdp.once("Debugger.paused", resolve));
  await cdp.send("Debugger.pause");
  await halted;
  await expect.poll(() => live.suspended, { timeout: 60_000, message: "the server to suspend alpha" }).toBe(1);
  await cdp.send("Debugger.resume");
  await cdp.send("Debugger.disable");
  await alpha.page.waitForFunction(
    () => {
      const net = (window as unknown as { __NULLPOINT__?: { inspect(): { net: { spawned: boolean; status: string; resumes: number } | null } } })
        .__NULLPOINT__?.inspect().net;
      return net?.spawned === true && net.status === "connected" && net.resumes === 1;
    },
    undefined,
    { timeout: 60_000 },
  );
  await frames(alpha.page, 30);

  const after = await combat(alpha.page);
  expect(live.server.combatDiagnostics.shotsFired).toBe(firedBefore);
  expect(after.weapon.shotsFired).toBe(before.weapon.shotsFired);
  expect(after.weapon.magazine).toBe(before.weapon.magazine);
  expect((await combat(bravo.page)).health).toBe(bravoHealth);
  await expectOnlyExplainedWeaponCorrections(live, alpha.page, after.weaponPrediction.corrected);
  expect(consoleErrors(alpha, true)).toEqual([]);
  expect(consoleErrors(bravo)).toEqual([]);
});

/** One drawn frame of what a round has done to the map. */
interface ImpactFrame {
  shots: number;
  marks: number;
  inAir: number;
}

test("a round is seen to strike at once, and marks the map only once the server has confirmed it", async ({ browser }) => {
  const live = await start();
  const alpha = await join("alpha", live, browser);
  const bravo = await join("bravo", live, browser);
  await seeEachOther(alpha, bravo);
  await bravoStepsOut(bravo);
  expect(await engagePointerLock(alpha.page), "pointer lock for the mouse button").toBe(true);

  // Into a player: whatever is behind them, nothing is marked.
  const hit = await hitOnce(alpha.page, "bravo");
  await frames(alpha.page, 20);
  const { state: afterHit } = await netState(alpha.page);
  expect(afterHit.impacts.marks).toBeLessThanOrEqual(hit.weapon.shotsFired - hit.hits);

  // Into the floor, away from bravo, every frame kept from before the click.
  const at = afterHit.position;
  const away = requireRemote((await netState(alpha.page)).net, "bravo").position;
  const length = horizontalDistance(at, away);
  await aimAt(alpha.page, at.x - ((away.x - at.x) / length) * 4, 0, at.z - ((away.z - at.z) / length) * 4);
  await alpha.page.evaluate(() => {
    type Inspected = { impacts: { marks: number; sparks: number; chips: number; puffs: number }; net: { combat: { weapon: { shotsFired: number } } } };
    const game = (window as unknown as { __NULLPOINT__: { inspect(): Inspected } }).__NULLPOINT__;
    const kept: ImpactFrame[] = [];
    (window as unknown as { __impacts__: ImpactFrame[] }).__impacts__ = kept;
    const keep = (): void => {
      const { impacts, net } = game.inspect();
      const inAir = impacts.sparks + impacts.chips + impacts.puffs;
      kept.push({ shots: net.combat.weapon.shotsFired, marks: impacts.marks, inAir });
      requestAnimationFrame(keep);
    };
    requestAnimationFrame(keep);
  });
  await fireRounds(alpha.page, 1);
  await untilNet(alpha.page, "the server to confirm the shot", ({ impacts }) => impacts.marks === afterHit.impacts.marks + 1);

  const kept = await alpha.page.evaluate(() => (window as unknown as { __impacts__: ImpactFrame[] }).__impacts__);
  const first = kept.find(({ shots }) => shots > hit.weapon.shotsFired);
  expect(first?.inAir, "seen in the frame that fired it").toBeGreaterThan(0);
  expect(first?.marks, "and nothing that lasts yet").toBe(afterHit.impacts.marks);

  // On both screens in the same place.
  const fired = (await combat(alpha.page)).weapon.shotsFired;
  const { state: atBravo } = await untilNet(bravo.page, "bravo to see it", (_, net) => requireRemote(net, "alpha").shotsShown >= fired);
  const [mine, theirs] = [(await netState(alpha.page)).state.impacts.lastMark, atBravo.impacts.lastMark];
  if (mine === null || theirs === null) throw new Error("the round left no mark");
  expect(Math.hypot(...mine.point.map((value, axis) => value - (theirs.point[axis] ?? Infinity)))).toBeLessThan(0.05);
  for (const joined of [alpha, bravo]) expect(consoleErrors(joined)).toEqual([]);
});
