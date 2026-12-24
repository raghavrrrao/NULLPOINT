import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import {
  ASSAULT_RIFLE,
  Button,
  MAP01_GAMEPLAY,
  SIM_DT,
  TRAINING_GAMEPLAY,
  copyCharacterState,
  createCharacterSimState,
  createInputCommand,
  createMoveIntent,
  intentFromCommand,
  type CharacterSimState,
  type GameplayMap,
  type InputCommand,
} from "../../packages/shared/src/index.ts";
import { CharacterMotor } from "../../packages/client/src/physics/CharacterMotor.ts";
import { PhysicsWorld } from "../../packages/client/src/physics/PhysicsWorld.ts";
import { addMapColliders } from "../../packages/client/src/world/mapColliders.ts";
import { ServerPlayer } from "../../packages/server/src/sim/ServerPlayer.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";

/**
 * Client prediction and server authority, tick for tick.
 *
 * `ARCHITECTURE.md` §10's determinism check: the same input sequence through
 * the client's `CharacterMotor` and the server's `ServerPlayer` — each on its
 * own Rapier world, built by its own code from the same shared map — must
 * produce the same state. This is the property prediction rests on, so it is
 * asserted exactly, not within a tolerance.
 *
 * It also proves the two ways of running a tick *without* a full physics step
 * agree with the normal way: the client's rewind-and-replay, and the server's
 * two-commands-in-one-tick catch-up.
 */

const AIM = ASSAULT_RIFLE.aimMoveSpeedMultiplier;

/** A scripted input stream that exercises every movement path. */
function script(startYaw: number): InputCommand[] {
  const commands: InputCommand[] = [];
  let sequence = 0;
  let yaw = startYaw;
  const push = (ticks: number, buttons: number, turnPerTick = 0, pitch = 0): void => {
    for (let i = 0; i < ticks; i++) {
      yaw += turnPerTick;
      commands.push(createInputCommand(++sequence, buttons, yaw, pitch));
    }
  };
  push(20, 0); // settle
  push(60, Button.Forward);
  push(40, Button.Forward | Button.Sprint, 0.02);
  push(1, Button.Forward | Button.Jump);
  push(40, Button.Forward);
  push(30, Button.Forward | Button.Walk, -0.03);
  push(30, Button.Right | Button.Aim, 0, -0.2);
  push(40, Button.Crouch | Button.Forward);
  push(10, 0);
  push(1, Button.Jump);
  push(30, Button.Back | Button.Left, 0.05);
  push(90, Button.Forward | Button.Sprint, 0.01); // long enough to meet a wall
  push(20, 0);
  return commands;
}

interface Pair {
  readonly client: CharacterMotor;
  readonly clientPhysics: PhysicsWorld;
  readonly server: ServerPlayer;
  readonly serverWorld: ServerWorld;
}

async function pair(map: GameplayMap): Promise<Pair> {
  const spawn = map.spawns[0];
  if (spawn === undefined) throw new Error("map without spawns");

  const serverWorld = new ServerWorld(map);
  const server = new ServerPlayer(1, "server", serverWorld, spawn);

  const clientPhysics = await PhysicsWorld.create();
  addMapColliders(clientPhysics, map.geometry);
  const client = new CharacterMotor(clientPhysics, spawn.position);
  // The client starts from the server's state, exactly as it does on spawn.
  copyCharacterState(server.state, client.state);
  client.placeAtState();

  return { client, clientPhysics, server, serverWorld };
}

function snapshot(state: CharacterSimState): CharacterSimState {
  return copyCharacterState(state, createCharacterSimState({ x: 0, y: 0, z: 0 }));
}

function assertSameState(actual: CharacterSimState, expected: CharacterSimState, label: string): void {
  assert.deepEqual(
    { position: actual.position, velocity: actual.velocity, yaw: actual.yaw, grounded: actual.grounded, crouching: actual.crouching },
    { position: expected.position, velocity: expected.velocity, yaw: expected.yaw, grounded: expected.grounded, crouching: expected.crouching },
    label,
  );
}

before(async () => {
  await initPhysics();
});

/**
 * A character standing on the floor, one forward tick after a world is built.
 * Rapier's scene queries only see colliders once a step has indexed them, so a
 * world that has never stepped has no floor for the character controller.
 */
async function firstTickHeight(side: "client" | "server", map: GameplayMap): Promise<number> {
  const spawn = map.spawns[0];
  if (spawn === undefined) throw new Error("map without spawns");
  const command = createInputCommand(1, Button.Forward, spawn.yaw, 0);
  const intent = intentFromCommand(command, AIM, createMoveIntent());
  // On the floor, as a client places itself from a grounded spawn snapshot.
  const feet = { x: spawn.position.x, y: 0.02, z: spawn.position.z };
  if (side === "server") {
    const world = new ServerWorld(map);
    const player = new ServerPlayer(1, "server", world, { ...spawn, position: feet });
    player.state.grounded = true;
    player.applyCommand(command, SIM_DT);
    const y = player.state.position.y;
    player.dispose();
    world.dispose();
    return y;
  }
  const physics = await PhysicsWorld.create();
  addMapColliders(physics, map.geometry);
  const motor = new CharacterMotor(physics, feet);
  motor.state.grounded = true;
  motor.advance(intent, SIM_DT);
  const y = motor.state.position.y;
  motor.dispose();
  physics.dispose();
  return y;
}

describe("a freshly built world", () => {
  for (const side of ["client", "server"] as const) {
    it(`has a floor on its very first tick (${side})`, async () => {
      const y = await firstTickHeight(side, MAP01_GAMEPLAY);
      assert.ok(y > 0, `${side} character sank to y=${y} on the first tick`);
    });
  }
});

/**
 * The capsule changes height in the middle of a tick, before the solve. The
 * controller solves from the collider, and one still standing where the taller
 * capsule had its centre left the crouched one hanging above the floor: the
 * whole of that tick's downward push went through, 33 mm into the floor with
 * every press, until the player could not move.
 */
describe("crouching", () => {
  for (const map of [TRAINING_GAMEPLAY, MAP01_GAMEPLAY]) {
    it(`leaves the feet on the floor of ${map.id}, however often it is done`, async () => {
      const { client, clientPhysics, server, serverWorld } = await pair(map);
      const intent = createMoveIntent();
      let sequence = 0;
      const tick = (buttons: number): void => {
        const command = createInputCommand(++sequence, buttons, server.state.yaw, 0);
        server.applyCommand(command, SIM_DT);
        serverWorld.syncColliders();
        client.advance(intentFromCommand(command, AIM, intent), SIM_DT);
        clientPhysics.syncColliders();
        assertSameState(client.state, server.state, `sequence ${sequence}`);
      };
      for (let i = 0; i < 60; i++) tick(0);
      const floor = server.state.position.y;

      for (let press = 1; press <= 10; press++) {
        for (const buttons of [Button.Crouch, 0]) {
          for (let i = 0; i < 12; i++) {
            tick(buttons);
            const sunk = floor - server.state.position.y;
            assert.ok(Math.abs(sunk) < 0.002, `press ${press}, crouch ${buttons === 0 ? "released" : "held"}: ${(sunk * 1000).toFixed(1)} mm into the floor`);
            assert.ok(server.state.grounded, `press ${press}: off the ground`);
          }
        }
      }

      server.dispose();
      serverWorld.dispose();
      client.dispose();
      clientPhysics.dispose();
    });
  }
});

for (const map of [TRAINING_GAMEPLAY, MAP01_GAMEPLAY]) {
  describe(`simulation parity on ${map.id}`, () => {
    it("client prediction and server authority agree exactly on every tick", async () => {
      const { client, clientPhysics, server, serverWorld } = await pair(map);
      const intent = createMoveIntent();
      const commands = script(server.state.yaw);

      let moved = 0;
      let airborne = 0;
      let crouched = 0;
      for (const command of commands) {
        server.applyCommand(command, SIM_DT);
        serverWorld.syncColliders();

        client.advance(intentFromCommand(command, AIM, intent), SIM_DT);
        clientPhysics.syncColliders();

        assertSameState(client.state, server.state, `sequence ${command.sequence}`);
        if (Math.hypot(client.state.velocity.x, client.state.velocity.z) > 1) moved += 1;
        if (!client.state.grounded) airborne += 1;
        if (client.state.crouching) crouched += 1;
      }
      // The script must actually have exercised running, jumping and crouching.
      assert.ok(moved > 100 && airborne > 10 && crouched > 20, `moved ${moved}, airborne ${airborne}, crouched ${crouched}`);

      server.dispose();
      serverWorld.dispose();
      client.dispose();
      clientPhysics.dispose();
    });

    it("rewinding and replaying reproduces the straight run", async () => {
      const { client, clientPhysics, server, serverWorld } = await pair(map);
      const intent = createMoveIntent();
      const commands = script(server.state.yaw);

      const history: CharacterSimState[] = [];
      for (const command of commands) {
        client.advance(intentFromCommand(command, AIM, intent), SIM_DT);
        clientPhysics.syncColliders();
        history.push(snapshot(client.state));
      }
      const straight = snapshot(client.state);

      // Rewind to several points and replay everything after, as reconciliation
      // does, inside one frame.
      for (const from of [0, 77, 150, 260, 400]) {
        const at = history[from];
        assert.ok(at !== undefined);
        copyCharacterState(at, client.state);
        client.placeAtState();
        for (const command of commands.slice(from + 1)) {
          client.advance(intentFromCommand(command, AIM, intent), SIM_DT);
          clientPhysics.syncColliders();
        }
        assertSameState(client.state, straight, `replay from index ${from}`);
      }

      server.dispose();
      serverWorld.dispose();
      client.dispose();
      clientPhysics.dispose();
    });

    it("the server's two-commands-in-one-tick catch-up matches one command per tick", async () => {
      const { client, clientPhysics, server, serverWorld } = await pair(map);
      const intent = createMoveIntent();
      const commands = script(server.state.yaw);

      for (const command of commands) {
        client.advance(intentFromCommand(command, AIM, intent), SIM_DT);
        clientPhysics.syncColliders();
      }
      // The server applies the stream in pairs, syncing between, as Room does
      // when a held player catches up.
      for (let i = 0; i < commands.length; i += 2) {
        const first = commands[i];
        const second = commands[i + 1];
        assert.ok(first !== undefined);
        server.applyCommand(first, SIM_DT);
        if (second !== undefined) {
          serverWorld.syncColliders();
          server.applyCommand(second, SIM_DT);
        }
        serverWorld.syncColliders();
      }
      assertSameState(server.state, client.state, "after catch-up");

      server.dispose();
      serverWorld.dispose();
      client.dispose();
      clientPhysics.dispose();
    });
  });
}

/**
 * The worlds as they really differ. The server's holds every player in the
 * room; the client's holds only its own capsule, which was created somewhere
 * else and waited before adopting the server's state. Rapier's character
 * controller resolves wall contacts in the order its broad phase yields them,
 * so if either world ever indexed a capsule these runs part at the first wall,
 * by rounding first and then by whole ticks. Neither world is stepped after
 * the map is built (`ServerWorld`), and they must agree to the bit.
 */
describe("simulation parity against a full room", () => {
  it("other players and the client capsule's own past change nothing, even at walls", async () => {
    const map = MAP01_GAMEPLAY;
    const intent = createMoveIntent();
    let wallTicks = 0;

    for (const [index, spawn] of map.spawns.entries()) {
      for (const turn of [0.05, -0.05]) {
        const serverWorld = new ServerWorld(map);
        const server = new ServerPlayer(1, "server", serverWorld, spawn);
        for (let i = 0; i < 120 && !server.state.grounded; i++) {
          server.applyIdleTick(SIM_DT);
          serverWorld.syncColliders();
        }
        // The rest of a full room, running about elsewhere on the same world.
        const others: ServerPlayer[] = [];
        for (let k = 1; k < 8; k++) {
          const at = map.spawns[(index + k) % map.spawns.length] ?? spawn;
          const offset = k >= map.spawns.length ? 1.5 : 0;
          others.push(new ServerPlayer(1 + k, `other${k}`, serverWorld, { ...at, position: { ...at.position, x: at.position.x + offset } }));
        }

        const clientPhysics = await PhysicsWorld.create();
        addMapColliders(clientPhysics, map.geometry);
        const elsewhere = map.spawns[(index + 2) % map.spawns.length] ?? spawn;
        const client = new CharacterMotor(clientPhysics, elsewhere.position);
        // Waiting for the welcome, then spawning from the server's state.
        for (let i = 0; i < 37; i++) clientPhysics.syncColliders();
        copyCharacterState(server.state, client.state);
        client.placeAtState();

        let yaw = server.state.yaw;
        for (let sequence = 1; sequence <= 150; sequence++) {
          yaw += turn;
          const command = createInputCommand(sequence, Button.Forward | Button.Sprint, yaw, 0);
          const fromX = client.state.position.x;
          const fromZ = client.state.position.z;
          const speedBefore = Math.hypot(client.state.velocity.x, client.state.velocity.z);
          server.applyCommand(command, SIM_DT);
          for (const other of others) {
            other.applyCommand(createInputCommand(sequence, Button.Forward | Button.Sprint, other.state.yaw - turn, 0), SIM_DT);
          }
          serverWorld.syncColliders();

          client.advance(intentFromCommand(command, AIM, intent), SIM_DT);
          clientPhysics.syncColliders();

          assertSameState(client.state, server.state, `spawn ${index}, turning ${turn}, sequence ${sequence}`);
          // Blocked: covered clearly less ground than the speed it had allows.
          const moved = Math.hypot(client.state.position.x - fromX, client.state.position.z - fromZ);
          if (speedBefore > 4 && moved < 0.9 * speedBefore * SIM_DT) wallTicks += 1;
        }

        for (const other of others) other.dispose();
        server.dispose();
        serverWorld.dispose();
        client.dispose();
        clientPhysics.dispose();
      }
    }
    // The runs must actually have slid along walls, where this used to fail.
    assert.ok(wallTicks > 20, `only ${wallTicks} blocked ticks`);
  });
});
