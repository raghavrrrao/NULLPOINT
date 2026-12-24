import { expect, test, type Page } from "@playwright/test";

import { HITBOX_CONFIG } from "../../packages/shared/src/index.ts";
import { engagePointerLock, expectEventually, frames, snapshot, startGame } from "./helpers.ts";

/**
 * Assumption A-16 (`PROJECT.md`): the hit volumes fit the character as it is
 * drawn.
 *
 * Measured on the local player, who is drawn with the same model and poses as
 * everyone else — standing, aiming and crouched. In each pose:
 * - the head sphere's centre is within 4 cm of the head mesh's centre, measured
 *   in the body's frame (height, ahead, to the right);
 * - the top of the head mesh is within 5 cm of the sphere's top;
 * - the neck, hips, spine and chest lie inside the body capsule, and the neck
 *   inside the head sphere or the capsule, so there is no gap between them.
 * Then the Shift+F3 view: off until asked for, and drawn where the player
 * stands.
 */

interface BodyPoint {
  readonly up: number;
  readonly forward: number;
  readonly right: number;
}

interface BodyLandmarks {
  readonly headCentre: BodyPoint;
  readonly headTop: number;
  readonly neck: BodyPoint;
  readonly chest: BodyPoint;
  readonly spine: BodyPoint;
  readonly hips: BodyPoint;
}

/** How far the head sphere's centre may sit from the head mesh's, m. */
const HEAD_CENTRE_TOLERANCE = 0.04;
/** How far the top of the head may sit from the top of the head sphere, m. */
const HEAD_TOP_TOLERANCE = 0.05;

async function landmarks(page: Page): Promise<BodyLandmarks> {
  const measured = await page.evaluate(() =>
    (window as unknown as { __NULLPOINT__: { bodyLandmarks(): BodyLandmarks | null } }).__NULLPOINT__.bodyLandmarks(),
  );
  if (measured === null) throw new Error("no rigged character to measure");
  return measured;
}

/** Distance from a joint to the capsule's centre line, which runs vertically from `bottom` to `top`. */
function fromCentreLine(point: BodyPoint, bottom: number, top: number): number {
  const along = Math.min(Math.max(point.up, bottom), top);
  return Math.hypot(point.forward, point.right, point.up - along);
}

function expectFits(body: BodyLandmarks, crouched: boolean, pose: string): void {
  const config = HITBOX_CONFIG;
  const headHeight = crouched ? config.crouchHeadHeight : config.headHeight;
  const headForward = crouched ? config.crouchHeadForward : config.headForward;
  const bodyTop = crouched ? config.crouchBodyTop : config.bodyTop;
  const measured = `${pose}: ${JSON.stringify(body)}`;
  test.info().annotations.push({ type: "hit volume fit", description: measured });

  const centre = body.headCentre;
  const fromHead = (point: BodyPoint): number => Math.hypot(point.forward - headForward, point.right, point.up - headHeight);
  expect.soft(fromHead(centre), `head sphere centred on the head — ${measured}`).toBeLessThanOrEqual(HEAD_CENTRE_TOLERANCE);
  expect.soft(Math.abs(body.headTop - (headHeight + config.headRadius)), `top of the head at the sphere's top — ${measured}`).toBeLessThanOrEqual(
    HEAD_TOP_TOLERANCE,
  );
  for (const [name, joint] of [
    ["hips", body.hips],
    ["spine", body.spine],
    ["chest", body.chest],
  ] as const) {
    expect.soft(fromCentreLine(joint, config.bodyBottom, bodyTop), `${name} inside the body capsule — ${measured}`).toBeLessThanOrEqual(
      config.bodyRadius,
    );
  }
  const neckGap = Math.min(fromHead(body.neck) - config.headRadius, fromCentreLine(body.neck, config.bodyBottom, bodyTop) - config.bodyRadius);
  expect.soft(neckGap, `neck inside the head sphere or the body capsule — ${measured}`).toBeLessThanOrEqual(0);
}

test.describe("hit volumes (A-16)", () => {
  test("fit the character standing, aiming, crouched, and crouched aiming", async ({ page }) => {
    await startGame(page);
    await expectEventually(page, "standing idle", (s) => s.animationClip === "IDLE", 240);
    await frames(page, 60);
    expectFits(await landmarks(page), false, "standing");

    expect(await engagePointerLock(page), "pointer lock for the aim button").toBe(true);
    await page.mouse.down({ button: "right" });
    await expectEventually(page, "fully aimed", (s) => s.poseAimBlend > 0.99, 240);
    await frames(page, 10);
    expectFits(await landmarks(page), false, "aiming");
    await page.mouse.up({ button: "right" });

    await page.keyboard.down("c");
    await expectEventually(page, "crouched idle", (s) => s.crouching && s.animationClip === "CROUCH_IDLE", 240);
    await frames(page, 60);
    expectFits(await landmarks(page), true, "crouched");

    await page.mouse.down({ button: "right" });
    await expectEventually(page, "crouched, fully aimed", (s) => s.crouching && s.poseAimBlend > 0.99, 240);
    await frames(page, 10);
    expectFits(await landmarks(page), true, "crouched aiming");
    await page.mouse.up({ button: "right" });
    await page.keyboard.up("c");
  });

  test("follow the head into the run and the sprint", async ({ page }) => {
    // The run and sprint clips lower the head and lean it into the stride, and
    // the volumes follow by gait (A-16). Sampled every frame against the volumes
    // the Shift+F3 view places — by the server's own functions — counting only
    // frames drawn in the gait under test, so a wall ahead cannot skew it.
    await startGame(page);
    await frames(page, 30);
    await page.keyboard.press("Shift+F3");
    for (const [gait, keys] of [
      ["RUN", ["w"]],
      ["SPRINT", ["Shift", "w"]],
    ] as const) {
      for (const key of keys) await page.keyboard.down(key);
      await expectEventually(page, `the ${gait} clip`, (s) => s.animationClip === gait, 240);
      const deviations = await page.evaluate(
        (clip) =>
          new Promise<number[]>((resolve) => {
            const hooks = (window as unknown as {
              __NULLPOINT__: {
                bodyLandmarks(): BodyLandmarks | null;
                inspect(): { animationClip: string; hitboxes: { volumes: Array<{ x: number; y: number; z: number; yaw: number; head: { x: number; y: number; z: number } }> } };
              };
            }).__NULLPOINT__;
            const found: number[] = [];
            const end = performance.now() + 2000;
            const tick = (): void => {
              const body = hooks.bodyLandmarks();
              const state = hooks.inspect();
              const volume = state.hitboxes.volumes[0];
              if (body !== null && volume !== undefined && state.animationClip === clip) {
                // The volume's head, in the body's frame.
                const dx = volume.head.x - volume.x;
                const dz = volume.head.z - volume.z;
                const ahead = -dx * Math.sin(volume.yaw) - dz * Math.cos(volume.yaw);
                const right = dx * Math.cos(volume.yaw) - dz * Math.sin(volume.yaw);
                const centre = body.headCentre;
                found.push(Math.hypot(centre.up - (volume.head.y - volume.y), centre.forward - ahead, centre.right - right));
              }
              if (performance.now() < end) requestAnimationFrame(tick);
              else resolve(found);
            };
            requestAnimationFrame(tick);
          }),
        gait,
      );
      for (const key of [...keys].reverse()) await page.keyboard.up(key);
      await expectEventually(page, "standing again", (s) => s.speed < 0.05, 240);

      const sorted = [...deviations].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
      const worst = sorted[sorted.length - 1] ?? Number.NaN;
      const measured = `${gait}: ${sorted.length} frames, head off its sphere's centre by ${(median * 100).toFixed(1)} cm median, ${(worst * 100).toFixed(1)} cm worst`;
      test.info().annotations.push({ type: "hit volume fit in motion", description: measured });
      expect(sorted.length, measured).toBeGreaterThanOrEqual(5);
      // The head bobs a few centimetres about the median the volumes follow.
      expect.soft(median, measured).toBeLessThanOrEqual(HEAD_CENTRE_TOLERANCE);
    }
  });
  test("are drawn on Shift+F3, where the player stands, until it is pressed again", async ({ page }) => {
    await startGame(page);
    await frames(page, 10);
    expect((await snapshot(page)).hitboxes.shown, "off until asked for").toBe(0);

    await page.keyboard.press("Shift+F3");
    await frames(page, 2);
    const standing = await snapshot(page);
    expect(standing.hitboxes.shown).toBe(1);
    const [volume] = standing.hitboxes.volumes;
    expect(volume?.crouched).toBe(false);
    expect(Math.hypot((volume?.x ?? 0) - standing.position.x, (volume?.z ?? 0) - standing.position.z)).toBeLessThan(1e-3);
    expect(Math.abs((volume?.y ?? 0) - standing.position.y)).toBeLessThan(1e-3);
    expect(Math.abs((volume?.yaw ?? Number.NaN) - standing.yaw), "turned with the body").toBeLessThan(1e-3);

    await page.keyboard.down("c");
    await expectEventually(page, "crouched", (s) => s.crouching, 240);
    await frames(page, 2);
    expect((await snapshot(page)).hitboxes.volumes[0]?.crouched, "the crouched volumes").toBe(true);
    await page.keyboard.up("c");

    await page.keyboard.press("Shift+F3");
    await frames(page, 2);
    expect((await snapshot(page)).hitboxes.shown).toBe(0);
  });
});
