/**
 * Third-person camera tuning. Centralised for the same reason as PLAYER_CONFIG:
 * the Phase 1 brief requires distance/height/sensitivity to be configurable and
 * not hardcoded into unrelated code.
 */

export interface CameraConfig {
  readonly fov: number;
  readonly near: number;
  readonly far: number;

  /** Boom length behind the pivot, m. Phase 1 brief asks for 4–6 m. */
  readonly distance: number;
  /**
   * Boom length below which `collisionPadding` is given up, m, so that the last
   * of the room behind the player is used for distance.
   *
   * Never a distance the camera is entitled to: raising it to enforce a
   * *comfortable* one would push the camera back through whatever the sweep
   * just hit, and you would see through walls. When there is no room, the
   * character is faded instead (`fadeStart`).
   */
  readonly minDistance: number;

  /**
   * Highest the camera rises above the pivot when a wall takes its room,
   * standing and crouched, m. Enough to look over the character's head, whose
   * top is 0.18 m above the pivot standing and 0.38 m crouched.
   *
   * The camera only ever *moves* for a wall. It used to swing overhead and tilt
   * the view down with it, up to 69° off the player's aim (first two-browser
   * playtest).
   */
  readonly maxRise: number;
  readonly crouchMaxRise: number;
  /** Boom length a full rise must save to be worth making, m. Less rises in proportion. */
  readonly riseGain: number;
  /** Rate the rise eases in and out. */
  readonly riseRate: number;
  /**
   * How far ahead the camera looks for walls, from how the player is moving, s.
   * This is also how long it takes to close in on one it saw coming.
   */
  readonly lookAhead: number;
  /** Most the view may turn within the look-ahead, radians: a flick looks less far ahead. */
  readonly lookAheadTurn: number;
  /**
   * How near something may pass to the camera's path before it counts as coming
   * in the way, m. Keeps the boom from balancing on the edge of a box, where a
   * few millimetres decide between full length and none.
   */
  readonly lookAheadMargin: number;
  /**
   * Fastest the camera closes in on a wall it saw coming, m/s. One it did not
   * see coming is the exception: the camera is never left inside a wall.
   */
  readonly closingSpeed: number;
  /** The same for the shoulder offset, which has far less way to go, m/s. */
  readonly shoulderSpeed: number;

  /**
   * How close the camera may be to the character's body before it, and the
   * rifle, begin to fade, and where they are gone, m. Only on the screen of the
   * player it belongs to.
   */
  readonly fadeStart: number;
  readonly fadeEnd: number;

  /** Boom length while aiming, m. */
  readonly aimDistance: number;
  /** Lateral shoulder offset while aiming, m. Wider, to clear the character. */
  readonly aimShoulderOffset: number;
  /** Vertical pivot lift while aiming, m. Raises the view toward the sights. */
  readonly aimPivotLift: number;
  /** Field of view while aiming, degrees. */
  readonly aimFov: number;
  /** Rate at which the aim transition eases in and out. */
  readonly aimTransitionRate: number;
  /** Pivot height above the character's feet while standing, m. */
  readonly pivotHeight: number;
  /** Pivot height above the character's feet while crouched, m. */
  readonly crouchPivotHeight: number;
  /** Lateral offset for the over-the-shoulder framing, m (+ is right). */
  readonly shoulderOffset: number;

  /** Radians of rotation per pixel of mouse movement. */
  readonly sensitivity: number;
  /** Lowest pitch, radians (negative looks down). */
  readonly minPitch: number;
  /** Highest pitch, radians. */
  readonly maxPitch: number;

  /** Rate at which the pivot chases the character across the ground. */
  readonly followDamp: number;
  /**
   * Rate at which the pivot follows the character up and down. Looser than
   * `followDamp`, so stair steps — each a sudden 0.3 m rise of the feet — read
   * as a climb rather than a bob of the whole view.
   */
  readonly verticalFollowDamp: number;
  /**
   * Furthest the pivot may trail the character vertically, m. The looser
   * vertical follow would otherwise let a fall or a jump carry the character out
   * of frame.
   */
  readonly maxVerticalLag: number;
  /**
   * Rate at which the boom and the shoulder offset extend again once an
   * obstruction clears. Critically damped, from rest: about 0.6 s to 90 %.
   */
  readonly releaseRate: number;
  /**
   * When an edge gets out of the way they wait first, so that aiming past a
   * pillar does not pump the camera in and out: until the player has moved or
   * turned this far from where it cleared, m and radians, or this long, s.
   */
  readonly holdDistance: number;
  readonly holdAngle: number;
  readonly holdTime: number;
  /**
   * Radius of the sphere cast used for camera collision, m. Every sweep uses it:
   * up from the pivot, right to the shoulder, then back along the boom.
   */
  readonly collisionRadius: number;
  /** Extra clearance kept between the camera and a surface, m. */
  readonly collisionPadding: number;
}

export const CAMERA_CONFIG: CameraConfig = {
  fov: 72,
  near: 0.1,
  far: 400,

  // Normal third-person boom, metres. Tuned for a 1.8 m character: at 5.0 m the
  // body read as a small figure in a wide establishing shot rather than the
  // subject of the frame. 3.5 m is the modern close-TPP framing — the character
  // and weapon are clearly legible while the surroundings stay readable enough
  // to fight in.
  distance: 3.5,
  minDistance: 0.5,

  maxRise: 0.4,
  crouchMaxRise: 0.6,
  riseGain: 0.75,
  riseRate: 12,
  // At a run, half a second is 2.6 m of warning. Closing in the whole boom over
  // that long peaks at 9 m/s: a quick dolly rather than a cut.
  lookAhead: 0.5,
  lookAheadTurn: 1.2,
  lookAheadMargin: 0.05,
  closingSpeed: 12,
  shoulderSpeed: 3,

  // Gone by the time the player's back is against a wall, 0.33 m: fading that
  // far and no further would leave loose specks of them across the view.
  fadeStart: 0.7,
  fadeEnd: 0.35,

  // Far enough back that the character does not dominate the frame. At 2.1 m
  // with a 54° field of view the body filled roughly a third of the screen and
  // the weapon disappeared behind it.
  aimDistance: 2.7,
  aimShoulderOffset: 0.78,
  // Kept small on purpose: with the view direction fixed by yaw and pitch, any
  // camera translation slides the world point under the crosshair.
  aimPivotLift: 0.06,
  aimFov: 58,
  aimTransitionRate: 11,

  pivotHeight: 1.62,
  crouchPivotHeight: 1.02,
  shoulderOffset: 0.55,

  // The default, radians per pixel; each axis is scaled by the player's own
  // setting (`client/src/settings/lookSettings.ts`). Lowered from 0.0022 after
  // the Phase 4 playtest found it too fast: 0.0012 turns a full circle in about
  // 5,200 px. Read with pointer lock's unadjusted movement where the browser
  // offers it, so no operating-system acceleration sits on top.
  sensitivity: 0.0012,
  minPitch: (-58 * Math.PI) / 180,
  maxPitch: (66 * Math.PI) / 180,

  followDamp: 20,
  // Time constant ~0.11 s: a 0.3 m step spreads over about seven frames at
  // 60 Hz. The cap keeps a fall from the 3 m deck in frame.
  verticalFollowDamp: 9,
  maxVerticalLag: 0.45,
  releaseRate: 7,
  holdDistance: 0.75,
  holdAngle: 0.15,
  holdTime: 0.6,
  collisionRadius: 0.22,
  collisionPadding: 0.1,
};
