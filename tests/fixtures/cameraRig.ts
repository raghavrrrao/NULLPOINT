import * as THREE from "three";

import {
  CAMERA_CONFIG,
  LogLevel,
  PLAYER_CONFIG,
  SIM_DT,
  createMoveIntent,
  damp,
  quaternionFromEulerXY,
  setLogLevel,
  viewDirection,
  type GameplayMap,
  type MoveIntent,
  type Vec3,
} from "../../packages/shared/src/index.ts";
import { CharacterMotor } from "../../packages/client/src/physics/CharacterMotor.ts";
import { PhysicsWorld } from "../../packages/client/src/physics/PhysicsWorld.ts";
import { ThirdPersonCamera } from "../../packages/client/src/render/ThirdPersonCamera.ts";
import { addMapColliders } from "../../packages/client/src/world/mapColliders.ts";

/** Aiming slows the player, as the rifle does. */
const AIM_SPEED = 0.55;

/** What the player does for a stretch of ticks. Anything left out is not pressed. */
export interface Play {
  readonly forward?: number;
  readonly right?: number;
  readonly sprint?: boolean;
  readonly crouch?: boolean;
  readonly aim?: boolean;
  /** Pressed on the stretch's first tick. */
  readonly jump?: boolean;
  /** Mouse look each tick, radians: positive turns left, and looks down. */
  readonly turn?: number;
  readonly tilt?: number;
}

/** One drawn frame, judged from outside: where the camera is and where it points. */
export interface CameraFrame {
  readonly feet: Vec3;
  readonly crouching: boolean;
  readonly camera: Vec3;
  readonly boom: number;
  /** The player's aim, as a command would carry it. */
  readonly yaw: number;
  readonly pitch: number;
  /** Between the centre of the screen and the player's aim, radians. */
  readonly offAim: number;
  /** From the camera to the nearest surface of the map, m; negative inside one. */
  readonly clearance: number;
  /**
   * How far the camera moved within the player's own view since the last frame,
   * m: a zoom, a sideways slide or a rise. Turning or walking alone is none of these.
   */
  readonly reframed: number;
}

/**
 * The real camera following the real character over a map's real colliders, one
 * 60 Hz frame at a time, without a browser. Everything a page would do between
 * the keyboard and the camera's transform, bar drawing it.
 */
export class CameraRig {
  readonly camera: ThirdPersonCamera;
  readonly view = new THREE.PerspectiveCamera(CAMERA_CONFIG.fov, 16 / 9, CAMERA_CONFIG.near, CAMERA_CONFIG.far);

  private readonly map: GameplayMap;
  private readonly physics: PhysicsWorld;
  private readonly motor: CharacterMotor;
  private readonly intent: MoveIntent = createMoveIntent();
  private readonly direction = new THREE.Vector3();
  private crouchBlend = 0;
  private lastFraming: THREE.Vector3 | null = null;

  private constructor(map: GameplayMap, physics: PhysicsWorld, feet: Readonly<Vec3>, yaw: number, pitch: number) {
    this.map = map;
    this.physics = physics;
    this.motor = new CharacterMotor(physics, feet);
    this.motor.state.yaw = yaw;
    this.camera = new ThirdPersonCamera(this.view, physics);
    this.camera.ignoreCollider(this.motor.collider);
    this.camera.turnBy(yaw);
    this.camera.applyMouseDelta(0, (pitch - this.camera.pitch) / CAMERA_CONFIG.sensitivity);
    // Onto the floor, then framed afresh, as a spawn is.
    for (let i = 0; i < 40; i++) this.tick({});
    const { x, y, z } = this.motor.state.position;
    this.camera.snapTo(x, y, z, CAMERA_CONFIG.pivotHeight);
  }

  static async create(map: GameplayMap, feet: Readonly<Vec3>, yaw = 0, pitch = 0.05): Promise<CameraRig> {
    setLogLevel(LogLevel.Warn);
    const physics = await PhysicsWorld.create();
    addMapColliders(physics, map.geometry);
    return new CameraRig(map, physics, feet, yaw, pitch);
  }

  /** Static geometry only, as a shot sees it. */
  readonly castStatic = (origin: Readonly<Vec3>, direction: Readonly<Vec3>, maxDistance: number): number | null =>
    this.physics.castRay(origin, direction, maxDistance, PhysicsWorld.createRayHit(), this.motor.collider)?.distance ?? null;

  /** Plays for `ticks` frames and returns each as drawn. */
  play(ticks: number, play: Play = {}): CameraFrame[] {
    const frames: CameraFrame[] = [];
    for (let i = 0; i < ticks; i++) {
      this.camera.turnBy(play.turn ?? 0);
      this.camera.applyMouseDelta(0, (play.tilt ?? 0) / CAMERA_CONFIG.sensitivity);
      this.tick({ ...play, jump: play.jump === true && i === 0 });
      frames.push(this.draw(play.aim === true));
    }
    return frames;
  }

  dispose(): void {
    this.physics.dispose();
  }

  private tick(play: Play): void {
    const intent = this.intent;
    intent.forward = play.forward ?? 0;
    intent.right = play.right ?? 0;
    intent.cameraYaw = this.camera.viewYaw;
    intent.sprint = play.sprint ?? false;
    intent.crouch = play.crouch ?? false;
    intent.aim = play.aim ?? false;
    intent.jump = play.jump ?? false;
    intent.speedMultiplier = intent.aim ? AIM_SPEED : 1;
    this.motor.advance(intent, SIM_DT);
    this.physics.syncColliders();
  }

  private draw(aiming: boolean): CameraFrame {
    const { position, crouching } = this.motor.state;
    this.crouchBlend = damp(this.crouchBlend, crouching ? 1 : 0, PLAYER_CONFIG.crouchDamp, SIM_DT);
    const pivotHeight =
      CAMERA_CONFIG.pivotHeight + (CAMERA_CONFIG.crouchPivotHeight - CAMERA_CONFIG.pivotHeight) * this.crouchBlend;
    this.camera.setAiming(aiming);
    this.camera.update(position.x, position.y, position.z, pivotHeight, SIM_DT);
    this.view.updateMatrixWorld(true);

    const yaw = this.camera.viewYaw;
    const pitch = this.camera.viewPitch;
    const aim = viewDirection(yaw, pitch, { x: 0, y: 0, z: 0 });
    this.view.getWorldDirection(this.direction);
    const cosine = this.direction.x * aim.x + this.direction.y * aim.y + this.direction.z * aim.z;

    const at = this.view.position;
    // The camera from the look pivot, in the axes of the player's own view.
    const framing = new THREE.Vector3(at.x - position.x, at.y - position.y - pivotHeight, at.z - position.z).applyQuaternion(
      new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch, yaw, 0, "YXZ")).invert(),
    );
    const reframed = this.lastFraming === null ? 0 : framing.distanceTo(this.lastFraming);
    this.lastFraming = framing;

    return {
      feet: { ...position },
      crouching,
      camera: { x: at.x, y: at.y, z: at.z },
      boom: this.camera.boomDistance,
      yaw,
      pitch,
      offAim: Math.acos(Math.min(1, Math.max(-1, cosine))),
      clearance: mapClearance(this.map, at),
      reframed,
    };
  }
}

/** From a point to the nearest surface of the map, m; negative inside a box. Rotated boxes included. */
export function mapClearance(map: GameplayMap, point: Readonly<Vec3>): number {
  let nearest = Infinity;
  for (const box of map.geometry) {
    const [rotationX, rotationY] = box.rotation ?? [0, 0];
    const q = quaternionFromEulerXY(rotationX, rotationY);
    const local = new THREE.Vector3(point.x - box.position[0], point.y - box.position[1], point.z - box.position[2])
      .applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w).invert())
      .toArray();
    const beyond = local.map((value, axis) => Math.abs(value) - (box.size[axis] ?? 0) / 2);
    const deepest = Math.max(...beyond);
    nearest = Math.min(nearest, deepest > 0 ? Math.hypot(...beyond.map((value) => Math.max(value, 0))) : deepest);
  }
  return nearest;
}
