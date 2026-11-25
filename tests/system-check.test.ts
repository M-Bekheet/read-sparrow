import { describe, expect, it } from 'vitest';
import { describeRtf, engineLabel, rtfVerdict, verdictText } from '../src/shared/system-check';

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
