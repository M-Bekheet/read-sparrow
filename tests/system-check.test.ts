import { describe, expect, it } from 'vitest';
import { adapterLabel, backendLabel, describeRtf, rtfVerdict, verdictText } from '../src/shared/system-check';

describe('system check copy', () => {
  it('describes the real-time factor as a minute of speech', () => {
    expect(describeRtf(0.29)).toBe('Generates 1 minute of speech in 17 s');
    expect(describeRtf(0.1)).toBe('Generates 1 minute of speech in 6.0 s');
    expect(describeRtf(1.5)).toBe('Generates 1 minute of speech in 90 s');
    expect(describeRtf(0)).toContain('faster');
  });

  it('grades speed', () => {
    expect(rtfVerdict(0.3)).toBe('fast');
    expect(rtfVerdict(0.9)).toBe('ok');
    expect(rtfVerdict(1.2)).toBe('slow');
    expect(verdictText('slow')).toContain('smaller model');
  });

  it('labels the backend and adapter', () => {
    expect(backendLabel({ plan: { device: 'webgpu', variant: 'fp32' }, threads: 4, isolated: true })).toBe('WebGPU');
    expect(backendLabel({ plan: { device: 'wasm', variant: 'q8' }, threads: 4, isolated: true })).toBe('WASM + 4 threads');
    expect(backendLabel({ plan: { device: 'wasm', variant: 'q8' }, threads: 1, isolated: false })).toBe('WASM, single thread');
    expect(adapterLabel({ available: false, shaderF16: false })).toBe('Not available');
    expect(adapterLabel({ available: true, vendor: 'apple', architecture: 'metal-3', shaderF16: true })).toBe('Available (apple · metal-3)');
  });
});
