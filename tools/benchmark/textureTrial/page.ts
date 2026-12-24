import * as THREE from "three";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";

import { CAMERA_CONFIG, PLAYER_CONFIG } from "@nullpoint/shared";

import { LocomotionClip } from "../../../packages/client/src/character/clips.ts";
import { CharacterLibrary } from "../../../packages/client/src/character/CharacterAsset.ts";
import { MAP01 } from "../../../packages/client/src/map/index.ts";
import { createSceneEnvironment } from "../../../packages/client/src/render/SceneEnvironment.ts";
import { TRIAL_TEXTURES, type TrialCase, type TrialTexture } from "./cases.ts";

/** The trial's page: three.js's own loaders, the game's character and light, and none of the game's play. */

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", preserveDrawingBuffer: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.append(renderer.domElement);
renderer.render(new THREE.Scene(), new THREE.PerspectiveCamera());

/** Waits for the card. */
function settle(): void {
  const gl = renderer.getContext();
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
}

type Loaded = Map<string, THREE.Texture>;
/** Held for the life of the page: what is let go is not on the card when it is read. */
const sets: Loaded[] = [];

async function loadPng(url: string, texture: TrialTexture): Promise<THREE.Texture> {
  // As GLTFLoader does it in Chrome.
  const loader = new THREE.ImageBitmapLoader().setOptions({ colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const loaded = new THREE.Texture(await loader.loadAsync(url));
  loaded.flipY = false;
  loaded.colorSpace = texture.role === "colour" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  loaded.minFilter = THREE.LinearMipmapLinearFilter;
  loaded.needsUpdate = true;
  return loaded;
}

async function load(test: TrialCase, ktx2: KTX2Loader): Promise<Loaded> {
  const pairs = await Promise.all(
    TRIAL_TEXTURES.map(async (texture): Promise<[string, THREE.Texture]> => {
      const url = `/files/${test.id}/${texture.name}.${test.file}`;
      const loaded = test.file === "png" ? await loadPng(url, texture) : await ktx2.loadAsync(url);
      loaded.wrapS = loaded.wrapT = THREE.RepeatWrapping;
      return [texture.name, loaded];
    }),
  );
  for (const [, texture] of pairs) renderer.initTexture(texture);
  settle();
  return new Map(pairs);
}

export interface Loading {
  /** From asking for the files to all seven being on the card, decoder's start included. */
  readonly ms: number;
  /** The longest the page went without running anything else; null when not watched. */
  readonly pauseMs: number | null;
}

/** One decoder for the page, as a game would keep; made with the first set, so that its start is timed. */
let decoder: KTX2Loader | null = null;

function required(set: Loaded | undefined, name: string): THREE.Texture {
  const texture = set?.get(name);
  if (texture === undefined) throw new Error(`${name} is not loaded`);
  return texture;
}

const trial = {
  gpu(): string {
    const gl = renderer.getContext();
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    return info === null ? "unknown" : String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  },

  /** Loads one more set. Watching for pauses keeps the page busy, so it is not done while timing. */
  async load(test: TrialCase, watch: boolean): Promise<Loading> {
    let [pauseMs, last, watching] = [0, performance.now(), watch];
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      const now = performance.now();
      pauseMs = Math.max(pauseMs, now - last);
      last = now;
      if (watching) channel.port2.postMessage(null);
      else channel.port1.close();
    };
    if (watch) channel.port2.postMessage(null);
    const started = performance.now();
    decoder ??= new KTX2Loader().detectSupport(renderer);
    sets.push(await load(test, decoder));
    const ms = performance.now() - started;
    // One more turn, so that a pause at the very end is seen.
    await new Promise((resolve) => setTimeout(resolve));
    watching = false;
    return { ms, pauseMs: watch ? pauseMs : null };
  },

  formats(): string {
    return [...new Set(TRIAL_TEXTURES.map(({ name }) => String(required(sets[0], name).format)))].join(", ");
  },

  /** A texture of the loaded set as the card returns it, sampled at `size`², as RGB bytes in base64. */
  pixels(name: string, size: number): string {
    const map = required(sets[0], name);
    const target = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false });
    const material = new THREE.ShaderMaterial({
      uniforms: { map: { value: map }, encode: { value: map.colorSpace === THREE.SRGBColorSpace } },
      vertexShader: "varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      // The card hands colour back linear; stored bytes are what is compared.
      fragmentShader: `uniform sampler2D map; uniform bool encode; varying vec2 at;
        void main() { vec3 c = textureLod(map, at, 0.0).rgb;
          if (encode) c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
          gl_FragColor = vec4(c, 1.0); }`,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    quad.frustumCulled = false;
    renderer.setRenderTarget(target);
    renderer.render(quad, new THREE.Camera());
    const rgba = new Uint8Array(size * size * 4);
    renderer.readRenderTargetPixels(target, 0, 0, size, size, rgba);
    renderer.setRenderTarget(null);
    target.dispose();
    material.dispose();
    let binary = "";
    for (let i = 0; i < rgba.length; i += 32768) binary += String.fromCharCode(...rgba.subarray(i, i + 32768));
    return btoa(binary);
  },

  /** Draws the character wearing the loaded set, or untouched as the game makes it, `distance` m away. */
  async draw(view: "body" | "face" | "back", distance: number, untouched = false): Promise<void> {
    const character = await new CharacterLibrary().create();
    if (character.source !== "glb") throw new Error("the character did not load");
    const idle = character.clips.get(LocomotionClip.Idle);
    if (idle !== undefined) {
      const mixer = new THREE.AnimationMixer(character.root);
      mixer.clipAction(idle).play();
      mixer.setTime(0.5);
    }
    let worn = untouched ? TRIAL_TEXTURES.length : 0;
    if (!untouched) character.root.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || !(node.material instanceof THREE.MeshStandardMaterial)) return;
      const material = node.material;
      for (const { name, role } of TRIAL_TEXTURES.filter((texture) => texture.material === material.name)) {
        const texture = required(sets[0], name);
        const original = role === "colour" ? material.map : role === "normal" ? material.normalMap : material.roughnessMap;
        if (original === null) throw new Error(`${material.name} has no ${role}`);
        if (original.colorSpace !== texture.colorSpace) throw new Error(`${name}: ${texture.colorSpace} for ${original.colorSpace}`);
        [texture.wrapS, texture.wrapT, texture.anisotropy] = [original.wrapS, original.wrapT, original.anisotropy];
        [texture.minFilter, texture.magFilter, texture.channel] = [original.minFilter, original.magFilter, original.channel];
        if (role === "colour") material.map = texture;
        else if (role === "normal") material.normalMap = texture;
        else {
          material.roughnessMap = texture;
          if (material.metalnessMap !== null) material.metalnessMap = texture;
        }
        worn += 1;
      }
    });
    if (worn < TRIAL_TEXTURES.length) throw new Error(`only ${worn} textures are worn`);

    const environment = createSceneEnvironment(MAP01.lighting);
    environment.scene.add(character.root);
    environment.update(0, 0);
    const height = view === "body" ? PLAYER_CONFIG.standHeight / 2 : PLAYER_CONFIG.standHeight - 0.13;
    // The character faces −Z. From behind, the light is ahead.
    const [side, front] = view === "back" ? [0.5, 0.87] : [0.35, -0.94];
    const camera = new THREE.PerspectiveCamera(CAMERA_CONFIG.fov, window.innerWidth / window.innerHeight, 0.05, 100);
    camera.position.set(side * distance, height + 0.05 * distance, front * distance);
    camera.lookAt(0, height, 0);
    renderer.render(environment.scene, camera);
    settle();
  },

  /** A smaller PNG of one of case A's, in base64. */
  async shrink(name: string, limit: number): Promise<string> {
    const image = await createImageBitmap(await (await fetch(`/files/A/${name}.png`)).blob(), {
      colorSpaceConversion: "none",
      premultiplyAlpha: "none",
      resizeWidth: limit,
      resizeHeight: limit,
      resizeQuality: "high",
    });
    const canvas = new OffscreenCanvas(limit, limit);
    canvas.getContext("2d")?.drawImage(image, 0, 0);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  },
};

export type Trial = typeof trial;
Object.assign(window, { trial });
