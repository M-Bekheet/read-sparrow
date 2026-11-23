/** Checks the Chrome Web Store character limits in store/listing.md. */

import { readFile } from 'node:fs/promises';

const text = await readFile(new URL('../store/listing.md', import.meta.url), 'utf8');
const limits = { title: 45, short: 132 };
let failed = false;
for (const [key, max] of Object.entries(limits)) {
  const match = text.match(new RegExp(`<!-- ${key} -->\\n([\\s\\S]*?)\\n<!-- /${key} -->`));
  if (!match) throw new Error(`store/listing.md: missing <!-- ${key} --> block`);
  const length = [...match[1].trim()].length;
  console.log(`${key}: ${length}/${max}`);
  if (length > max) failed = true;
}
if (failed) process.exit(1);
