import {
  ASSAULT_RIFLE,
  Button,
  CombatEventKind,
  HitZone,
  MAX_HEALTH,
  RESPAWN_DELAY_MS,
  RESPAWN_DELAY_TICKS,
  SIM_DT,
  SIM_HZ,
  ShotOutcome,
  WeaponState,
  applyDamage,
  createWeaponRuntime,
  refillWeapon,
  selfWeaponOf,
  shotDamage,
  stepWeaponCommand,
  type CombatEvent,
  type InputCommand,
  type SelfState,
  type ShotReportMessage,
  type StaticRaycast,
  type TimedStates,
  type Vec3,
  type WeaponDefinition,
  type WeaponRuntime,
} from "@nullpoint/shared";

import { resolveShots, type PendingShot } from "./ShotResolver.ts";

/**
 * Health, weapons, hits, death and respawn: everything about combat the server
 * decides (`NETWORK_PROTOCOL.md` §4.2.2, §4.5, §5.7).
 *
 * Driven by the room, never by a client. A client's commands reach the weapon
 * only through `onCommand`, once per applied command; its shot reports only
 * describe how a shot the weapon fired was aimed. Nothing a client sends can
 * create a shot, change an outcome, or move health.
 */

/** Reports kept per player, awaiting the command that fires them (§4.5). */
export const MAX_STORED_REPORTS = 16;
/** Shots a command may have reports for: `shotIndex` is 0–3 on the wire. */
const REPORTS_PER_COMMAND = 4;

export type CombatRecipients =
  | { readonly kind: "all" }
  | { readonly kind: "allBut"; readonly playerId: number }
  | { readonly kind: "only"; readonly playerId: number };

export interface OutgoingCombatEvent {
  readonly to: CombatRecipients;
  readonly event: CombatEvent;
}

/** Whether `playerId` is among an event's recipients (§5.7, "Sent to"). */
export function deliversTo(to: CombatRecipients, playerId: number): boolean {
  switch (to.kind) {
    case "all":
      return true;
    case "allBut":
      return playerId !== to.playerId;
    case "only":
      return playerId === to.playerId;
  }
}

/** Where a respawned player was placed. */
export interface RespawnPlacement {
  readonly position: Readonly<Vec3>;
  readonly yaw: number;
}

/** The shooter as they stand after the command that fired. */
export interface ShooterPose {
  readonly feet: Readonly<Vec3>;
  readonly crouching: boolean;
}

export interface CombatDiagnostics {
  readonly shotsFired: number;
  readonly shotsHit: number;
  readonly kills: number;
  /** Shots that found the client's report for them. */
  readonly reportsUsed: number;
  /** Shots the client did not report: resolved unrewound, from the nominal camera. */
  readonly shotsWithoutReport: number;
  /** Reports with no shot behind them, discarded (§4.5). */
  readonly reportsDiscarded: number;
  /** Reports pushed out by newer ones before their command arrived. */
  readonly reportsEvicted: number;
}

interface StoredReport {
  readonly sequence: number;
  readonly viewTimeMs: number;
  readonly cameraOffset: Readonly<Vec3>;
}

interface Combatant {
  readonly playerId: number;
  health: number;
  readonly weapon: WeaponRuntime;
  /** Buttons of the last command applied, dead or alive — presses are edges from it. */
  previousButtons: number;
  /** Aim was held in the last command applied. For drawing, through `stateFlags`. */
  aiming: boolean;
  /** Ticks until respawn while dead; 0 while alive. */
  respawnTicks: number;
  /** Keyed by `sequence × 4 + shotIndex`, in arrival order. */
  readonly reports: Map<number, StoredReport>;
}

export class CombatSystem {
  private readonly combatants = new Map<number, Combatant>();
  private readonly pending: PendingShot[] = [];
  private readonly outbox: OutgoingCombatEvent[] = [];
  private readonly castStatic: StaticRaycast;
  private readonly respawn: (playerId: number) => RespawnPlacement | undefined;
  private readonly definition: WeaponDefinition;

  private shotsFired = 0;
  private shotsHit = 0;
  private kills = 0;
  private reportsUsed = 0;
  private shotsWithoutReport = 0;
  private reportsDiscarded = 0;
  private reportsEvicted = 0;

  /**
   * @param castStatic The map, and only the map: players are hit through their
   *                   analytic hitboxes, never through Rapier.
   * @param respawn    Places a player at a spawn and reports where; nothing
   *                   for a player no longer in the room.
   */
  constructor(
    castStatic: StaticRaycast,
    respawn: (playerId: number) => RespawnPlacement | undefined,
    definition: WeaponDefinition = ASSAULT_RIFLE,
  ) {
    this.castStatic = castStatic;
    this.respawn = respawn;
    this.definition = definition;
  }

  get diagnostics(): CombatDiagnostics {
    return {
      shotsFired: this.shotsFired,
      shotsHit: this.shotsHit,
      kills: this.kills,
      reportsUsed: this.reportsUsed,
      shotsWithoutReport: this.shotsWithoutReport,
      reportsDiscarded: this.reportsDiscarded,
      reportsEvicted: this.reportsEvicted,
    };
  }

  add(playerId: number): void {
    this.combatants.set(playerId, {
      playerId,
      health: MAX_HEALTH,
      weapon: createWeaponRuntime(this.definition),
      previousButtons: 0,
      aiming: false,
      respawnTicks: 0,
      reports: new Map(),
    });
  }

  remove(playerId: number): void {
    this.combatants.delete(playerId);
    // A shot already fired this tick still lands; only its shooter is gone.
  }

  /**
   * The player's connection has gone, or a new one has taken them over
   * (§3.1). What belonged to the old connection — its reports, and the
   * buttons its last command held — means nothing to the next one, whose
   * first command is read as following one with nothing held. Health and the
   * weapon are the server's and carry on.
   */
  resetConnection(playerId: number): void {
    const combatant = this.combatants.get(playerId);
    if (combatant === undefined) return;
    this.reportsDiscarded += combatant.reports.size;
    combatant.reports.clear();
    combatant.previousButtons = 0;
  }

  isDead(playerId: number): boolean {
    return (this.combatants.get(playerId)?.health ?? MAX_HEALTH) <= 0;
  }

  health(playerId: number): number {
    return this.combatants.get(playerId)?.health ?? 0;
  }

  isReloading(playerId: number): boolean {
    return this.combatants.get(playerId)?.weapon.state === WeaponState.Reloading;
  }

  isAiming(playerId: number): boolean {
    return this.combatants.get(playerId)?.aiming ?? false;
  }

  /**
   * Keeps a shot report until the command it names is applied. A report for a
   * command already applied can have no shot left to describe, and is dropped.
   */
  storeReport(playerId: number, report: ShotReportMessage, appliedSequence: number): void {
    const combatant = this.combatants.get(playerId);
    if (combatant === undefined) return;
    if (report.sequence <= appliedSequence) {
      this.reportsDiscarded += 1;
      return;
    }
    const key = report.sequence * REPORTS_PER_COMMAND + report.shotIndex;
    // A repeat replaces the first; it is the client's latest word on that shot.
    combatant.reports.delete(key);
    combatant.reports.set(key, {
      sequence: report.sequence,
      viewTimeMs: report.viewTimeMs,
      cameraOffset: { ...report.cameraOffset },
    });
    while (combatant.reports.size > MAX_STORED_REPORTS) {
      const oldest = combatant.reports.keys().next();
      if (oldest.done === true) break;
      combatant.reports.delete(oldest.value);
      this.reportsEvicted += 1;
    }
  }

  /**
   * Runs the weapon for one command the room has just applied, after that
   * command's movement. Shots it fires wait for `resolveTick`.
   */
  onCommand(playerId: number, command: Readonly<InputCommand>, shooter: ShooterPose): void {
    const combatant = this.combatants.get(playerId);
    if (combatant === undefined) return;
    const previous = combatant.previousButtons;
    combatant.previousButtons = command.buttons;

    if (combatant.health <= 0) {
      // Dead: every button is released and the weapon does not run (§4.2.2).
      combatant.aiming = false;
      this.discardReportsThrough(combatant, command.sequence);
      return;
    }

    combatant.aiming = (command.buttons & Button.Aim) !== 0;
    const before = combatant.weapon.shotsFired;
    const result = stepWeaponCommand(combatant.weapon, command.buttons, previous, SIM_DT, this.definition);
    for (let index = 0; index < result.shotsFired; index++) {
      const key = command.sequence * REPORTS_PER_COMMAND + index;
      const report = combatant.reports.get(key);
      if (report === undefined) this.shotsWithoutReport += 1;
      else {
        combatant.reports.delete(key);
        this.reportsUsed += 1;
      }
      this.pending.push({
        shooterId: playerId,
        feet: { x: shooter.feet.x, y: shooter.feet.y, z: shooter.feet.z },
        crouching: shooter.crouching,
        yaw: command.yaw,
        pitch: command.pitch,
        aiming: combatant.weapon.aiming,
        cameraOffset: report?.cameraOffset ?? null,
        viewTimeMs: report?.viewTimeMs ?? null,
        shotCounter: before + index + 1,
      });
      this.shotsFired += 1;
    }
    // Whatever is left for this command or earlier had no shot behind it.
    this.discardReportsThrough(combatant, command.sequence);
  }

  /**
   * Ends a tick's combat: respawns whoever is due, resolves the tick's shots
   * against the world as each shooter saw it, then applies their damage in the
   * order they were fired.
   *
   * @param history Called after respawns, so the present it ends with is
   *                where everyone now stands. Oldest entry first.
   */
  resolveTick(nowMs: number, history: () => readonly TimedStates[]): void {
    for (const combatant of this.combatants.values()) {
      if (combatant.health > 0 || combatant.respawnTicks <= 0) continue;
      combatant.respawnTicks -= 1;
      if (combatant.respawnTicks === 0) this.respawnCombatant(combatant);
    }

    if (this.pending.length === 0) return;
    const living: number[] = [];
    for (const combatant of this.combatants.values()) if (combatant.health > 0) living.push(combatant.playerId);

    const resolved = resolveShots(this.pending, history(), nowMs, living, this.castStatic, this.definition);
    this.pending.length = 0;

    for (const { shot, result } of resolved) {
      this.outbox.push({
        to: { kind: "allBut", playerId: shot.shooterId },
        event: {
          kind: CombatEventKind.Shot,
          shooterId: shot.shooterId,
          serverTimeMs: nowMs,
          end: { ...result.end },
          outcome: result.outcome,
        },
      });
      if (result.outcome !== ShotOutcome.Player) continue;
      const victim = this.combatants.get(result.victimId);
      // The shooter may have left during the tick; their shot still counts.
      if (victim === undefined || victim.health <= 0) continue;
      const damage = shotDamage(this.definition, result.distance, result.zone);
      const outcome = applyDamage(victim.health, MAX_HEALTH, damage);
      if (outcome.applied <= 0) continue;
      victim.health = outcome.remainingHealth;
      this.shotsHit += 1;
      const zone = result.zone === HitZone.Head ? HitZone.Head : HitZone.Body;
      this.outbox.push({
        to: { kind: "only", playerId: shot.shooterId },
        event: {
          kind: CombatEventKind.Hit,
          victimId: victim.playerId,
          damage: outcome.applied,
          zone,
          killed: outcome.killed,
          point: { ...result.end },
        },
      });
      this.outbox.push({
        to: { kind: "only", playerId: victim.playerId },
        event: {
          kind: CombatEventKind.Damaged,
          attackerId: shot.shooterId,
          damage: outcome.applied,
          zone,
          health: victim.health,
          attackerPosition: { ...shot.feet },
        },
      });
      if (outcome.killed) this.kill(victim, shot, zone === HitZone.Head);
    }
  }

  /** Events since the last call, oldest first. */
  drainEvents(): OutgoingCombatEvent[] {
    return this.outbox.splice(0, this.outbox.length);
  }

  /** The recipient's own weapon for the snapshot's self block (§5.3). */
  selfState(playerId: number): SelfState | undefined {
    const combatant = this.combatants.get(playerId);
    if (combatant === undefined) return undefined;
    const respawnMs = combatant.health > 0 ? 0 : Math.ceil((combatant.respawnTicks * 1000) / SIM_HZ);
    return selfWeaponOf(combatant.weapon, respawnMs);
  }

  private kill(victim: Combatant, shot: { readonly shooterId: number; readonly yaw: number }, headshot: boolean): void {
    victim.respawnTicks = RESPAWN_DELAY_TICKS;
    victim.aiming = false;
    this.kills += 1;
    this.outbox.push({
      to: { kind: "all" },
      event: {
        kind: CombatEventKind.Death,
        victimId: victim.playerId,
        killerId: shot.shooterId,
        headshot,
        respawnMs: RESPAWN_DELAY_MS,
        shotYaw: shot.yaw,
      },
    });
  }

  private respawnCombatant(combatant: Combatant): void {
    const placement = this.respawn(combatant.playerId);
    if (placement === undefined) return;
    combatant.health = MAX_HEALTH;
    refillWeapon(combatant.weapon, this.definition);
    this.outbox.push({
      to: { kind: "all" },
      event: {
        kind: CombatEventKind.Respawn,
        playerId: combatant.playerId,
        position: { ...placement.position },
        yaw: placement.yaw,
      },
    });
  }

  private discardReportsThrough(combatant: Combatant, sequence: number): void {
    for (const [key, report] of combatant.reports) {
      if (report.sequence > sequence) continue;
      combatant.reports.delete(key);
      this.reportsDiscarded += 1;
    }
  }
}
