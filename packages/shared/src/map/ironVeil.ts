import { vec3 } from "../math/index.ts";

import type { ArenaBox, ArenaSurface, GameplayMap, SpawnPoint } from "./types.ts";

/**
 * IRON VEIL — an industrial complex. **So far one slice of it**: a loading yard
 * and the warehouse it serves, walled in so that it can be played on its own.
 *
 * Built from modules, and each module's boxes from one function here, so that a
 * container is the same container wherever it stands. The client draws one
 * model over each module (`client/src/map/ironVeil.ts`) and takes its place
 * from these boxes; no coordinate is written twice.
 *
 * Looking down, +X right and −Z away:
 *
 * ```
 *   ┌───────────────────────────┬───────────────┐  z −14
 *   │ WAREHOUSE (floor y = 1)   ╞══╗    ┌──┐    │
 *   │        ▒▒ machine ▒▒      ╞══╝    │  │ ←──┼── open container: a tunnel
 *   │  bay        bay    (shut) │ steps └──┘    │
 *   ├──╡ ╞──────╡ ╞─────────────┘      EAST     │  z −2
 *   │  DOCK (y = 1)             ╞═ steps  LANE  │
 *   ├────┬──────────────────────┘               │  z +1
 *   │ramp│   ▪       ▪              ┌──┐        │
 *   │    │        YARD    ▒▒        │2x│ ← stack│
 *   │        ┌────────┐             └──┘        │
 *   │    ▪   └────────┘    ▪                    │
 *   └───────────────────────────────────────────┘  z +14
 *  x −18                                      x +18
 * ```
 *
 * The dock is 1 m high: cover for someone crouched in the yard, and a jump up
 * for anyone who will not go round by the ramp or the steps.
 */

const HALF_X = 18;
const HALF_Z = 14;
const FLOOR_THICKNESS = 1;

/** Walls come in pieces of this width, metres. */
const MODULE = 4;
const WALL_HEIGHT = 4.5;
const WALL_THICKNESS = 0.3;
const HALF_WALL = WALL_THICKNESS / 2;

/** Height of the dock and the warehouse floor, metres. Low cover, as on MAP01. */
const DOCK = 1;
/** The warehouse: its east wall's outer face, its front's, and the edge of the dock. */
const WAREHOUSE_X = 6;
const WAREHOUSE_Z = -2;
const DOCK_Z = 1;
const ROOF_THICKNESS = 0.2;
/** The strip of roof left open over the machine, z. Daylight indoors, and a place to find. */
const SKYLIGHT = [-9.2, -6.8] as const;

/** Clear opening of a loading bay, metres. */
const BAY_WIDTH = 3.2;
const BAY_HEIGHT = 3.3;

/** A 20-foot container, outside, metres. */
const CONTAINER = { length: 6.06, height: 2.59, width: 2.44 } as const;
const CONTAINER_WALL = 0.1;
const CONTAINER_FLOOR = 0.15;

/** Steps: under the 0.45 m a player climbs, on treads wider than the capsule. */
const STEP_RISE = 0.25;
const STEP_DEPTH = 0.9;
const STEPS_WIDTH = 3;

const RAMP_RUN = 4.5;
const RAMP_WIDTH = 3.2;
const RAMP_THICKNESS = 1;
const RAMP_ANGLE = Math.atan2(DOCK, RAMP_RUN);

/** Which way a module's long side runs. */
type Along = "x" | "z";

/** A box standing on `y`, by its size along the module, up, and across it. */
function standing(
  name: string,
  surface: ArenaSurface,
  [x, y, z]: readonly [number, number, number],
  [length, height, width]: readonly [number, number, number],
  along: Along = "x",
): ArenaBox {
  return {
    name,
    position: [x, y + height / 2, z],
    size: along === "x" ? [length, height, width] : [width, height, length],
    surface,
  };
}

function wall(name: string, x: number, y: number, z: number, along: Along): ArenaBox {
  return standing(name, "wall", [x, y, z], [MODULE, WALL_HEIGHT, WALL_THICKNESS], along);
}

/** A run of wall modules, named `<name>-0` and on from its first end. */
function walls(name: string, count: number, x: number, y: number, z: number, along: Along): ArenaBox[] {
  return Array.from({ length: count }, (_, i) =>
    wall(`${name}-${i}`, along === "x" ? x + i * MODULE : x, y, along === "z" ? z + i * MODULE : z, along),
  );
}

/** A wall module with a loading bay in it: two posts and what is over them. */
function bay(name: string, x: number, y: number, z: number, along: Along): ArenaBox[] {
  const post = (MODULE - BAY_WIDTH) / 2;
  const out = (MODULE - post) / 2;
  const [dx, dz] = along === "x" ? [out, 0] : [0, out];
  return [
    standing(`${name}-a`, "wall", [x - dx, y, z - dz], [post, BAY_HEIGHT, WALL_THICKNESS], along),
    standing(`${name}-b`, "wall", [x + dx, y, z + dz], [post, BAY_HEIGHT, WALL_THICKNESS], along),
    standing(`${name}-head`, "wall", [x, y + BAY_HEIGHT, z], [MODULE, WALL_HEIGHT - BAY_HEIGHT, WALL_THICKNESS], along),
  ];
}

function container(name: string, x: number, y: number, z: number, along: Along): ArenaBox {
  return standing(name, "prop", [x, y, z], [CONTAINER.length, CONTAINER.height, CONTAINER.width], along);
}

/** A container open at both ends, to walk through. */
function openContainer(name: string, x: number, z: number, along: Along): ArenaBox[] {
  const { length, height, width } = CONTAINER;
  const out = (width - CONTAINER_WALL) / 2;
  const [dx, dz] = along === "x" ? [0, out] : [out, 0];
  const inner = height - CONTAINER_FLOOR - CONTAINER_WALL;
  return [
    standing(`${name}-floor`, "prop", [x, 0, z], [length, CONTAINER_FLOOR, width], along),
    standing(`${name}-a`, "prop", [x - dx, CONTAINER_FLOOR, z - dz], [length, inner, CONTAINER_WALL], along),
    standing(`${name}-b`, "prop", [x + dx, CONTAINER_FLOOR, z + dz], [length, inner, CONTAINER_WALL], along),
    standing(`${name}-roof`, "prop", [x, height - CONTAINER_WALL, z], [length, CONTAINER_WALL, width], along),
  ];
}

/** Steps down from the dock toward +X, from its edge at `x`. */
function steps(name: string, x: number, z: number): ArenaBox[] {
  return Array.from({ length: Math.round(DOCK / STEP_RISE) - 1 }, (_, i) =>
    standing(`${name}-${i}`, "accent", [x + (i + 0.5) * STEP_DEPTH, 0, z], [STEP_DEPTH, DOCK - (i + 1) * STEP_RISE, STEPS_WIDTH]),
  );
}

/** A slab of roof between two z. */
function roof(name: string, from: number, to: number): ArenaBox {
  const [west, east] = [-HALF_X - WALL_THICKNESS, WAREHOUSE_X + 0.1];
  return standing(
    name,
    "wall",
    [(west + east) / 2, DOCK + WALL_HEIGHT, (from + to) / 2],
    [east - west, ROOF_THICKNESS, to - from],
  );
}

const CRATE = [1.5, 1.5, 1.5] as const;
const BLOCK = [2, 1, 0.8] as const;
const PALLET = [1.2, 1, 1.2] as const;

const outer = { x: 2 * (HALF_X + WALL_THICKNESS), z: 2 * (HALF_Z + WALL_THICKNESS) };

export const IRON_VEIL_GEOMETRY: readonly ArenaBox[] = [
  // ---- Ground ----
  { name: "iv-yard", position: [0, -FLOOR_THICKNESS / 2, 0], size: [outer.x, FLOOR_THICKNESS, outer.z], surface: "floor" },
  {
    name: "iv-dock",
    position: [(WAREHOUSE_X - HALF_X) / 2, DOCK / 2, (DOCK_Z - HALF_Z) / 2],
    size: [WAREHOUSE_X + HALF_X, DOCK, DOCK_Z + HALF_Z],
    surface: "floor",
  },

  // ---- The wall round the yard ----
  ...walls("iv-fence-s", 9, -16, 0, HALF_Z + HALF_WALL, "x"),
  ...walls("iv-fence-e", 7, HALF_X + HALF_WALL, 0, -12, "z"),
  ...walls("iv-fence-w", 4, -HALF_X - HALF_WALL, 0, 0, "z"),
  ...walls("iv-fence-n", 3, 8, 0, -HALF_Z - HALF_WALL, "x"),

  // ---- The warehouse ----
  ...walls("iv-back", 6, -16, DOCK, -HALF_Z - HALF_WALL, "x"),
  ...walls("iv-side", 3, -HALF_X - HALF_WALL, DOCK, -12, "z"),
  wall("iv-front-0", -16, DOCK, WAREHOUSE_Z - HALF_WALL, "x"),
  ...bay("iv-bay-1", -12, DOCK, WAREHOUSE_Z - HALF_WALL, "x"),
  wall("iv-front-2", -8, DOCK, WAREHOUSE_Z - HALF_WALL, "x"),
  ...bay("iv-bay-3", -4, DOCK, WAREHOUSE_Z - HALF_WALL, "x"),
  wall("iv-bay-shut", 0, DOCK, WAREHOUSE_Z - HALF_WALL, "x"),
  wall("iv-front-5", 4, DOCK, WAREHOUSE_Z - HALF_WALL, "x"),
  wall("iv-end-0", WAREHOUSE_X - HALF_WALL, DOCK, -12, "z"),
  ...bay("iv-bay-east", WAREHOUSE_X - HALF_WALL, DOCK, -8, "z"),
  wall("iv-end-2", WAREHOUSE_X - HALF_WALL, DOCK, -4, "z"),
  roof("iv-roof-back", -HALF_Z - WALL_THICKNESS, SKYLIGHT[0]),
  // Runs on over the dock as its canopy.
  roof("iv-roof-front", SKYLIGHT[1], DOCK_Z - 0.4),

  // ---- Up to the dock ----
  {
    name: "iv-ramp",
    // From the middle of its top face, which joins the dock's edge to the yard.
    position: [
      -HALF_X + RAMP_WIDTH / 2,
      DOCK / 2 - (RAMP_THICKNESS / 2) * Math.cos(RAMP_ANGLE),
      DOCK_Z + RAMP_RUN / 2 - (RAMP_THICKNESS / 2) * Math.sin(RAMP_ANGLE),
    ],
    size: [RAMP_WIDTH, RAMP_THICKNESS, Math.hypot(DOCK, RAMP_RUN)],
    rotation: [RAMP_ANGLE, 0],
    surface: "ramp",
  },
  ...steps("iv-steps-dock", WAREHOUSE_X, (WAREHOUSE_Z + DOCK_Z) / 2),
  ...steps("iv-steps-east", WAREHOUSE_X, -8),

  // ---- Inside ----
  standing("iv-machine", "prop", [-5, DOCK, -8], [3.4, 2.2, 1.8]),
  standing("iv-crate-a", "prop", [-13.6, DOCK, -10.6], CRATE),
  standing("iv-crate-b", "prop", [-12.1, DOCK, -10.6], CRATE),
  standing("iv-crate-c", "prop", [0.4, DOCK, -11.2], CRATE),
  standing("iv-pallet-a", "prop", [-9.4, DOCK, -4.4], PALLET),
  standing("iv-pallet-b", "prop", [1.8, DOCK, -5.2], PALLET),

  // ---- The east lane ----
  ...openContainer("iv-tunnel", 13, -7, "z"),
  standing("iv-cabinet-lane", "prop", [16.9, 0, -2.4], [1.8, 2.2, 0.9]),
  standing("iv-block-lane", "prop", [9.4, 0, -12.4], BLOCK),

  // ---- The yard ----
  container("iv-container-low", -6, 0, 8.5, "x"),
  container("iv-container-stack", 13.5, 0, 6, "z"),
  container("iv-container-top", 13.5, CONTAINER.height, 6, "z"),
  standing("iv-generator", "prop", [4.5, 0, 7], [3, 2, 1.4]),
  standing("iv-block-a", "prop", [-0.4, 0, 4.4], BLOCK),
  standing("iv-block-b", "prop", [8.6, 0, 9.6], BLOCK, "z"),
  standing("iv-block-c", "prop", [-12, 0, 5.4], BLOCK),
  standing("iv-block-d", "prop", [9.6, 0, 2.6], BLOCK, "z"),
  standing("iv-cabinet-yard", "prop", [-11.6, 0, 11.8], [1.8, 2.2, 0.9], "z"),
  standing("iv-crate-d", "prop", [2.2, 0, 11.4], CRATE),
  standing("iv-crate-e", "prop", [3.7, 0, 11.4], CRATE),
  standing("iv-pallet-c", "prop", [-13.6, 0, 9.2], PALLET),
];

/** Six for now, none in sight of another. The whole map is to have eight or more. */
export const IRON_VEIL_SPAWNS: readonly SpawnPoint[] = [
  { id: "IV1-YARD-WEST", position: vec3(-16, 0.6, 12), yaw: -Math.PI / 5, cover: "cabinet to the east" },
  { id: "IV2-YARD-EAST", position: vec3(16.4, 0.6, 5), yaw: 0, cover: "the container stack to the west" },
  { id: "IV3-LANE", position: vec3(16.4, 0.6, -10), yaw: Math.PI / 2, cover: "the open container to the west" },
  { id: "IV4-WAREHOUSE-WEST", position: vec3(-16, DOCK + 0.6, -12.4), yaw: Math.PI, cover: "crates to the east" },
  { id: "IV5-WAREHOUSE-EAST", position: vec3(4.4, DOCK + 0.6, -4.2), yaw: Math.PI / 2, cover: "the front wall to the south, the machine to the west" },
  { id: "IV6-YARD-SOUTH", position: vec3(-6, 0.6, 11.8), yaw: -Math.PI / 2, cover: "a container to the north" },
];

export const IRON_VEIL_GAMEPLAY: GameplayMap = {
  id: "IRON_VEIL",
  name: "Iron Veil",
  summary: "First slice of the industrial complex: a loading yard and its warehouse.",
  bounds: { x: [-HALF_X, HALF_X], z: [-HALF_Z, HALF_Z] },
  geometry: IRON_VEIL_GEOMETRY,
  spawns: IRON_VEIL_SPAWNS,
};
