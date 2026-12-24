import * as THREE from "three";

import { AnimationController } from "../../../packages/client/src/character/AnimationController.ts";
import { FootGrounding } from "../../../packages/client/src/character/footGrounding.ts";
import { TorsoPose } from "../../../packages/client/src/character/torsoPose.ts";
import { WeaponHold } from "../../../packages/client/src/character/weaponHold.ts";
import { WeaponPose } from "../../../packages/client/src/character/weaponPose.ts";
import { Game } from "../../../packages/client/src/core/Game.ts";
import { NetworkPlay } from "../../../packages/client/src/core/NetworkPlay.ts";
import { Player } from "../../../packages/client/src/entities/Player.ts";
import { RemotePlayer } from "../../../packages/client/src/entities/RemotePlayer.ts";
import { EntityInterpolator } from "../../../packages/client/src/net/Interpolator.ts";
import { Renderer } from "../../../packages/client/src/render/Renderer.ts";

/**
 * Loaded ahead of the game in the profiler's own bundle: wraps the methods to
 * be measured and leaves the source alone. A part's own time is without the
 * wrapped parts it calls.
 */

export interface Part {
  calls: number;
  totalMs: number;
  ownMs: number;
  /** Local matrices worked out while it was the innermost part; counted in "count" mode only. */
  matrices: number;
}

const parts = new Map<string, Part>();
const running: { label: string; part: Part; started: number; inner: number }[] = [];

function partOf(label: string): Part {
  let part = parts.get(label);
  if (part === undefined) {
    part = { calls: 0, totalMs: 0, ownMs: 0, matrices: 0 };
    parts.set(label, part);
  }
  return part;
}

type Method = (this: unknown, ...args: unknown[]) => unknown;

function wrap(owner: object, name: string, label: string): void {
  const methods = owner as Record<string, Method>;
  const original = methods[name];
  if (typeof original !== "function") throw new Error(`no ${name} to measure`);
  methods[name] = function (this: unknown, ...args: unknown[]): unknown {
    const entry = { label, part: partOf(label), started: performance.now(), inner: 0 };
    running.push(entry);
    try {
      return original.apply(this, args);
    } finally {
      const took = performance.now() - entry.started;
      running.pop();
      entry.part.calls += 1;
      entry.part.totalMs += took;
      entry.part.ownMs += took - entry.inner;
      const outer = running[running.length - 1];
      if (outer !== undefined) outer.inner += took;
    }
  };
}

function wrapAll(): void {
  wrap(Game.prototype, "fixedUpdate", "game tick");
  wrap(Game.prototype, "render", "frame");
  wrap(NetworkPlay.prototype, "frame", "network play");
  wrap(Player.prototype, "render", "local player");
  wrap(RemotePlayer.prototype, "update", "remote player");
  wrap(EntityInterpolator.prototype, "sample", "interpolation");
  wrap(AnimationController.prototype, "update", "clip mixer");
  wrap(FootGrounding.prototype, "update", "foot grounding");
  wrap(WeaponPose.prototype, "apply", "weapon placing");
  wrap(TorsoPose.prototype, "apply", "torso");
  wrap(WeaponHold.prototype, "solve", "arm solve");
  wrap(Renderer.prototype, "render", "three.js render");
  // The scene's own pass over every object, and the bone matrices for the card.
  const scene = THREE.Scene.prototype;
  scene.updateMatrixWorld = function (force?: boolean): void {
    THREE.Object3D.prototype.updateMatrixWorld.call(this, force);
  };
  wrap(scene, "updateMatrixWorld", "scene matrices");
  wrap(THREE.Skeleton.prototype, "update", "skeleton for card");
}

function countMatrices(): void {
  const prototype = THREE.Object3D.prototype;
  const original = prototype.updateMatrix;
  prototype.updateMatrix = function (this: THREE.Object3D): void {
    const inside = running[running.length - 1];
    if (inside !== undefined) inside.part.matrices += 1;
    original.call(this);
  };
}

const asked = new URLSearchParams(window.location.search);
const mode = asked.get("probe");
if (mode === "time" || mode === "count") wrapAll();
if (mode === "count") countMatrices();

const probe = {
  reset(): void {
    parts.clear();
  },
  read: (): [string, Part][] => [...parts],
};
export type Probe = typeof probe;
Object.assign(window, { poseProbe: probe });
