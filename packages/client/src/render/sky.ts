import * as THREE from "three";

import type { MapLighting, SkyLighting } from "../map/types.ts";

/**
 * A map's sky: what is seen above the walls, and what everything reflects.
 *
 * Painted once when the map loads, from a few colours and some cloud, rather
 * than shipped as a photograph: nothing to download, the same every time, and
 * its sun is always where the map's light comes from.
 */

const WIDTH = 1024;
const HEIGHT = 512;

export interface Sky {
  readonly background: THREE.Texture;
  readonly environment: THREE.Texture;
  dispose(): void;
}

export function createSky(renderer: THREE.WebGLRenderer, sky: SkyLighting, keyDirection: MapLighting["keyDirection"]): Sky {
  const background = new THREE.DataTexture(paintSky(sky, keyDirection), WIDTH, HEIGHT);
  background.name = "sky";
  background.mapping = THREE.EquirectangularReflectionMapping;
  background.colorSpace = THREE.SRGBColorSpace;
  background.magFilter = THREE.LinearFilter;
  background.minFilter = THREE.LinearFilter;
  background.wrapS = THREE.RepeatWrapping;
  background.needsUpdate = true;

  const generator = new THREE.PMREMGenerator(renderer);
  const target = generator.fromEquirectangular(background);
  generator.dispose();
  return {
    background,
    environment: target.texture,
    dispose() {
      background.dispose();
      target.dispose();
    },
  };
}

/** The sky as an equirectangular picture, sRGB, bottom row first. */
export function paintSky(sky: SkyLighting, keyDirection: MapLighting["keyDirection"]): Uint8Array<ArrayBuffer> {
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
  const [zenith, horizon, ground, cloud] = [sky.zenith, sky.horizon, sky.ground, sky.cloud].map(channels);
  if (zenith === undefined || horizon === undefined || ground === undefined || cloud === undefined) return pixels;
  const toSun = new THREE.Vector3(...keyDirection).normalize().negate();
  const direction = new THREE.Vector3();

  for (let row = 0; row < HEIGHT; row++) {
    const elevation = ((row + 0.5) / HEIGHT - 0.5) * Math.PI;
    const up = Math.sin(elevation);
    for (let column = 0; column < WIDTH; column++) {
      // As three.js reads one: u = atan2(z, x) / 2π + ½.
      const around = ((column + 0.5) / WIDTH - 0.5) * 2 * Math.PI;
      direction.set(Math.cos(around) * Math.cos(elevation), up, Math.sin(around) * Math.cos(elevation));
      const at = (row * WIDTH + column) * 4;
      const sun = Math.max(0, direction.dot(toSun));
      const glow = 0.55 * sun ** 6 + 0.6 * sun ** 180;
      const cover = up > 0 ? cloudAt(direction) * smooth(up / 0.12) * sky.cloudiness : 0;
      // Steep near the horizon, as haze is.
      const height = Math.max(0, up) ** 0.55;
      for (let i = 0; i < 3; i++) {
        const [z = 0, h = 0, g = 0, c = 0] = [zenith[i], horizon[i], ground[i], cloud[i]];
        const clear = up < 0 ? h + (g - h) * smooth(-up / 0.08) : h + (z - h) * height;
        const lit = clear + (c - clear) * cover;
        pixels[at + i] = Math.round(255 * Math.min(1, lit + (1 - lit) * (up < 0 ? 0 : glow) * SUN_TINT[i as 0 | 1 | 2]));
      }
      pixels[at + 3] = 255;
    }
  }
  return pixels;
}

const SUN_TINT = [0.95, 0.84, 0.66] as const;

function channels(colour: number): readonly [number, number, number] {
  return [((colour >> 16) & 255) / 255, ((colour >> 8) & 255) / 255, (colour & 255) / 255];
}

function smooth(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

/** How much cloud is in this direction, 0 to 1: noise on a flat layer overhead, so that it thins out into the distance. */
function cloudAt({ x, y, z }: THREE.Vector3): number {
  const reach = 1 / (y + 0.16);
  let [sum, size, scale] = [0, 0.5, 1.1];
  for (let octave = 0; octave < 5; octave++) {
    // Stretched across the wind.
    sum += size * noise(x * reach * scale * 0.7 + octave * 17, z * reach * scale * 1.5 + octave * 31);
    size *= 0.5;
    scale *= 2.1;
  }
  return smooth((sum - 0.4) / 0.32);
}

function noise(x: number, z: number): number {
  const [x0, z0] = [Math.floor(x), Math.floor(z)];
  const [u, v] = [smooth(x - x0), smooth(z - z0)];
  const near = hash(x0, z0) + (hash(x0 + 1, z0) - hash(x0, z0)) * u;
  const far = hash(x0, z0 + 1) + (hash(x0 + 1, z0 + 1) - hash(x0, z0 + 1)) * u;
  return near + (far - near) * v;
}

/** A fixed number in 0…1 for each whole point. */
function hash(x: number, z: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 0xffffffff;
}
