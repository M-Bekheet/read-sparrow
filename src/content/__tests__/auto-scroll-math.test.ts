import { describe, expect, it } from 'vitest';
import {
  autoScrollBehavior,
  decideAutoScroll,
  isOutsideBand,
  isUserScrollEvent,
  isUserScrollKey,
  readingBand,
  scrollDelta,
} from '../scroll/math';

describe('readingBand', () => {
  it('excludes the player at the top and keeps the middle 60% of the usable area', () => {
    const band = readingBand(1000, 60, 20);
    // usable area: 80 .. 980 (900px), band: 80 + 180 = 260 .. 80 + 720 = 800
    expect(band.usableTop).toBe(80);
    expect(band.usableBottom).toBe(980);
    expect(band.top).toBeCloseTo(260, 5);
    expect(band.bottom).toBeCloseTo(800, 5);
    expect(band.center).toBeCloseTo(530, 5);
  });

  it('never produces an inverted band in a tiny viewport', () => {
    const band = readingBand(200, 300, 20);
    expect(band.top).toBeLessThanOrEqual(band.bottom);
    expect(band.center).toBeGreaterThanOrEqual(band.top);
    expect(band.center).toBeLessThanOrEqual(band.bottom);
  });
});

describe('isOutsideBand / scrollDelta', () => {
  const band = readingBand(1000, 60, 20);

  it('accepts a sentence fully inside the band', () => {
    expect(isOutsideBand({ top: 300, bottom: 340 }, band)).toBe(false);
  });

  it('rejects a sentence covered by the player or below the band', () => {
    expect(isOutsideBand({ top: 100, bottom: 140 }, band)).toBe(true);
    expect(isOutsideBand({ top: 780, bottom: 820 }, band)).toBe(true);
  });

  it('re-centres the sentence in the middle third', () => {
    const rect = { top: 900, bottom: 940 };
    expect(scrollDelta(rect, band)).toBeCloseTo(920 - band.center, 5);
    expect(scrollDelta({ top: 520, bottom: 540 }, band)).toBeCloseTo(0, 5);
  });
});

describe('decideAutoScroll', () => {
  const base = {
    enabled: true,
    suspended: false,
    sentenceId: 's1',
    scrolledFor: null,
    outsideBand: true,
    blockStart: false,
  };

  it('scrolls once per sentence while it is outside the band', () => {
    expect(decideAutoScroll(base)).toEqual({ scroll: true, suspended: false, markScrolled: true });
    expect(decideAutoScroll({ ...base, scrolledFor: 's1' })).toEqual({
      scroll: false,
      suspended: false,
      markScrolled: false,
    });
    expect(decideAutoScroll({ ...base, sentenceId: 's2', scrolledFor: 's1' }).scroll).toBe(true);
  });

  it('does nothing when the sentence is already in the band', () => {
    expect(decideAutoScroll({ ...base, outsideBand: false })).toEqual({
      scroll: false,
      suspended: false,
      markScrolled: false,
    });
  });

  it('stays suspended until the chip or the next block, then resumes (HL-4)', () => {
    expect(decideAutoScroll({ ...base, suspended: true })).toEqual({
      scroll: false,
      suspended: true,
      markScrolled: false,
    });
    expect(decideAutoScroll({ ...base, suspended: true, blockStart: true })).toEqual({
      scroll: true,
      suspended: false,
      markScrolled: true,
    });
  });

  it('does nothing at all when auto-scroll is disabled (HL-6)', () => {
    expect(decideAutoScroll({ ...base, enabled: false, suspended: true })).toEqual({
      scroll: false,
      suspended: false,
      markScrolled: false,
    });
  });
});

describe('scroll intent helpers', () => {
  it('treats scroll events inside the programmatic window as ours', () => {
    expect(isUserScrollEvent(100, 500)).toBe(false);
    expect(isUserScrollEvent(500, 500)).toBe(true);
  });

  it('recognizes page-scrolling keys only', () => {
    expect(isUserScrollKey('PageDown')).toBe(true);
    expect(isUserScrollKey(' ')).toBe(true);
    expect(isUserScrollKey('ArrowDown')).toBe(true);
    expect(isUserScrollKey('k')).toBe(false);
  });

  it('respects prefers-reduced-motion', () => {
    expect(autoScrollBehavior(false)).toBe('smooth');
    expect(autoScrollBehavior(true)).toBe('instant');
  });
});
