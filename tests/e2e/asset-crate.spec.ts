import { expect, test } from "@playwright/test";

import { PLAYER_CONFIG, TRAINING_GAMEPLAY } from "../../packages/shared/src/index.ts";
import { ConsoleWatcher, frames, snapshot, startGame, teleport } from "./helpers.ts";

/**
 * The asset pipeline's test prop, in the running game.
 *
 * How closely the model fits its box is held in Node
 * (`integration/mapDressing.test.ts`); this is that the browser loads what the
 * pipeline built, draws it in the box's place, and is still stopped by the box.
 */

const CRATE = TRAINING_GAMEPLAY.geometry.find((box) => box.name === "crate-tall");

test("the crate loads, is drawn in place of its box, and still stops the player", async ({ page }) => {
  if (CRATE === undefined) throw new Error("the training map has no crate-tall");
  const watcher = new ConsoleWatcher(page);
  await startGame(page);
  expect((await snapshot(page)).dressedBoxes).toEqual([CRATE.name]);

  const [x, , z] = CRATE.position;
  const face = z + CRATE.size[2] / 2;
  await teleport(page, x, 0.05, face + 1.5);
  await frames(page, 10);
  await page.keyboard.down("w");
  await expect.poll(async () => (await snapshot(page)).position.z, { timeout: 20_000 }).toBeLessThan(face + PLAYER_CONFIG.radius + 0.1);
  await frames(page, 30);
  await page.keyboard.up("w");
  const stopped = (await snapshot(page)).position;
  expect(stopped.z, "stopped at its face").toBeGreaterThan(face + PLAYER_CONFIG.radius - 0.01);
  expect(stopped.y, "not on top of it").toBeLessThan(0.1);

  expect(watcher.errors).toEqual([]);
  expect(watcher.failedRequests).toEqual([]);
});

test("without its model the box is drawn as before, and the game runs", async ({ page }) => {
  let refused = 0;
  // The file itself, whatever Vite adds to its address, but not the module that holds the address.
  await page.route(
    (url) => url.pathname.endsWith("/crate.glb") && !url.searchParams.has("import"),
    (route) => {
      refused += 1;
      return route.abort();
    },
  );
  await startGame(page);
  expect(refused).toBe(1);
  expect((await snapshot(page)).dressedBoxes).toEqual([]);
  expect((await snapshot(page)).fps).toBeGreaterThan(0);
});
