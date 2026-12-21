import {
  INPUT_STARVATION_TICKS,
  LIMITS,
  MAX_PLAYERS_PER_ROOM,
  MovementState,
  PLAYER_CONFIG,
  SIM_HZ,
  SNAPSHOT_FLAG_FULL,
  SNAPSHOT_HZ,
  ServerMessageType,
  StateFlag,
  createLogger,
  deltaEntities,
  fallbackDisplayName,
  fullEntities,
  sanitizeDisplayName,
  toWireState,
  type GameplayMap,
  type InputCommand,
  type PlayerSnapshotState,
  type SnapshotMessage,
  type SpawnPoint,
  type Vec3,
} from "@nullpoint/shared";

import { ServerPlayer } from "../sim/ServerPlayer.ts";
import type { ServerWorld } from "../sim/world.ts";
import { RecipientBaseline, SnapshotHistory } from "./snapshotBaselines.ts";
import { placeSpawn } from "./spawnPlacement.ts";

const log = createLogger("room");

const SIM_DT = 1 / SIM_HZ;
const TICKS_PER_SNAPSHOT = Math.round(SIM_HZ / SNAPSHOT_HZ);
/** Bounded so a burst cannot bank a long tail of movement. */
const MAX_QUEUED_COMMANDS = LIMITS.commandCountMax * 2;
/** Longest a joining player is given to land on the floor, ticks (2 s). */
const SPAWN_SETTLE_TICKS = 120;
/** Gap kept between a joining player and anyone already standing, metres. */
const SPAWN_CLEARANCE = 0.1;

export interface RoomDiagnostics {
  readonly tick: number;
  readonly players: number;
  readonly lastTickMs: number;
  readonly worstTickMs: number;
  readonly snapshotsSent: number;
  readonly fullSnapshotsSent: number;
  readonly lastSnapshotBytes: number;
  readonly averageSnapshotBytes: number;
  /** Bytes of every snapshot sent, and of the FULL ones among them, since start. */
  readonly totalSnapshotBytes: number;
  readonly fullSnapshotBytes: number;
  /** Ticks on which a player was held for want of input, since start. */
  readonly heldTicks: number;
  /** Extra commands applied to recover held time, since start. */
  readonly catchUpCommands: number;
  /** New commands queued, since start — not counting redundant repeats. */
  readonly commandsAccepted: number;
  /**
   * Times a player's hold ran out and the room began simulating them idle,
   * since start. With {@link queueOverflows} and {@link inputGaps}, every time
   * the room departed from a client's commands — the only times that client's
   * prediction can be wrong.
   */
  readonly idleRuns: number;
  /** Times a player's queue overflowed and its oldest commands were dropped, since start. */
  readonly queueOverflows: number;
  /** Times a player's commands resumed past a gap — commands lost beyond the redundancy — since start. */
  readonly inputGaps: number;
}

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
 * Combat, health and respawn-on-death are Phase 5.
 */
export class Room {
  readonly map: GameplayMap;

  private readonly world: ServerWorld;
  private readonly slots = new Map<number, Slot>();
  private readonly history = new SnapshotHistory();

  private tickCount = 0;
  private nextPlayerId: number = LIMITS.playerIdMin;
  private ticksSinceSnapshot = 0;

  // Diagnostics.
  private lastTickMs = 0;
  private worstTickMs = 0;
  private snapshotsSent = 0;
  private fullSnapshotsSent = 0;
  private lastSnapshotBytes = 0;
  private totalSnapshotBytes = 0;
  private fullSnapshotBytes = 0;
  private heldTicks = 0;
  private catchUpCommands = 0;
  private commandsAccepted = 0;
  private idleRuns = 0;
  private queueOverflows = 0;
  private inputGaps = 0;

  constructor(world: ServerWorld) {
    this.world = world;
    this.map = world.map;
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
    return {
      tick: this.tickCount,
      players: this.slots.size,
      lastTickMs: this.lastTickMs,
      worstTickMs: this.worstTickMs,
      snapshotsSent: this.snapshotsSent,
      fullSnapshotsSent: this.fullSnapshotsSent,
      lastSnapshotBytes: this.lastSnapshotBytes,
      averageSnapshotBytes: this.snapshotsSent === 0 ? 0 : this.totalSnapshotBytes / this.snapshotsSent,
      totalSnapshotBytes: this.totalSnapshotBytes,
      fullSnapshotBytes: this.fullSnapshotBytes,
      heldTicks: this.heldTicks,
      catchUpCommands: this.catchUpCommands,
      commandsAccepted: this.commandsAccepted,
      idleRuns: this.idleRuns,
      queueOverflows: this.queueOverflows,
      inputGaps: this.inputGaps,
    };
  }

  /**
   * Picks a spawn.
   *
   * **Temporary, development only.** Round-robin over the map's spawn points.
   * Real selection is a game-mode decision and is still OPEN (`PROJECT.md` Q2/Q8).
   */
  private selectSpawn(): SpawnPoint {
    const spawns = this.map.spawns;
    if (spawns.length === 0) throw new Error(`map ${this.map.id} has no spawns`);
    return placeSpawn(
      spawns,
      this.slots.size % spawns.length,
      (feet, from) => this.world.canStandAt(feet, from) && !this.occupied(feet),
    );
  }

  /**
   * Whether a standing player here would overlap one already in the room.
   * Checked by position, not by Rapier: players are not in the broad phase
   * (`ServerWorld`).
   */
  private occupied(feet: Readonly<Vec3>): boolean {
    const clearance = 2 * PLAYER_CONFIG.radius + SPAWN_CLEARANCE;
    for (const slot of this.slots.values()) {
      const other = slot.player.state.position;
      if (Math.abs(other.y - feet.y) >= PLAYER_CONFIG.standHeight) continue;
      if (Math.hypot(other.x - feet.x, other.z - feet.z) < clearance) return true;
    }
    return false;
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
    const player = new ServerPlayer(playerId, displayName, this.world, this.selectSpawn());
    // Spawn points sit a little above the floor. Bounded, so one over nothing
    // cannot stall the join.
    for (let i = 0; i < SPAWN_SETTLE_TICKS && !player.state.grounded; i++) {
      player.applyIdleTick(SIM_DT);
      this.world.syncColliders();
    }
    this.slots.set(playerId, {
      player,
      queue: [],
      baseline: new RecipientBaseline(nowMs),
      receivedInput: false,
      starvedTicks: 0,
      idle: false,
      owedTicks: 0,
    });
    log.info(`player ${playerId} joined; ${this.slots.size} in room`);
    return player;
  }

  removePlayer(playerId: number): void {
    const slot = this.slots.get(playerId);
    if (slot === undefined) return;
    slot.player.dispose();
    this.slots.delete(playerId);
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
      if (command.sequence > previous + 1 && (slot.receivedInput || queued > 0)) this.inputGaps += 1;
      queue.push(command);
      queued += 1;
      previous = command.sequence;
    }
    if (queued > 0) slot.receivedInput = true;
    this.commandsAccepted += queued;

    if (queue.length > MAX_QUEUED_COMMANDS) {
      queue.splice(0, queue.length - MAX_QUEUED_COMMANDS);
      this.queueOverflows += 1;
    }
    return queued;
  }

  /** Records a client's `ackSnapshotTick`, which decides its next baseline. */
  acknowledgeSnapshot(playerId: number, tick: number, nowMs: number): void {
    this.slots.get(playerId)?.baseline.acknowledge(tick, nowMs);
  }

  /** Advances the simulation one tick. */
  tickOnce(): void {
    const started = performance.now();

    for (const slot of this.slots.values()) this.advance(slot);

    // Synced, never stepped: see `ServerWorld`.
    this.world.syncColliders();
    this.tickCount += 1;

    this.lastTickMs = performance.now() - started;
    if (this.lastTickMs > this.worstTickMs) this.worstTickMs = this.lastTickMs;
  }

  private advance(slot: Slot): void {
    const command = slot.queue.shift();
    if (command !== undefined) {
      slot.player.applyCommand(command, SIM_DT);
      slot.starvedTicks = 0;
      slot.idle = false;
      const next = slot.owedTicks > 0 ? slot.queue.shift() : undefined;
      if (next !== undefined) {
        // The second solve must start where the first left the capsule.
        this.world.syncColliders();
        slot.player.applyCommand(next, SIM_DT);
        slot.owedTicks -= 1;
        this.catchUpCommands += 1;
      }
      return;
    }
    // Never sent anything: held where they were landed, with nothing owed.
    if (!slot.receivedInput) return;
    if (slot.starvedTicks >= INPUT_STARVATION_TICKS) {
      if (!slot.idle) this.idleRuns += 1;
      slot.idle = true;
      slot.player.applyIdleTick(SIM_DT);
      return;
    }
    slot.starvedTicks += 1;
    slot.owedTicks = Math.min(slot.owedTicks + 1, INPUT_STARVATION_TICKS);
    this.heldTicks += 1;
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
    const current: PlayerSnapshotState[] = [];
    for (const slot of this.slots.values()) current.push(toWireState(snapshotStateOf(slot.player)));
    this.history.record(this.tickCount, current);

    const messages = new Map<number, SnapshotMessage>();
    for (const [playerId, slot] of this.slots) {
      const baseline = slot.baseline.choose(this.history, current, nowMs);
      if (baseline === null) slot.baseline.sentFull(nowMs);
      messages.set(playerId, {
        type: ServerMessageType.Snapshot,
        tick: this.tickCount,
        serverTimeMs,
        ackInputSequence: slot.player.acknowledgedSequence,
        flags: baseline === null ? SNAPSHOT_FLAG_FULL : 0,
        baselineTick: baseline === null ? 0 : baseline.tick,
        entities: baseline === null ? fullEntities(current) : deltaEntities(baseline.states, current),
      });
    }
    return messages;
  }

  recordSnapshotBytes(bytes: number, full: boolean): void {
    this.snapshotsSent += 1;
    if (full) {
      this.fullSnapshotsSent += 1;
      this.fullSnapshotBytes += bytes;
    }
    this.lastSnapshotBytes = bytes;
    this.totalSnapshotBytes += bytes;
  }
}

/** A player's replicated state: what a snapshot says about them. */
function snapshotStateOf(player: ServerPlayer): PlayerSnapshotState {
  let stateFlags = 0;
  if (player.state.grounded) stateFlags |= StateFlag.Grounded;
  if (player.state.crouching) stateFlags |= StateFlag.Crouched;
  if (player.state.movementState === MovementState.Sprint) stateFlags |= StateFlag.Sprinting;
  return {
    playerId: player.playerId,
    position: player.state.position,
    velocity: player.state.velocity,
    yaw: player.state.yaw,
    pitch: player.pitch,
    stateFlags,
  };
}
