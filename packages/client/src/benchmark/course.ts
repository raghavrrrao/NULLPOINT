import { angleDelta, vec3, yawFromDirection } from "@nullpoint/shared";

/**
 * The fixed route round a map that every benchmark player runs, the measured
 * one and the scripted ones alike, so that two runs of the benchmark draw the
 * same views.
 */

export interface Waypoint {
  readonly x: number;
  readonly z: number;
}

export interface Course {
  readonly lap: readonly Waypoint[];
  /** The way from where a player starts to a waypoint of the lap, that one included. */
  entry(start: Waypoint): Waypoint[];
}

/** One lap: past the entry cover, up the east of the centre, under the platform's edge, back down the west. */
const MAP01_LAP: readonly Waypoint[] = [
  { x: 9.5, z: 9.3 },
  { x: 9.5, z: -6.8 },
  { x: 0, z: -6.8 },
  { x: 0, z: 4.7 },
  { x: -9.5, z: 5 },
  { x: -9.5, z: 9.3 },
];

/** Near enough to a waypoint to turn for the next, m: a sprint covers 0.8 m between two looks at the position. */
const ARRIVAL = 1.2;

/** The way from a MAP01 spawn to the lap, around the cover each spawn stands behind. */
function map01Entry(spawn: Waypoint): Waypoint[] {
  const side = spawn.x < 0 ? -1 : 1;
  const inner = [{ x: side * 10.5, z: 16 }, { x: side * 9.5, z: 9.3 }];
  // The route spawns are walled off from the centre: out through the south.
  return Math.abs(spawn.x) > 17 ? [{ x: side * 18, z: spawn.z }, { x: side * 18, z: 16 }, ...inner] : inner;
}

/**
 * Up the ramp, through the warehouse past the machine, down the east steps, back
 * through the open container and round the yard: everything the slice has to draw.
 */
const IRON_VEIL_LAP: readonly Waypoint[] = [
  { x: -16.4, z: 7.5 },
  { x: -16.4, z: -0.4 },
  { x: -12, z: -0.5 },
  { x: -12, z: -6 },
  { x: -2, z: -6 },
  { x: 2.5, z: -8 },
  { x: 10, z: -8 },
  { x: 10.4, z: -10.8 },
  { x: 13, z: -12.2 },
  { x: 13, z: -1 },
  { x: 11.1, z: 1 },
  { x: 11.1, z: 12.6 },
  { x: 6.3, z: 12.6 },
  { x: 5.8, z: 9.2 },
  { x: -1.2, z: 9.2 },
  { x: -1.2, z: 6.3 },
  { x: -10.4, z: 6.5 },
];

/** From each IRON VEIL spawn, by where it is, to the lap. */
const IRON_VEIL_ENTRIES: readonly (readonly [from: Waypoint, ...to: Waypoint[]])[] = [
  [{ x: -16, z: 12 }, { x: -16.4, z: 7.5 }],
  [{ x: 16.4, z: 5 }, { x: 16.4, z: 0 }, { x: 13, z: -1 }],
  [{ x: 16.4, z: -10 }, { x: 16.2, z: -12.4 }, { x: 13, z: -12.2 }],
  [{ x: -16, z: -12.4 }, { x: -16, z: -6 }, { x: -12, z: -6 }],
  [{ x: 4.4, z: -4.2 }, { x: 4.2, z: -7 }, { x: 2.5, z: -8 }],
  [{ x: -6, z: 11.8 }, { x: -1.2, z: 11.8 }, { x: -1.2, z: 9.2 }],
];

/** From the nearest spawn: in a full room a player may start a step or two beside it. */
function ironVeilEntry(start: Waypoint): Waypoint[] {
  const away = ({ x, z }: Waypoint): number => Math.hypot(x - start.x, z - start.z);
  const [nearest] = [...IRON_VEIL_ENTRIES].sort(([a], [b]) => away(a) - away(b));
  return nearest === undefined ? [] : nearest.slice(1);
}

/** The course of each map that has one, by the map's id. */
export const COURSES: Readonly<Record<string, Course>> = {
  MAP01: { lap: MAP01_LAP, entry: map01Entry },
  IRON_VEIL: { lap: IRON_VEIL_LAP, entry: ironVeilEntry },
};

/** Follows the course from a spawn. Even-numbered players run it one way round and odd the other, so they meet. */
export class CourseRunner {
  private readonly route: Waypoint[];
  private readonly lap: readonly Waypoint[];
  private next = 0;

  constructor(spawn: Waypoint, reversed: boolean, mapId = "MAP01") {
    const course = COURSES[mapId];
    if (course === undefined) throw new Error(`${mapId} has no benchmark course`);
    this.route = course.entry(spawn);
    const lap = reversed ? [...course.lap].reverse() : [...course.lap];
    const joins = this.route.at(-1);
    const from = lap.findIndex((point) => point.x === joins?.x && point.z === joins.z);
    this.lap = [...lap.slice(from + 1), ...lap.slice(0, from + 1)];
  }

  /** The yaw to run at from here. */
  steer(x: number, z: number): number {
    let target = this.target();
    if (Math.hypot(target.x - x, target.z - z) < ARRIVAL) {
      this.next += 1;
      target = this.target();
    }
    return yawFromDirection(vec3(target.x - x, 0, target.z - z));
  }

  /** Waypoints reached so far. */
  get reached(): number {
    return this.next;
  }

  private target(): Waypoint {
    const point = this.route[this.next] ?? this.lap[(this.next - this.route.length) % this.lap.length];
    if (point === undefined) throw new Error("the course has no waypoints");
    return point;
  }
}

/** Turns `yaw` toward `target` by at most `limit` radians. */
export function turnToward(yaw: number, target: number, limit: number): number {
  const turn = angleDelta(yaw, target);
  return yaw + Math.max(-limit, Math.min(limit, turn));
}
