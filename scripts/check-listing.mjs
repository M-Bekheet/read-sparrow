/**
 * Character limits of the store and launch copy, and the manifest fields the Chrome Web Store
 * shows as the listing title and summary. `node scripts/check-listing.mjs` prints each field;
 * tests/listing.test.ts runs the same check in `npm test`.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('..', import.meta.url);

/** Text between `<!-- key -->` and `<!-- /key -->` lines. */
export function block(text, key, file) {
  const match = text.match(new RegExp(`<!-- ${key} -->\\n([\\s\\S]*?)\\n<!-- /${key} -->`));
  if (!match) throw new Error(`${file}: missing <!-- ${key} --> block`);
  return match[1].trim();
}

// Limits: Chrome Web Store (title 45 for the report's store title, summary = manifest description
// 132, description 16,000), AMO (name 50, summary 250), Product Hunt (tagline 60, description 260),
// Hacker News (title 80), Chrome manifest (short_name 12 recommended).
const FIELDS = [
  { file: 'store/listing.md', key: 'title', max: 45 },
  { file: 'store/listing.md', key: 'short', max: 132 },
  { file: 'store/listing.md', key: 'full', max: 16_000 },
  { file: 'launch/producthunt.md', key: 'tagline', max: 60 },
  { file: 'launch/producthunt.md', key: 'description', max: 260 },
  { file: 'launch/show-hn.md', key: 'title', max: 80 },
];

/** One row per field: `{ name, length, max, ok }`, plus equality checks against the manifest. */
export function checkListing(root = ROOT) {
  const read = (file) => readFileSync(new URL(file, root), 'utf8');
  const rows = FIELDS.map(({ file, key, max }) => {
    const length = [...block(read(file), key, file)].length;
    return { name: `${file} ${key}`, length, max, ok: length <= max };
  });
  const listing = read('store/listing.md');
  const title = block(listing, 'title', 'store/listing.md');
  const short = block(listing, 'short', 'store/listing.md');
  const manifest = JSON.parse(read('static/manifest.json'));
  rows.push(
    { name: 'AMO name (title)', length: [...title].length, max: 50, ok: [...title].length <= 50 },
    { name: 'AMO summary (short)', length: [...short].length, max: 250, ok: [...short].length <= 250 },
    { name: 'manifest name = listing title', ok: manifest.name === title },
    { name: 'manifest description = listing short description', ok: manifest.description === short },
    { name: 'manifest short_name', length: [...manifest.short_name].length, max: 12, ok: [...manifest.short_name].length <= 12 },
  );
  return rows;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = checkListing();
  for (const row of rows) {
    const size = row.max === undefined ? '' : ` ${row.length}/${row.max}`;
    console.log(`${row.ok ? 'ok  ' : 'FAIL'} ${row.name}${size}`);
  }
  if (rows.some((row) => !row.ok)) process.exit(1);
}
