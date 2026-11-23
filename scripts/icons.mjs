/**
 * Generates the extension icons and page logos from the brand artwork:
 *
 *   npm run icons
 *
 * Source: assets/brand/read-sparrow.jpeg (1024×1024, the rounded-square mark on a white margin).
 * The white margin and corners are cut away with a rounded-rectangle mask, so the PNGs have
 * transparent corners on any toolbar or page background.
 *
 * Output (committed; the build copies static/ to dist/):
 *   static/icons/icon-{16,32,48,128}.png   manifest icons
 *   static/icons/logo-256.png              extension pages (settings, welcome, popup)
 *   docs/logo.png                          README and GitHub Pages
 */

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = join(ROOT, 'assets', 'brand', 'read-sparrow.jpeg');

// Measured on the source: the mark spans 31..992 with a corner radius of about 186 px. Crop two
// pixels inside so no white anti-aliasing fringe survives the mask.
const CROP = { left: 33, top: 33, width: 958, height: 958 };
const RADIUS = 184;

const OUTPUTS = [
  ...[16, 32, 48, 128].map((size) => ({ size, file: join(ROOT, 'static', 'icons', `icon-${size}.png`) })),
  { size: 256, file: join(ROOT, 'static', 'icons', 'logo-256.png') },
  { size: 256, file: join(ROOT, 'docs', 'logo.png') },
];

const mask = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${CROP.width}" height="${CROP.height}">` +
    `<rect width="${CROP.width}" height="${CROP.height}" rx="${RADIUS}" ry="${RADIUS}" fill="#fff"/></svg>`,
);

const master = await sharp(SOURCE)
  .extract(CROP)
  .ensureAlpha()
  .composite([{ input: mask, blend: 'dest-in' }])
  .png()
  .toBuffer();

for (const { size, file } of OUTPUTS) {
  mkdirSync(dirname(file), { recursive: true });
  await sharp(master).resize(size, size, { kernel: 'lanczos3' }).png({ compressionLevel: 9 }).toFile(file);
  console.log(`${file.slice(ROOT.length + 1)}  ${size}×${size}`);
}
