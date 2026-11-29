/**
 * Engine smoke test (dev only): runs the extension's real `KittenEngine` (same G2P, tokenizer,
 * ONNX Runtime Web WASM backend, trims, time-stretch and timing code) in Node, writes WAV files and
 * prints word timings plus the real-time factor. Bundled and launched by `scripts/engine-smoke.mjs`
 * (Node cannot import the extension's TypeScript directly).
 *
 * The model files are fetched once from the pinned Hugging Face revision into a folder-backed cache
 * (the browser uses the Cache API), checked against the pinned sizes and SHA-256; later runs are
 * offline.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { modelFiles, type CacheLike } from '../src/engine/download';
import { KittenEngine } from '../src/engine/kitten';
import type { Lang } from '../src/shared/languages';

declare const SMOKE_DIR: string;

interface Case {
  lang: Lang;
  voice: string;
  text: string;
  speed?: number;
}

const CASES: Case[] = [
  { lang: 'en', voice: 'eleanor', text: 'The quick brown fox jumps over the lazy dog.' },
  { lang: 'es', voice: 'sofia', text: 'El rápido zorro marrón salta sobre el perro perezoso.' },
  { lang: 'en', voice: 'otis', text: 'The quick brown fox jumps over the lazy dog.', speed: 2 },
];

function fileCache(dir: string): CacheLike {
  mkdirSync(dir, { recursive: true });
  const pathOf = (url: string) => join(dir, encodeURIComponent(url));
  return {
    match: async (url) => (existsSync(pathOf(url)) ? new Response(readFileSync(pathOf(url))) : undefined),
    put: async (url, response) => writeFileSync(pathOf(url), new Uint8Array(await response.arrayBuffer())),
    delete: async () => false,
  };
}

async function fill(cache: CacheLike): Promise<void> {
  for (const file of modelFiles()) {
    if ((await cache.match(file.url)) !== undefined) continue;
    console.log(`Downloading ${file.path} (${(file.bytes / 1e6).toFixed(1)} MB)…`);
    const response = await fetch(file.url);
    if (!response.ok) throw new Error(`Cannot fetch ${file.path}: HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    // Same rule as the extension: only the pinned size and SHA-256 are accepted.
    if (bytes.length !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
      throw new Error(`${file.path} does not match its pinned size and SHA-256`);
    }
    await cache.put(file.url, new Response(bytes));
  }
}

function writeWav(path: string, samples: Float32Array, sampleRate: number): void {
  const buffer = Buffer.alloc(44 + samples.length * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples.length * 2, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples.length * 2, 40);
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-1, Math.min(1, samples[index] ?? 0));
    buffer.writeInt16LE(Math.round(value * 32767), 44 + index * 2);
  }
  writeFileSync(path, buffer);
}

async function main(): Promise<void> {
  const startedAt = performance.now();
  console.log(`Kitten smoke test — Node ${process.version}, ONNX Runtime Web (WASM, 1 thread)`);
  const cache = fileCache(join(SMOKE_DIR, 'models'));
  await fill(cache);

  const engine = new KittenEngine({ cache });
  await engine.load({});
  console.log(`Model ready in ${((performance.now() - startedAt) / 1000).toFixed(1)} s`);
  const outDir = join(SMOKE_DIR, 'wav');
  mkdirSync(outDir, { recursive: true });
  console.log(`WAV output: ${outDir}`);

  for (const testCase of CASES) {
    const speed = testCase.speed ?? 1;
    const synthesisStartedAt = performance.now();
    const result = await engine.synthesize({ text: testCase.text, lang: testCase.lang, voice: testCase.voice, speed });
    const synthesisSeconds = (performance.now() - synthesisStartedAt) / 1000;
    const audioSeconds = result.audio.length / result.sampleRate;
    const suffix = speed === 1 ? '' : `-speed${speed}`;
    const wavPath = join(outDir, `${testCase.lang}-${testCase.voice}${suffix}.wav`);
    writeWav(wavPath, result.audio, result.sampleRate);

    console.log(`\n[${testCase.lang}] ${testCase.text}`);
    console.log(
      `  voice ${testCase.voice}, speed ${speed}: audio ${audioSeconds.toFixed(2)} s, ` +
        `synthesis ${synthesisSeconds.toFixed(2)} s, RTF ${(synthesisSeconds / audioSeconds).toFixed(2)}`,
    );
    console.log(`  WAV: ${wavPath}`);
    if (result.words === undefined) {
      console.log('  WORD TIMINGS: rejected by validation (the UI would use estimated mode)');
      continue;
    }
    for (const [index, timing] of result.words.entries()) {
      const word = testCase.text.slice(timing.charStart, timing.charEnd);
      console.log(`    ${String(index).padStart(2)} ${timing.start.toFixed(3)} s  ${timing.end.toFixed(3)} s  "${word}"`);
    }
  }
  console.log(`\nTotal wall time ${((performance.now() - startedAt) / 1000).toFixed(1)} s`);
  await engine.dispose?.();
}

main().catch((error) => {
  console.error('\nSmoke test failed:', error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
});
