import {
  INPUT_STARVATION_TICKS,
  LIMITS,
  MAX_PLAYERS_PER_ROOM,
  SIM_HZ,
  SNAPSHOT_FLAG_FULL,
  SNAPSHOT_HZ,
  ServerMessageType,
  createLogger,
  deltaEntities,
  fallbackDisplayName,
  fullEntities,
  sanitizeDisplayName,
  type GameplayMap,
  type InputCommand,
  type ShotReportMessage,
  type SnapshotMessage,
  type Vec3,
} from "@nullpoint/shared";

import {
  CombatSystem,
  type CombatDiagnostics,
  type OutgoingCombatEvent,
  type RespawnPlacement,
} from "../combat/CombatSystem.ts";
import { ServerPlayer } from "../sim/ServerPlayer.ts";
import type { ServerWorld } from "../sim/world.ts";
import { RoomStats, type RoomDiagnostics } from "./roomStats.ts";
import { rewindTimeline, wireStates } from "./roomSnapshots.ts";
import { RecipientBaseline, SnapshotHistory } from "./snapshotBaselines.ts";
import { Spawner } from "./spawner.ts";

export type { RoomDiagnostics } from "./roomStats.ts";

const log = createLogger("room");

const SIM_DT = 1 / SIM_HZ;
const TICKS_PER_SNAPSHOT = Math.round(SIM_HZ / SNAPSHOT_HZ);
/** Bounded so a burst cannot bank a long tail of movement. */
const MAX_QUEUED_COMMANDS = LIMITS.commandCountMax * 2;

/** One player and everything the room tracks about their input and snapshots. */
interface Slot {
  readonly player: ServerPlayer;
  readonly queue: InputCommand[];
  /** Replaced when a new connection resumes the player: the old one's baselines mean nothing to it. */
  baseline: RecipientBaseline;
  /** False until the first command arrives: until then the player is held where they were landed. */
  receivedInput: boolean;
  /** Consecutive ticks with no command to apply. */
  starvedTicks: number;
  /** Ticks this player was held, and so may catch up, at one extra command per tick. */
  owedTicks: number;
  /** Simulated idle since the hold ran out, until the next command. */
  idle: boolean;
}

/**
 * One authoritative match.
 *
 * Owns the world, the players and the tick. Everything gameplay-affecting
 * happens inside `tickOnce()`, at a fixed `SIM_DT`, independent of any client's
 * frame rate.
 *
 * **Input-driven players.** A player is advanced by applying their commands,
 * one per tick. If none has arrived, they are **held** — not simulated — for up
 * to `INPUT_STARVATION_TICKS`, and may later catch that time up at one extra
 * command per tick. Simulating an invented empty input instead would put the
 * server a tick ahead of the client's prediction every time a packet arrived
 * late, and every one of those would be a correction. Past the window the
 * player is simulated idle, so going quiet cannot hang anyone in the air. Over
 * any span a player is never given more commands than ticks have elapsed, which
 * is the property "at most one per tick" exists to protect (§4.2).
 *
 * **Joining.** A new player is landed on the floor under their spawn point
 * before anyone sees them, then held until their first command. Prediction
 * starts from the first state a client is sent, so the server must apply that
 * first command to exactly that state — and idle ticks are not a fixed point:
 * the controller's snap-to-ground moves a standing character by a fraction of
 * a millimetre, so however many happened to fit before the command arrived
 * would decide where it started. Where they land is `placeSpawn`'s choice: a
 * free spawn point, or failing that a clear spot beside one, so two players
 * never start inside each other — they would not be pushed apart, because
 * players do not collide (`ServerWorld`).
 *
 * **Combat** is `CombatSystem`'s, driven from here: each applied command
 * runs its player's weapon after its movement, and the tick's shots are
 * resolved once every command of the tick has been applied — against the
 * players as each shooter saw them, rewound through the same snapshot record
 * the delta baselines use. A dead player's commands are applied with every
 * button released, and the player is placed at a spawn when their respawn is
 * due (`NETWORK_PROTOCOL.md` §4.2.2, §5.7).
 */
export class Room {
  readonly map: GameplayMap;

  private readonly world: ServerWorld;
  private readonly slots = new Map<number, Slot>();
  private readonly history = new SnapshotHistory();
  private readonly spawner: Spawner;
  private readonly stats = new RoomStats();
  private readonly combat: CombatSystem;

  private tickCount = 0;
  /** Where the next respawn's search starts: round-robin, as joining is. */
  private respawnCursor = 0;
  private nextPlayerId: number = LIMITS.playerIdMin;
  private ticksSinceSnapshot = 0;

  constructor(world: ServerWorld) {
    this.world = world;
    this.map = world.map;
    this.spawner = new Spawner(world);
    this.combat = new CombatSystem(
      (origin, direction, maxDistance) => world.castStaticRay(origin, direction, maxDistance),
      (playerId) => this.respawn(playerId),
    );
  }

  get tick(): number {
    return this.tickCount;
  }

  get playerCount(): number {
    return this.slots.size;
  }

  /** True when the next handshake must be refused with `REASON_ROOM_FULL`. */
  get isFull(): boolean {
    return this.slots.size >= MAX_PLAYERS_PER_ROOM;
  }

  get diagnostics(): RoomDiagnostics {
    return this.stats.report(this.tickCount, this.slots.size);
  }

  get combatDiagnostics(): CombatDiagnostics {
    return this.combat.diagnostics;
  }

  /** Where everyone in the room stands, but `except`: what a new arrival must not overlap. */
  private standing(except?: number): Vec3[] {
    const feet: Vec3[] = [];
    for (const [playerId, slot] of this.slots) if (playerId !== except) feet.push(slot.player.state.position);
    return feet;
  }

  /** Allocates an id that is free in this room. Ids are reused after a leave. */
  private allocatePlayerId(): number {
    for (let attempt = 0; attempt <= LIMITS.playerIdMax - LIMITS.playerIdMin; attempt++) {
      const candidate = this.nextPlayerId;
      this.nextPlayerId = this.nextPlayerId >= LIMITS.playerIdMax ? LIMITS.playerIdMin : this.nextPlayerId + 1;
      if (!this.slots.has(candidate)) return candidate;
    }
    throw new Error("no free player id");
  }

  /**
   * Admits a player. Callers check `isFull` first and refuse with
   * `REASON_ROOM_FULL`; this throws as a backstop, so no path can grow the room
   * past `MAX_PLAYERS_PER_ROOM` — and so past what a snapshot can carry.
   *
   * `requestedName` is untrusted text. It is validated here, the one place a
   * name is issued (SEC-8), and replaced if nothing printable is left.
   */
  addPlayer(requestedName: string, nowMs = 0): ServerPlayer {
    if (this.isFull) throw new Error(`room is full (${MAX_PLAYERS_PER_ROOM} players)`);
    const playerId = this.allocatePlayerId();
    const displayName = sanitizeDisplayName(requestedName, fallbackDisplayName(playerId));
    const spawn = this.spawner.choose(this.slots.size, this.standing());
    const player = new ServerPlayer(playerId, displayName, this.world, spawn);
    this.spawner.land(player);
    this.slots.set(playerId, {
      player,
      queue: [],
      baseline: new RecipientBaseline(nowMs),
      receivedInput: false,
      starvedTicks: 0,
      idle: false,
      owedTicks: 0,
    });
    this.combat.add(playerId);
    log.info(`player ${playerId} joined; ${this.slots.size} in room`);
    return player;
  }

  removePlayer(playerId: number): void {
    const slot = this.slots.get(playerId);
    if (slot === undefined) return;
    slot.player.dispose();
    this.slots.delete(playerId);
    this.combat.remove(playerId);
    log.info(`player ${playerId} left; ${this.slots.size} in room`);
  }

  /**
   * The player's connection is gone without a goodbye; they stay for their
   * client to come back (`NETWORK_PROTOCOL.md` §3.1). Nothing already queued is
   * applied — it came from a connection that no longer exists — and from here
   * they are treated exactly as a player who went quiet: held, then simulated
   * idle, so they settle where they stand. Others see them do so.
   */
  suspendPlayer(playerId: number): void {
    const slot = this.slots.get(playerId);
    if (slot === undefined) return;
    slot.queue.length = 0;
    log.info(`player ${playerId} suspended; ${this.slots.size} in room`);
  }

  /**
   * A new connection takes a suspended player back.
   *
   * Their state is the server's and is left exactly as it is: where they stand
   * is where the client will be told it stands. What restarts is everything
   * that belonged to the old connection — its commands (the new one numbers
   * from 1, and nothing the old one sent is replayed) and its snapshot
   * baselines, so the first snapshot is FULL. Then, as on joining, the player
   * is held until the first command, so that command is applied to exactly the
   * state the client starts predicting from.
   */
  resumePlayer(playerId: number, nowMs: number): ServerPlayer | undefined {
    const slot = this.slots.get(playerId);
    if (slot === undefined) return undefined;
    slot.queue.length = 0;
    slot.baseline = new RecipientBaseline(nowMs);
    slot.receivedInput = false;
    slot.starvedTicks = 0;
    slot.owedTicks = 0;
    slot.idle = false;
    slot.player.restartSequence();
    // Health and the weapon are the server's and stay; the old connection's
    // shot reports, and the buttons it last held, go with it.
    this.combat.resetConnection(playerId);
    log.info(`player ${playerId} resumed`);
    return slot.player;
  }

  getPlayer(playerId: number): ServerPlayer | undefined {
    return this.slots.get(playerId)?.player;
  }

  /** Every player in the room, in join order. */
  players(): IterableIterator<ServerPlayer> {
    return (function* (slots: Map<number, Slot>) {
      for (const slot of slots.values()) yield slot.player;
    })(this.slots);
  }

  /**
   * Queues validated commands.
   *
   * Commands at or below the last applied sequence are dropped — a client sends
   * its recent commands redundantly (`NETWORK_PROTOCOL.md` §4.2), so seeing one
   * twice is normal traffic rather than an error. Returns how many were queued.
   */
  enqueueInput(playerId: number, commands: readonly InputCommand[]): number {
    const slot = this.slots.get(playerId);
    if (slot === undefined) return 0;
    const queue = slot.queue;

    let queued = 0;
    const highestQueued = queue[queue.length - 1]?.sequence ?? 0;
    const floor = Math.max(slot.player.acknowledgedSequence, highestQueued);

    let previous = floor;
    for (const command of commands) {
      if (command.sequence <= previous) continue;
      // A connection's first command has nothing before it to miss.
      if (command.sequence > previous + 1 && (slot.receivedInput || queued > 0)) this.stats.inputGaps += 1;
      queue.push(command);
      queued += 1;
      previous = command.sequence;
    }
    if (queued > 0) slot.receivedInput = true;
    this.stats.commandsAccepted += queued;

    if (queue.length > MAX_QUEUED_COMMANDS) {
      queue.splice(0, queue.length - MAX_QUEUED_COMMANDS);
      this.stats.queueOverflows += 1;
    }
    return queued;
  }

  /**
   * Keeps a validated shot report until the command it names is applied. It
   * describes how a shot was aimed; it cannot make one (§4.5).
   */
  storeShotReport(playerId: number, report: ShotReportMessage): void {
    const slot = this.slots.get(playerId);
    if (slot === undefined) return;
    this.combat.storeReport(playerId, report, slot.player.acknowledgedSequence);
  }

  /** Combat events since the last call, oldest first, each with its recipients (§5.7). */
  drainCombatEvents(): OutgoingCombatEvent[] {
    return this.combat.drainEvents();
  }

  /** Records a client's `ackSnapshotTick`, which decides its next baseline. */
  acknowledgeSnapshot(playerId: number, tick: number, nowMs: number): void {
    this.slots.get(playerId)?.baseline.acknowledge(tick, nowMs);
  }

  /**
   * Advances the simulation one tick.
   *
   * @param serverTimeMs The server time of this tick — what its shots are
   *   resolved at and rewound from, on the clock snapshots carry. Defaults to
   *   the tick's nominal time, for a caller with no clock.
   */
  tickOnce(serverTimeMs: number = Math.floor(((this.tickCount + 1) * 1000) / SIM_HZ)): void {
    const started = performance.now();

    for (const slot of this.slots.values()) this.advance(slot);

    // Synced, never stepped: see `ServerWorld`.
    this.world.syncColliders();
    this.combat.resolveTick(serverTimeMs, () =>
      rewindTimeline(this.history.timeline(), serverTimeMs, this.players(), this.combat),
    );
    this.tickCount += 1;

    this.stats.tickTook(performance.now() - started);
  }

  private advance(slot: Slot): void {
    const command = slot.queue.shift();
    if (command !== undefined) {
      this.apply(slot.player, command);
      slot.starvedTicks = 0;
      slot.idle = false;
      const next = slot.owedTicks > 0 ? slot.queue.shift() : undefined;
      if (next !== undefined) {
        // The second solve must start where the first left the capsule.
        this.world.syncColliders();
        this.apply(slot.player, next);
        slot.owedTicks -= 1;
        this.stats.catchUpCommands += 1;
      }
      return;
    }
    // Never sent anything: held where they were landed, with nothing owed.
    if (!slot.receivedInput) return;
    if (slot.starvedTicks >= INPUT_STARVATION_TICKS) {
      if (!slot.idle) this.stats.idleRuns += 1;
      slot.idle = true;
      slot.player.applyIdleTick(SIM_DT);
      return;
    }
    slot.starvedTicks += 1;
    slot.owedTicks = Math.min(slot.owedTicks + 1, INPUT_STARVATION_TICKS);
    this.stats.heldTicks += 1;
  }

  /** One command: its movement, then its player's weapon, from where it left them. */
  private apply(player: ServerPlayer, command: InputCommand): void {
    player.applyCommand(command, SIM_DT, this.combat.isDead(player.playerId));
    this.combat.onCommand(player.playerId, command, {
      feet: player.state.position,
      crouching: player.state.crouching,
    });
  }

  /** Places a dead player at a spawn, clear of everyone else. */
  private respawn(playerId: number): RespawnPlacement | undefined {
    const player = this.slots.get(playerId)?.player;
    if (player === undefined) return undefined;
    const position = this.spawner.respawn(player, this.respawnCursor, this.standing(playerId));
    this.respawnCursor += 1;
    return { position, yaw: player.state.yaw };
  }

  /** True on the ticks a snapshot is due. */
  shouldSnapshot(): boolean {
    this.ticksSinceSnapshot += 1;
    if (this.ticksSinceSnapshot < TICKS_PER_SNAPSHOT) return false;
    this.ticksSinceSnapshot = 0;
    return true;
  }

  /**
   * Builds this tick's snapshot for every player.
   *
   * The world state is recorded once, in wire form, as a possible baseline.
   * Each recipient then gets a delta against the newest tick it has
   * acknowledged, or a FULL snapshot when §5.3 calls for one. `ackInputSequence`
   * is per recipient — it drives that client's reconciliation and means nothing
   * to anyone else.
   */
  buildSnapshots(serverTimeMs: number, nowMs: number): Map<number, SnapshotMessage> {
    const current = wireStates(this.players(), this.combat);
    this.history.record(this.tickCount, serverTimeMs, current);

    const messages = new Map<number, SnapshotMessage>();
    for (const [playerId, slot] of this.slots) {
      const self = this.combat.selfState(playerId);
      // Every player in the room is a combatant from the moment they join.
      if (self === undefined) continue;
      const baseline = slot.baseline.choose(this.history, current, nowMs);
      if (baseline === null) slot.baseline.sentFull(nowMs);
      messages.set(playerId, {
        type: ServerMessageType.Snapshot,
        tick: this.tickCount,
        serverTimeMs,
        ackInputSequence: slot.player.acknowledgedSequence,
        flags: baseline === null ? SNAPSHOT_FLAG_FULL : 0,
        baselineTick: baseline === null ? 0 : baseline.tick,
        self,
        entities: baseline === null ? fullEntities(current) : deltaEntities(baseline.states, current),
      });
    }
    return messages;
  }

  recordSnapshotBytes(bytes: number, full: boolean): void {
    this.stats.snapshotSent(bytes, full);
  }
}
