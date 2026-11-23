/**
 * Worker-only additions to the engine protocol.
 *
 * The playback messages live in `src/shared/messages.ts` (owned by the controller task). This
 * module adds the requests the controller needs *before* playback — "is the model cached?" for the
 * download consent dialog (AC-ER-1) — plus the options-page "clear the model" request, without
 * touching the shared union. The worker accepts both the shared requests and these.
 *
 * Controller changes required:
 *   - send `{ type: 'modelStatus', sessionId, generationId, device }` after creating the worker and
 *     handle `{ type: 'modelStatus', cached, bytes }` before showing the consent/language UI;
 *   - for the options page, send `{ type: 'clearModel' }` and wait for `modelCleared`;
 *   - treat `error.code === 'gpu-failure'` as "reload the engine with device: 'wasm'" (ER-5) and
 *     `error.code === 'storage-quota'` as ER-4, using `error.neededBytes` in the message.
 */

import type { EngineReadyEvent, EngineWorkerEvent, EngineWorkerRequest } from '../shared/messages';
import type { Scope } from '../shared/ids';
import { isEngineWorkerRequest } from '../shared/messages';
import type { ModelVariant } from './download';

export type ModelDtype = 'fp32' | 'q8' | 'q4';

/**
 * The shared `ready` event plus the precision the engine actually loaded. The extra field is
 * ignored by the current controller guard and can be shown in diagnostics/options later.
 */
export interface ReadyEvent extends EngineReadyEvent {
  dtype?: ModelDtype;
}

export interface ModelStatusRequest extends Scope {
  type: 'modelStatus';
  /** `auto` resolves WebGPU availability the same way `load` does. */
  device: 'auto' | 'webgpu' | 'wasm';
  variant?: 'auto' | 'q8' | 'fp32';
}

export interface ModelStatusEvent extends Scope {
  type: 'modelStatus';
  /** Variant the answer refers to (`fp32` for WebGPU, `q8` for WASM). */
  variant: ModelVariant;
  /** Device that variant would run on. */
  device?: 'webgpu' | 'wasm';
  cached: boolean;
  /** Bytes needed when not cached (92 MB for q8, 326 MB for fp32). */
  bytes: number;
}

export interface ClearModelRequest extends Scope {
  type: 'clearModel';
}

/** Abort the load in progress (the user cancelled or stopped during the model download). */
export interface AbortLoadRequest extends Scope {
  type: 'abortLoad';
}

/** Options page / onboarding: what is on disk. */
export interface InventoryRequest extends Scope {
  type: 'inventory';
}

export interface InventoryEvent extends Scope {
  type: 'inventory';
  variants: { variant: ModelVariant; bytes: number; cached: boolean; onDisk: number }[];
  voices: string[];
  voiceBytes: number;
}

/** Download a variant without loading it (onboarding / options). Progress uses `progress` events. */
export interface DownloadRequest extends Scope {
  type: 'download';
  variant: ModelVariant;
}

export interface DownloadedEvent extends Scope {
  type: 'downloaded';
  variant: ModelVariant;
}

export interface AbortDownloadRequest extends Scope {
  type: 'abortDownload';
}

export interface DeleteVariantRequest extends Scope {
  type: 'deleteVariant';
  variant: ModelVariant;
}

/** Options page / onboarding "System check". */
export interface SystemInfoRequest extends Scope {
  type: 'systemInfo';
  device: 'auto' | 'webgpu' | 'wasm';
  variant?: 'auto' | 'q8' | 'fp32';
}

export interface SystemInfoEvent extends Scope {
  type: 'systemInfo';
  gpu: {
    available: boolean;
    vendor?: string;
    architecture?: string;
    description?: string;
    shaderF16: boolean;
    /** Why WebGPU is unavailable, when it is. */
    error?: string;
  };
  /** Cross-origin isolated (SharedArrayBuffer → ORT threads). */
  isolated: boolean;
  cores: number;
  /** ORT WASM threads the engine would use. */
  threads: number;
  /** What the current settings would load. */
  plan: { device: 'webgpu' | 'wasm'; variant: ModelVariant };
}

/** Loads the model if needed (never downloads) and synthesizes for ~5 s. */
export interface BenchmarkRequest extends Scope {
  type: 'benchmark';
  device: 'auto' | 'webgpu' | 'wasm';
  variant?: 'auto' | 'q8' | 'fp32';
  wasmPaths?: string;
}

export interface BenchmarkEvent extends Scope {
  type: 'benchmark';
  device: 'webgpu' | 'wasm' | 'none';
  dtype?: ModelVariant;
  loadMs: number;
  /** First synthesis (includes warm-up), excluded from the rate. */
  firstMs: number;
  audioSeconds: number;
  wallSeconds: number;
  /** Real-time factor: seconds of compute per second of speech (lower is faster). */
  rtf: number;
}

export function isSystemInfoEvent(value: unknown): value is SystemInfoEvent {
  return isRecord(value) && value.type === 'systemInfo' && hasScope(value) && isRecord(value.gpu) && isRecord(value.plan);
}

export function isBenchmarkEvent(value: unknown): value is BenchmarkEvent {
  return isRecord(value) && value.type === 'benchmark' && hasScope(value) && typeof value.rtf === 'number';
}

export interface VariantDeletedEvent extends Scope {
  type: 'variantDeleted';
  variant: ModelVariant;
}

export interface ModelClearedEvent extends Scope {
  type: 'modelCleared';
}

export type WorkerRequest =
  | EngineWorkerRequest
  | ModelStatusRequest
  | ClearModelRequest
  | AbortLoadRequest
  | InventoryRequest
  | DownloadRequest
  | AbortDownloadRequest
  | DeleteVariantRequest
  | SystemInfoRequest
  | BenchmarkRequest;

export type WorkerEvent =
  | EngineWorkerEvent
  | ModelStatusEvent
  | ModelClearedEvent
  | InventoryEvent
  | DownloadedEvent
  | VariantDeletedEvent
  | SystemInfoEvent
  | BenchmarkEvent;

function isVariantValue(value: unknown): value is ModelVariant {
  return value === 'fp32' || value === 'q8' || value === 'q4';
}

export function isInventoryEvent(value: unknown): value is InventoryEvent {
  return (
    isRecord(value) &&
    value.type === 'inventory' &&
    hasScope(value) &&
    Array.isArray(value.variants) &&
    Array.isArray(value.voices) &&
    typeof value.voiceBytes === 'number'
  );
}

export function isDownloadedEvent(value: unknown): value is DownloadedEvent {
  return isRecord(value) && value.type === 'downloaded' && hasScope(value) && isVariantValue(value.variant);
}

export function isVariantDeletedEvent(value: unknown): value is VariantDeletedEvent {
  return isRecord(value) && value.type === 'variantDeleted' && hasScope(value) && isVariantValue(value.variant);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function hasScope(value: Record<string, unknown>): boolean {
  return typeof value.sessionId === 'string' && typeof value.generationId === 'number';
}

/** Runtime guard for the worker's answers to `modelStatus` (used by the controller and options). */
export function isModelStatusEvent(value: unknown): value is ModelStatusEvent {
  return (
    isRecord(value) &&
    value.type === 'modelStatus' &&
    hasScope(value) &&
    (value.variant === 'fp32' || value.variant === 'q8' || value.variant === 'q4') &&
    typeof value.cached === 'boolean' &&
    typeof value.bytes === 'number'
  );
}

/** Runtime guard for the worker's answer to `clearModel`. */
export function isModelClearedEvent(value: unknown): value is ModelClearedEvent {
  return isRecord(value) && value.type === 'modelCleared' && hasScope(value);
}

export function isWorkerRequest(value: unknown): value is WorkerRequest {
  if (isEngineWorkerRequest(value)) return true;
  if (!isRecord(value) || typeof value.type !== 'string') return false;
  if (typeof value.sessionId !== 'string' || typeof value.generationId !== 'number') return false;
  switch (value.type) {
    case 'modelStatus':
      return (
        (value.device === 'auto' || value.device === 'webgpu' || value.device === 'wasm') &&
        (value.variant === undefined || value.variant === 'auto' || value.variant === 'q8' || value.variant === 'fp32')
      );
    case 'clearModel':
    case 'abortLoad':
    case 'inventory':
    case 'abortDownload':
      return true;
    case 'download':
    case 'deleteVariant':
      return isVariantValue(value.variant);
    case 'systemInfo':
    case 'benchmark':
      return value.device === 'auto' || value.device === 'webgpu' || value.device === 'wasm';
    default:
      return false;
  }
}
