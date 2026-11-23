import { describe, expect, it } from 'vitest';
import { deviceOption, fallbackPlan, needsGpuProbe, planModel } from '../src/shared/model-plan';

describe('model plan', () => {
  it('auto follows the backend: WebGPU → fp32, WASM → q8', () => {
    expect(planModel({ device: 'auto', variant: 'auto', gpuAvailable: true })).toEqual({ device: 'webgpu', variant: 'fp32' });
    expect(planModel({ device: 'auto', variant: 'auto', gpuAvailable: false })).toEqual({ device: 'wasm', variant: 'q8' });
    expect(planModel({ device: 'wasm', variant: 'auto', gpuAvailable: true })).toEqual({ device: 'wasm', variant: 'q8' });
  });

  it('q8 always runs on WASM, fp32 uses WebGPU when it can', () => {
    expect(planModel({ device: 'webgpu', variant: 'q8', gpuAvailable: true })).toEqual({ device: 'wasm', variant: 'q8' });
    expect(planModel({ device: 'auto', variant: 'fp32', gpuAvailable: false })).toEqual({ device: 'wasm', variant: 'fp32' });
    expect(planModel({ device: 'webgpu', variant: 'fp32', gpuAvailable: true })).toEqual({ device: 'webgpu', variant: 'fp32' });
  });

  it('forced WebGPU without an adapter still runs (on WASM)', () => {
    expect(planModel({ device: 'webgpu', variant: 'auto', gpuAvailable: false })).toEqual({ device: 'wasm', variant: 'q8' });
  });

  it('respects the q4 measurement build for auto on WASM', () => {
    expect(planModel({ device: 'wasm', variant: 'auto', gpuAvailable: false, wasmDefault: 'q4' }).variant).toBe('q4');
  });

  it('falls back to WASM keeping an explicit fp32 choice', () => {
    expect(fallbackPlan('auto')).toEqual({ device: 'wasm', variant: 'q8' });
    expect(fallbackPlan('fp32')).toEqual({ device: 'wasm', variant: 'fp32' });
  });

  it('remembers a GPU failure only for auto', () => {
    expect(deviceOption('auto', false)).toBe('auto');
    expect(deviceOption('auto', true)).toBe('wasm');
    expect(deviceOption('webgpu', true)).toBe('webgpu');
    expect(deviceOption('wasm', false)).toBe('wasm');
  });

  it('skips the GPU probe when the answer cannot depend on it', () => {
    expect(needsGpuProbe('wasm', 'auto')).toBe(false);
    expect(needsGpuProbe('auto', 'q8')).toBe(false);
    expect(needsGpuProbe('auto', 'auto')).toBe(true);
  });
});
