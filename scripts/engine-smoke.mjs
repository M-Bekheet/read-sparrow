#!/usr/bin/env node
/**
 * Dev-only M0 feasibility check: runs the REAL Kokoro model on CPU in Node and writes WAVs plus
 * word timings. Not part of the extension build; `@huggingface/transformers` uses onnxruntime-node
 * (already installed as its dependency) instead of the browser WASM/WebGPU backends.
 *
 *   node scripts/engine-smoke.mjs
 *
 * On the first run Transformers.js downloads ~92 MB (q8) from Hugging Face into its Node cache.
 * The extension code itself (G2P, tokenizer, model call, timing) is bundled from
 * `scripts/engine-smoke.entry.ts` so this exercises exactly the modules the extension ships.
 */

import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Inside the repo so Node resolves the project's node_modules from the bundle's location.
const OUT_DIR = join(ROOT, 'node_modules', '.cache', 'kokoro-read-aloud-smoke');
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
    // Keep the heavy dependencies external so Node uses its native builds and the bundle stays small.
    external: ['@huggingface/transformers', 'onnxruntime-node', 'onnxruntime-common', 'phonemizer'],
  });
  await import(pathToFileURL(OUTFILE).href);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
