import { expect, test, type Page } from "@playwright/test";

import { CAMERA_CONFIG } from "../../packages/shared/src/constants/camera.ts";

import { ConsoleWatcher, applyMouseDelta, frames, snapshot } from "./helpers.ts";

const DEFAULT = CAMERA_CONFIG.sensitivity;

/** Loads the game and waits for it to run, leaving the overlay — and its sliders — showing. */
async function open(page: Page): Promise<void> {
  await page.goto("/?map=TRAINING");
  await untilReady(page);
}

async function untilReady(page: Page): Promise<void> {
  await page.waitForFunction(
    () => (window as unknown as { __NULLPOINT__?: { ready?: boolean } }).__NULLPOINT__?.ready === true,
    undefined,
    { timeout: 30_000 },
  );
}

async function hideOverlay(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __NULLPOINT__: { hideOverlay(): void } }).__NULLPOINT__.hideOverlay();
  });
}

function wrap(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

/** How far the view turns, yaw and pitch, for a mouse movement of so many pixels. */
async function turnFor(page: Page, dx: number, dy: number): Promise<{ yaw: number; pitch: number }> {
  const before = await snapshot(page);
  await applyMouseDelta(page, dx, dy);
  await frames(page, 2);
  const after = await snapshot(page);
  return { yaw: wrap(after.cameraYaw - before.cameraYaw), pitch: after.cameraPitch - before.cameraPitch };
}

test.describe("mouse sensitivity", () => {
  test("starts at the default on both axes", async ({ page }) => {
    const watcher = new ConsoleWatcher(page);
    await open(page);

    const state = await snapshot(page);
    expect(state.lookSettings).toEqual({ horizontal: 1, vertical: 1 });
    expect(state.lookSensitivity.horizontal).toBeCloseTo(DEFAULT, 9);
    expect(state.lookSensitivity.vertical).toBeCloseTo(DEFAULT, 9);
    await expect(page.getByTestId("look-horizontal-value")).toHaveText("1.00×");
    await expect(page.getByTestId("look-vertical-value")).toHaveText("1.00×");

    // The default turns predictably: so many pixels, so many radians.
    await hideOverlay(page);
    const turn = await turnFor(page, 0.2 / DEFAULT, 0.1 / DEFAULT);
    expect(turn.yaw).toBeCloseTo(-0.2, 5);
    expect(turn.pitch).toBeCloseTo(0.1, 5);
    expect(watcher.errors).toEqual([]);
  });

  test("sets each axis on its own, and applies at once", async ({ page }) => {
    await open(page);

    await page.getByTestId("look-horizontal").fill("0.5");
    let state = await snapshot(page);
    expect(state.lookSettings).toEqual({ horizontal: 0.5, vertical: 1 });
    expect(state.lookSensitivity.horizontal).toBeCloseTo(DEFAULT * 0.5, 9);
    expect(state.lookSensitivity.vertical).toBeCloseTo(DEFAULT, 9);
    await expect(page.getByTestId("look-horizontal-value")).toHaveText("0.50×");

    await page.getByTestId("look-vertical").fill("2");
    state = await snapshot(page);
    expect(state.lookSettings).toEqual({ horizontal: 0.5, vertical: 2 });
    expect(state.lookSensitivity.vertical).toBeCloseTo(DEFAULT * 2, 9);

    // The same movement as at the default: half the turn, twice the tilt.
    await hideOverlay(page);
    const turn = await turnFor(page, 0.2 / DEFAULT, 0.1 / DEFAULT);
    expect(turn.yaw).toBeCloseTo(-0.1, 5);
    expect(turn.pitch).toBeCloseTo(0.2, 5);
  });

  test("keeps the setting across a reload", async ({ page }) => {
    await open(page);
    await page.getByTestId("look-horizontal").fill("0.75");
    await page.getByTestId("look-vertical").fill("1.5");

    await page.reload();
    await untilReady(page);

    const state = await snapshot(page);
    expect(state.lookSettings).toEqual({ horizontal: 0.75, vertical: 1.5 });
    expect(state.lookSensitivity.horizontal).toBeCloseTo(DEFAULT * 0.75, 9);
    expect(state.lookSensitivity.vertical).toBeCloseTo(DEFAULT * 1.5, 9);
    await expect(page.getByTestId("look-horizontal")).toHaveValue("0.75");
    await expect(page.getByTestId("look-vertical")).toHaveValue("1.5");
  });

  test("ignores a stored value it cannot use", async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("nullpoint.look.v1", JSON.stringify({ horizontal: 40, vertical: "fast" }));
    });
    await open(page);

    // Clamped to the slider's top, and the default for the axis it could not read.
    expect((await snapshot(page)).lookSettings).toEqual({ horizontal: 3, vertical: 1 });
  });

  test("using a slider does not start the game; clicking the overlay still does", async ({ page }) => {
    await open(page);

    await page.getByTestId("look-horizontal").click();
    await frames(page, 6);
    expect(await page.evaluate(() => document.pointerLockElement)).toBeNull();
    await expect(page.getByTestId("lock-overlay")).toBeVisible();

    await page.getByTestId("lock-overlay").getByRole("heading").click();
    await frames(page, 6);
    expect(await page.evaluate(() => document.pointerLockElement !== null)).toBe(true);
    await expect(page.getByTestId("lock-overlay")).toBeHidden();
    // Focus left the slider, so the arrow keys move only the player.
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? null)).not.toBe("look-horizontal");
  });
});
