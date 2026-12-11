import { describe, expect, it } from 'vitest';
import { applySpeed, timeStretch } from '../src/engine/stretch';

const RATE = 24_000;

function sine(freq: number, seconds: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i += 1) out[i] = 0.5 * Math.sin((2 * Math.PI * freq * i) / RATE);
  return out;
}

/** Dominant period in samples, from zero crossings in the middle of the signal. */
function period(signal: Float32Array): number {
  const from = Math.floor(signal.length / 4);
  const to = Math.floor((signal.length * 3) / 4);
  const crossings: number[] = [];
  for (let i = from + 1; i < to; i += 1) {
    if ((signal[i - 1] as number) < 0 && (signal[i] as number) >= 0) crossings.push(i);
  }
  return (crossings[crossings.length - 1]! - crossings[0]!) / (crossings.length - 1);
}

describe('timeStretch (WSOLA)', () => {
  it('shortens or lengthens to round(length / rate)', () => {
    const input = sine(200, 1);
    for (const rate of [0.5, 1.5, 2, 3]) {
      expect(timeStretch(input, rate).length).toBe(Math.round(input.length / rate));
    }
  });

  it('keeps the pitch at every speed', () => {
    const input = sine(220, 1);
    const original = period(input);
    for (const rate of [0.5, 2, 3]) {
      expect(period(timeStretch(input, rate))).toBeCloseTo(original, 0);
    }
  });

  it('keeps the level of a steady tone (no gain dips at frame joins)', () => {
    const output = timeStretch(sine(300, 1), 2);
    const middle = output.subarray(1_000, output.length - 1_000);
    const peak = middle.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
    expect(peak).toBeGreaterThan(0.45);
    expect(peak).toBeLessThan(0.55);
  });

  it('returns a copy at 1× and never modifies the input', () => {
    const input = sine(200, 0.2);
    const before = input.slice();
    const same = timeStretch(input, 1);
    expect(same).not.toBe(input);
    expect(same).toEqual(input);
    timeStretch(input, 2);
    expect(input).toEqual(before);
  });

  it('resamples very short inputs instead of failing', () => {
    const input = new Float32Array([0, 1, 0, -1, 0, 1]);
    expect(timeStretch(input, 2)).toHaveLength(3);
  });
});

describe('applySpeed', () => {
  const base = {
    audio: new Float32Array(24000),
    sampleRate: 24000,
    words: [{ start: 0.2, end: 0.8, charStart: 0, charEnd: 3 }],
  };

  it('returns the same object at 1×', () => {
    expect(applySpeed(base, 1)).toBe(base);
  });

  it('shortens audio and divides word timings, clamped to the duration', () => {
    const fast = applySpeed(base, 2);
    expect(fast.audio.length).toBe(12000);
    expect(fast.words?.[0]).toMatchObject({ start: 0.1, end: 0.4 });
  });

  it('handles empty audio', () => {
    expect(applySpeed({ audio: new Float32Array(0), sampleRate: 24000 }, 2).audio.length).toBe(0);
  });
});
