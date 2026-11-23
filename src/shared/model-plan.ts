/**
 * Which ONNX file runs on which backend: one pure decision shared by the engine (what to load),
 * the worker's status probe (what the consent prompt offers) and the options page (what it shows).
 *
 * Variants (pinned revision sizes):
 *   - `q8`   `model_quantized.onnx`, 92 MB. The CPU model: int8 ops run well on ORT's WASM backend
 *            but poorly on WebGPU, so q8 always runs on WASM.
 *   - `fp32` `model.onnx`, 326 MB. Best quality; fast on WebGPU, slow but correct on WASM.
 *   - `q4`   measurement builds only (`WASM_VARIANT=q4`), never offered in the UI.
 */

export type ModelVariant = 'fp32' | 'q8' | 'q4';

/** What the user picked: `auto` follows the backend (WebGPU → fp32, WASM → q8). */
export type VariantPreference = 'auto' | 'q8' | 'fp32';

/** Forced backend for troubleshooting; `auto` uses WebGPU when the adapter works. */
export type BackendPreference = 'auto' | 'webgpu' | 'wasm';

/** The device option the controller sends the worker (preference plus learned GPU failure). */
export type DeviceOption = 'auto' | 'webgpu' | 'wasm';

export interface ModelPlan {
  device: 'webgpu' | 'wasm';
  variant: ModelVariant;
}

export const VARIANT_PREFERENCES: readonly VariantPreference[] = ['auto', 'q8', 'fp32'];
export const BACKEND_PREFERENCES: readonly BackendPreference[] = ['auto', 'webgpu', 'wasm'];

export function isVariantPreference(value: unknown): value is VariantPreference {
  return value === 'auto' || value === 'q8' || value === 'fp32';
}

export function isBackendPreference(value: unknown): value is BackendPreference {
  return value === 'auto' || value === 'webgpu' || value === 'wasm';
}

/**
 * The device option for the worker. A runtime GPU failure (ER-5) is remembered as `gpuFailed` and
 * makes `auto` behave like `wasm` until the user changes the backend or retries WebGPU; an explicit
 * `webgpu` choice is respected (troubleshooting).
 */
export function deviceOption(backend: BackendPreference, gpuFailed: boolean): DeviceOption {
  if (backend === 'wasm') return 'wasm';
  if (backend === 'webgpu') return 'webgpu';
  return gpuFailed ? 'wasm' : 'auto';
}

/** The variant WASM uses when the preference is `auto` (q8; `WASM_VARIANT=q4` builds differ). */
export function planModel(options: {
  device: DeviceOption;
  variant: VariantPreference;
  gpuAvailable: boolean;
  wasmDefault?: ModelVariant;
}): ModelPlan {
  const wasmDefault = options.wasmDefault ?? 'q8';
  if (options.variant === 'q8') return { device: 'wasm', variant: 'q8' };
  const device: 'webgpu' | 'wasm' =
    options.device !== 'wasm' && options.gpuAvailable ? 'webgpu' : 'wasm';
  if (options.variant === 'fp32') return { device, variant: 'fp32' };
  return { device, variant: device === 'webgpu' ? 'fp32' : wasmDefault };
}

/** Where a GPU failure falls back to: WASM, keeping an explicit fp32 choice (already on disk). */
export function fallbackPlan(variant: VariantPreference, wasmDefault: ModelVariant = 'q8'): ModelPlan {
  return { device: 'wasm', variant: variant === 'fp32' ? 'fp32' : variant === 'q8' ? 'q8' : wasmDefault };
}

/** True when the plan's device needs the GPU check at all (saves an adapter request). */
export function needsGpuProbe(device: DeviceOption, variant: VariantPreference): boolean {
  return device !== 'wasm' && variant !== 'q8';
}
