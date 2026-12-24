import {
  MovementState,
  StateFlag,
  toWireState,
  type PlayerSnapshotState,
  type TimedStates,
} from "@nullpoint/shared";

import type { CombatSystem } from "../combat/CombatSystem.ts";
import type { ServerPlayer } from "../sim/ServerPlayer.ts";

/**
 * What the room replicates about its players (§5.3), derived in one place for
 * the two things that need it: the snapshots it sends, and the timeline a shot
 * is rewound through, which must hold exactly what those snapshots said.
 */

/** A player's replicated state: what a snapshot says about them. */
export function snapshotStateOf(player: ServerPlayer, combat: CombatSystem): PlayerSnapshotState {
  const id = player.playerId;
  let stateFlags = 0;
  if (player.state.grounded) stateFlags |= StateFlag.Grounded;
  if (player.state.crouching) stateFlags |= StateFlag.Crouched;
  if (player.state.movementState === MovementState.Sprint) stateFlags |= StateFlag.Sprinting;
  if (combat.isReloading(id)) stateFlags |= StateFlag.Reloading;
  if (combat.isAiming(id)) stateFlags |= StateFlag.Aiming;
  return {
    playerId: id,
    position: player.state.position,
    velocity: player.state.velocity,
    yaw: player.state.yaw,
    pitch: player.pitch,
    stateFlags,
    health: combat.health(id),
  };
}

/** Every player's state as a client will decode it, in room order. */
export function wireStates(players: Iterable<ServerPlayer>, combat: CombatSystem): PlayerSnapshotState[] {
  const states: PlayerSnapshotState[] = [];
  for (const player of players) states.push(toWireState(snapshotStateOf(player, combat)));
  return states;
}

/**
 * The recorded snapshots and, last, the present: what a shot is rewound
 * through. The present is in wire form too, so a shot resolved with no rewind
 * sees the players exactly as the next snapshot will describe them.
 */
export function rewindTimeline(
  recorded: TimedStates[],
  nowMs: number,
  players: Iterable<ServerPlayer>,
  combat: CombatSystem,
): TimedStates[] {
  const present = new Map(wireStates(players, combat).map((state) => [state.playerId, state]));
  recorded.push({ timeMs: nowMs, states: present });
  return recorded;
}
