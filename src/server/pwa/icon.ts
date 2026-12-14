// Generator ikon PNG SALDO bez zależności: własny enkoder PNG
// (node:zlib deflateSync + CRC32) i deterministyczny rysunek znaku "S"
// z prostokątów siatki 5×7 na grafitowym tle, turkus #4fd8c8.

import { deflateSync } from "node:zlib";

export const ICON_SIZES = [72, 96, 128, 144, 152, 180, 192, 384, 512] as const;
export type IconSize = (typeof ICON_SIZES)[number];

const BACKGROUND = { r: 0x0a, g: 0x0c, b: 0x10 } as const;
const GLYPH = { r: 0x4f, g: 0xd8, b: 0xc8 } as const;

/** Znak "S" w siatce 5×7 (1 = wypełniona komórka). */
const GLYPH_ROWS = [
  "01110",
  "10001",
  "10000",
  "01110",
  "00001",
  "10001",
  "01110",
] as const;
const GLYPH_COLUMNS = 5;
const GLYPH_ROW_COUNT = 7;

/** Promień zaokrąglenia rogów wariantu "any" jako ułamek rozmiaru. */
const CORNER_RADIUS = 0.18;
/** Wysokość znaku jako ułamek rozmiaru; maskable mieści się w safe zone 80%. */
const GLYPH_HEIGHT_ANY = 0.62;
const GLYPH_HEIGHT_MASKABLE = 0.52;

/** Nadpróbkowanie krawędzi (antyaliasing), deterministyczne. */
const SUPERSAMPLE = 4;

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, "ascii");
  const footer = Buffer.alloc(4);
  footer.writeUInt32BE(crc32(Buffer.concat([header.subarray(4), data])), 0);
  return Buffer.concat([header, data, footer]);
}

interface Sample {
  r: number;
  g: number;
  b: number;
  covered: boolean;
}

/** Kolor w punkcie (u, v) znormalizowanym do [0, 1) × [0, 1). */
function sampleAt(u: number, v: number, maskable: boolean): Sample {
  if (!maskable) {
    // Zaokrąglone rogi: poza promieniem przezroczystość.
    const radius = CORNER_RADIUS;
    const cornerX = u < radius ? radius - u : u > 1 - radius ? u - (1 - radius) : 0;
    const cornerY = v < radius ? radius - v : v > 1 - radius ? v - (1 - radius) : 0;
    if (cornerX > 0 && cornerY > 0 && cornerX * cornerX + cornerY * cornerY > radius * radius) {
      return { r: 0, g: 0, b: 0, covered: false };
    }
  }

  const glyphHeight = maskable ? GLYPH_HEIGHT_MASKABLE : GLYPH_HEIGHT_ANY;
  const cell = glyphHeight / GLYPH_ROW_COUNT;
  const glyphWidth = cell * GLYPH_COLUMNS;
  const originX = (1 - glyphWidth) / 2;
  const originY = (1 - glyphHeight) / 2;
  const column = Math.floor((u - originX) / cell);
  const row = Math.floor((v - originY) / cell);
  if (
    column >= 0 &&
    column < GLYPH_COLUMNS &&
    row >= 0 &&
    row < GLYPH_ROW_COUNT &&
    GLYPH_ROWS[row][column] === "1"
  ) {
    return { ...GLYPH, covered: true };
  }
  return { ...BACKGROUND, covered: true };
}

export interface RenderIconOptions {
  maskable?: boolean;
}

/**
 * Renderuje ikonę PNG (RGBA, 8 bitów na kanał) o podanym rozmiarze.
 * Wariant maskable: pełny kwadrat tła, znak w safe zone 80%.
 * Wariant any: zaokrąglone rogi, poza promieniem przezroczystość.
 */
export function renderIconPng(size: number, options: RenderIconOptions = {}): Buffer {
  if (!(ICON_SIZES as readonly number[]).includes(size)) {
    throw new Error(
      `Nieobsługiwany rozmiar ikony: ${size}. Dozwolone rozmiary: ${ICON_SIZES.join(", ")}.`,
    );
  }
  const maskable = options.maskable === true;

  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const samplesPerPixel = SUPERSAMPLE * SUPERSAMPLE;
  for (let y = 0; y < size; y += 1) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0; // filtr PNG: None
    for (let x = 0; x < size; x += 1) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let covered = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const u = (x + (sx + 0.5) / SUPERSAMPLE) / size;
          const v = (y + (sy + 0.5) / SUPERSAMPLE) / size;
          const sample = sampleAt(u, v, maskable);
          if (sample.covered) {
            red += sample.r;
            green += sample.g;
            blue += sample.b;
            covered += 1;
          }
        }
      }
      const offset = rowOffset + 1 + x * 4;
      if (covered > 0) {
        raw[offset] = Math.round(red / covered);
        raw[offset + 1] = Math.round(green / covered);
        raw[offset + 2] = Math.round(blue / covered);
      }
      raw[offset + 3] = Math.round((covered / samplesPerPixel) * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
