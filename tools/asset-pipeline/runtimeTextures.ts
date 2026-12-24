import type { Picture } from "./png.ts";

/**
 * Textures the game loads at half their source size (`docs/texture-compression.md`).
 *
 * The full-size originals stay in `assets/source/textures/` and are only read.
 */
export interface RuntimeTexture {
  readonly name: string;
  /** Colours are stored as sRGB; the rest are numbers, used as they are. */
  readonly colour: boolean;
}

/** Width and height of what is built, pixels. */
export const RUNTIME_TEXTURE_SIZE = 1024;

export const RUNTIME_TEXTURES: readonly RuntimeTexture[] = [
  { name: "T_Superhero_Male_Dark", colour: true },
  { name: "T_Superhero_Male_Normal", colour: false },
  { name: "T_Superhero_Male_Roughness", colour: false },
  { name: "T_Hair_1_BaseColor", colour: true },
  { name: "T_Hair_1_Normal", colour: false },
];

/**
 * Half the size: each pixel the mean of four, colours in linear light.
 *
 * This is how the graphics card makes a texture's first mipmap, so wherever the
 * full-size texture was drawn from its smaller levels, little changes. Normals
 * are left unnormalised for the same reason; the shader does that.
 */
export function halve({ width, height, channels, pixels }: Picture, colour: boolean): Picture {
  if (width % 2 !== 0 || height % 2 !== 0) throw new Error(`${width} × ${height} cannot be halved`);
  const half = { width: width / 2, height: height / 2 };
  const stride = width * channels;
  const out = new Uint8Array(half.width * half.height * channels);
  for (let y = 0; y < half.height; y++) {
    for (let x = 0; x < half.width; x++) {
      for (let channel = 0; channel < channels; channel++) {
        const at = 2 * y * stride + 2 * x * channels + channel;
        const four = [pixels[at] ?? 0, pixels[at + channels] ?? 0, pixels[at + stride] ?? 0, pixels[at + stride + channels] ?? 0];
        const linear = colour && channel < 3;
        const mean = four.reduce((sum, value) => sum + (linear ? toLinear(value) : value), 0) / 4;
        out[(y * half.width + x) * channels + channel] = Math.round(linear ? toSrgb(mean) : mean);
      }
    }
  }
  return { ...half, channels, pixels: out };
}

const LINEAR = Float64Array.from({ length: 256 }, (_, i) => (i <= 10 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));
const toLinear = (value: number): number => LINEAR[value] ?? 0;
const toSrgb = (linear: number): number => 255 * (linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055);
