import { IRON_VEIL_GAMEPLAY, IRON_VEIL_GEOMETRY } from "@nullpoint/shared";

import type { DecorBox, MapDefinition, Placement } from "./types.ts";

/**
 * IRON VEIL: the client's half, which is how it looks.
 *
 * What is solid is in shared, and so is where it stands: a model placed over
 * boxes takes its place from them, so that moving one there moves both. Only
 * decoration has coordinates here.
 */

const QUARTER = Math.PI / 2;

/** One model over the boxes of these names, standing on their foot, in their middle. */
function over(model: string, covers: readonly string[], yaw = 0, tint?: number): Placement {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const name of covers) {
    const box = IRON_VEIL_GEOMETRY.find((candidate) => candidate.name === name);
    if (box === undefined) throw new Error(`IRON VEIL has no box "${name}" for a ${model}`);
    for (const axis of [0, 1, 2] as const) {
      low[axis] = Math.min(low[axis] ?? 0, box.position[axis] - box.size[axis] / 2);
      high[axis] = Math.max(high[axis] ?? 0, box.position[axis] + box.size[axis] / 2);
    }
  }
  const [x0 = 0, y0 = 0, z0 = 0] = low;
  const [x1 = 0, , z1 = 0] = high;
  return { model, position: [(x0 + x1) / 2, y0, (z0 + z1) / 2], yaw, covers, ...(tint === undefined ? {} : { tint }) };
}

/** The same model over each box whose name begins so. */
function overEach(model: string, prefix: string, yaw = 0): Placement[] {
  return IRON_VEIL_GEOMETRY.filter((box) => box.name.startsWith(prefix)).map((box) => over(model, [box.name], yaw));
}

const decoration = (model: string, x: number, y: number, z: number, yaw = 0): Placement => ({
  model,
  position: [x, y, z],
  yaw,
  covers: [],
});

const bay = (name: string, yaw = 0): Placement => over("dock-bay", [`${name}-a`, `${name}-b`, `${name}-head`], yaw);
const steps = (name: string): Placement => over("dock-steps", [0, 1, 2].map((i) => `${name}-${i}`), -QUARTER);

/** The colours of containers: worn, and none near the players' own. */
const RUST = 0xc4553a;
const OCHRE = 0xe0a23c;
const SEA = 0x4f8a94;

const SOLID: readonly Placement[] = [
  ...overEach("wall-concrete", "iv-fence-s"),
  ...overEach("wall-concrete", "iv-fence-n"),
  ...overEach("wall-concrete", "iv-fence-e", QUARTER),
  ...overEach("wall-concrete", "iv-fence-w", QUARTER),

  ...overEach("wall-cladding", "iv-back"),
  ...overEach("wall-cladding", "iv-front"),
  ...overEach("wall-cladding", "iv-side", QUARTER),
  ...overEach("wall-cladding", "iv-end", QUARTER),
  bay("iv-bay-1"),
  bay("iv-bay-3"),
  bay("iv-bay-east", QUARTER),
  over("dock-bay-shut", ["iv-bay-shut"]),
  steps("iv-steps-dock"),
  steps("iv-steps-east"),

  over("machine", ["iv-machine"]),
  over("generator", ["iv-generator"]),
  over("container", ["iv-container-low"], 0, RUST),
  over("container", ["iv-container-stack"], QUARTER, SEA),
  over("container", ["iv-container-top"], -QUARTER, OCHRE),
  over("container-open", ["iv-tunnel-floor", "iv-tunnel-a", "iv-tunnel-b", "iv-tunnel-roof"], QUARTER),
  over("cabinet", ["iv-cabinet-lane"]),
  over("cabinet", ["iv-cabinet-yard"], QUARTER),
  ...overEach("pallet-stack", "iv-pallet"),
  ...overEach("crate", "iv-crate"),
  over("concrete-block", ["iv-block-lane"]),
  over("concrete-block", ["iv-block-a"]),
  over("concrete-block", ["iv-block-b"], QUARTER),
  over("concrete-block", ["iv-block-c"]),
  over("concrete-block", ["iv-block-d"], QUARTER),
];

const DECORATION: readonly Placement[] = [
  // Under the warehouse roof.
  ...[-14, -10, -6, -2, 2].map((x) => decoration("roof-truss", x, 4.8, -8)),
  ...[-12, -4, 3].flatMap((x) => [-11.6, -4.4].map((z) => decoration("lamp-hanging", x, 4.7, z))),
  // On the canopy, to the yard.
  decoration("sign-iron-veil", -2.5, 5.15, 0.68, Math.PI),
  // Along the yard's walls, above anyone's head.
  ...[-14, -10, -6, -2, 2, 6, 10, 14].map((x) => decoration("pipe-run", x, 3.3, 13.8)),
  ...[-12, -8, -4, 0, 4, 8].map((z) => decoration("pipe-run", 17.8, 3.3, z, QUARTER)),
  // Beyond the walls, one landmark to each side: a player who sees any of them knows where they face.
  decoration("chimney", 30, 0, -38),
  decoration("silo-group", -31, 0, 6, QUARTER),
  decoration("hall", 32, 0, 6, QUARTER),
  decoration("hall", -4, 0, 28, 0),
];

const MARKING = 0xb9b4a6;
const HAZARD = 0xc58a1a;
const DOCK_TOP = 1.008;

const DECOR: readonly DecorBox[] = [
  // The land outside, seen from on top of a container.
  { name: "iv-land", position: [0, -0.7, 0], size: [400, 1, 400], colour: 0x4a4d49 },
  { name: "iv-mark-dock", position: [-4.4, DOCK_TOP, 0.88], size: [20.8, 0.016, 0.16], colour: HAZARD },
  // Where the trucks back in.
  ...[-14, -10, -6, -2, 2].map((x): DecorBox => ({ name: `iv-mark-bay-${x}`, position: [x, 0.006, 3.6], size: [0.12, 0.012, 5], colour: MARKING })),
  { name: "iv-mark-lane-w", position: [9.4, 0.006, -4], size: [0.12, 0.012, 15], colour: MARKING },
  { name: "iv-mark-lane-e", position: [15.6, 0.006, -4], size: [0.12, 0.012, 15], colour: MARKING },
];

export const IRON_VEIL: MapDefinition = {
  ...IRON_VEIL_GAMEPLAY,
  decor: DECOR,
  placements: [...SOLID, ...DECORATION],
  finishes: {
    "iv-yard": "asphalt",
    "iv-dock": "concrete-floor",
    "iv-ramp": "concrete-floor",
    "iv-roof-back": "roof-steel",
    "iv-roof-front": "roof-steel",
  },
  targets: [],
  bots: [],
  lighting: {
    keyColour: 0xffe3bd,
    keyIntensity: 3.2,
    // Late afternoon from the south-west: on the front of the warehouse, and in through its bays and its skylight.
    keyDirection: [0.55, -1, -0.62],
    skyColour: 0xbfd0de,
    groundColour: 0x6d675d,
    hemisphereIntensity: 0.22,
    ambientIntensity: 0.1,
    fogColour: 0xb4bcc0,
    // Haze enough to set the halls outside back, too thin to hide anyone inside the walls.
    fogDensity: 0.0045,
    shadowNormalBias: 0.06,
    sky: { zenith: 0x5f86ad, horizon: 0xcfd3d0, ground: 0x6b675f, cloud: 0xe9e7e2, cloudiness: 0.8, intensity: 0.75 },
  },
};
