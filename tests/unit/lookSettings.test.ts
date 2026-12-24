import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_LOOK_SETTINGS,
  LOOK_SCALE_MAX,
  LOOK_SCALE_MIN,
  LOOK_SETTINGS_KEY,
  LookSettingsStore,
  parseLookSettings,
  type SettingsStorage,
} from "../../packages/client/src/settings/lookSettings.ts";

/** An in-memory `localStorage`, optionally refusing to work as some browsers do. */
class MemoryStorage implements SettingsStorage {
  readonly values = new Map<string, string>();
  failReads = false;
  failWrites = false;

  getItem(key: string): string | null {
    if (this.failReads) throw new Error("storage is unavailable");
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error("quota exceeded");
    this.values.set(key, value);
  }
}

describe("look settings", () => {
  it("defaults to a scale of 1 on both axes", () => {
    assert.deepEqual(DEFAULT_LOOK_SETTINGS, { horizontal: 1, vertical: 1 });
    assert.deepEqual(parseLookSettings(null), DEFAULT_LOOK_SETTINGS);
  });

  it("falls back to the defaults for anything it cannot read", () => {
    for (const raw of ["", "not json", "[]", "null", "42", '{"horizontal":"fast"}', '{"vertical":null}']) {
      assert.deepEqual(parseLookSettings(raw), DEFAULT_LOOK_SETTINGS, raw);
    }
  });

  it("keeps each axis independently, falling back only for the one that is bad", () => {
    assert.deepEqual(parseLookSettings('{"horizontal":0.5,"vertical":"x"}'), { horizontal: 0.5, vertical: 1 });
    assert.deepEqual(parseLookSettings('{"horizontal":0.5,"vertical":2}'), { horizontal: 0.5, vertical: 2 });
  });

  it("clamps to the allowed range and rejects non-finite values", () => {
    assert.deepEqual(parseLookSettings('{"horizontal":100,"vertical":0}'), { horizontal: LOOK_SCALE_MAX, vertical: LOOK_SCALE_MIN });
    assert.deepEqual(parseLookSettings('{"horizontal":-3,"vertical":1e999}'), { horizontal: LOOK_SCALE_MIN, vertical: 1 });
  });

  it("rounds to the slider's step", () => {
    assert.deepEqual(parseLookSettings('{"horizontal":0.523,"vertical":1.976}'), { horizontal: 0.5, vertical: 2 });
  });

  it("persists across sessions", () => {
    const storage = new MemoryStorage();
    new LookSettingsStore(storage).save({ horizontal: 0.75, vertical: 1.5 });
    assert.ok(storage.values.has(LOOK_SETTINGS_KEY));
    // A later session reads it back.
    assert.deepEqual(new LookSettingsStore(storage).load(), { horizontal: 0.75, vertical: 1.5 });
  });

  it("works without storage, and survives storage that throws", () => {
    assert.deepEqual(new LookSettingsStore(null).load(), DEFAULT_LOOK_SETTINGS);
    new LookSettingsStore(null).save({ horizontal: 2, vertical: 2 });

    const broken = new MemoryStorage();
    broken.failReads = true;
    broken.failWrites = true;
    const store = new LookSettingsStore(broken);
    assert.deepEqual(store.load(), DEFAULT_LOOK_SETTINGS);
    store.save({ horizontal: 2, vertical: 2 });
  });

  it("stores what it was given only after clamping it", () => {
    const storage = new MemoryStorage();
    const saved = new LookSettingsStore(storage).save({ horizontal: 9, vertical: Number.NaN });
    assert.deepEqual(saved, { horizontal: LOOK_SCALE_MAX, vertical: 1 });
    assert.deepEqual(new LookSettingsStore(storage).load(), saved);
  });
});
