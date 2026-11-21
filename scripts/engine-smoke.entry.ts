/**
 * M0 feasibility smoke test (dev only): runs the real Kokoro ONNX model on CPU through
 * @huggingface/transformers in Node, using the same G2P, tokenizer, model call and timing code as
 * the extension, writes WAV files to a temp folder and prints word timings plus the real-time
 * factor. Bundled and launched by `scripts/engine-smoke.mjs` (Node cannot import the extension's
 * TypeScript directly).
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StyleTextToSpeech2Model, Tensor, env } from '@huggingface/transformers';
import { KOKORO_REPO, KOKORO_REVISION } from '../src/engine/download';
import { phonemizeEnglish } from '../src/engine/g2p-en';
import { phonemizeSpanish } from '../src/engine/g2p-es';
import { buildTokenChunks, vocabFromTokenizerJson, type TokenChunk, type Vocab } from '../src/engine/tokenize';
import { KOKORO_SAMPLE_RATE, wordTimingsFromDurations } from '../src/engine/timing';
import type { Phonemes } from '../src/engine/text';
import type { WordTiming } from '../src/engine/types';

interface SpeechModel {
  (inputs: Record<string, Tensor>): Promise<{ waveform?: Tensor; durations?: Tensor }>;
  dispose?: () => Promise<void>;
}

interface Case {
  lang: 'en' | 'es';
  voice: string;
  text: string;
  speed?: number;
}

const CASES: Case[] = [
  { lang: 'en', voice: 'af_heart', text: 'The quick brown fox jumps over the lazy dog.' },
  { lang: 'es', voice: 'ef_dora', text: 'El rápido zorro marrón salta sobre el perro perezoso.' },
  // Also checks that the model's native speed input scales the duration output (PRD SP-1/SP-2).
  {
    lang: 'en',
    voice: 'af_heart',
    text: 'The quick brown fox jumps over the lazy dog.',
    speed: 1.5,
  },
];

function numbersOf(tensor: Tensor | undefined): number[] {
  if (tensor === undefined) return [];
  const data = tensor.data;
  if (data instanceof Float32Array) return Array.from(data);
  if (data instanceof Int32Array) return Array.from(data);
  if (data instanceof BigInt64Array) return Array.from(data, (value) => Number(value));
  if (data instanceof Uint8Array) return Array.from(data);
  return [];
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

async function fetchVocab(): Promise<Vocab> {
  const url = `https://huggingface.co/${KOKORO_REPO}/resolve/${KOKORO_REVISION}/tokenizer.json`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Cannot fetch tokenizer.json: HTTP ${response.status}`);
  return vocabFromTokenizerJson(await response.json());
}

async function synthesize(
  model: SpeechModel,
  vocab: Vocab,
  voiceData: Float32Array,
  phonemes: Phonemes,
  speed: number,
): Promise<{ audio: Float32Array; durations: number[]; tokenWords: number[]; chunks: TokenChunk[] }> {
  const chunks = buildTokenChunks(phonemes.phonemes, phonemes.charToWord, vocab);
  const audioParts: Float32Array[] = [];
  const durations: number[] = [];
  const tokenWords: number[] = [];
  for (const chunk of chunks) {
    const tokenCount = chunk.inputIds.length;
    const styleRow = Math.min(Math.max(tokenCount - 2, 0), 509);
    const style = new Tensor('float32', voiceData.slice(styleRow * 256, styleRow * 256 + 256), [1, 256]);
    const inputIds = new Tensor('int64', BigInt64Array.from(chunk.inputIds, (id) => BigInt(id)), [1, tokenCount]);
    const speedTensor = new Tensor('float32', Float32Array.of(speed), [1]);
    const output = await model({ input_ids: inputIds, style, speed: speedTensor });
    const waveform = output.waveform?.data;
    if (!(waveform instanceof Float32Array)) throw new Error('model returned no waveform');
    audioParts.push(waveform);
    const chunkDurations = numbersOf(output.durations);
    if (chunkDurations.length !== tokenCount) {
      throw new Error(`durations length ${chunkDurations.length} != token count ${tokenCount}`);
    }
    durations.push(...chunkDurations);
    tokenWords.push(...chunk.tokenWords);
  }
  let total = 0;
  for (const part of audioParts) total += part.length;
  const audio = new Float32Array(total);
  let offset = 0;
  for (const part of audioParts) {
    audio.set(part, offset);
    offset += part.length;
  }
  return { audio, durations, tokenWords, chunks };
}

async function main(): Promise<void> {
  const startedAt = performance.now();
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  env.useBrowserCache = false;
  env.useFSCache = true;

  console.log(`Kokoro smoke test — Node ${process.version}, CPU, q8`);
  console.log('Fetching tokenizer.json…');
  const vocab = await fetchVocab();
  console.log(`Vocabulary: ${vocab.byChar.size} characters`);

  console.log('Loading model (downloads ~92 MB on first run)…');
  const model = (await StyleTextToSpeech2Model.from_pretrained(KOKORO_REPO, {
    revision: KOKORO_REVISION,
    device: 'cpu',
    dtype: 'q8',
    progress_callback: (info: { status?: string; file?: string; progress?: number }) => {
      if (info.status === 'progress' && info.file !== undefined) {
        process.stdout.write(`\r  ${info.file} ${Math.round(info.progress ?? 0)}%   `);
      }
    },
  })) as unknown as SpeechModel;
  process.stdout.write('\n');
  const loadSeconds = (performance.now() - startedAt) / 1000;
  console.log(`Model ready in ${loadSeconds.toFixed(1)} s`);

  const outDir = join(tmpdir(), 'kokoro-read-aloud-smoke');
  mkdirSync(outDir, { recursive: true });
  console.log(`WAV output: ${outDir}`);

  for (const testCase of CASES) {
    const phonemes = testCase.lang === 'en' ? await phonemizeEnglish(testCase.text, 'en-us') : phonemizeSpanish(testCase.text);
    const voiceUrl = `https://huggingface.co/${KOKORO_REPO}/resolve/${KOKORO_REVISION}/voices/${testCase.voice}.bin`;
    const voiceResponse = await fetch(voiceUrl);
    if (!voiceResponse.ok) throw new Error(`Cannot fetch voice ${testCase.voice}: HTTP ${voiceResponse.status}`);
    const voiceData = new Float32Array(await voiceResponse.arrayBuffer());
    if (voiceData.length !== 510 * 256) {
      throw new Error(`Voice ${testCase.voice} has ${voiceData.length} floats, expected ${510 * 256}`);
    }

    const speed = testCase.speed ?? 1;
    const synthesisStartedAt = performance.now();
    const { audio, durations, tokenWords, chunks } = await synthesize(model, vocab, voiceData, phonemes, speed);
    const synthesisSeconds = (performance.now() - synthesisStartedAt) / 1000;
    const audioSeconds = audio.length / KOKORO_SAMPLE_RATE;
    const durationSum = durations.reduce((sum, value) => sum + value, 0) / 40;

    const words: WordTiming[] | undefined = wordTimingsFromDurations({
      durations,
      tokenWords,
      words: phonemes.words,
      sampleCount: audio.length,
      sampleRate: KOKORO_SAMPLE_RATE,
    });

    const suffix = speed === 1 ? '' : `-speed${speed}`;
    const wavPath = join(outDir, `${testCase.lang}-${testCase.voice}${suffix}.wav`);
    writeWav(wavPath, audio, KOKORO_SAMPLE_RATE);

    console.log(`\n[${testCase.lang}] ${testCase.text}`);
    console.log(
      `  voice ${testCase.voice}, speed ${speed}, ${chunks.length} model call(s), ${tokenWords.length} tokens`,
    );
    console.log(`  phonemes: ${phonemes.phonemes}`);
    console.log(
      `  audio ${audioSeconds.toFixed(2)} s, duration sum ${durationSum.toFixed(2)} s ` +
        `(${((durationSum / audioSeconds) * 100).toFixed(1)}%), synthesis ${synthesisSeconds.toFixed(2)} s, ` +
        `RTF ${(synthesisSeconds / audioSeconds).toFixed(2)}`,
    );
    console.log(`  WAV: ${wavPath}`);
    if (words === undefined) {
      console.log('  WORD TIMINGS: rejected by validation (the UI would use estimated mode)');
    } else {
      console.log(`  ${words.length} word timings:`);
      console.log('    #  start    end      word');
      for (const [index, timing] of words.entries()) {
        const word = testCase.text.slice(timing.charStart, timing.charEnd);
        console.log(
          `    ${String(index).padStart(2)} ${timing.start.toFixed(3)} s  ${timing.end.toFixed(3)} s  "${word}"`,
        );
      }
    }
  }

  const totalSeconds = (performance.now() - startedAt) / 1000;
  console.log(`\nTotal wall time ${totalSeconds.toFixed(1)} s`);
  await model.dispose?.();
}

main().catch((error) => {
  console.error('\nSmoke test failed:', error instanceof Error ? error.stack ?? error.message : error);
  process.exit(1);
});
