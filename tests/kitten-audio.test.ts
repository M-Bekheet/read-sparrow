import { describe, expect, it } from 'vitest';
import { joinChunks, processChunk, wasmThreads } from '../src/engine/kitten';
import { applySpeed } from '../src/engine/stretch';

const SPF = 600; // 24 kHz / 40 frames per second

function chunk(durations: number[], value = 0.5) {
  const total = durations.reduce((sum, d) => sum + d, 0);
  return {
    waveform: new Float32Array(total * SPF).fill(value),
    durations,
    // [PAD, w0, w0, ' ', w1, END, PAD]
    tokenWords: [-1, 0, 0, -1, 1, -1, -1],
    words: [
      { charStart: 0, charEnd: 5 },
      { charStart: 6, charEnd: 11 },
    ],
  };
}

describe('Kitten output processing', () => {
  it('trims the leading pad except on the first chunk, and always the trailing pad', () => {
    const durations = [5, 4, 4, 2, 6, 3, 4];
    const first = processChunk({ ...chunk(durations), keepStart: true });
    const later = processChunk({ ...chunk(durations), keepStart: false });
    const total = 28 * SPF;
    expect(first.audio.length).toBe(total - 3 * SPF);
    expect(later.audio.length).toBe(total - 3 * SPF - 4 * SPF);
  });

  it('shifts word timings by the trimmed lead and keeps them inside the audio', () => {
    const durations = [5, 4, 4, 2, 6, 3, 4];
    const later = processChunk({ ...chunk(durations), keepStart: false });
    expect(later.words).toBeDefined();
    const [w0, w1] = later.words!;
    // w0 starts after the 5-frame pad; 4 frames of it were trimmed (minus the 10 ms highlight lead).
    expect(w0!.start).toBeCloseTo(1 / 40 - 0.01, 3);
    expect(w1!.start).toBeGreaterThan(w0!.end);
    expect(w1!.end).toBeLessThanOrEqual(later.audio.length / 24_000);
  });

  it('clips to [-1, 1] and fades both ends', () => {
    const out = processChunk({ ...chunk([1, 4, 4, 2, 6, 3, 1], 2), keepStart: true });
    expect(out.audio[0]).toBe(0);
    expect(out.audio[out.audio.length - 1]).toBe(0);
    expect(Math.max(...out.audio)).toBe(1);
  });

  it('joins chunks with a 0.15 s gap and offsets the second chunk\'s words', () => {
    const a = processChunk({ ...chunk([1, 4, 4, 2, 6, 3, 1]), keepStart: true });
    const b = processChunk({ ...chunk([1, 4, 4, 2, 6, 3, 1]), keepStart: false });
    const joined = joinChunks([a, b]);
    expect(joined.audio.length).toBe(a.audio.length + 3_600 + b.audio.length);
    const offset = (a.audio.length + 3_600) / 24_000;
    expect(joined.words?.[2]?.start).toBeCloseTo(b.words![0]!.start + offset, 3);
  });

  it('drops all word timings when any chunk has none', () => {
    const a = processChunk({ ...chunk([1, 4, 4, 2, 6, 3, 1]), keepStart: true });
    const joined = joinChunks([a, { audio: new Float32Array(100), words: undefined }]);
    expect(joined.words).toBeUndefined();
  });

  it('time-stretches for speed and divides word timings by it', () => {
    const base = joinChunks([processChunk({ ...chunk([1, 4, 4, 2, 6, 3, 1]), keepStart: true })]);
    const fast = applySpeed(base, 2);
    expect(fast.audio.length).toBe(Math.round(base.audio.length / 2));
    expect(fast.words?.[1]?.start).toBeCloseTo(base.words![1]!.start / 2, 2);
    expect(applySpeed(base, 1)).toBe(base);
  });

  it('uses up to eight WASM threads only when cross-origin isolated', () => {
    for (const cores of [1, 2, 4, 6, 8, 10, 16]) expect(wasmThreads(false, cores)).toBe(1);
    expect([1, 2, 4, 6, 8, 10, 16].map((cores) => wasmThreads(true, cores))).toEqual([1, 1, 3, 4, 6, 8, 8]);
  });
});
