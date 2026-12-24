import * as THREE from "three";

import { createRandom, type Random } from "@nullpoint/shared";

import type { SurfaceKind } from "../world/mapMaterials.ts";

/** One texture holds every mark: a row for each kind of surface, a column for each of its shapes. */
export const MARK_ROWS: readonly SurfaceKind[] = ["metal", "concrete", "wood"];
export const MARK_SHAPES = 4;
/** Side of one mark's picture, px. */
export const MARK_CELL = 96;

type Texel = readonly [grey: number, warmth: number, alpha: number];
/** @param r From the middle, 1 at the edge of the picture. @param across Along the grain, for wood. */
type Look = (r: number, angle: number, across: number, along: number, noise: number) => Texel;

const smooth = (from: number, to: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** A closed outline about 1 that no two marks share: a few waves round the circle. */
function outline(random: Random, roughness: number): (angle: number) => number {
  const waves = [2, 3, 5, 7, 11].map((n) => ({ n, size: (roughness * (0.5 + random())) / Math.sqrt(n), phase: random() * 2 * Math.PI }));
  return (angle) => waves.reduce((sum, { n, size, phase }) => sum + size * Math.cos(n * angle + phase), 1);
}

/** A dark dent with the paint knocked off round it, and soot. */
function metal(random: Random): Look {
  const hole = outline(random, 0.1);
  const bare = outline(random, 0.3);
  const soot = outline(random, 0.35);
  return (r, angle, _across, _along, noise) => {
    const dent = 1 - smooth(0.13, 0.2, r / hole(angle));
    const steel = 1 - smooth(0.25, 0.33, r / bare(angle));
    const smoke = (1 - smooth(0.2, 0.8, r / soot(angle))) * 0.5 * (0.7 + 0.6 * noise);
    // The rim is worn bright on one side only, which is what makes it a dent and not a dot.
    const rim = 0.42 + 0.3 * Math.sin(angle) + 0.15 * noise;
    const grey = dent * 0.03 + (1 - dent) * (steel * rim + (1 - steel) * 0.05);
    return [grey, 0, Math.max(dent, steel * 0.95, smoke)];
  };
}

/** A crater chipped out, pale and rough, with a dark bottom, cracks and dust. */
function concrete(random: Random): Look {
  const hole = outline(random, 0.22);
  const crater = outline(random, 0.42);
  const dust = outline(random, 0.3);
  const cracks = Array.from({ length: 4 }, () => ({ angle: random() * 2 * Math.PI, length: 0.45 + 0.4 * random() }));
  return (r, angle, _across, _along, noise) => {
    const deep = 1 - smooth(0.1, 0.22, r / hole(angle));
    const chipped = 1 - smooth(0.36, 0.42, r / crater(angle));
    const pale = (1 - smooth(0.35, 0.85, r / dust(angle))) * 0.28 * (0.5 + noise);
    let crack = 0;
    for (const { angle: at, length } of cracks) {
      const off = Math.abs(Math.sin((angle - at) / 2)) * 2 * r;
      if (r < length) crack = Math.max(crack, (1 - smooth(0.008, 0.03, off + 0.02 * noise)) * (1 - r / length));
    }
    const wall = 0.34 + 0.28 * noise + 0.12 * Math.sin(angle);
    const grey = deep * 0.05 + (1 - deep) * (chipped * wall + (1 - chipped) * (crack > 0.1 ? 0.08 : 0.55));
    return [grey, 0.06, Math.max(deep, chipped * 0.92, crack * 0.85, pale)];
  };
}

/** A small hole with torn, pale fibres, longer along the grain. */
function wood(random: Random): Look {
  const hole = outline(random, 0.15);
  const fibres = Array.from({ length: 24 }, () => 0.3 + 0.7 * random());
  return (_r, angle, across, along, noise) => {
    const r = Math.hypot(across, along * 0.75);
    const strand = fibres[Math.min(fibres.length - 1, Math.floor((across * 0.5 + 0.5) * fibres.length))] ?? 0.5;
    const dark = 1 - smooth(0.12, 0.2, r / hole(angle));
    const torn = (1 - smooth(0.16, 0.36, Math.abs(across))) * (1 - smooth(0.55 * strand, 0.9 * strand, Math.abs(along)));
    const bruise = (1 - smooth(0.15, 0.5, r)) * 0.25;
    const grey = dark * 0.03 + (1 - dark) * (torn * (0.5 + 0.3 * noise) + (1 - torn) * 0.08);
    return [grey, 0.4, Math.max(dark, torn * 0.9, bruise)];
  };
}

const LOOKS: Readonly<Record<SurfaceKind, (random: Random) => Look>> = { metal, concrete, wood };

/**
 * Draws the marks. Each fades out before it reaches the edge of its picture,
 * so that nothing square is ever seen. Seeded: the same marks every time.
 */
export function createMarkTexture(): THREE.DataTexture {
  const width = MARK_CELL * MARK_SHAPES;
  const height = MARK_CELL * MARK_ROWS.length;
  const data = new Uint8Array(width * height * 4);
  const random = createRandom(0x3a7c);
  MARK_ROWS.forEach((kind, row) => {
    for (let shape = 0; shape < MARK_SHAPES; shape++) {
      const look = LOOKS[kind](random);
      for (let y = 0; y < MARK_CELL; y++) {
        for (let x = 0; x < MARK_CELL; x++) {
          const across = ((x + 0.5) / MARK_CELL) * 2 - 1;
          const along = ((y + 0.5) / MARK_CELL) * 2 - 1;
          const r = Math.hypot(across, along);
          const [grey, warmth, alpha] = look(r, Math.atan2(along, across), across, along, random());
          const at = ((row * MARK_CELL + y) * width + shape * MARK_CELL + x) * 4;
          data[at] = 255 * Math.min(1, grey * (1 + 0.35 * warmth));
          data[at + 1] = 255 * Math.min(1, grey);
          data[at + 2] = 255 * Math.min(1, grey * (1 - 0.75 * warmth));
          data[at + 3] = 255 * Math.min(1, alpha) * (1 - smooth(0.78, 0.94, r));
        }
      }
    }
  });
  const texture = new THREE.DataTexture(data, width, height);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}
