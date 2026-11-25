#!/usr/bin/env node
/**
 * Dev-only engine check: runs the REAL Kitten engine (ONNX Runtime Web, WASM) in Node and writes
 * WAVs plus word timings. Not part of the extension build.
 *
 *   node scripts/engine-smoke.mjs
 *
 * On the first run it downloads the ~42 MB model pack from Hugging Face into
 * node_modules/.cache/read-sparrow-smoke/models. The extension code itself (G2P, tokenizer, engine,
 * timing) is bundled from `scripts/engine-smoke.entry.ts`, so this exercises the modules it ships.
 */

import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Inside the repo so Node resolves the project's node_modules from the bundle's location.
const OUT_DIR = join(ROOT, 'node_modules', '.cache', 'read-sparrow-smoke');
const OUTFILE = join(OUT_DIR, 'engine-smoke.mjs');

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  await build({
    entryPoints: [join(ROOT, 'scripts', 'engine-smoke.entry.ts')],
    outfile: OUTFILE,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'warning',
    // Keep the heavy dependencies external; Node resolves onnxruntime-web/wasm to its self-contained
    // bundle (WASM inlined), so no wasmPaths are needed.
    external: ['onnxruntime-web', 'onnxruntime-common', 'phonemizer'],
    define: {
      __FAKE_ENGINE__: 'false',
      __TEST_HOOK__: 'false',
      __BROWSER__: JSON.stringify('chrome'),
      SMOKE_DIR: JSON.stringify(OUT_DIR),
    },
  });
  await import(pathToFileURL(OUTFILE).href);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
