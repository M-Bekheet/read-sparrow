/**
 * Worker-only additions to the engine protocol.
 *
 * The playback messages live in `src/shared/messages.ts` (owned by the controller task). This
 * module adds the requests the controller needs *before* playback — "is the model cached?" for the
 * download consent dialog (AC-ER-1) — plus the options-page "clear the model" request, without
 * touching the shared union. The worker accepts both the shared requests and these.
 *
 * Controller contract:
 *   - send `{ type: 'modelStatus', sessionId, generationId }` after creating the worker and handle
 *     `{ type: 'modelStatus', cached, bytes }` before showing the consent/language UI;
 *   - for the options page, send `{ type: 'clearModel' }` and wait for `modelCleared`;
 *   - treat `error.code === 'storage-quota'` as ER-4, using `error.neededBytes` in the message.
 */

import type { EngineReadyEvent, EngineWorkerEvent, EngineWorkerRequest } from '../shared/messages';
import type { Scope } from '../shared/ids';
import { isEngineWorkerRequest } from '../shared/messages';
import type { Lang } from '../shared/languages';
import type { ModelVariant } from './download';
import type { EngineError } from './types';

export type ReadyEvent = EngineReadyEvent;

export interface ModelStatusRequest extends Scope {
  type: 'modelStatus';
  /** The pack to report on (default `nano`). */
  variant?: ModelVariant;
}

export interface ModelStatusEvent extends Scope {
  type: 'modelStatus';
  /** The model pack the answer refers to. */
  variant: ModelVariant;
  cached: boolean;
  /** Bytes needed when not cached. */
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
  /** The model pack (both languages' models and voices): its size, and what is on disk. */
  variants: { variant: ModelVariant; revision: string; bytes: number; cached: boolean; onDisk: number }[];
}

/** Download the pack without loading it (onboarding / options). Progress uses `progress` events. */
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
}

export interface SystemInfoEvent extends Scope {
  type: 'systemInfo';
  /** Cross-origin isolated (SharedArrayBuffer → ORT threads). */
  isolated: boolean;
  cores: number;
  /** ORT WASM threads the engine would use. */
  threads: number;
  /** `navigator.deviceMemory` in GB, or null when the browser does not expose it. */
  memoryGb: number | null;
}

/** Loads the model if needed (never downloads) and synthesizes for ~5 s. */
export interface BenchmarkRequest extends Scope {
  type: 'benchmark';
  wasmPaths?: string;
  /** The model to measure (default `nano`). */
  variant?: ModelVariant;
}

export interface BenchmarkEvent extends Scope {
  type: 'benchmark';
  variant: ModelVariant;
  device: 'wasm' | 'none';
  loadMs: number;
  /** First synthesis (includes warm-up), excluded from the rate. */
  firstMs: number;
  audioSeconds: number;
  wallSeconds: number;
  /** Real-time factor: seconds of compute per second of speech (lower is faster). */
  rtf: number;
}

export function isSystemInfoEvent(value: unknown): value is SystemInfoEvent {
  return (
    isRecord(value) &&
    value.type === 'systemInfo' &&
    hasScope(value) &&
    typeof value.isolated === 'boolean' &&
    typeof value.threads === 'number' &&
    (value.memoryGb === null || typeof value.memoryGb === 'number')
  );
}

export function isBenchmarkEvent(value: unknown): value is BenchmarkEvent {
  return isRecord(value) && value.type === 'benchmark' && hasScope(value) && typeof value.rtf === 'number';
}

/**
 * Voice preview: synthesizes one short text with one voice. Not part of any reading session (no
 * scope; `requestId` pairs the answer), never downloads, never touches the session's scope or jobs.
 */
export interface PreviewRequest {
  type: 'preview';
  requestId: string;
  lang: Lang;
  voice: string;
  variant: ModelVariant;
  text: string;
  wasmPaths: string;
}

export interface PreviewResultEvent {
  type: 'previewResult';
  requestId: string;
  audio: Float32Array;
  sampleRate: number;
}

export interface PreviewErrorEvent {
  type: 'previewError';
  requestId: string;
  error: EngineError;
}

export function isPreviewResultEvent(value: unknown): value is PreviewResultEvent {
  return (
    isRecord(value) &&
    value.type === 'previewResult' &&
    typeof value.requestId === 'string' &&
    value.audio instanceof Float32Array &&
    typeof value.sampleRate === 'number'
  );
}

export function isPreviewErrorEvent(value: unknown): value is PreviewErrorEvent {
  return (
    isRecord(value) &&
    value.type === 'previewError' &&
    typeof value.requestId === 'string' &&
    isRecord(value.error) &&
    typeof value.error.code === 'string' &&
    typeof value.error.message === 'string'
  );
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
  | BenchmarkRequest
  | PreviewRequest;

export type WorkerEvent =
  | EngineWorkerEvent
  | ModelStatusEvent
  | ModelClearedEvent
  | InventoryEvent
  | DownloadedEvent
  | VariantDeletedEvent
  | SystemInfoEvent
  | BenchmarkEvent
  | PreviewResultEvent
  | PreviewErrorEvent;

function isVariantValue(value: unknown): value is ModelVariant {
  return value === 'nano' || value === 'mini';
}

export function isInventoryEvent(value: unknown): value is InventoryEvent {
  return (
    isRecord(value) &&
    value.type === 'inventory' &&
    hasScope(value) &&
    Array.isArray(value.variants)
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
    isVariantValue(value.variant) &&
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
  if (value.type === 'preview') {
    return (
      typeof value.requestId === 'string' &&
      (value.lang === 'en' || value.lang === 'es') &&
      typeof value.voice === 'string' &&
      isVariantValue(value.variant) &&
      typeof value.text === 'string' &&
      typeof value.wasmPaths === 'string'
    );
  }
  if (typeof value.sessionId !== 'string' || typeof value.generationId !== 'number') return false;
  switch (value.type) {
    case 'modelStatus':
      return value.variant === undefined || isVariantValue(value.variant);
    case 'clearModel':
    case 'abortLoad':
    case 'inventory':
    case 'abortDownload':
      return true;
    case 'download':
    case 'deleteVariant':
      return isVariantValue(value.variant);
    case 'systemInfo':
      return true;
    case 'benchmark':
      return (
        (value.wasmPaths === undefined || typeof value.wasmPaths === 'string') &&
        (value.variant === undefined || isVariantValue(value.variant))
      );
    default:
      return false;
  }
}
