import * as THREE from "three";

import { CAMERA_CONFIG } from "@nullpoint/shared";

/**
 * Owns the WebGL renderer, the perspective camera and the canvas sizing.
 *
 * Deliberately thin: a prototype does not need a render-graph abstraction, and
 * `ARCHITECTURE.md` §12 rules out building an engine layer over Three.js.
 */
export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  private readonly container: HTMLElement;
  private readonly onResize = (): void => this.resize();

  constructor(container: HTMLElement) {
    this.container = container;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
      // Kept so Playwright can read pixels back without a separate render pass.
      preserveDrawingBuffer: true,
    });

    // Capping at 2 keeps 4K and Retina displays from quadrupling fragment cost
    // for a difference nobody can see at this art fidelity.
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    // PCFSoftShadowMap is deprecated as of three 0.185 and now silently falls
    // back to PCF anyway; asking for PCF directly avoids the console warning.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;

    this.camera = new THREE.PerspectiveCamera(
      CAMERA_CONFIG.fov,
      1,
      CAMERA_CONFIG.near,
      CAMERA_CONFIG.far,
    );

    container.appendChild(this.renderer.domElement);
    this.resize();
    window.addEventListener("resize", this.onResize);
  }

  get domElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  resize(): void {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  /**
   * Draws everything once, in and out of view, shown and hidden, into a single
   * pixel, so that the shaders are compiled and the textures and geometry are on
   * the card before play starts. Left to the first time each is seen, that is a
   * stall of a quarter of a second in the middle of a game.
   */
  prepare(scene: THREE.Scene): void {
    const hidden: THREE.Object3D[] = [];
    const culled: THREE.Object3D[] = [];
    scene.traverse((object) => {
      if (!object.visible) hidden.push(object);
      if (object.frustumCulled) culled.push(object);
    });
    for (const object of hidden) object.visible = true;
    for (const object of culled) object.frustumCulled = false;
    this.renderer.setViewport(0, 0, 1, 1);
    this.renderer.render(scene, this.camera);
    for (const object of hidden) object.visible = false;
    for (const object of culled) object.frustumCulled = true;
    this.resize();
  }

  render(scene: THREE.Scene): void {
    this.renderer.render(scene, this.camera);
  }

  get drawCalls(): number {
    return this.renderer.info.render.calls;
  }

  get triangles(): number {
    return this.renderer.info.render.triangles;
  }

  /** GPU-side objects three.js is holding: a count that only ever grows is a leak. */
  get memory(): { readonly geometries: number; readonly textures: number } {
    const { geometries, textures } = this.renderer.info.memory;
    return { geometries, textures };
  }

  dispose(): void {
    window.removeEventListener("resize", this.onResize);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
