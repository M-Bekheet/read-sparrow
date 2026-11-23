/**
 * TTS worker: the only context that loads the model, phonemizes and synthesizes.
 *
 * It knows nothing about playback state. It accepts one `load` (idempotent), a queue of
 * `synthesize` jobs, `cancel`, and the pre-playback `modelStatus` / `clearModel` requests. Every
 * job and result carries the `(sessionId, generationId)` scope so work for an interrupted
 * generation is dropped here as well as in the controller.
 *
 * Cancellation semantics: ONNX inference cannot be aborted midway, so a cancel never waits for the
 * model. Queued jobs of the cancelled (or older) generation are dropped immediately; the job in
 * flight runs to completion but its result is suppressed because it is known to be stale.
 */

import { FakeEngine } from './fake';
import { GpuFailure } from './errors';
import {
  isWorkerRequest,
  type ModelClearedEvent,
  type ModelStatusEvent,
  type ReadyEvent,
  type WorkerEvent,
  type WorkerRequest,
} from './protocol';
import {
  clearModel,
  isModelCached,
  modelBytes,
  type ModelVariant,
} from './download';
import { KokoroEngine, resolveModelPlan } from './kokoro';
import type { EngineDevice, EngineError, EngineProgress, TtsEngine } from './types';
import type {
  EngineCancelRequest,
  EngineLoadRequest,
  EngineProgressEvent,
  EngineResultEvent,
  EngineSynthesizeRequest,
} from '../shared/messages';
import { isEngineWorkerRequest } from '../shared/messages';
import type { Scope } from '../shared/ids';
import { LANGUAGES } from '../shared/languages';

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let engine: TtsEngine | null = null;
let loadedKey: string | null = null;
/** Bumped by every `load` so a superseded load cannot overwrite newer engine state. */
let loadToken = 0;
let latestScope: Scope | null = null;
let queue: EngineSynthesizeRequest[] = [];
let active: { jobId: string; scope: Scope } | null = null;
const cancelledJobs = new Set<string>();
let draining = false;
/**
 * Fake build only: models the one-time download so first-run consent, the options status and
 * "clear downloaded model" can be exercised end to end without network access.
 */
let fakeModelPresent = true;
/** Aborts the download of the load in progress (`abortLoad`). */
let loadAbort: AbortController | null = null;

/** Fake build only: the simulated one-time download (abortable, ~1 s, 20 progress steps). */
const FAKE_DOWNLOAD_STEPS = 20;
const FAKE_DOWNLOAD_STEP_MS = 50;

async function fakeDownload(
  scope: Scope,
  request: EngineLoadRequest,
  signal: AbortSignal,
): Promise<void> {
  if (fakeModelPresent) return;
  const total = modelBytes('q8');
  if (request.opts.downloadVariant !== 'q8') {
    throw Object.assign(new Error('The q8 model is not downloaded yet'), {
      code: 'download-required',
      neededBytes: total,
      variant: 'q8',
    });
  }
  for (let step = 1; step <= FAKE_DOWNLOAD_STEPS; step += 1) {
    await new Promise((resolve) => setTimeout(resolve, FAKE_DOWNLOAD_STEP_MS));
    if (signal.aborted) throw Object.assign(new Error('Download cancelled'), { code: 'cancelled' });
    postProgress(scope, {
      loaded: Math.round((total * step) / FAKE_DOWNLOAD_STEPS),
      total,
      file: 'onnx/model_quantized.onnx',
      phase: 'download',
    });
  }
  fakeModelPresent = true;
}

function post(event: WorkerEvent): void {
  workerScope.postMessage(event);
}

function postProgress(scope: Scope, progress: EngineProgress): void {
  const event: EngineProgressEvent = {
    type: 'progress',
    phase: progress.phase ?? 'download',
    sessionId: scope.sessionId,
    generationId: scope.generationId,
    loaded: progress.loaded,
    total: progress.total,
    ...(progress.file === undefined ? {} : { file: progress.file }),
  };
  post(event);
}

function createEngine(): TtsEngine {
  return __FAKE_ENGINE__ ? new FakeEngine() : new KokoroEngine();
}

function loadKey(options: EngineLoadRequest['opts']): string {
  return [__FAKE_ENGINE__ ? 'fake' : 'kokoro', options.device, options.variant ?? 'auto', options.wasmPaths ?? ''].join('|');
}

/** A message is stale when its session ended or a newer generation superseded it. */
function isStale(scope: Scope): boolean {
  return (
    latestScope !== null &&
    (scope.sessionId !== latestScope.sessionId || scope.generationId < latestScope.generationId)
  );
}

function observe(scope: Scope): void {
  if (
    latestScope === null ||
    scope.sessionId !== latestScope.sessionId ||
    scope.generationId > latestScope.generationId
  ) {
    latestScope = { sessionId: scope.sessionId, generationId: scope.generationId };
  }
}

async function handleLoad(request: EngineLoadRequest): Promise<void> {
  observe(request);
  const key = loadKey(request.opts);
  if (engine !== null && loadedKey === key) {
    postReady(request, engine);
    return;
  }

  // A new load supersedes everything queued or in flight, and frees the previous model (the
  // controller reloads on WASM after a GPU failure, so holding both would double GPU memory).
  dropAllJobs();
  const previous = engine;
  engine = null;
  loadedKey = null;
  if (previous?.dispose !== undefined) {
    try {
      await previous.dispose();
    } catch {
      // A failing dispose must not block loading a fresh engine.
    }
  }
  const token = ++loadToken;
  const nextEngine = createEngine();
  engine = nextEngine;
  const scope: Scope = { sessionId: request.sessionId, generationId: request.generationId };
  loadAbort?.abort();
  const abort = new AbortController();
  loadAbort = abort;
  try {
    if (__FAKE_ENGINE__) await fakeDownload(scope, request, abort.signal);
    await nextEngine.load({
      device: request.opts.device,
      ...(request.opts.wasmPaths === undefined ? {} : { wasmPaths: request.opts.wasmPaths }),
      ...(request.opts.downloadVariant === undefined
        ? {}
        : { downloadVariant: request.opts.downloadVariant }),
      ...(request.opts.variant === undefined ? {} : { variant: request.opts.variant }),
      signal: abort.signal,
      onProgress: (progress) => postProgress(scope, progress),
    });
    if (loadAbort === abort) loadAbort = null;
    if (token !== loadToken) return;
    loadedKey = key;
    if (__FAKE_ENGINE__) fakeModelPresent = true;
    postReady(request, nextEngine);
  } catch (error) {
    if (loadAbort === abort) loadAbort = null;
    if (token !== loadToken) return;
    engine = null;
    loadedKey = null;
    postError(scope, toEngineError(error));
  }
}

/**
 * Stops the load in progress. The download's completed chunks stay staged in IndexedDB, so the
 * next load resumes. The superseded load reports nothing: the controller already moved on.
 */
function handleAbortLoad(request: Extract<WorkerRequest, { type: 'abortLoad' }>): void {
  observe(request);
  if (loadAbort === null) return;
  loadAbort.abort();
  loadAbort = null;
  loadToken += 1;
  engine = null;
  loadedKey = null;
}

function postReady(request: EngineLoadRequest, loaded: TtsEngine): void {
  const event: ReadyEvent = {
    type: 'ready',
    sessionId: request.sessionId,
    generationId: request.generationId,
    engine: loaded.kind,
    device: loaded.kind === 'fake' ? 'none' : (loaded.device ?? requestedDevice(request)),
    ...(loaded.dtype === undefined ? {} : { dtype: loaded.dtype }),
  };
  post(event);
}

function requestedDevice(request: EngineLoadRequest): EngineDevice {
  return request.opts.device === 'auto' ? 'wasm' : request.opts.device;
}

function dropAllJobs(): void {
  for (const job of queue) cancelledJobs.delete(job.jobId);
  queue = [];
  if (active !== null) cancelledJobs.add(active.jobId);
  engine?.cancel();
}

function handleSynthesize(request: EngineSynthesizeRequest): void {
  observe(request);
  if (isStale(request)) return;
  if (engine === null) {
    postError(request, { code: 'load-failed', message: 'Engine is not loaded' }, request.jobId);
    return;
  }
  queue.push(request);
  void drain();
}

function handleCancel(request: EngineCancelRequest): void {
  observe(request);
  engine?.cancel();
  if (request.jobId !== undefined) {
    cancelledJobs.add(request.jobId);
    queue = queue.filter((job) => job.jobId !== request.jobId);
    if (active?.jobId === request.jobId) cancelledJobs.add(active.jobId);
    return;
  }
  // No job id: drop everything from this session whose generation is not newer than the cancel.
  queue = queue.filter(
    (job) => job.sessionId === request.sessionId && job.generationId > request.generationId,
  );
  if (active !== null && isStale(active.scope)) cancelledJobs.add(active.jobId);
}

async function handleModelStatus(request: Extract<WorkerRequest, { type: 'modelStatus' }>): Promise<void> {
  observe(request);
  const scope: Scope = { sessionId: request.sessionId, generationId: request.generationId };
  if (__FAKE_ENGINE__) {
    const event: ModelStatusEvent = {
      type: 'modelStatus',
      ...scope,
      variant: 'q8',
      cached: fakeModelPresent,
      bytes: fakeModelPresent ? 0 : modelBytes('q8'),
    };
    post(event);
    return;
  }
  try {
    const plan = await resolveModelPlan(request.device, request.variant ?? 'auto');
    const variant: ModelVariant = plan.variant;
    const cached = await isModelCached(variant);
    const event: ModelStatusEvent = {
      type: 'modelStatus',
      ...scope,
      variant,
      device: plan.device,
      cached,
      bytes: modelBytes(variant),
    };
    post(event);
  } catch (error) {
    postError(scope, toEngineError(error));
  }
}

async function handleClearModel(request: Extract<WorkerRequest, { type: 'clearModel' }>): Promise<void> {
  observe(request);
  const scope: Scope = { sessionId: request.sessionId, generationId: request.generationId };
  try {
    dropAllJobs();
    await engine?.dispose?.();
    engine = null;
    loadedKey = null;
    if (__FAKE_ENGINE__) fakeModelPresent = false;
    const voiceIds = Object.values(LANGUAGES).flatMap((language) =>
      language.voices.map((voice) => voice.id),
    );
    await clearModel({}, voiceIds);
    const event: ModelClearedEvent = { type: 'modelCleared', ...scope };
    post(event);
  } catch (error) {
    postError(scope, toEngineError(error));
  }
}

async function drain(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    for (;;) {
      const job = queue.shift();
      if (job === undefined) break;
      if (cancelledJobs.has(job.jobId)) {
        cancelledJobs.delete(job.jobId);
        continue;
      }
      if (isStale(job) || engine === null) continue;
      active = { jobId: job.jobId, scope: job };
      // TEST_HOOK builds measure engine speed here, where only this job is running.
      const startedAt = __TEST_HOOK__ ? performance.now() : 0;
      try {
        const result = await engine.synthesize(job.request);
        if (cancelledJobs.has(job.jobId) || isStale(job)) continue;
        const event: EngineResultEvent = {
          type: 'result',
          sessionId: job.sessionId,
          generationId: job.generationId,
          jobId: job.jobId,
          result,
        };
        if (__TEST_HOOK__) event.synthesisMs = Math.max(0, performance.now() - startedAt);
        // Transfer the PCM instead of structured-cloning a copy (sentences can be seconds long).
        workerScope.postMessage(event, [result.audio.buffer]);
      } catch (error) {
        if (cancelledJobs.has(job.jobId) || isStale(job)) continue;
        postError(job, toEngineError(error), job.jobId);
      } finally {
        cancelledJobs.delete(job.jobId);
        active = null;
      }
    }
  } finally {
    draining = false;
  }
}

function toEngineError(error: unknown): EngineError {
  if (error instanceof GpuFailure) {
    return { code: 'gpu-failure', message: error.message };
  }
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    const needed = (error as Error & { neededBytes?: unknown }).neededBytes;
    const known: EngineError['code'][] = [
      'not-implemented',
      'load-failed',
      'synthesis-failed',
      'cancelled',
      'voice-mismatch',
      'gpu-failure',
      'download-failed',
      'storage-quota',
      'download-required',
      'unknown',
    ];
    const variant = (error as Error & { variant?: unknown }).variant;
    return {
      code:
        typeof code === 'string' && (known as string[]).includes(code)
          ? (code as EngineError['code'])
          : 'unknown',
      message: error.message,
      ...(typeof needed === 'number' ? { neededBytes: needed } : {}),
      ...(variant === 'fp32' || variant === 'q8' || variant === 'q4' ? { variant } : {}),
    };
  }
  return { code: 'unknown', message: String(error) };
}

function postError(scope: Scope, error: EngineError, jobId?: string): void {
  post({
    type: 'error',
    sessionId: scope.sessionId,
    generationId: scope.generationId,
    error,
    ...(jobId === undefined ? {} : { jobId }),
  });
}

workerScope.addEventListener('message', (message: MessageEvent<unknown>) => {
  const request: unknown = message.data;
  if (!isWorkerRequest(request)) return;
  if (!isEngineWorkerRequest(request)) {
    switch (request.type) {
      case 'modelStatus':
        void handleModelStatus(request);
        break;
      case 'clearModel':
        void handleClearModel(request);
        break;
      case 'abortLoad':
        handleAbortLoad(request);
        break;
      default:
        break;
    }
    return;
  }
  switch (request.type) {
    case 'load':
      void handleLoad(request);
      break;
    case 'synthesize':
      handleSynthesize(request);
      break;
    case 'cancel':
      handleCancel(request);
      break;
  }
});

export { isWorkerRequest };
