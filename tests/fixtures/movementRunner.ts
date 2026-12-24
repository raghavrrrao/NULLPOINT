import assert from "node:assert/strict";

import {
  ASSAULT_RIFLE,
  MAP01_GAMEPLAY,
  PLAYER_CONFIG,
  SIM_DT,
  copyCharacterState,
  createInputCommand,
  createMoveIntent,
  intentFromCommand,
  type ArenaBox,
  type GameplayMap,
  type Vec3,
} from "../../packages/shared/src/index.ts";
import { CharacterMotor } from "../../packages/client/src/physics/CharacterMotor.ts";
import { PhysicsWorld } from "../../packages/client/src/physics/PhysicsWorld.ts";
import { addMapColliders } from "../../packages/client/src/world/mapColliders.ts";
import { ServerPlayer } from "../../packages/server/src/sim/ServerPlayer.ts";
import { ServerWorld } from "../../packages/server/src/sim/world.ts";

/** A character on real geometry and the real physics, for the movement tests. */

const SKIN = PLAYER_CONFIG.colliderOffset;

const FLOOR: ArenaBox = { name: "floor", position: [0, -0.5, 0], size: [48, 1, 40], surface: "floor" };

export function box(position: ArenaBox["position"], size: ArenaBox["size"], rotation?: ArenaBox["rotation"]): ArenaBox {
  return { name: "box", position, size, surface: "prop", ...(rotation === undefined ? {} : { rotation }) };
}

/** Off the origin: a floor's exact centre is a scenario of its own. */
export function field(extra: readonly ArenaBox[] = [], at: Vec3 = { x: 0.3, y: SKIN, z: 0.2 }): GameplayMap {
  return {
    ...MAP01_GAMEPLAY,
    geometry: [FLOOR, ...extra],
    spawns: [{ id: "start", position: at, yaw: 0, cover: "" }],
  };
}

export interface Tick {
  /** Horizontal distance covered, and asked for, m. */
  readonly moved: number;
  readonly wanted: number;
}

/**
 * One character, twice: the server's and its client's. Both are given the same
 * commands and held to the same state, bit for bit, on every tick.
 */
export class Runner {
  readonly server: ServerPlayer;
  private readonly world: ServerWorld;
  private readonly physics: PhysicsWorld;
  private readonly client: CharacterMotor;
  private readonly intent = createMoveIntent();
  private sequence = 0;

  private constructor(world: ServerWorld, physics: PhysicsWorld, map: GameplayMap) {
    const spawn = map.spawns[0];
    assert.ok(spawn !== undefined);
    this.world = world;
    this.physics = physics;
    this.server = new ServerPlayer(1, "runner", world, spawn);
    this.client = new CharacterMotor(physics, spawn.position);
    copyCharacterState(this.server.state, this.client.state);
    this.client.placeAtState();
  }

  static async on(map: GameplayMap): Promise<Runner> {
    const physics = await PhysicsWorld.create();
    addMapColliders(physics, map.geometry);
    const runner = new Runner(new ServerWorld(map), physics, map);
    for (let i = 0; i < 20; i++) runner.tick(0);
    return runner;
  }

  get at(): Readonly<Vec3> {
    return this.server.state.position;
  }

  get grounded(): boolean {
    return this.server.state.grounded;
  }

  tick(buttons: number, yaw = 0): Tick {
    const { x, z } = this.at;
    const command = createInputCommand(++this.sequence, buttons, yaw, 0);
    this.server.applyCommand(command, SIM_DT);
    this.world.syncColliders();
    this.client.advance(intentFromCommand(command, ASSAULT_RIFLE.aimMoveSpeedMultiplier, this.intent), SIM_DT);
    this.physics.syncColliders();
    assert.deepEqual(this.client.state, this.server.state, `client and server part at tick ${this.sequence}`);
    const { velocity } = this.server.state;
    return { moved: Math.hypot(this.at.x - x, this.at.z - z), wanted: Math.hypot(velocity.x, velocity.z) * SIM_DT };
  }

  /** Whether a character standing at floor level here could take this step, with a hand's width to spare all round. */
  hasRoom(from: Readonly<Vec3>): boolean {
    const { velocity } = this.server.state;
    const ahead = 1.6 * SIM_DT;
    const spare = 0.1;
    return [0, ahead].every((time) =>
      [[0, 0], [spare, 0], [-spare, 0], [0, spare], [0, -spare]].every(([x = 0, z = 0]) =>
        this.world.canStandAt({ x: from.x + velocity.x * time + x, y: 0.03, z: from.z + velocity.z * time + z }),
      ),
    );
  }

  dispose(): void {
    this.server.dispose();
    this.world.dispose();
    this.client.dispose();
    this.physics.dispose();
  }
}
