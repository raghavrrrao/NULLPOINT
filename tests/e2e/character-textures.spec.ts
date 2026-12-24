import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import { decodePng } from "../../tools/asset-pipeline/png.ts";
import { ConsoleWatcher, snapshot, startGame } from "./helpers.ts";

/** Which files the game gives its character: the pipeline's 1024 copies, and the small originals. */
const BUILT = ["T_Superhero_Male_Dark", "T_Superhero_Male_Normal", "T_Superhero_Male_Roughness", "T_Hair_1_BaseColor", "T_Hair_1_Normal"];
const AS_SUPPLIED = ["T_Eye_Brown", "T_Eye_Normal"];

test("the character loads the five 1024 textures and the two eye textures, once each", async ({ page }) => {
  const watcher = new ConsoleWatcher(page);
  const loaded: { name: string; body: Promise<Buffer> }[] = [];
  page.on("response", (response) => {
    const { pathname, searchParams } = new URL(response.url());
    // Vite also serves a small module that holds each picture's address.
    if (!pathname.endsWith(".png") || searchParams.has("import")) return;
    loaded.push({ name: pathname.slice(pathname.lastIndexOf("/") + 1, -4), body: response.body() });
  });
  await startGame(page);
  expect((await snapshot(page)).characterSource).toBe("GLB");

  expect(loaded.map(({ name }) => name).sort()).toEqual([...BUILT, ...AS_SUPPLIED].sort());
  for (const { name, body } of loaded) {
    const built = BUILT.includes(name);
    const file = await readFile(new URL(`../../assets/${built ? "build" : "source"}/textures/${name}.png`, import.meta.url));
    expect((await body).equals(file), `${name} is the file it should be`).toBe(true);
    const { width, height } = decodePng(file);
    expect([width, height], name).toEqual(built ? [1024, 1024] : [256, 256]);
  }
  expect(watcher.errors).toEqual([]);
  expect(watcher.failedRequests).toEqual([]);
});
