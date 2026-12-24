import type { TrialTexture } from "./cases.ts";

/** How far two pictures of the same size are apart, as RGBA bytes. */
export interface Difference {
  /** Peak signal to noise, dB; infinite for the same picture. */
  readonly psnr: number;
  /** For normals only: the angle between the two directions, degrees. */
  readonly angle: { readonly mean: number; readonly worstPercent: number } | null;
}

export function compare(texture: TrialTexture, wanted: Uint8Array, got: Uint8Array): Difference {
  if (wanted.length !== got.length) throw new Error("pictures of different sizes");
  // glTF reads roughness from green; its red means nothing.
  const channels = texture.role === "roughness" ? [1] : [0, 1, 2];
  let squares = 0;
  const angles: number[] = [];
  for (let i = 0; i < wanted.length; i += 4) {
    for (const channel of channels) squares += ((wanted[i + channel] ?? 0) - (got[i + channel] ?? 0)) ** 2;
    if (texture.role === "normal") angles.push(angleBetween(wanted, got, i));
  }
  const mse = squares / ((wanted.length / 4) * channels.length);
  angles.sort((a, b) => a - b);
  return {
    psnr: mse === 0 ? Number.POSITIVE_INFINITY : 10 * Math.log10(255 ** 2 / mse),
    angle:
      angles.length === 0
        ? null
        : { mean: angles.reduce((sum, angle) => sum + angle, 0) / angles.length, worstPercent: angles[Math.floor(angles.length * 0.99)] ?? 0 },
  };
}

function angleBetween(a: Uint8Array, b: Uint8Array, at: number): number {
  let [dot, aa, bb] = [0, 0, 0];
  for (let i = at; i < at + 3; i++) {
    const [x, y] = [(a[i] ?? 0) / 127.5 - 1, (b[i] ?? 0) / 127.5 - 1];
    dot += x * y;
    aa += x * x;
    bb += y * y;
  }
  return (Math.acos(Math.min(1, dot / Math.sqrt(aa * bb || 1))) * 180) / Math.PI;
}
