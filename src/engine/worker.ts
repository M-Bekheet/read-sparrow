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
import {
  isWorkerRequest,
  type BenchmarkEvent,
  type DownloadedEvent,
  type InventoryEvent,
  type SystemInfoEvent,
  type ModelClearedEvent,
  type ModelStatusEvent,
  type VariantDeletedEvent,
  type PreviewErrorEvent,
  type PreviewRequest,
  type PreviewResultEvent,
  type ReadyEvent,
  type WorkerEvent,
  type WorkerRequest,
} from './protocol';
import {
  DEFAULT_MODEL_VARIANT,
  DownloadError,
  MODEL_VARIANTS,
  cachedBytes,
  clearModel,
  deleteModelVariant,
  downloadModel,
  isModelCached,
  missingBytes,
  modelBytes,
  modelRevision,
  onnxFile,
  type ModelVariant,
} from './download';
import { createPackDownloads, type PackDownloads } from './pack-download';
import { KittenEngine, wasmThreads } from './kitten';
import type { EngineError, EngineProgress, TtsEngine } from './types';
import type {
  EngineCancelRequest,
  EngineLoadRequest,
  EngineProgressEvent,
  EngineResultEvent,
  EngineSynthesizeRequest,
} from '../shared/messages';
import { isEngineWorkerRequest } from '../shared/messages';
import type { Scope } from '../shared/ids';
import { defaultVoiceFor } from '../shared/languages';
import { ProgressGate } from '../shared/rate';

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let engine: TtsEngine | null = null;
let loadedKey: string | null = null;
/** The model the current engine was loaded with. */
let loadedVariant: ModelVariant = DEFAULT_MODEL_VARIANT;
/** Bumped by every `load` so a superseded load cannot overwrite newer engine state. */
let loadToken = 0;
let latestScope: Scope | null = null;
let queue: EngineSynthesizeRequest[] = [];
let active: { jobId: string; scope: Scope } | null = null;
const cancelledJobs = new Set<string>();
let draining = false;
/**
 * Fake build only: models the one-time download so first-run consent, the options status and
 * "clear downloaded model" can be exercised end to end without network access. The nano pack is
 * present from the start (existing e2e tests rely on it); mini can be downloaded and deleted
 * independently.
 */
const fakeCachedVariants = new Set<ModelVariant>([DEFAULT_MODEL_VARIANT]);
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
  const variant = request.opts.variant ?? DEFAULT_MODEL_VARIANT;
  if (fakeCachedVariants.has(variant)) return;
  const total = modelBytes(variant);
  if (request.opts.downloadVariant !== variant) {
    throw Object.assign(new Error('The voice model is not downloaded yet'), {
      code: 'download-required',
      neededBytes: total,
    });
  }
  for (let step = 1; step <= FAKE_DOWNLOAD_STEPS; step += 1) {
    await new Promise((resolve) => setTimeout(resolve, FAKE_DOWNLOAD_STEP_MS));
    if (signal.aborted) throw Object.assign(new Error('Download cancelled'), { code: 'cancelled' });
    postProgress(scope, {
      loaded: Math.round((total * step) / FAKE_DOWNLOAD_STEPS),
      total,
      file: onnxFile('en', variant).path,
      phase: 'download',
    });
  }
  fakeCachedVariants.add(variant);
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
    ...(progress.backup === true ? { backup: true } : {}),
  };
  post(event);
}

/**
 * Progress for one request, at most ten events a second per phase (the download reports every
 * network read, often several per frame). Each event is a message to the playback document and a
 * broadcast to every open extension page, so the rest only cost work and repaints.
 */
function progressPoster(scope: Scope): (progress: EngineProgress) => void {
  const gates = new Map<string, ProgressGate>();
  let backup = false;
  return (progress) => {
    const phase = progress.phase ?? 'download';
    let gate = gates.get(phase);
    if (gate === undefined) {
      gate = new ProgressGate();
      gates.set(phase, gate);
    }
    // A switch to the backup source is always shown, even inside the rate limit.
    const switched = (progress.backup === true) !== backup;
    backup = progress.backup === true;
    if (gate.pass(performance.now(), progress.loaded, progress.total) || switched) postProgress(scope, progress);
  };
}

/**
 * One pack download per model, shared by session loads and options/onboarding downloads. Nano and
 * mini stage under different keys (`<variant>/<file>`), so they never write the same entries.
 */
const packDownloads: Record<ModelVariant, PackDownloads> = {
  nano: createPackDownloads((signal, onProgress) => downloadModel('nano', { signal, onProgress })),
  mini: createPackDownloads((signal, onProgress) => downloadModel('mini', { signal, onProgress })),
};

/** Runs `task` with no pack download in flight, for any model (the delete of everything). */
function exclusiveAll<T>(task: () => Promise<T>): Promise<T> {
  return MODEL_VARIANTS.reduceRight<() => Promise<T>>(
    (inner, variant) => () => packDownloads[variant].exclusive(inner),
    task,
  )();
}

function createEngine(): TtsEngine {
  return __FAKE_ENGINE__
    ? new FakeEngine()
    : new KittenEngine({
        downloadPack: (variant, signal, onProgress) => packDownloads[variant].run(signal, onProgress),
      });
}

function loadKey(options: EngineLoadRequest['opts']): string {
  return [__FAKE_ENGINE__ ? 'fake' : 'kitten', options.variant ?? DEFAULT_MODEL_VARIANT, options.wasmPaths ?? ''].join('|');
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
  const scope: Scope = { sessionId: request.sessionId, generationId: request.generationId };
  try {
    const loaded = await loadEngine(request);
    if (loaded !== null) postReady(request, loaded);
  } catch (error) {
    postError(scope, toEngineError(error));
  }
}

/**
 * Loads (or reuses) the engine for `request.opts`. Resolves with the engine, or null when a newer
 * load superseded this one; rejects with the load error.
 */
async function loadEngine(request: EngineLoadRequest): Promise<TtsEngine | null> {
  const key = loadKey(request.opts);
  const variant = request.opts.variant ?? DEFAULT_MODEL_VARIANT;
  if (engine !== null && loadedKey === key) return engine;

  // A new load supersedes everything queued or in flight, and frees the previous model.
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
      variant,
      ...(request.opts.wasmPaths === undefined ? {} : { wasmPaths: request.opts.wasmPaths }),
      ...(request.opts.downloadVariant === undefined
        ? {}
        : { downloadVariant: request.opts.downloadVariant }),
      ...(request.opts.lang === undefined ? {} : { lang: request.opts.lang }),
      signal: abort.signal,
      onProgress: progressPoster(scope),
    });
    if (loadAbort === abort) loadAbort = null;
    if (token !== loadToken) return null;
    loadedKey = key;
    loadedVariant = variant;
    if (__FAKE_ENGINE__) fakeCachedVariants.add(variant);
    return nextEngine;
  } catch (error) {
    if (loadAbort === abort) loadAbort = null;
    if (token !== loadToken) return null;
    engine = null;
    loadedKey = null;
    throw error;
  }
}

// --- system check ------------------------------------------------------------------------------

function handleSystemInfo(request: Extract<WorkerRequest, { type: 'systemInfo' }>): void {
  const scope: Scope = { sessionId: request.sessionId, generationId: request.generationId };
  const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  const cores = navigator.hardwareConcurrency ?? 1;
  const memory = (navigator as { deviceMemory?: unknown }).deviceMemory;
  const memoryGb = typeof memory === 'number' && Number.isFinite(memory) && memory > 0 ? memory : null;
  const event: SystemInfoEvent = {
    type: 'systemInfo',
    ...scope,
    isolated,
    cores,
    threads: wasmThreads(isolated, cores),
    memoryGb,
  };
  post(event);
}

const BENCHMARK_TEXT = [
  'The quick brown fox jumps over the lazy dog while the morning light fills the quiet room.',
  'Reading aloud on your own device keeps the page private and works without a network connection.',
  'This short benchmark measures how many seconds of speech the voice engine produces per second.',
];
const BENCHMARK_BUDGET_MS = 5_000;

/** Loads the requested model (never downloading) and synthesizes for about five seconds. */
async function handleBenchmark(request: Extract<WorkerRequest, { type: 'benchmark' }>): Promise<void> {
  const scope: Scope = { sessionId: request.sessionId, generationId: request.generationId };
  const variant = request.variant ?? DEFAULT_MODEL_VARIANT;
  try {
    const loadStarted = performance.now();
    const loaded = await loadEngine({
      type: 'load',
      ...scope,
      opts: { variant, ...(request.wasmPaths === undefined ? {} : { wasmPaths: request.wasmPaths }) },
    });
    if (loaded === null) throw new Error('The benchmark was interrupted');
    const loadMs = performance.now() - loadStarted;
    let audioSeconds = 0;
    let wallMs = 0;
    let firstMs = 0;
    let runs = 0;
    while (wallMs < BENCHMARK_BUDGET_MS && runs < 30) {
      const text = BENCHMARK_TEXT[runs % BENCHMARK_TEXT.length] ?? '';
      const started = performance.now();
      const result = await loaded.synthesize({ text, lang: 'en', voice: defaultVoiceFor('en'), speed: 1 });
      const elapsed = performance.now() - started;
      if (runs === 0) firstMs = elapsed;
      // The first run includes warm-up; it is reported separately, not in the rate.
      if (runs > 0) {
        wallMs += elapsed;
        audioSeconds += result.audio.length / result.sampleRate;
      }
      runs += 1;
    }
    const wallSeconds = wallMs / 1000;
    const event: BenchmarkEvent = {
      type: 'benchmark',
      ...scope,
      variant,
      device: loaded.kind === 'fake' ? 'none' : (loaded.device ?? 'none'),
      loadMs: Math.round(loadMs),
      firstMs: Math.round(firstMs),
      audioSeconds,
      wallSeconds,
      rtf: audioSeconds > 0 ? wallSeconds / audioSeconds : 0,
    };
    post(event);
  } catch (error) {
    postError(scope, toEngineError(error));
  }
}

// --- voice preview -----------------------------------------------------------------------------

const PREVIEW_DOWNLOAD_REQUIRED = 'Download the voice model first to preview voices.';
/** Scope for an idle preview load's progress events; never observed, so no session sees it. */
const PREVIEW_SCOPE: Scope = { sessionId: 'ra_preview', generationId: 0 };

function postPreviewError(requestId: string, error: EngineError): void {
  const event: PreviewErrorEvent = { type: 'previewError', requestId, error };
  post(event);
}

/**
 * Synthesizes one preview sentence. Never downloads (`downloadVariant` is never passed) and never
 * calls `observe`, so the reading session's scope, queue and cancellation are untouched. The
 * loaded engine is reused when it is the requested model; with no engine at all the model is
 * loaded from the cache (and kept for the next preview or session); while another model is loaded
 * or loading, a temporary engine is used and released, so the session's engine and any download in
 * flight are not disturbed.
 */
async function handlePreview(request: PreviewRequest): Promise<void> {
  const { requestId, variant } = request;
  try {
    const cached = __FAKE_ENGINE__ ? fakeCachedVariants.has(variant) : await isModelCached(variant);
    if (!cached) {
      postPreviewError(requestId, {
        code: 'download-required',
        message: PREVIEW_DOWNLOAD_REQUIRED,
        neededBytes: modelBytes(variant),
      });
      return;
    }
    const loadOptions = { variant, wasmPaths: request.wasmPaths, lang: request.lang };
    let target: TtsEngine;
    let temporary = false;
    if (engine !== null && loadedKey !== null && loadedVariant === variant) {
      target = engine;
    } else if (engine === null && loadAbort === null) {
      const loaded = await loadEngine({ type: 'load', ...PREVIEW_SCOPE, opts: loadOptions });
      if (loaded === null) throw Object.assign(new Error('The preview was interrupted'), { code: 'cancelled' });
      target = loaded;
    } else {
      target = createEngine();
      temporary = true;
      await target.load(loadOptions);
    }
    try {
      const result = await target.synthesize({ text: request.text, lang: request.lang, voice: request.voice, speed: 1 });
      const event: PreviewResultEvent = { type: 'previewResult', requestId, audio: result.audio, sampleRate: result.sampleRate };
      workerScope.postMessage(event, [result.audio.buffer]);
    } finally {
      if (temporary) {
        try {
          await target.dispose?.();
        } catch {
          // The temporary engine is discarded either way.
        }
      }
    }
  } catch (error) {
    const failure = toEngineError(error);
    postPreviewError(
      requestId,
      failure.code === 'download-required' ? { ...failure, message: PREVIEW_DOWNLOAD_REQUIRED } : failure,
    );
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
    device: loaded.kind === 'fake' ? 'none' : (loaded.device ?? 'wasm'),
  };
  post(event);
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
  try {
    const variant = request.variant ?? DEFAULT_MODEL_VARIANT;
    const cached = __FAKE_ENGINE__ ? fakeCachedVariants.has(variant) : await isModelCached(variant);
    const event: ModelStatusEvent = {
      type: 'modelStatus',
      ...scope,
      variant,
      cached,
      // What a download would fetch now (consent states this size), not the whole pack.
      bytes: __FAKE_ENGINE__ ? (cached ? 0 : modelBytes(variant)) : await missingBytes(variant),
    };
    post(event);
  } catch (error) {
    postError(scope, toEngineError(error));
  }
}

async function handleInventory(request: Extract<WorkerRequest, { type: 'inventory' }>): Promise<void> {
  const scope: Scope = { sessionId: request.sessionId, generationId: request.generationId };
  try {
    const variants: InventoryEvent['variants'] = [];
    for (const variant of MODEL_VARIANTS) {
      const cached = __FAKE_ENGINE__ ? fakeCachedVariants.has(variant) : await isModelCached(variant);
      const onDisk = __FAKE_ENGINE__ ? (cached ? modelBytes(variant) : 0) : await cachedBytes(variant);
      variants.push({ variant, revision: modelRevision(variant), bytes: modelBytes(variant), cached, onDisk });
    }
    const event: InventoryEvent = { type: 'inventory', ...scope, variants };
    post(event);
  } catch (error) {
    postError(scope, toEngineError(error));
  }
}

let downloadAbort: AbortController | null = null;

/** Downloads a pack without loading it; progress goes out as `progress` events on its scope. */
async function handleDownload(request: Extract<WorkerRequest, { type: 'download' }>): Promise<void> {
  const scope: Scope = { sessionId: request.sessionId, generationId: request.generationId };
  downloadAbort?.abort();
  const abort = new AbortController();
  downloadAbort = abort;
  try {
    if (__FAKE_ENGINE__) {
      const total = modelBytes(request.variant);
      for (let step = 1; step <= FAKE_DOWNLOAD_STEPS; step += 1) {
        await new Promise((resolve) => setTimeout(resolve, FAKE_DOWNLOAD_STEP_MS));
        if (abort.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        postProgress(scope, { loaded: Math.round((total * step) / FAKE_DOWNLOAD_STEPS), total, phase: 'download' });
      }
      fakeCachedVariants.add(request.variant);
    } else {
      const report = progressPoster(scope);
      await packDownloads[request.variant].run(abort.signal, (progress) =>
        report({
          loaded: progress.loaded,
          total: progress.total,
          ...(progress.file === undefined ? {} : { file: progress.file }),
          ...(progress.backup === true ? { backup: true } : {}),
          phase: 'download',
        }),
      );
    }
    const event: DownloadedEvent = { type: 'downloaded', ...scope, variant: request.variant };
    post(event);
  } catch (error) {
    if (abort.signal.aborted) {
      postError(scope, { code: 'cancelled', message: 'Download cancelled' });
    } else if (error instanceof DownloadError) {
      postError(
        scope,
        error.code === 'quota'
          ? { code: 'storage-quota', message: error.message, ...(error.neededBytes === undefined ? {} : { neededBytes: error.neededBytes }) }
          : { code: 'download-failed', message: error.message },
      );
    } else {
      postError(scope, toEngineError(error));
    }
  } finally {
    if (downloadAbort === abort) downloadAbort = null;
  }
}

function handleAbortDownload(): void {
  downloadAbort?.abort();
  downloadAbort = null;
}

/**
 * Releases the loaded engine and deletes a pack (cached and staged files), or every pack when
 * `variant` is omitted. The other pack's files, staged chunks and loaded engine stay untouched.
 */
async function removeModel(variant?: ModelVariant): Promise<void> {
  // The loaded engine holds sessions created from the files being deleted; the next play reloads.
  if (variant === undefined || (engine !== null && loadedVariant === variant)) {
    dropAllJobs();
    await engine?.dispose?.();
    engine = null;
    loadedKey = null;
  }
  if (__FAKE_ENGINE__) {
    if (variant === undefined) fakeCachedVariants.clear();
    else fakeCachedVariants.delete(variant);
  } else if (variant === undefined) {
    // No download may write staged chunks or cache entries while (or after) they are deleted: the
    // one in flight is stopped first, and one requested meanwhile starts after the delete.
    await exclusiveAll(() => clearModel());
  } else {
    await packDownloads[variant].exclusive(() => deleteModelVariant(variant));
  }
}

async function handleDeleteVariant(request: Extract<WorkerRequest, { type: 'deleteVariant' }>): Promise<void> {
  const scope: Scope = { sessionId: request.sessionId, generationId: request.generationId };
  try {
    await removeModel(request.variant);
    const event: VariantDeletedEvent = { type: 'variantDeleted', ...scope, variant: request.variant };
    post(event);
  } catch (error) {
    postError(scope, toEngineError(error));
  }
}

async function handleClearModel(request: Extract<WorkerRequest, { type: 'clearModel' }>): Promise<void> {
  observe(request);
  const scope: Scope = { sessionId: request.sessionId, generationId: request.generationId };
  try {
    await removeModel();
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
      // Engine speed is measured here, where only this job is running (queue wait excluded).
      const startedAt = performance.now();
      try {
        const result = await engine.synthesize(job.request);
        if (cancelledJobs.has(job.jobId) || isStale(job)) continue;
        const event: EngineResultEvent = {
          type: 'result',
          sessionId: job.sessionId,
          generationId: job.generationId,
          jobId: job.jobId,
          result,
          synthesisMs: Math.max(0, performance.now() - startedAt),
        };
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
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    const needed = (error as Error & { neededBytes?: unknown }).neededBytes;
    const known: EngineError['code'][] = [
      'not-implemented',
      'load-failed',
      'synthesis-failed',
      'cancelled',
      'voice-mismatch',
      'download-failed',
      'storage-quota',
      'download-required',
      'unknown',
    ];
    return {
      code:
        typeof code === 'string' && (known as string[]).includes(code)
          ? (code as EngineError['code'])
          : 'unknown',
      message: error.message,
      ...(typeof needed === 'number' ? { neededBytes: needed } : {}),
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
      case 'inventory':
        void handleInventory(request);
        break;
      case 'download':
        void handleDownload(request);
        break;
      case 'abortDownload':
        handleAbortDownload();
        break;
      case 'deleteVariant':
        void handleDeleteVariant(request);
        break;
      case 'systemInfo':
        handleSystemInfo(request);
        break;
      case 'benchmark':
        void handleBenchmark(request);
        break;
      case 'preview':
        void handlePreview(request);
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
