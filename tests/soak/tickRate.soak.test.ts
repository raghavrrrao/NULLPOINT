import assert from "node:assert/strict";
import { it } from "node:test";
import { WebSocket } from "ws";

import {
  ClientMessageType,
  MAP01_GAMEPLAY,
  PROTOCOL_VERSION,
  SIM_HZ,
  createLogger,
  encodeClientMessage,
} from "../../packages/shared/src/index.ts";
import { GameServer } from "../../packages/server/src/net/gameServer.ts";
import type { HealthReport } from "../../packages/server/src/net/health.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";

/**
 * Phase 3 exit criterion: "the tick loop holds SIM_HZ ±1 Hz over 60 seconds
 * under an idle load" — measured on **real** timers and the real monotonic clock.
 *
 * This is the one test that deliberately depends on wall-clock time, because
 * the property *is* a real-time one: it asks whether Node's timers on this
 * machine wake the loop often enough. The same property is proven as logic,
 * with an injected clock, in `tests/unit/tickLoop.test.ts`. Kept out of the
 * regular suites (`CLAUDE.md` §9) and run with `npm run test:soak`.
 *
 * "Idle load": one connected player that sends nothing but a keep-alive ping,
 * so the loop is also simulating a body and broadcasting snapshots.
 */

const log = createLogger("soak");

const DURATION_MS = 60_000;
const SAMPLE_MS = 1_000;

it(`holds ${SIM_HZ} Hz ±1 for 60 s on real timers`, { timeout: DURATION_MS + 30_000 }, async () => {
  await initPhysics();
  const world = new ServerWorld(MAP01_GAMEPLAY);
  const server = new GameServer(world, { port: 0, devAuth: true });
  const port = await server.ready();
  server.start();

  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  socket.send(encodeClientMessage({ type: ClientMessageType.Hello, protocolVersion: PROTOCOL_VERSION, idToken: "soak" }), {
    binary: true,
  });
  const keepAlive = setInterval(() => {
    socket.send(encodeClientMessage({ type: ClientMessageType.Ping, clientTimeMs: 0 }), { binary: true });
  }, 2_000);

  // Let the first measurement window complete before sampling.
  await new Promise((resolve) => setTimeout(resolve, 1_500));

  const startTick = server.diagnostics.tick;
  const startMs = performance.now();
  const samples: number[] = [];

  while (performance.now() - startMs < DURATION_MS) {
    await new Promise((resolve) => setTimeout(resolve, SAMPLE_MS));
    const report = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as HealthReport;
    samples.push(report.measuredTickHz);
  }

  const elapsedMs = performance.now() - startMs;
  const ticks = server.diagnostics.tick - startTick;
  const averageHz = (ticks * 1000) / elapsedMs;
  const final = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as HealthReport;

  clearInterval(keepAlive);
  socket.close();
  await server.stop();
  world.dispose();

  const worst = samples.reduce((w, hz) => (Math.abs(hz - SIM_HZ) > Math.abs(w - SIM_HZ) ? hz : w), SIM_HZ);
  // Reported whatever the outcome, so a pass carries its evidence with it.
  log.info(
    `${ticks} ticks in ${(elapsedMs / 1000).toFixed(3)} s = ${averageHz.toFixed(3)} Hz average; ` +
      `${samples.length} health samples, ${Math.min(...samples).toFixed(2)}–${Math.max(...samples).toFixed(2)} Hz ` +
      `(worst ${worst.toFixed(2)}); worst tick ${final.worstTickMs.toFixed(2)} ms; dropped ${final.droppedMs.toFixed(1)} ms`,
  );

  assert.ok(Math.abs(averageHz - SIM_HZ) <= 1, `averaged ${averageHz.toFixed(3)} Hz over 60 s`);
  for (const hz of samples) assert.ok(Math.abs(hz - SIM_HZ) <= 1, `a 1 s window measured ${hz.toFixed(3)} Hz`);
  assert.equal(final.droppedMs, 0, "an idle server should never need to drop time");
});
