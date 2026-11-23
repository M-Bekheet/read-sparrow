import { clampSpeed } from '../shared/settings';

/**
 * Deterministic fake TTS engine used by tests and by the `FAKE_ENGINE=1` build.
 *
 * It produces a quiet tone whose length and word timings are derived from the input text, with no
 * randomness, so e2e tests can assert playback positions. Timings are real (not estimated) so the
 * whole position/highlight path can be exercised without the 92 MB model.
 */

import type {
  EngineDevice,
  EngineKind,
  LoadOptions,
  SynthesisResult,
  SynthesizeRequest,
  TtsEngine,
  WordTiming,
} from './types';

const SAMPLE_RATE = 24000;
const LEAD_IN_SECONDS = 0.02;
const WORD_GAP_SECONDS = 0.06;

interface FakeWord {
  text: string;
  charStart: number;
  charEnd: number;
}

export interface FakeTimingOptions {
  /** 0.5 – 2.0; word durations are divided by it. */
  speed: number;
}

/** Word boundaries and durations are pure so they can be unit-tested without audio. */
export function fakeWordTimings(text: string, options: FakeTimingOptions): WordTiming[] {
  const speed = clampSpeed(options.speed || 1);
  const words = splitWords(text);
  const timings: WordTiming[] = [];
  let cursor = LEAD_IN_SECONDS;
  for (const word of words) {
    const duration = Math.max(0.18, Math.min(1.2, 0.12 + 0.06 * word.text.length)) / speed;
    timings.push({
      start: round(cursor),
      end: round(cursor + duration),
      charStart: word.charStart,
      charEnd: word.charEnd,
    });
    cursor += duration + WORD_GAP_SECONDS / speed;
  }
  return timings;
}

export function fakeAudioLength(timings: readonly WordTiming[]): number {
  const last = timings[timings.length - 1];
  const seconds = (last ? last.end : LEAD_IN_SECONDS) + 0.05;
  return Math.ceil(seconds * SAMPLE_RATE);
}

function splitWords(text: string): FakeWord[] {
  const words: FakeWord[] = [];
  const pattern = /\S+/g;
  let match = pattern.exec(text);
  while (match !== null) {
    words.push({ text: match[0], charStart: match.index, charEnd: match.index + match[0].length });
    match = pattern.exec(text);
  }
  return words;
}

function round(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

/** Quiet sine with a per-word pitch and an envelope, enough to hear that playback works. */
function renderTone(timings: readonly WordTiming[]): Float32Array {
  const audio = new Float32Array(fakeAudioLength(timings));
  const frequency = 196;
  const amplitude = 0.08;
  for (const [index, timing] of timings.entries()) {
    const startSample = Math.floor(timing.start * SAMPLE_RATE);
    const endSample = Math.min(audio.length, Math.floor(timing.end * SAMPLE_RATE));
    // Vary the pitch a little per word so the tone is recognisably "speech-like".
    const wordFrequency = frequency * (1 + ((index % 4) * 0.08));
    for (let sample = startSample; sample < endSample; sample += 1) {
      const progress = (sample - startSample) / SAMPLE_RATE;
      const remaining = (endSample - sample) / SAMPLE_RATE;
      const envelope = Math.min(1, progress / 0.01, remaining / 0.01);
      audio[sample] = amplitude * envelope * Math.sin(2 * Math.PI * wordFrequency * progress);
    }
  }
  return audio;
}

export class FakeEngine implements TtsEngine {
  readonly kind: EngineKind = 'fake';
  device: EngineDevice = 'none';
  private cancelled = false;

  async load(options: LoadOptions): Promise<void> {
    this.cancelled = false;
    options.onProgress?.({ loaded: 1, total: 1, file: 'fake-engine' });
  }

  async synthesize(request: SynthesizeRequest): Promise<SynthesisResult> {
    this.cancelled = false;
    // Yield once so a cancel arriving in the same task can drop the job, like real inference.
    await Promise.resolve();
    if (this.cancelled) throw cancelledError();
    const words = fakeWordTimings(request.text, { speed: request.speed });
    return { audio: renderTone(words), sampleRate: SAMPLE_RATE, words };
  }

  cancel(): void {
    this.cancelled = true;
  }
}

function cancelledError(): Error & { code: 'cancelled' } {
  return Object.assign(new Error('cancelled'), { code: 'cancelled' as const });
}
