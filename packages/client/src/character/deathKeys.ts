import type { PoseKey } from "./retarget.ts";
import { BoneName } from "./rig.ts";

/**
 * The poses a killed character passes through, authored as the locomotion clips
 * are: character-space rotations, radians, +X swinging a hanging limb forward
 * and tipping the spine and head back (`clips.ts`).
 *
 * The right arm is absent: it stays on the rifle, which is laid on the floor
 * beside the body (`deathPose.ts`).
 */

export interface DeathKey {
  /** Seconds after the death. Before the first key the body leaves the pose it was killed in. */
  readonly at: number;
  readonly rotations: Readonly<Partial<Record<BoneName, PoseKey>>>;
}

/** Struck from the front or a side: thrown back, knees gone, flat on the back with one knee fallen out. */
export const ON_THE_BACK: readonly DeathKey[] = [
  {
    at: 0.13,
    rotations: {
      [BoneName.Spine]: [0.22, 0, 0.05],
      [BoneName.Chest]: [0.12, 0, 0],
      [BoneName.Head]: [-0.3, 0, 0],
      [BoneName.ArmL]: [0.9, 0, -0.5],
      [BoneName.ForearmL]: [0.7, 0, 0],
      [BoneName.ThighL]: [0.4, 0, -0.06],
      [BoneName.ShinL]: [-0.75, 0, 0],
      [BoneName.FootL]: [0.3, 0, 0],
      [BoneName.ThighR]: [0.55, 0, 0.08],
      [BoneName.ShinR]: [-0.95, 0, 0],
      [BoneName.FootR]: [0.35, 0, 0],
    },
  },
  {
    at: 0.42,
    rotations: {
      [BoneName.Spine]: [-0.2, 0, 0.08],
      [BoneName.Chest]: [-0.1, 0, 0],
      [BoneName.Head]: [-0.35, 0.1, 0],
      [BoneName.ArmL]: [1.1, 0, -0.8],
      [BoneName.ForearmL]: [0.5, 0, 0],
      [BoneName.ThighL]: [0.8, 0, -0.12],
      [BoneName.ShinL]: [-1.0, 0, 0],
      [BoneName.FootL]: [0.1, 0, 0],
      [BoneName.ThighR]: [0.75, 0, 0.2],
      [BoneName.ShinR]: [-1.2, 0, 0],
      [BoneName.FootR]: [0.2, 0, 0],
    },
  },
  {
    at: 0.78,
    rotations: {
      [BoneName.Spine]: [0.02, 0, 0.06],
      [BoneName.Chest]: [0, 0, 0.05],
      [BoneName.Head]: [0.05, 0.55, 0],
      [BoneName.ArmL]: [0, 0.2, -1.15],
      [BoneName.ForearmL]: [0, 0.1, -0.5],
      [BoneName.ThighL]: [0.05, 0, -0.22],
      [BoneName.ShinL]: [-0.1, 0, 0],
      [BoneName.FootL]: [-0.35, 0.4, 0],
      [BoneName.ThighR]: [0.5, 0, 0.45],
      [BoneName.ShinR]: [-1.05, 0, 0],
      [BoneName.FootR]: [0.1, -0.2, 0],
    },
  },
];

/** Struck from behind: arched, then down on the face with the free arm flung up beside the head. */
export const ON_THE_FACE: readonly DeathKey[] = [
  {
    at: 0.13,
    rotations: {
      [BoneName.Spine]: [0.25, 0, -0.04],
      [BoneName.Chest]: [0.15, 0, 0],
      [BoneName.Head]: [0.3, 0, 0],
      [BoneName.ArmL]: [-0.3, 0, -0.6],
      [BoneName.ForearmL]: [0.5, 0, 0],
      [BoneName.ThighL]: [0.25, 0, -0.05],
      [BoneName.ShinL]: [-0.7, 0, 0],
      [BoneName.FootL]: [0.3, 0, 0],
      [BoneName.ThighR]: [0.4, 0, 0.05],
      [BoneName.ShinR]: [-0.9, 0, 0],
      [BoneName.FootR]: [0.3, 0, 0],
    },
  },
  {
    at: 0.42,
    rotations: {
      [BoneName.Spine]: [0.05, 0, -0.05],
      [BoneName.Chest]: [0, 0, 0],
      [BoneName.Head]: [0.25, 0.4, 0],
      [BoneName.ArmL]: [1.0, 0, -0.9],
      [BoneName.ForearmL]: [0.5, 0, 0],
      [BoneName.ThighL]: [0.25, 0, -0.12],
      [BoneName.ShinL]: [-1.0, 0, 0],
      [BoneName.FootL]: [-0.4, 0, 0],
      [BoneName.ThighR]: [0.1, 0, 0.08],
      [BoneName.ShinR]: [-0.7, 0, 0],
      [BoneName.FootR]: [-0.4, 0, 0],
    },
  },
  {
    at: 0.78,
    rotations: {
      [BoneName.Spine]: [0.03, 0, -0.05],
      [BoneName.Chest]: [0, 0, 0],
      [BoneName.Head]: [0.1, 1.05, 0],
      [BoneName.ArmL]: [0, -0.1, -2.1],
      [BoneName.ForearmL]: [0, 0, -0.7],
      [BoneName.ThighL]: [0, 0, -0.3],
      [BoneName.ShinL]: [-0.05, 0, 0],
      [BoneName.FootL]: [-1.2, 0.3, 0],
      [BoneName.ThighR]: [0.02, 0, 0.12],
      [BoneName.ShinR]: [-0.05, 0, 0],
      [BoneName.FootR]: [-1.2, -0.2, 0],
    },
  },
];
