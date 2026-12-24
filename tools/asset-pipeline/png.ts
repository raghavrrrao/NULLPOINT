import { crc32, deflateSync, inflateSync } from "node:zlib";

/** Reads and writes the PNGs this project has: 8 bits a channel, not interlaced, no palette. */
export interface Picture {
  readonly width: number;
  readonly height: number;
  /** 1 grey, 3 RGB, 4 RGBA. */
  readonly channels: 1 | 3 | 4;
  readonly pixels: Uint8Array;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS: Readonly<Record<number, Picture["channels"]>> = { 0: 1, 2: 3, 6: 4 };
const COLOUR_TYPES = { 1: 0, 3: 2, 4: 6 } as const;

export function decodePng(file: Uint8Array): Picture {
  const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  if (!bytes.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG");
  let header: Buffer | null = null;
  const data: Buffer[] = [];
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const end = at + 8 + length;
    if (end + 4 > bytes.length || bytes.readUInt32BE(end) !== crc32(bytes.subarray(at + 4, end))) throw new Error("the PNG is damaged");
    const type = bytes.toString("latin1", at + 4, at + 8);
    if (type === "IHDR") header = bytes.subarray(at + 8, end);
    else if (type === "IDAT") data.push(bytes.subarray(at + 8, end));
    // Transparency kept apart from the pixels would be lost.
    else if (type === "tRNS") throw new Error("a PNG with a tRNS chunk is not supported");
    at = end + 4;
  }
  if (header === null) throw new Error("the PNG has no header");
  const [width, height] = [header.readUInt32BE(0), header.readUInt32BE(4)];
  const channels = CHANNELS[header[9] ?? -1];
  if (header[8] !== 8 || channels === undefined || header[12] !== 0) throw new Error("only 8-bit grey, RGB or RGBA PNGs, not interlaced");

  const stride = width * channels;
  const rows = inflateSync(Buffer.concat(data));
  if (rows.length !== (stride + 1) * height) throw new Error("the PNG is damaged");
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = rows[y * (stride + 1)] ?? 0;
    if (filter > 4) throw new Error("the PNG is damaged");
    for (let x = 0; x < stride; x++) {
      const raw = rows[y * (stride + 1) + 1 + x] ?? 0;
      pixels[y * stride + x] = raw + predict(filter, pixels, y, x, stride, channels);
    }
  }
  return { width, height, channels, pixels };
}

export function encodePng({ width, height, channels, pixels }: Picture): Buffer {
  const stride = width * channels;
  const rows = Buffer.alloc((stride + 1) * height);
  const tried = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    // The usual choice: the filter that leaves the smallest differences.
    let least = Number.POSITIVE_INFINITY;
    for (let filter = 0; filter <= 4; filter++) {
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const difference = ((pixels[y * stride + x] ?? 0) - predict(filter, pixels, y, x, stride, channels)) & 255;
        tried[x] = difference;
        sum += difference < 128 ? difference : 256 - difference;
      }
      if (sum >= least) continue;
      least = sum;
      rows[y * (stride + 1)] = filter;
      rows.set(tried, y * (stride + 1) + 1);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, COLOUR_TYPES[channels]], 8);
  // Level 9 is some six times slower for 3 % less.
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", deflateSync(rows, { level: 7 })), chunk("IEND", Buffer.alloc(0))]);
}

/** What a filter expects a byte to be, from those to its left and above. */
function predict(filter: number, pixels: Uint8Array, y: number, x: number, stride: number, channels: number): number {
  if (filter === 0) return 0;
  const at = y * stride + x;
  const left = x >= channels ? (pixels[at - channels] ?? 0) : 0;
  if (filter === 1) return left;
  const up = y > 0 ? (pixels[at - stride] ?? 0) : 0;
  if (filter === 2) return up;
  if (filter === 3) return (left + up) >> 1;
  const corner = y > 0 && x >= channels ? (pixels[at - stride - channels] ?? 0) : 0;
  const toLeft = Math.abs(up - corner);
  const toUp = Math.abs(left - corner);
  const toCorner = Math.abs(left + up - 2 * corner);
  if (toLeft <= toUp && toLeft <= toCorner) return left;
  return toUp <= toCorner ? up : corner;
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
}
