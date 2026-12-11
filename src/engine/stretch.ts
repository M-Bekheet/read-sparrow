/**
 * Pitch-preserving time-scale modification (WSOLA: waveform-similarity overlap-add) for mono PCM.
 *
 * Why: Kitten's own `speed` input degrades intelligibility quickly (measured with Whisper-small
 * on a 30-sentence corpus: English WER 1.2% at 1×, 15% at 2×, 33% at 3×; Spanish 16% already at
 * 1.5×). Synthesizing at 1× and compressing the waveform keeps the voice intelligible at the
 * speeds the player offers (0.5–3×).
 *
 * Method: Hann-windowed frames with 50% overlap at the output (constant overlap-add gain); each
 * next frame is taken near its nominal input position, shifted within ±`tolerance` to the offset
 * whose start best matches the natural continuation of the previous frame (cross-correlation),
 * so periods line up and no phasing is heard.
 */

import type { SynthesisResult } from './types';

export interface StretchOptions {
  /** Frame length in samples (default 15 ms at 24 kHz: lowest WER in a 360/480/720/960 sweep). */
  frame?: number;
  /** Search radius in samples (default frame / 4). */
  tolerance?: number;
  /** Correlation is computed on every `step`-th sample (speed/quality trade-off). */
  step?: number;
}

/**
 * Returns `input` played `rate` times faster (rate > 1 shortens, < 1 lengthens) at the same pitch.
 * The output length is round(input.length / rate). Pure; never modifies `input`.
 */
export function timeStretch(input: Float32Array, rate: number, options: StretchOptions = {}): Float32Array {
  if (!(rate > 0) || Math.abs(rate - 1) < 1e-3 || input.length === 0) return input.slice();
  const frame = Math.max(16, Math.floor(options.frame ?? 360) & ~1);
  const hop = frame / 2;
  const tolerance = Math.max(0, Math.floor(options.tolerance ?? frame / 4));
  const step = Math.max(1, Math.floor(options.step ?? 2));
  const outLength = Math.max(1, Math.round(input.length / rate));
  if (input.length < frame * 2) return resampleLinear(input, outLength);

  const window = new Float32Array(frame);
  for (let i = 0; i < frame; i += 1) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / frame);

  const output = new Float32Array(outLength + frame);
  const gain = new Float32Array(outLength + frame);
  const sample = (index: number): number => (index >= 0 && index < input.length ? (input[index] as number) : 0);

  let previous = 0; // input position of the previous frame
  for (let outPos = 0; outPos < outLength; outPos += hop) {
    const nominal = Math.round(outPos * rate);
    let best = nominal;
    if (outPos > 0 && tolerance > 0) {
      // The ideal next frame continues the previous one by `hop` samples.
      const natural = previous + hop;
      let bestScore = -Infinity;
      const lo = Math.max(0, nominal - tolerance);
      const hi = Math.min(input.length - 1, nominal + tolerance);
      for (let candidate = lo; candidate <= hi; candidate += 1) {
        let score = 0;
        for (let i = 0; i < hop; i += step) score += sample(natural + i) * sample(candidate + i);
        if (score > bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
    }
    for (let i = 0; i < frame; i += 1) {
      const target = outPos + i;
      const w = window[i] as number;
      output[target] = (output[target] as number) + sample(best + i) * w;
      gain[target] = (gain[target] as number) + w;
    }
    previous = best;
  }

  const result = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const g = gain[i] as number;
    result[i] = g > 1e-3 ? (output[i] as number) / g : (output[i] as number);
  }
  return result;
}

function resampleLinear(input: Float32Array, length: number): Float32Array {
  const output = new Float32Array(length);
  const scale = input.length / length;
  for (let i = 0; i < length; i += 1) {
    const position = i * scale;
    const left = Math.floor(position);
    const right = Math.min(input.length - 1, left + 1);
    const fraction = position - left;
    output[i] = (input[left] as number) * (1 - fraction) + (input[right] as number) * fraction;
  }
  return output;
}

/** Time-stretches a result to `speed` (pitch kept) and scales its word timings to match. */
export function applySpeed(result: SynthesisResult, speed: number): SynthesisResult {
  if (Math.abs(speed - 1) < 1e-3) return result;
  const audio = timeStretch(result.audio, speed);
  const duration = audio.length / result.sampleRate;
  const scale = (seconds: number): number => Math.min(duration, Math.round((seconds / speed) * 1000) / 1000);
  return {
    audio,
    sampleRate: result.sampleRate,
    ...(result.words === undefined
      ? {}
      : { words: result.words.map((word) => ({ ...word, start: scale(word.start), end: scale(word.end) })) }),
  };
}
