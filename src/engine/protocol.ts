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

export interface ModelClearedEvent extends Scope {
  type: 'modelCleared';
}

export type WorkerRequest =
  | EngineWorkerRequest
  | ModelStatusRequest
  | ClearModelRequest
  | AbortLoadRequest;

export type WorkerEvent = EngineWorkerEvent | ModelStatusEvent | ModelClearedEvent;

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
      return true;
    default:
      return false;
  }
}
