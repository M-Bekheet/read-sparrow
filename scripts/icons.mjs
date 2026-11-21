/**
 * Generates the extension icons from scratch — no external assets, no branding borrowed from
 * anywhere. The mark is a rounded square holding three vertical "speech wave" bars.
 *
 *   npm run icons
 *
 * Output: static/icons/icon-{16,32,48,128}.png (committed; the build copies them to dist/icons/).
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, '..', 'static', 'icons');

const SIZES = [16, 32, 48, 128];
const SUPERSAMPLE = 4;

const BACKGROUND = [0x2e, 0x6f, 0x5e, 0xff];
const GLYPH = [0xf7, 0xf7, 0xf5, 0xff];

/** Distance from a point to a rounded rectangle, negative inside. */
function roundedRectDistance(x, y, x0, y0, x1, y1, radius) {
  const cx = Math.min(Math.max(x, x0 + radius), x1 - radius);
  const cy = Math.min(Math.max(y, y0 + radius), y1 - radius);
  const dx = x - cx;
  const dy = y - cy;
  return Math.hypot(dx, dy) - radius;
}

function contains(distance) {
  return distance <= 0;
}

function renderIcon(size) {
  const scale = size * SUPERSAMPLE;
  const pixels = Buffer.alloc(size * size * 4);
  const margin = scale * 0.02;
  const radius = scale * 0.22;

  // Speech-wave bars, in fractions of the icon size (x, width, height).
  const bars = [
    { x: 0.28, w: 0.13, h: 0.3 },
    { x: 0.435, w: 0.13, h: 0.54 },
    { x: 0.59, w: 0.13, h: 0.4 },
  ].map((bar) => {
    const x0 = Math.round(scale * bar.x);
    const w = Math.round(scale * bar.w);
    const height = Math.round(scale * bar.h);
    const y0 = Math.round((scale - height) / 2);
    return { x0, y0, x1: x0 + w, y1: y0 + height, radius: w / 2 };
  });

  const samples = SUPERSAMPLE * SUPERSAMPLE;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let bgHits = 0;
      let glyphHits = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const x = px * SUPERSAMPLE + sx + 0.5;
          const y = py * SUPERSAMPLE + sy + 0.5;
          if (!contains(roundedRectDistance(x, y, margin, margin, scale - margin, scale - margin, radius))) {
            continue;
          }
          bgHits += 1;
          for (const bar of bars) {
            if (contains(roundedRectDistance(x, y, bar.x0, bar.y0, bar.x1, bar.y1, bar.radius))) {
              glyphHits += 1;
              break;
            }
          }
        }
      }
      const index = (py * size + px) * 4;
      if (bgHits === 0) {
        pixels[index + 3] = 0;
        continue;
      }
      const glyphRatio = glyphHits / bgHits;
      for (let channel = 0; channel < 3; channel += 1) {
        pixels[index + channel] = Math.round(
          BACKGROUND[channel] * (1 - glyphRatio) + GLYPH[channel] * glyphRatio,
        );
      }
      // Overall alpha follows the rounded-square coverage.
      pixels[index + 3] = Math.round(255 * (bgHits / samples));
    }
  }
  return pixels;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuffer, data]);
  const out = Buffer.alloc(4 + body.length + 4);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 4 + body.length);
  return out;
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0; // filter type: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const pixels = renderIcon(size);
  const file = join(OUT_DIR, `icon-${size}.png`);
  writeFileSync(file, encodePng(size, pixels));
  console.log(`wrote ${file} (${pixels.length} bytes of RGBA)`);
}
