import * as THREE from "three";

/** Drawn at once at most: a full room twice over. */
const MOST = 16;

/**
 * One rifle's muzzle flash: how long it has left. {@link MuzzleFlashes} draws it.
 *
 * Firing again restarts it, so nothing is allocated per shot, a dozen times a
 * second at 700 RPM.
 */
export class MuzzleFlash {
  /** The empty at the barrel's tip. */
  readonly muzzle: THREE.Object3D;
  /** About the barrel, radians: sustained fire does not strobe identically. */
  roll = 0;
  private remaining = 0;
  private duration = 0.05;
  private triggers = 0;

  constructor(muzzle: THREE.Object3D) {
    this.muzzle = muzzle;
  }

  /** Restarts the flash. Called once per shot. */
  trigger(duration: number): void {
    this.triggers += 1;
    this.duration = Math.max(0.001, duration);
    this.remaining = this.duration;
    this.roll = Math.random() * Math.PI;
  }

  /** @param dt Real frame delta, seconds. */
  update(dt: number): void {
    this.remaining = Math.max(0, this.remaining - dt);
  }

  /** 1 as it is fired, 0 when it is over. */
  get strength(): number {
    return this.remaining / this.duration;
  }

  get isVisible(): boolean {
    return this.remaining > 0;
  }

  /**
   * Flashes produced since construction.
   *
   * Observable where `isVisible` is not: the flash lasts 45 ms, so a test
   * sampling once per frame on a slow renderer can step straight over it.
   */
  get triggerCount(): number {
    return this.triggers;
  }
}

/**
 * Everyone's muzzle flashes, a cone and a glow each, in two draw calls however
 * many are firing.
 *
 * Deliberately not a particle system — the Phase 2 brief rules out building a
 * VFX framework for this.
 */
export class MuzzleFlashes {
  readonly group = new THREE.Group();
  private readonly flashes = new Set<MuzzleFlash>();
  private readonly cones: THREE.InstancedMesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>;
  private readonly glows: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly coneStrength = strengths();
  private readonly glowStrength = strengths();
  private readonly glowTexture = createRadialTexture();
  private readonly matrix = new THREE.Matrix4();
  private readonly local = new THREE.Matrix4();
  private readonly tip = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly size = new THREE.Vector3();

  constructor() {
    this.group.name = "muzzle-flashes";
    // Built along +Y; turned to point down the barrel (−Z).
    const cone = new THREE.ConeGeometry(0.05, 0.22, 6, 1, true).rotateX(-Math.PI / 2);
    cone.setAttribute("strength", this.coneStrength);
    this.cones = new THREE.InstancedMesh(cone, material(0xffd9a0, null, THREE.DoubleSide), MOST);
    const glow = new THREE.PlaneGeometry(1, 1);
    glow.setAttribute("strength", this.glowStrength);
    this.glows = new THREE.InstancedMesh(glow, material(0xffc46b, this.glowTexture, THREE.FrontSide), MOST);
    for (const mesh of [this.cones, this.glows]) {
      mesh.frustumCulled = false;
      mesh.setMatrixAt(0, this.matrix.makeScale(0, 0, 0));
      this.group.add(mesh);
    }
    this.show(0);
  }

  add(muzzle: THREE.Object3D): MuzzleFlash {
    const flash = new MuzzleFlash(muzzle);
    this.flashes.add(flash);
    return flash;
  }

  remove(flash: MuzzleFlash): void {
    this.flashes.delete(flash);
  }

  /** Puts each at its muzzle. Once a frame, when everyone is posed. */
  place(): void {
    let count = 0;
    for (const flash of this.flashes) {
      if (!flash.isVisible || count >= MOST || !shown(flash.muzzle)) continue;
      const t = flash.strength;
      const { muzzle } = flash;
      muzzle.updateWorldMatrix(true, false);

      const width = 0.75 + t * 0.45;
      this.local.makeRotationZ(flash.roll);
      this.matrix.multiplyMatrices(muzzle.matrixWorld, this.local);
      this.local.makeScale(width, width, width).setPosition(0, 0, -0.11);
      this.cones.setMatrixAt(count, this.matrix.multiply(this.local));
      this.coneStrength.setX(count, t);

      muzzle.matrixWorld.decompose(this.tip, this.turn, this.size);
      this.glows.setMatrixAt(count, this.local.makeScale(1, 1, 1).multiplyScalar((0.28 + t * 0.22) * this.size.x).setPosition(this.tip));
      this.glowStrength.setX(count, t * 0.85);
      count += 1;
    }
    this.show(count);
  }

  dispose(): void {
    for (const mesh of [this.cones, this.glows]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.dispose();
    }
    this.glowTexture.dispose();
  }

  private show(count: number): void {
    for (const mesh of [this.cones, this.glows]) {
      mesh.visible = count > 0;
      // Never none: `Renderer.prepare` draws what is hidden, to have its shader ready.
      mesh.count = Math.max(1, count);
      if (count > 0) mesh.instanceMatrix.needsUpdate = true;
    }
    if (count === 0) return;
    this.coneStrength.needsUpdate = true;
    this.glowStrength.needsUpdate = true;
  }
}

function strengths(): THREE.InstancedBufferAttribute {
  return new THREE.InstancedBufferAttribute(new Float32Array(MOST), 1).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
}

/** Whether it hangs from anything hidden: it is drawn apart from what it hangs from. */
function shown(object: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = object; node !== null; node = node.parent) if (!node.visible) return false;
  return true;
}

/** Added light, each as strong as its own `strength`. With a picture, a spot that faces the camera. */
function material(color: number, map: THREE.Texture | null, side: THREE.Side): THREE.MeshBasicMaterial {
  const made = new THREE.MeshBasicMaterial({
    color,
    map,
    side,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    // Light adds up the same in either order, so its two sides need not be drawn in turn.
    forceSinglePass: true,
  });
  made.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float strength;\nvarying float vStrength;")
      .replace(
        "#include <project_vertex>",
        map === null
          ? "vStrength = strength;\n#include <project_vertex>"
          : `vStrength = strength;
        vec4 mvPosition = modelViewMatrix * vec4(instanceMatrix[3].xyz, 1.0);
        mvPosition.xy += position.xy * instanceMatrix[0].x;
        gl_Position = projectionMatrix * mvPosition;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vStrength;")
      .replace("#include <map_fragment>", "#include <map_fragment>\ndiffuseColor.a *= vStrength;");
  };
  // The two are patched differently, which the source of the function alone does not say.
  made.customProgramCacheKey = () => `muzzle-flash-${map === null ? "cone" : "glow"}`;
  return made;
}

/** Small radial-gradient texture for the glow. */
function createRadialTexture(): THREE.Texture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;

  const context = canvas.getContext("2d");
  if (context !== null) {
    const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, "rgba(255,255,255,1)");
    gradient.addColorStop(0.35, "rgba(255,210,140,0.75)");
    gradient.addColorStop(1, "rgba(255,180,80,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
