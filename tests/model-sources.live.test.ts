/**
 * Opt-in live check (network): every source in MODEL_SOURCES serves the four pinned files with the
 * pinned size and SHA-256. Skipped unless LIVE_SOURCES=1:
 *
 *   LIVE_SOURCES=1 npx vitest run tests/model-sources.live.test.ts
 *
 * The GitHub copy (raw.githubusercontent.com on the `models` branch) answers 404 until the repository is public
 * and the `models` branch is pushed; run this once after that (release checklist).
 */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MODEL_FILES, MODEL_SOURCES } from '../src/engine/download';

const live = process.env['LIVE_SOURCES'] === '1';

describe.runIf(live)('model sources (live)', () => {
  for (const source of MODEL_SOURCES) {
    it(`${source.id} serves the pinned bytes`, async () => {
      for (const file of MODEL_FILES) {
        const response = await fetch(source.fileUrl(file.path));
        expect(response.status, `${source.id} ${file.path}`).toBe(200);
        const bytes = new Uint8Array(await response.arrayBuffer());
        expect(bytes.length, `${source.id} ${file.path} size`).toBe(file.bytes);
        expect(createHash('sha256').update(bytes).digest('hex'), `${source.id} ${file.path} SHA-256`).toBe(file.sha256);
      }
    }, 300_000);
  }
});
