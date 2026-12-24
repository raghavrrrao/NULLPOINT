import { createLogger } from "@nullpoint/shared";

const log = createLogger("settings");

/**
 * Mouse-look sensitivity, per axis, as a scale on the default
 * (`CAMERA_CONFIG.sensitivity`, radians per pixel). 1 is the default; 0.5 turns
 * half as far for the same mouse movement.
 */
export interface LookSettings {
  readonly horizontal: number;
  readonly vertical: number;
}

export const DEFAULT_LOOK_SETTINGS: LookSettings = { horizontal: 1, vertical: 1 };
export const LOOK_SCALE_MIN = 0.1;
export const LOOK_SCALE_MAX = 3;
export const LOOK_SCALE_STEP = 0.05;

/** Versioned, so a future change of meaning cannot misread an old value. */
export const LOOK_SETTINGS_KEY = "nullpoint.look.v1";

/** The part of `Storage` this needs, so a test can supply its own. */
export interface SettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Clamped to the allowed range and rounded to the slider's step; `fallback` when not a finite number. */
export function normaliseLookScale(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(LOOK_SCALE_MAX, Math.max(LOOK_SCALE_MIN, value));
  // Rounded in whole steps, then cleaned of binary-fraction noise (0.15000000000000002).
  return Number((Math.round(clamped / LOOK_SCALE_STEP) * LOOK_SCALE_STEP).toFixed(2));
}

/** Reads stored settings. Anything unreadable falls back to the default, axis by axis. */
export function parseLookSettings(raw: string | null): LookSettings {
  if (raw === null || raw === "") return DEFAULT_LOOK_SETTINGS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_LOOK_SETTINGS;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return DEFAULT_LOOK_SETTINGS;
  const record = parsed as Record<string, unknown>;
  return {
    horizontal: normaliseLookScale(record["horizontal"], DEFAULT_LOOK_SETTINGS.horizontal),
    vertical: normaliseLookScale(record["vertical"], DEFAULT_LOOK_SETTINGS.vertical),
  };
}

/**
 * Keeps the look settings between sessions.
 *
 * Storage can be missing or can throw — a private window, a full quota, a
 * blocked origin — and a setting that cannot be saved must never stop the game,
 * so every failure falls back to the defaults or to not saving.
 */
export class LookSettingsStore {
  private readonly storage: SettingsStorage | null;

  constructor(storage: SettingsStorage | null) {
    this.storage = storage;
  }

  load(): LookSettings {
    if (this.storage === null) return DEFAULT_LOOK_SETTINGS;
    try {
      return parseLookSettings(this.storage.getItem(LOOK_SETTINGS_KEY));
    } catch (error) {
      log.warn("look settings could not be read; using the defaults", error);
      return DEFAULT_LOOK_SETTINGS;
    }
  }

  /** Saves the settings, normalised, and returns what was saved. */
  save(settings: LookSettings): LookSettings {
    const normalised: LookSettings = {
      horizontal: normaliseLookScale(settings.horizontal, DEFAULT_LOOK_SETTINGS.horizontal),
      vertical: normaliseLookScale(settings.vertical, DEFAULT_LOOK_SETTINGS.vertical),
    };
    if (this.storage === null) return normalised;
    try {
      this.storage.setItem(LOOK_SETTINGS_KEY, JSON.stringify(normalised));
    } catch (error) {
      log.warn("look settings could not be saved", error);
    }
    return normalised;
  }
}
