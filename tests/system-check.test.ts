import { describe, expect, it } from 'vitest';
import type { SystemInfo } from '../src/shared/control';
import { describeRtf, engineLabel, estimateLocalSystemInfo, recommendModel, rtfVerdict, verdictText } from '../src/shared/system-check';

describe('system check copy', () => {
  it('describes the real-time factor as a minute of speech', () => {
    expect(describeRtf(0.29)).toBe('Generates 1 minute of speech in 17 s');
    expect(describeRtf(0.1)).toBe('Generates 1 minute of speech in 6.0 s');
    expect(describeRtf(1.5)).toBe('Generates 1 minute of speech in 90 s');
    expect(describeRtf(0)).toContain('faster');
  });

  it('grades speed with the look-ahead in mind (near real time already stalls)', () => {
    expect(rtfVerdict(0.3)).toBe('fast');
    expect(rtfVerdict(0.6)).toBe('ok');
    expect(rtfVerdict(0.9)).toBe('slow');
    expect(verdictText('slow')).toContain('pauses');
    expect(verdictText('slow')).not.toMatch(/slow(er)? speed|smaller model|WebGPU/i);
  });

  it('labels the engine', () => {
    expect(engineLabel({ threads: 4 })).toBe('CPU, 4 threads');
    expect(engineLabel({ threads: 1 })).toBe('CPU, single thread');
  });
});

describe('recommendModel', () => {
  const system = (patch: Partial<SystemInfo>): SystemInfo => ({ isolated: true, cores: 8, threads: 4, memoryGb: 8, ...patch });

  it('recommends mini on Chrome with 4 threads and 8 GB or more', () => {
    expect(recommendModel(system({}))).toEqual({
      variant: 'mini',
      reason: 'Recommended for your device (4 CPU threads, 8 GB memory): higher voice quality while staying fast.',
    });
  });

  it('recommends mini when the memory is unknown', () => {
    expect(recommendModel(system({ memoryGb: null }))).toEqual({
      variant: 'mini',
      reason: 'Recommended for your device (4 CPU threads available): higher voice quality while staying fast.',
    });
  });

  it('recommends nano with 4 threads but only 4 GB', () => {
    expect(recommendModel(system({ memoryGb: 4 }))).toEqual({
      variant: 'nano',
      reason: 'Recommended for your device (4 GB memory): uses less RAM.',
    });
  });

  it('recommends nano for single-threaded WebAssembly (Firefox), whatever the memory', () => {
    const expected = { variant: 'nano', reason: 'Recommended for your device (single-threaded WebAssembly): stays fast without pauses.' };
    expect(recommendModel(system({ isolated: false, threads: 1, memoryGb: null }))).toEqual(expected);
    expect(recommendModel(system({ isolated: false, threads: 1, memoryGb: 16 }))).toEqual(expected);
  });

  it('recommends nano on a 2-core Chrome', () => {
    expect(recommendModel(system({ cores: 2, threads: 1 }))).toEqual({
      variant: 'nano',
      reason: 'Recommended for your device (2 CPU cores): stays fast without pauses.',
    });
  });

  it('draws the lines at 4 threads and 8 GB', () => {
    expect(recommendModel(system({ threads: 3 })).variant).toBe('nano');
    expect(recommendModel(system({ memoryGb: 7.5 })).variant).toBe('nano');
    expect(recommendModel(system({ threads: 4, memoryGb: 8 })).variant).toBe('mini');
  });
});

describe('estimateLocalSystemInfo', () => {
  it('follows the engine thread rule on Chrome and reports known memory', () => {
    expect(estimateLocalSystemInfo({ hardwareConcurrency: 8, deviceMemory: 8 }, 'chrome')).toEqual({
      isolated: true,
      cores: 8,
      threads: 4,
      memoryGb: 8,
    });
    expect(estimateLocalSystemInfo({ hardwareConcurrency: 2 }, 'chrome')).toMatchObject({ threads: 1, memoryGb: null });
  });

  it('is single-threaded on Firefox, so it recommends nano', () => {
    const system = estimateLocalSystemInfo({ hardwareConcurrency: 16, deviceMemory: 8 }, 'firefox');
    expect(system).toMatchObject({ isolated: false, threads: 1 });
    expect(recommendModel(system).variant).toBe('nano');
  });

  it('survives missing or junk values', () => {
    expect(estimateLocalSystemInfo({ deviceMemory: 'x' }, 'chrome')).toEqual({ isolated: true, cores: 1, threads: 1, memoryGb: null });
  });
});
