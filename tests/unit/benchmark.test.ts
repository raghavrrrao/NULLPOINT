import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PageReport } from "../../packages/client/src/benchmark/report.ts";
import { formatReport, type Machine, type ScenarioResult } from "../../tools/benchmark/report.ts";
import { shotFault, tallyShots } from "../../tools/benchmark/shots.ts";
import { distribution, frameRate } from "../../tools/benchmark/stats.ts";
import { parseGpuLine } from "../../tools/benchmark/SystemSampler.ts";

describe("benchmark statistics", () => {
  it("reads percentiles off the samples, in whatever order they came", () => {
    const samples = Array.from({ length: 100 }, (_, i) => 100 - i);
    assert.deepEqual(distribution(samples), { count: 100, mean: 50.5, p50: 50, p95: 95, p99: 99, max: 100 });
    assert.deepEqual(distribution([7]), { count: 1, mean: 7, p50: 7, p95: 7, p99: 7, max: 7 });
  });

  it("has no figures for no samples, rather than zeros", () => {
    assert.equal(distribution([]), null);
    assert.equal(frameRate([]), null);
  });

  it("averages the rate over time, so slow frames weigh what they last", () => {
    // 99 frames at 10 ms and one at 1010: 100 frames in 2 s, whatever the mean of the rates says.
    const rate = frameRate([...Array.from({ length: 99 }, () => 10), 1010]);
    assert.equal(rate?.average, 50);
    assert.ok(Math.abs((rate?.onePercentLow ?? 0) - 1000 / 1010) < 1e-9);
    assert.equal(rate?.over60Hz, 0.01);
  });

  it("does not count timer jitter as a missed frame", () => {
    const rate = frameRate([16.6, 16.7, 16.8, 33.3, 33.4, 50]);
    assert.equal(rate?.over60Hz, 0.5);
    assert.equal(rate?.over30Hz, 1 / 6);
  });

  it("reads nvidia-smi, and keeps what it does not report as unknown", () => {
    assert.deepEqual(parseGpuLine("37, 812, 1485, 61"), { gpuPercent: 37, memoryUsedMiB: 812, clockMHz: 1485, temperatureC: 61 });
    assert.deepEqual(parseGpuLine("[N/A], 812, [Not Supported], 61"), {
      gpuPercent: null,
      memoryUsedMiB: 812,
      clockMHz: null,
      temperatureC: 61,
    });
  });
});

describe("benchmark report", () => {
  const machine: Machine = { cpu: "cpu", logicalProcessors: 8, memoryGiB: 8, os: "os", memoryUsedBeforeBytes: 0 };
  function result(gpu: string, invalid: string | null = null): ScenarioResult {
    const page: PageReport = {
      players: 1,
      seconds: 60,
      shooting: false,
      invalid,
      environment: { userAgent: "browser", gpu, viewport: "1x1", drawingBuffer: "1x1", devicePixelRatio: 1 },
      frameMs: [10, 10],
      scriptMs: [1, 1],
      gpuMs: [],
      calculationMs: [0.25],
      shots: null,
      scene: [{ drawCalls: 5, triangles: 6, geometries: 7, textures: 8, marks: 9, heapBytes: null }],
    };
    return { page, shots: null, system: [], gpu: [] };
  }

  it("marks a software-rendered run as no measurement of a graphics card", () => {
    const software = formatReport([result("ANGLE (Google, Vulkan (SwiftShader Device), SwiftShader driver)")], machine, "now", "abc");
    assert.match(software, /Software-rendered/);
    assert.doesNotMatch(formatReport([result("ANGLE (NVIDIA GeForce GTX 1650 Direct3D11)")], machine, "now", "abc"), /Software-rendered/);
  });

  it("says when a run is not valid, and which figures are missing", () => {
    const text = formatReport([result("NVIDIA", "the window was hidden")], machine, "now", "abc");
    assert.match(text, /not valid\*\* — the window was hidden/);
    assert.match(text, /GPU time.*not available/);
    assert.match(text, /FPS, average \| 100\.0/);
  });
});

describe("the benchmark's count of shots", () => {
  const witness = (playerId: number, seen: Record<number, number>) => ({
    playerId,
    seen: new Map(Object.entries(seen).map(([id, count]) => [Number(id), count])),
  });
  const page = { playerId: 3, fired: 40, others: [{ playerId: 1, shown: 41 }, { playerId: 2, shown: 39 }] };

  it("is by player, from those who were told of each", () => {
    const tally = tallyShots(page, [witness(1, { 2: 39, 3: 40 }), witness(2, { 1: 41, 3: 40 })], 120);
    assert.deepEqual(tally.players, [
      { playerId: 3, server: 40, page: 40 },
      { playerId: 1, server: 41, page: 41 },
      { playerId: 2, server: 39, page: 39 },
    ]);
    assert.equal(shotFault(tally, 3), null);
  });

  it("is what is left of the total where nobody else saw", () => {
    const two = { playerId: 3, fired: 40, others: [{ playerId: 1, shown: 41 }] };
    assert.equal(shotFault(tallyShots(two, [witness(1, { 3: 40 })], 81), 2), null);
    assert.equal(shotFault(tallyShots({ playerId: 3, fired: 5, others: [] }, [], 5), 1), null);
  });

  it("refuses a run where the page's player never fired, as every one before 2026-12-24", () => {
    const idle = tallyShots({ ...page, fired: 0 }, [witness(1, { 2: 39 }), witness(2, { 1: 41 })], 80);
    assert.match(shotFault(idle, 3) ?? "", /1 of the 3 players never fired|told of/);
  });

  it("refuses a run whose counts disagree, or where someone hardly fired", () => {
    const seen = [witness(1, { 2: 39, 3: 40 }), witness(2, { 1: 41, 3: 40 })];
    assert.match(shotFault(tallyShots({ ...page, fired: 41 }, seen, 120), 3) ?? "", /player 3 fired 40 shots and the page had 41/);
    assert.match(shotFault(tallyShots(page, seen, 121), 3) ?? "", /resolved 121/);
    assert.match(shotFault(tallyShots(page, seen, 120), 4) ?? "", /3 of the 4/);
    const few = { ...page, fired: 4 };
    assert.match(shotFault(tallyShots(few, [witness(1, { 2: 39, 3: 4 }), witness(2, { 1: 41, 3: 4 })], 84), 3) ?? "", /only 4/);
  });
});
