import type { EngineErrorCode } from './types';

/**
 * Raised when WebGPU is selected and fails at runtime. The controller reloads the engine with
 * `device: 'wasm'` and shows the one-time slower-mode notice (ER-5).
 */
export class GpuFailure extends Error {
  readonly code: EngineErrorCode = 'gpu-failure';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'GpuFailure';
  }
}
