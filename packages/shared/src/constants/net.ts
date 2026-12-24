/**
 * Networked-movement tuning (Phase 4). One source of truth for both runtimes.
 *
 * Wire-level rates (`SNAPSHOT_HZ`, `INPUT_HZ`) and the §5.3 baseline timings
 * stay in `protocol/constants.ts` because the protocol defines them. These are
 * implementation choices on either side of it, measured and recorded in
 * `PROJECT_STATUS.md` (Phase 4).
 */

/**
 * Commands repeated in every `C_INPUT` beyond the new ones (§4.2). Three covers
 * two consecutive lost frames; §8's bandwidth estimate assumes it.
 */
export const INPUT_REDUNDANCY = 3;

/** Commands the client keeps for replay, ~4 s at 60 Hz. Older ones are unrecoverable anyway. */
export const PREDICTION_HISTORY = 256;

/**
 * Position error at the acknowledged tick beyond which the client rewinds and
 * replays, metres. Both sides run the same code on the same Rapier build, so
 * honest error is float noise far below this; anything above it is a genuine
 * disagreement.
 */
export const RECONCILE_POSITION_TOLERANCE = 0.01;
/** The same, for velocity, m/s. */
export const RECONCILE_VELOCITY_TOLERANCE = 0.05;

/**
 * Rate a correction's visual offset decays at, 1/s. The simulation snaps; the
 * drawn character glides over ~0.1 s, so a small correction is never a pop.
 */
export const CORRECTION_SMOOTHING_RATE = 20;
/** Corrections larger than this are drawn as a snap, metres — gliding across a map looks worse. */
export const CORRECTION_SNAP_DISTANCE = 2;

/**
 * How far behind the newest snapshot remote players are drawn, ms. Two snapshot
 * intervals: one lost or late snapshot still leaves a later one to interpolate
 * toward. Grown by measured jitter, up to the maximum.
 */
export const INTERPOLATION_DELAY_MS = 100;
export const MAX_INTERPOLATION_DELAY_MS = 250;
/** Past the newest snapshot, motion is extrapolated for at most this long, then held, ms. */
export const MAX_EXTRAPOLATION_MS = 100;
/** Snapshot samples kept per remote player. */
export const INTERPOLATION_SAMPLES = 32;
/** Snapshot states the client keeps as possible delta baselines. */
export const CLIENT_BASELINE_HISTORY = 64;
/** Snapshot states the server keeps as possible delta baselines, ~1.6 s at 20 Hz. */
export const SERVER_BASELINE_HISTORY = 32;

/** RTT probe interval, ms. Well under §6.1's ping limit of 4/s. */
export const PING_INTERVAL_MS = 500;

/**
 * Ticks a server holds a player that has stopped sending input before it
 * simulates them without it, 250 ms.
 *
 * Holding — rather than simulating an empty input — is what keeps the server's
 * state at an acknowledged sequence identical to the client's prediction of it:
 * an invented idle tick is a tick the client never simulated. Past this window
 * the player is simulated idle, so a client cannot hang in the air by going
 * quiet.
 */
export const INPUT_STARVATION_TICKS = 15;

/** Client: no `S_WELCOME` this long after the socket opens means give up and retry, ms. */
export const CLIENT_HANDSHAKE_TIMEOUT_MS = 5000;
/** Reconnect backoff, ms: doubles from the first value to the cap, ±20 % jitter. */
export const RECONNECT_INITIAL_DELAY_MS = 1000;
export const RECONNECT_MAX_DELAY_MS = 15_000;
/** A full room is not going to empty in a second; never retry it faster than this, ms. */
export const ROOM_FULL_RETRY_DELAY_MS = 5000;
