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
   * Absolute floor on boom length, m. A safety stop only — it exists so a
   * degenerate sweep cannot put the camera inside the character's head.
   *
   * It must stay small, because it is the one place the collision result is
   * overridden. Raising it to enforce a *comfortable* distance would push the
   * camera back through whatever the sweep just hit, and you would see through
   * walls. Comfort is handled by `comfortableDistance` and the lift instead.
   */
  readonly minDistance: number;
  /**
   * Boom length below which the camera starts lifting over the character, m.
   *
   * When geometry stops the boom short of this, the camera rises rather than
   * jamming into the back of the character's head at eye level.
   */
  readonly comfortableDistance: number;
  /**
   * Effective pitch the boom aims for when fully compressed, radians.
   *
   * A target rather than an offset: a fixed offset added to the player's own
   * pitch leaves the camera low whenever they happen to be looking up, which is
   * exactly when it gets pinned against the wall behind them.
   */
  readonly cornerPitch: number;
  /** Rate at which the lift eases in and out. */
  readonly liftDamp: number;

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
   * Rate at which the boom extends back out after an obstruction clears.
   * Pulling in is instant; easing out prevents the camera popping through a
   * wall it has only just cleared.
   */
  readonly reboundDamp: number;
  /**
   * Radius of the sphere cast used for camera collision, m. Both sweeps use it:
   * pivot to shoulder, then shoulder along the boom.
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
  // Deliberately **not** raised alongside `distance`.
  //
  // This is the threshold below which the boom counts as uncomfortably close and
  // the anti-corner lift starts, and the lift ramps over
  // `comfortableDistance → minDistance`. It is an absolute judgement about how
  // near the camera has come to the player, not a fraction of the nominal boom,
  // so it does not scale with `distance`.
  //
  // `update()` also caps it at the boom actually wanted. Setting it equal to (or
  // above) `distance` would make that cap bite immediately, so *any* compression
  // at all would produce a non-zero shortfall and start tilting the view — the
  // same defect that once fired the lift on every aim and threw shots off the
  // crosshair.
  //
  // Lowered from 2.4 m after the Phase 4 playtest. At 2.4 m the lift began as
  // soon as anything came within 2.4 m behind the player, so running past cover
  // tilted the view 15–20° up and back down again. Below 1.5 m the camera really
  // is crowding the character, which is the case the lift exists for.
  comfortableDistance: 1.5,
  // ~72°. Against a tall wall the boom available at pitch p is roughly
  // (gap / cos p), so the angle has to be steep to buy back real distance:
  // at 27° almost nothing is recovered, at 72° it is over three times the gap.
  cornerPitch: 1.25,
  liftDamp: 9,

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
  reboundDamp: 6,
  collisionRadius: 0.22,
  collisionPadding: 0.1,
};
