import { describe, expect, it } from 'vitest';
import { ProgressGate, RateMeter, secondsRemaining } from '../src/shared/rate';
import { downloadProgressText, downloadRateText } from '../src/content/ui/model';

describe('RateMeter', () => {
  it('has no estimate until the window spans a second', () => {
    const meter = new RateMeter();
    meter.add(0, 0);
    meter.add(500, 1_000_000);
    expect(meter.bytesPerSecond()).toBeUndefined();
    meter.add(1_000, 2_000_000);
    expect(meter.bytesPerSecond()).toBe(2_000_000);
  });

  it('uses only the last five seconds', () => {
    const meter = new RateMeter();
    meter.add(0, 0);
    meter.add(1_000, 10_000_000); // fast start
    for (let t = 2_000; t <= 10_000; t += 1_000) meter.add(t, 10_000_000 + (t - 1_000) * 1_000);
    // Last 5 s at 1 MB/s.
    expect(meter.bytesPerSecond()).toBeCloseTo(1_000_000, -3);
  });

  it('restarts when the byte count goes backwards (next file / resume)', () => {
    const meter = new RateMeter();
    meter.add(0, 0);
    meter.add(2_000, 4_000_000);
    meter.add(2_100, 100);
    expect(meter.bytesPerSecond()).toBeUndefined();
  });

  it('computes seconds remaining', () => {
    expect(secondsRemaining(50, 100, 10)).toBe(5);
    expect(secondsRemaining(100, 100, 10)).toBeUndefined();
    expect(secondsRemaining(0, 100, undefined)).toBeUndefined();
  });
});

describe('download progress labels', () => {
  const MB = 1_000_000;
  it('adds rate and time left once known', () => {
    expect(downloadRateText(10 * MB, 92 * MB, 2 * MB)).toBe('\u2007\u20072.0 MB/s · \u20070:41 left');
    expect(downloadProgressText(10 * MB, 92 * MB, 2 * MB)).toContain('10 of 92 MB · ');
  });
  it('omits the rate when unknown', () => {
    expect(downloadProgressText(10 * MB, 92 * MB)).toBe('Downloading voice model, 10 of 92 MB');
  });
  it('keeps the same width as the rate and the clock change', () => {
    const a = downloadRateText(10 * MB, 92 * MB, 2 * MB);
    const b = downloadRateText(80 * MB, 92 * MB, 12.5 * MB);
    expect(a.length).toBe(b.length);
  });
});

describe('ProgressGate', () => {
  it('passes the first update, then one per interval, and always the finished one', () => {
    const gate = new ProgressGate(100);
    expect(gate.pass(0, 1, 100)).toBe(true);
    expect(gate.pass(30, 2, 100)).toBe(false);
    expect(gate.pass(99, 3, 100)).toBe(false);
    expect(gate.pass(100, 4, 100)).toBe(true);
    expect(gate.pass(120, 100, 100)).toBe(true);
    expect(gate.pass(130, 5, 100)).toBe(false);
  });
});
