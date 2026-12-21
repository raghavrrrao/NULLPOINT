import {
  INTERPOLATION_SAMPLES,
  MAX_EXTRAPOLATION_MS,
  MAX_HEALTH,
  StateFlag,
  angleDelta,
  travelSpeed,
  wrapAngle,
  type PlayerSnapshotState,
  type Vec3,
} from "@nullpoint/shared";

/**
 * Two consecutive samples further apart than this are a teleport — a respawn,
 * or a reset by the server — and are not blended across. Nothing a player can
 * do moves them 4 m in one 50 ms snapshot interval.
 */
const TELEPORT_DISTANCE = 4;

export const PlaybackMode = {
  /** Between two received states. */
  Interpolate: "interpolate",
  /** Past the newest state, projected along its velocity for a short while. */
  Extrapolate: "extrapolate",
  /** Past even that, or before the oldest state: held still. */
  Hold: "hold",
} as const;
export type PlaybackMode = (typeof PlaybackMode)[keyof typeof PlaybackMode];

/** A remote player as drawn at one instant. */
export interface RemotePose {
  readonly position: Vec3;
  readonly velocity: Vec3;
  yaw: number;
  pitch: number;
  stateFlags: number;
  /** Discrete, like the flags: never blended. */
  health: number;
  /**
   * Horizontal speed actually travelled over the pair of states drawn between,
   * or the pair at the end held at, m/s (`travelSpeed`) — what the server's
   * rewind takes the hit volumes' gait from.
   */
  travelSpeed: number;
  mode: PlaybackMode;
}

export function createRemotePose(): RemotePose {
  return {
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    stateFlags: 0,
    health: MAX_HEALTH,
    travelSpeed: 0,
    mode: PlaybackMode.Hold,
  };
}

interface Sample {
  readonly timeMs: number;
  readonly state: PlayerSnapshotState;
}

/**
 * One remote player's recent states, and where to draw it at a playback time.
 *
 * Remote players are drawn in the past — at the server time `NetClock` gives —
 * so there are almost always two real states either side to blend between,
 * and what is shown is what actually happened rather than a guess. When the
 * stream stalls the newest state is carried forward along its velocity for at
 * most `MAX_EXTRAPOLATION_MS`, then held.
 */
export class EntityInterpolator {
  private readonly samples: Sample[] = [];

  get sampleCount(): number {
    return this.samples.length;
  }

  get newestTimeMs(): number {
    return this.samples[this.samples.length - 1]?.timeMs ?? Number.NEGATIVE_INFINITY;
  }

  push(timeMs: number, state: PlayerSnapshotState): void {
    if (timeMs <= this.newestTimeMs) return;
    this.samples.push({ timeMs, state });
    if (this.samples.length > INTERPOLATION_SAMPLES) this.samples.shift();
  }

  /** Writes the pose at `timeMs` into `out`. False if there is nothing yet. */
  sample(timeMs: number, out: RemotePose): boolean {
    const count = this.samples.length;
    const first = this.samples[0];
    const last = this.samples[count - 1];
    if (first === undefined || last === undefined) return false;

    if (timeMs <= first.timeMs) {
      write(out, first.state, PlaybackMode.Hold);
      out.travelSpeed = pairSpeed(first, this.samples[1]);
      return true;
    }

    if (timeMs >= last.timeMs) {
      const ahead = Math.min(timeMs - last.timeMs, MAX_EXTRAPOLATION_MS);
      write(out, last.state, timeMs - last.timeMs <= MAX_EXTRAPOLATION_MS ? PlaybackMode.Extrapolate : PlaybackMode.Hold);
      out.travelSpeed = pairSpeed(this.samples[count - 2], last);
      const seconds = ahead / 1000;
      out.position.x += last.state.velocity.x * seconds;
      out.position.z += last.state.velocity.z * seconds;
      // A grounded character's vertical velocity is the controller pressing it
      // onto the floor; projecting it would sink the character into the ground.
      if ((last.state.stateFlags & StateFlag.Grounded) === 0) {
        out.position.y += last.state.velocity.y * seconds;
      }
      return true;
    }

    // The newest pair straddling `timeMs`. Samples are few and the search runs
    // from the newest end, where the playback time almost always is.
    let index = count - 2;
    while (index > 0 && (this.samples[index]?.timeMs ?? 0) > timeMs) index -= 1;
    const a = this.samples[index];
    const b = this.samples[index + 1];
    if (a === undefined || b === undefined) {
      write(out, last.state, PlaybackMode.Hold);
      return true;
    }

    const t = (timeMs - a.timeMs) / (b.timeMs - a.timeMs);
    if (
      Math.hypot(
        b.state.position.x - a.state.position.x,
        b.state.position.y - a.state.position.y,
        b.state.position.z - a.state.position.z,
      ) > TELEPORT_DISTANCE
    ) {
      write(out, t < 1 ? a.state : b.state, PlaybackMode.Interpolate);
      return true;
    }

    const from = a.state;
    const to = b.state;
    out.position.x = from.position.x + (to.position.x - from.position.x) * t;
    out.position.y = from.position.y + (to.position.y - from.position.y) * t;
    out.position.z = from.position.z + (to.position.z - from.position.z) * t;
    out.velocity.x = from.velocity.x + (to.velocity.x - from.velocity.x) * t;
    out.velocity.y = from.velocity.y + (to.velocity.y - from.velocity.y) * t;
    out.velocity.z = from.velocity.z + (to.velocity.z - from.velocity.z) * t;
    // The short way round, or a turn through ±π spins the wrong way.
    out.yaw = wrapAngle(from.yaw + angleDelta(from.yaw, to.yaw) * t);
    out.pitch = from.pitch + (to.pitch - from.pitch) * t;
    // Flags are discrete: take whichever state is nearer in time.
    out.stateFlags = t < 0.5 ? from.stateFlags : to.stateFlags;
    out.health = (t < 0.5 ? from.health : to.health) ?? MAX_HEALTH;
    out.travelSpeed = pairSpeed(a, b);
    out.mode = PlaybackMode.Interpolate;
    return true;
  }
}

function write(out: RemotePose, state: PlayerSnapshotState, mode: PlaybackMode): void {
  out.position.x = state.position.x;
  out.position.y = state.position.y;
  out.position.z = state.position.z;
  out.velocity.x = state.velocity.x;
  out.velocity.y = state.velocity.y;
  out.velocity.z = state.velocity.z;
  out.yaw = state.yaw;
  out.pitch = state.pitch;
  out.stateFlags = state.stateFlags;
  out.health = state.health ?? MAX_HEALTH;
  out.travelSpeed = 0;
  out.mode = mode;
}

/** Speed travelled from one sample to the next, as the server's rewind measures it; 0 without both. */
function pairSpeed(from: Sample | undefined, to: Sample | undefined): number {
  if (from === undefined || to === undefined) return 0;
  return travelSpeed(from.state.position, to.state.position, to.timeMs - from.timeMs);
}
