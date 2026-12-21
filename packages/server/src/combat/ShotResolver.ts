import {
  createRewoundPlayer,
  createShotResult,
  resolveShot,
  rewindTime,
  sampleHistory,
  type ShotRequest,
  type ShotResult,
  type ShotTarget,
  type StaticRaycast,
  type TimedStates,
  type WeaponDefinition,
} from "@nullpoint/shared";

/**
 * Resolves a tick's shots against the world as each shooter saw it.
 *
 * Every shot of a tick is resolved here before any of their damage is applied,
 * so the order players happen to be iterated in cannot decide who shoots whom:
 * two players who fire at each other on the same tick both land (a trade).
 */

/** A shot the server's weapon fired, with what its client reported about it. */
export interface PendingShot extends ShotRequest {
  /** Server time the shooter was drawing others at, if they reported one. */
  readonly viewTimeMs: number | null;
}

export interface ResolvedShot {
  readonly shot: PendingShot;
  readonly result: ShotResult;
  /** The server time the targets were rewound to, ms. */
  readonly resolvedAtMs: number;
}

/**
 * @param history  Recorded states, oldest first; the last entry is the present.
 * @param targetIds Players who can be hit this tick — the living.
 */
export function resolveShots(
  shots: readonly PendingShot[],
  history: readonly TimedStates[],
  nowMs: number,
  targetIds: readonly number[],
  castStatic: StaticRaycast,
  definition: WeaponDefinition,
): ResolvedShot[] {
  const resolved: ResolvedShot[] = [];
  const rewound = createRewoundPlayer();
  for (const shot of shots) {
    // No report means no claim about what was on screen: resolve in the present.
    const at = shot.viewTimeMs === null ? nowMs : rewindTime(shot.viewTimeMs, nowMs);
    const targets: ShotTarget[] = [];
    for (const playerId of targetIds) {
      if (playerId === shot.shooterId) continue;
      if (!sampleHistory(history, at, playerId, rewound)) continue;
      targets.push({ playerId, feet: { ...rewound.feet }, crouched: rewound.crouched, yaw: rewound.yaw, gait: rewound.gait });
    }
    const result = resolveShot(shot, targets, castStatic, definition, createShotResult());
    resolved.push({ shot, result, resolvedAtMs: at });
  }
  return resolved;
}
