import { expect, test, type Page } from "@playwright/test";

import { MAX_PLAYERS_PER_ROOM } from "../../packages/shared/src/index.ts";
import { NetConditioner } from "../fixtures/netConditioner.ts";
import { applyMouseDelta, frames, pixelsFor, teleport } from "./helpers.ts";
import {
  HeadlessPlayer,
  LocalServer,
  horizontalDistance,
  joinGame,
  netState,
  openPage,
  remoteNamed,
  requireRemote,
  untilNet,
  untilRunning,
  type JoinedPage,
  type NetInspect,
} from "./netHelpers.ts";

/**
 * Phase 4 — networked movement, in real browsers against the real server.
 *
 * Every player is a separate browser context. The server runs in the test
 * process on a free loopback port; where a test needs a worse network, a relay
 * (`tests/fixtures/netConditioner.ts`) adds latency and message loss.
 *
 * Assertions wait on conditions — a remote player having moved, a correction
 * having happened — never on a fixed duration (`CLAUDE.md` §9).
 */

test.describe.configure({ mode: "serial" });
// A ceiling for several software-rendered joins in one test (see `joinGame`).
test.setTimeout(180_000);

let server: LocalServer | null = null;
let conditioners: NetConditioner[] = [];
let pages: JoinedPage[] = [];
let headless: HeadlessPlayer[] = [];

/** A browser leaves its WebSocket's failures in the console; nothing else may be there. */
function unexpectedErrors(joined: JoinedPage, allowConnectionErrors = false): string[] {
  return joined.console.errors.filter(
    (message) => !(allowConnectionErrors && /WebSocket connection to .* failed/.test(message)),
  );
}

/**
 * Client and server agree to the bit (`ARCHITECTURE.md` §4.5), so a correction
 * is right only where the server departed from the client's commands, and one
 * departure needs at most one. A page drawing below 12 fps cannot send 60
 * commands a second (`MAX_STEPS_PER_FRAME`), and a software renderer under load
 * draws that slowly; on a page that keeps up there are no departures, and this
 * is exactly `corrected === 0`. The numbers are kept with the result.
 */
function expectOnlyExplainedCorrections(net: NetInspect, live: LocalServer, correctedBefore = 0): void {
  const corrections = net.prediction.corrected - correctedBefore;
  const departures = live.departures;
  test.info().annotations.push({ type: "corrections", description: `${corrections} corrections, ${departures} departures` });
  expect(corrections).toBeLessThanOrEqual(departures);
}

async function start(): Promise<LocalServer> {
  server = await LocalServer.start();
  return server;
}

async function join(name: string, url: string, browser: Parameters<typeof joinGame>[0]): Promise<JoinedPage> {
  const joined = await joinGame(browser, name, url);
  pages.push(joined);
  return joined;
}

test.afterEach(async () => {
  for (const player of headless.splice(0)) player.leave();
  for (const joined of pages.splice(0)) await joined.context.close();
  for (const conditioner of conditioners.splice(0)) await conditioner.close();
  await server?.stop();
  server = null;
});

test("two browsers see each other move", async ({ browser }) => {
  const live = await start();
  const alpha = await join("alpha", live.url, browser);
  const bravo = await join("bravo", live.url, browser);

  const seen = await untilNet(bravo.page, "bravo sees alpha", (_, net) => remoteNamed(net, "alpha")?.visible === true);
  await untilNet(alpha.page, "alpha sees bravo", (_, net) => remoteNamed(net, "bravo")?.visible === true);
  const startSeen = requireRemote(seen.net, "alpha").position;

  // Alpha runs forward. Its own view moves at once (prediction); bravo's view
  // of alpha follows through the server.
  const alphaStart = (await netState(alpha.page)).state.position;
  await alpha.page.keyboard.down("w");
  await untilNet(alpha.page, "alpha to run 3 m", (state) => horizontalDistance(state.position, alphaStart) > 3);
  await alpha.page.keyboard.up("w");

  await untilNet(bravo.page, "bravo to see alpha move", (_, net) => {
    const remote = remoteNamed(net, "alpha");
    return remote !== undefined && horizontalDistance(remote.position, startSeen) > 2.5;
  });

  // Once alpha stands still, bravo draws alpha exactly where alpha is.
  const alphaStopped = await untilNet(alpha.page, "alpha to stop", (state) => state.speed < 0.05);
  await untilNet(bravo.page, "bravo's alpha to converge", (_, net) => {
    const remote = remoteNamed(net, "alpha");
    return remote !== undefined && horizontalDistance(remote.position, alphaStopped.state.position) < 0.05;
  });
  // …with its character model, animated from the replicated state.
  expect(requireRemote((await netState(bravo.page)).net, "alpha").hasModel).toBe(true);

  // And the other way round.
  const bravoStart = (await netState(bravo.page)).state.position;
  const alphaSeesBravo = requireRemote((await netState(alpha.page)).net, "bravo").position;
  await bravo.page.keyboard.down("s");
  await untilNet(bravo.page, "bravo to back off 2 m", (state) => horizontalDistance(state.position, bravoStart) > 2);
  await bravo.page.keyboard.up("s");
  await untilNet(alpha.page, "alpha to see bravo move", (_, net) => {
    const remote = remoteNamed(net, "bravo");
    return remote !== undefined && horizontalDistance(remote.position, alphaSeesBravo) > 1.5;
  });

  // On a clean local link, prediction agrees with the server.
  const alphaNet = (await netState(alpha.page)).net;
  expect(alphaNet.prediction.confirmed).toBeGreaterThan(20);
  expectOnlyExplainedCorrections(alphaNet, live);
  expect(alphaNet.prediction.resets).toBe(0);
  expect(alphaNet.snapshots.deltas).toBeGreaterThan(0);
  expect(alphaNet.snapshots.missingBaseline).toBe(0);

  expect(unexpectedErrors(alpha)).toEqual([]);
  expect(unexpectedErrors(bravo)).toEqual([]);
});

/**
 * How far a remote player's upper arm may sit from the viewer's own idle carry,
 * degrees. A T-pose is about 90° from down; the carry is far from it.
 */
const CARRY_TOLERANCE_DEGREES = 10;
/** An arm this far from down, or further, is a T-pose, not a carry. */
const T_POSE_DEGREES = 80;

test("a remote player idles holding the rifle as the local player does, and animates as they move", async ({ browser }) => {
  const live = await start();
  const alpha = await join("alpha", live.url, browser);
  const bravo = await join("bravo", live.url, browser);

  // Bravo's model has loaded on alpha's screen, standing still. The character
  // is bound in a T-pose, and a remote player once stood in it. Since Phase 5
  // a remote player carries the rifle (A-4 superseded), so the arms are posed
  // by the same weapon pose as alpha's own: they should match it.
  const standing = await untilNet(alpha.page, "bravo's model, idle and armed", (_, net) => {
    const remote = remoteNamed(net, "bravo");
    return remote !== undefined && remote.hasModel && remote.hasRifle && remote.clip === "IDLE" && remote.arms !== null;
  });
  const own = (standing.state as unknown as { armAngles: { left: number; right: number } | null }).armAngles;
  expect(own, "alpha's own arms").not.toBeNull();
  const expectCarry = (arms: { left: number; right: number } | null, when: string): void => {
    const measured = `${when}: bravo ${JSON.stringify(arms)}, alpha's own ${JSON.stringify(own)}`;
    test.info().annotations.push({ type: "arm angles", description: measured });
    for (const side of ["left", "right"] as const) {
      const angle = arms?.[side] ?? Number.NaN;
      expect(angle, `${side} arm not in a T-pose — ${measured}`).toBeLessThan(T_POSE_DEGREES);
      expect(Math.abs(angle - (own?.[side] ?? Number.NaN)), `${side} arm in the carry — ${measured}`).toBeLessThanOrEqual(
        CARRY_TOLERANCE_DEGREES,
      );
    }
  };
  expectCarry(requireRemote(standing.net, "bravo").arms, "idle");

  // The animation follows what alpha sees bravo do: a gait, then idle again.
  await bravo.page.keyboard.down("w");
  await untilNet(alpha.page, "bravo's gait", (_, net) => ["WALK", "RUN", "SPRINT"].includes(remoteNamed(net, "bravo")?.clip ?? ""));
  await bravo.page.keyboard.up("w");
  const stopped = await untilNet(alpha.page, "bravo idle again", (_, net) => remoteNamed(net, "bravo")?.clip === "IDLE");
  expectCarry(requireRemote(stopped.net, "bravo").arms, "idle again");

  expect(unexpectedErrors(alpha)).toEqual([]);
  expect(unexpectedErrors(bravo)).toEqual([]);
});

test("prediction moves the player before the server has acknowledged anything", async ({ browser }) => {
  const live = await start();
  // 300 ms round trip: long enough to tell prediction from server echo.
  const slow = await NetConditioner.start({ target: live.url, oneWayDelayMs: 150, dropRate: 0, seed: 1 });
  conditioners.push(slow);
  const alpha = await join("alpha", slow.url, browser);

  const before = await netState(alpha.page);
  await alpha.page.keyboard.down("w");
  // Moved, while a large share of the commands that moved it are still
  // unacknowledged: the motion cannot have come from the server.
  const early = await untilNet(
    alpha.page,
    "local movement ahead of the server",
    (state, net) => horizontalDistance(state.position, before.state.position) > 0.5 && net.prediction.pending >= 10,
  );
  expect(early.net.prediction.pending).toBeGreaterThanOrEqual(10);
  await untilNet(alpha.page, "a 3 m run", (state) => horizontalDistance(state.position, before.state.position) > 3);
  await alpha.page.keyboard.up("w");

  const settled = await untilNet(alpha.page, "the round trip to be measured", (_, net) => net.rttMs > 250);
  expect(settled.net.rttMs).toBeLessThan(600);
  // The delay costs latency, not correctness.
  expectOnlyExplainedCorrections(settled.net, live);
  expect(unexpectedErrors(alpha)).toEqual([]);
});

test("150 ms latency with 5% message loss: movement stays correct and smooth", async ({ browser }) => {
  const live = await start();
  const lossy = await NetConditioner.start({ target: live.url, oneWayDelayMs: 75, dropRate: 0.05, seed: 0x5eed });
  conditioners.push(lossy);
  const alpha = await join("alpha", lossy.url, browser);
  const bravo = await join("bravo", live.url, browser);
  await untilNet(bravo.page, "bravo sees alpha", (_, net) => remoteNamed(net, "alpha")?.visible === true);

  const start0 = (await netState(alpha.page)).state.position;
  await alpha.page.keyboard.down("w");
  await alpha.page.keyboard.down("Shift");
  for (let i = 0; i < 6; i++) {
    await applyMouseDelta(alpha.page, pixelsFor(0.132), 0);
    await frames(alpha.page, 10);
  }
  await untilNet(alpha.page, "a long run", (state) => horizontalDistance(state.position, start0) > 6);
  await alpha.page.keyboard.up("Shift");
  await alpha.page.keyboard.up("w");

  const stopped = await untilNet(alpha.page, "alpha to stop", (state) => state.speed < 0.05);
  // Messages really were lost — inputs, snapshots and pings alike.
  expect(lossy.stats.dropped).toBeGreaterThan(10);

  const net = stopped.net;
  // Input redundancy covers lost inputs; acknowledged baselines cover lost
  // snapshots. Neither may surface as a misprediction or an unusable delta.
  expectOnlyExplainedCorrections(net, live);
  expect(net.prediction.resets).toBe(0);
  expect(net.snapshots.missingBaseline).toBe(0);
  expect(net.snapshots.incomplete).toBe(0);

  // Bravo, on a clean link, still sees alpha arrive where alpha is.
  await untilNet(bravo.page, "bravo's view to converge", (_, view) => {
    const remote = remoteNamed(view, "alpha");
    return remote !== undefined && horizontalDistance(remote.position, stopped.state.position) < 0.05;
  });
  expect(unexpectedErrors(alpha)).toEqual([]);
  expect(unexpectedErrors(bravo)).toEqual([]);
});

test("a misprediction is corrected by the server and smoothed, not snapped", async ({ browser }) => {
  const live = await start();
  const alpha = await join("alpha", live.url, browser);
  const home = await untilNet(alpha.page, "alpha settled", (state) => state.grounded && state.speed < 0.05);

  // Move the local character where the server never put it.
  const at = home.state.position;
  await teleport(alpha.page, at.x + 1.2, at.y, at.z);

  const corrected = await untilNet(alpha.page, "a correction", (_, net) => net.prediction.corrected >= 1);
  expect(corrected.net.prediction.worstError).toBeGreaterThan(1);
  // The server's word stands: the simulated character is back where it was.
  await untilNet(alpha.page, "back at the server's position", (state) => horizontalDistance(state.position, at) < 0.02);
  // The drawn character eases across rather than popping, and the easing ends.
  await untilNet(alpha.page, "the visual offset to decay", (_, net) => net.correctionOffset < 0.01);
  expect(unexpectedErrors(alpha)).toEqual([]);
});

test(`the room holds ${MAX_PLAYERS_PER_ROOM}; the next waits without hammering, then gets in`, async ({ browser }) => {
  const live = await start();
  for (let i = 1; i < MAX_PLAYERS_PER_ROOM; i++) headless.push(await HeadlessPlayer.join(`bot${i}`, live.url));
  const alpha = await join("alpha", live.url, browser);
  expect(live.players).toBe(MAX_PLAYERS_PER_ROOM);
  await untilNet(alpha.page, "the full roster", (_, net) => net.players.length === MAX_PLAYERS_PER_ROOM);

  // The ninth player goes through a relay that counts connection attempts.
  const counter = await NetConditioner.start({ target: live.url, oneWayDelayMs: 0, dropRate: 0, seed: 2 });
  conditioners.push(counter);
  const ninth = await openPage(browser, "ninth", counter.url);
  pages.push(ninth);
  await untilRunning(ninth.page);
  const banner = ninth.page.getByTestId("net-status");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("RoomFull");
  await expect(banner).toContainText(/retrying in [45] s/);
  // An observation window, not a timing assumption: a slower machine can only
  // make fewer attempts in it.
  await ninth.page.waitForTimeout(2500);
  expect(counter.stats.connections).toBe(1);

  // A slot opens; the waiting player takes it on its next attempt.
  headless.shift()?.leave();
  await ninth.page.waitForFunction(
    () =>
      (window as unknown as { __NULLPOINT__?: { inspect(): { net: { spawned: boolean } | null } } }).__NULLPOINT__?.inspect()
        .net?.spawned === true,
    undefined,
    { timeout: 20_000 },
  );
  expect(counter.stats.connections).toBeLessThanOrEqual(3);
  expect(live.players).toBe(MAX_PLAYERS_PER_ROOM);
  expect(unexpectedErrors(alpha)).toEqual([]);
});

test("a player who leaves disappears from everyone else", async ({ browser }) => {
  const live = await start();
  const alpha = await join("alpha", live.url, browser);
  const bravo = await join("bravo", live.url, browser);
  await untilNet(alpha.page, "alpha sees bravo", (_, net) => remoteNamed(net, "bravo")?.visible === true);

  await bravo.context.close();
  pages = pages.filter((joined) => joined !== bravo);

  const after = await untilNet(alpha.page, "bravo gone", (_, net) => remoteNamed(net, "bravo") === undefined);
  expect(after.net.players.map((player) => player.name)).toEqual(["alpha"]);
  expect(live.players).toBe(1);
  expect(unexpectedErrors(alpha)).toEqual([]);
});

interface TextureTraffic {
  freed: number;
  imagesUploaded: number;
}

/** Counts, from now on, the textures the page frees and the images it uploads. */
async function watchTextures(page: Page): Promise<void> {
  await page.evaluate(() => {
    const traffic: TextureTraffic = { freed: 0, imagesUploaded: 0 };
    Object.defineProperty(window, "__TEXTURES__", { value: traffic });
    const gl = WebGL2RenderingContext.prototype;
    const wrap = (name: "deleteTexture" | "texImage2D" | "texSubImage2D", count: (args: unknown[]) => void): void => {
      const original = gl[name] as (...args: unknown[]) => void;
      Object.defineProperty(gl, name, {
        value(this: WebGL2RenderingContext, ...args: unknown[]): void {
          count(args);
          original.apply(this, args);
        },
      });
    };
    const upload = (args: unknown[]): void => {
      if (args.some((arg) => arg instanceof ImageBitmap || arg instanceof HTMLImageElement)) traffic.imagesUploaded += 1;
    };
    wrap("deleteTexture", () => (traffic.freed += 1));
    wrap("texImage2D", upload);
    wrap("texSubImage2D", upload);
  });
}

async function textureTraffic(page: Page): Promise<TextureTraffic> {
  return page.evaluate(() => ({ ...(window as unknown as { __TEXTURES__: TextureTraffic }).__TEXTURES__ }));
}

test("players share one set of character textures, and leave nothing behind", async ({ browser }) => {
  const live = await start();
  const alpha = await join("alpha", live.url, browser);
  await frames(alpha.page, 10);
  const alone = (await netState(alpha.page)).state;

  const others = ["bravo", "charlie", "delta"];
  for (const name of others) headless.push(await HeadlessPlayer.join(name, live.url));
  await untilNet(alpha.page, "all three drawn", (_, net) =>
    others.every((name) => {
      const remote = remoteNamed(net, name);
      return remote?.visible === true && remote.hasModel;
    }),
  );
  await frames(alpha.page, 10);
  const together = (await netState(alpha.page)).state;

  // A player's own: the name tag and the skeleton's matrices. Not another
  // copy of the model's seven images.
  expect(together.textures - alone.textures, "textures three more players bring").toBeLessThanOrEqual(2 * others.length);

  // One leaves while two stay. Freeing a texture still in use would not show:
  // three.js would quietly upload it again. So the uploads are watched.
  await watchTextures(alpha.page);
  headless.shift()?.leave();
  await untilNet(alpha.page, "one gone", (_, net) => net.remotes.length === 2);
  await frames(alpha.page, 10);
  const { freed, imagesUploaded } = await textureTraffic(alpha.page);
  expect(freed, "textures freed with the one who left").toBeLessThanOrEqual(2);
  expect(imagesUploaded, "images uploaded again for those who stayed").toBe(0);

  for (const player of headless.splice(0)) player.leave();
  await untilNet(alpha.page, "alone again", (_, net) => net.remotes.length === 0);
  await frames(alpha.page, 10);
  const after = (await netState(alpha.page)).state;
  expect(after.textures, "textures held once they have left").toBeLessThanOrEqual(alone.textures);
  expect(after.geometries, "geometries held once they have left").toBeLessThanOrEqual(alone.geometries);
  // And what is left still draws the one who stayed.
  expect(after.characterSource).toBe("GLB");
  expect(unexpectedErrors(alpha)).toEqual([]);
});

/**
 * Chrome freezes a tab that has been in the background for five minutes: no
 * script, no timers, no frames, and what arrives waits until it thaws. Long
 * frozen, it falls silent past the server's idle timeout.
 *
 * The page is halted in the debugger rather than frozen through its lifecycle
 * state, because Chrome freezes only a hidden page and a Playwright page is
 * always visible: `Page.setWebLifecycleState` is accepted and its timers run
 * on. Halted, the page is what the server sees of a frozen one. The real
 * freeze, and the throttled background tab before it, were checked by hand in
 * a real browser (`PROJECT_STATUS.md`).
 */
test("a page that stops running, as a frozen tab does, comes back as the same player, where it stood", async ({
  browser,
}) => {
  const live = await start();
  const alpha = await join("alpha", live.url, browser);
  const bravo = await join("bravo", live.url, browser);
  await untilNet(bravo.page, "bravo sees alpha", (_, net) => remoteNamed(net, "alpha")?.visible === true);

  const from = (await netState(alpha.page)).state.position;
  await alpha.page.keyboard.down("w");
  await untilNet(alpha.page, "alpha to run 2 m", (state) => horizontalDistance(state.position, from) > 2);
  await alpha.page.keyboard.up("w");
  const stood = await untilNet(alpha.page, "alpha to stop", (state) => state.speed < 0.05);
  expect(horizontalDistance(stood.state.position, from)).toBeGreaterThan(2);

  const cdp = await alpha.context.newCDPSession(alpha.page);
  await cdp.send("Debugger.enable");
  const halted = new Promise((resolve) => cdp.once("Debugger.paused", resolve));
  await cdp.send("Debugger.pause");
  await halted;
  // Waits on the server's state, with a ceiling — not for a duration.
  await expect.poll(() => live.suspended, { timeout: 60_000, message: "the server to suspend alpha" }).toBe(1);
  expect(live.players).toBe(2);
  expect(remoteNamed((await netState(bravo.page)).net, "alpha")).toBeDefined();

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
  await alpha.page.evaluate(() => {
    (window as unknown as { __NULLPOINT__: { hideOverlay(): void } }).__NULLPOINT__.hideOverlay();
  });
  const back = await netState(alpha.page);
  expect(back.net.playerId).toBe(stood.net.playerId);
  expect(horizontalDistance(back.state.position, stood.state.position)).toBeLessThan(0.05);
  expect(Math.abs(back.state.position.y - stood.state.position.y)).toBeLessThan(0.05);
  expect(live.suspended).toBe(0);
  expect(live.players).toBe(2);
  // Bravo never saw alpha go.
  const seen = await untilNet(bravo.page, "bravo still sees alpha", (_, net) => remoteNamed(net, "alpha")?.visible === true);
  expect(seen.net.players.map((player) => player.name).sort()).toEqual(["alpha", "bravo"]);

  // And alpha plays on from there.
  await alpha.page.keyboard.down("w");
  await untilNet(alpha.page, "alpha to run again", (state) => horizontalDistance(state.position, back.state.position) > 2);
  await alpha.page.keyboard.up("w");
  await untilNet(bravo.page, "bravo to see alpha run again", (_, net) => {
    const remote = remoteNamed(net, "alpha");
    return remote !== undefined && horizontalDistance(remote.position, back.state.position) > 1.5;
  });
  expect(unexpectedErrors(alpha, true)).toEqual([]);
  expect(unexpectedErrors(bravo)).toEqual([]);
});

test("the client reconnects when the server restarts, and plays on", async ({ browser }) => {
  const live = await start();
  const port = live.port;
  const alpha = await join("alpha", live.url, browser);

  await live.stop();
  server = null;
  await untilNet(alpha.page, "the loss to be noticed", (_, net) => net.status === "reconnecting");
  await expect(alpha.page.getByTestId("net-status")).toContainText("reconnecting");

  const restarted = await LocalServer.start(port);
  server = restarted;
  const back = await untilNet(alpha.page, "the reconnect", (_, net) => net.status === "connected" && net.spawned);
  expect(back.net.connections).toBe(2);
  await expect(alpha.page.getByTestId("net-status")).toBeHidden();

  // A working session again, not just a connected one.
  const from = back.state.position;
  await alpha.page.keyboard.down("w");
  await untilNet(alpha.page, "movement after reconnecting", (state) => horizontalDistance(state.position, from) > 2);
  await alpha.page.keyboard.up("w");
  // The client's counts run across sessions; only this one's are the new server's.
  expectOnlyExplainedCorrections((await netState(alpha.page)).net, restarted, back.net.prediction.corrected);
  // A refused attempt while the server was down is logged by the browser itself.
  expect(unexpectedErrors(alpha, true)).toEqual([]);
});

test("a hostile display name is shown as text and never interpreted", async ({ browser }) => {
  const live = await start();
  const hostile = "<img src=x onerror=__xss=1>";
  const alpha = await join("alpha", live.url, browser);
  await join(hostile, live.url, browser);

  const seen = await untilNet(alpha.page, "the hostile player", (_, net) => net.remotes.length === 1 && net.remotes[0]?.visible === true);
  // The name tag carries the literal characters.
  expect(seen.net.remotes[0]?.name).toBe(hostile);

  await alpha.page.keyboard.press("F4");
  const panel = alpha.page.getByTestId("netgraph");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(hostile);
  // Shown, not parsed: no element was created, and its handler never ran.
  expect(await panel.locator("img").count()).toBe(0);
  expect(await alpha.page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss)).toBeUndefined();
  expect(unexpectedErrors(alpha)).toEqual([]);
});
