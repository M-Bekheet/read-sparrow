/**
 * TTS worker: the only context that loads the model, phonemizes and synthesizes.
 *
 * It knows nothing about playback state. It accepts one `load` (idempotent), a queue of
 * `synthesize` jobs and `cancel`; every inbound and outbound message carries the
 * `(sessionId, generationId)` scope so results for interrupted work can be dropped here as well as
 * in the controller.
 */

import type { EngineDevice, EngineError, TtsEngine } from './types';
import { FakeEngine } from './fake';
import { KokoroEngine } from './kokoro';
import type {
  EngineCancelRequest,
  EngineErrorEvent,
  EngineLoadRequest,
  EngineProgressEvent,
  EngineResultEvent,
  EngineSynthesizeRequest,
  EngineWorkerEvent,
} from '../shared/messages';
import { isEngineWorkerRequest } from '../shared/messages';
import type { Scope } from '../shared/ids';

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

function post(event: EngineWorkerEvent): void {
  workerScope.postMessage(event);
}

function postProgress(scope: Scope, progress: { loaded: number; total: number; file?: string }): void {
  const event: EngineProgressEvent = {
    type: 'progress',
    phase: 'download',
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
  return [__FAKE_ENGINE__ ? 'fake' : 'kokoro', options.device, options.wasmPaths ?? ''].join('|');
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

function resolveDevice(requested: EngineLoadRequest['opts']['device']): EngineDevice {
  if (requested === 'auto') return 'wasm';
  return requested;
}

async function handleLoad(request: EngineLoadRequest): Promise<void> {
  observe(request);
  const key = loadKey(request.opts);
  if (engine !== null && loadedKey === key) {
    post({
      type: 'ready',
      sessionId: request.sessionId,
      generationId: request.generationId,
      engine: engine.kind,
      device: engine.kind === 'fake' ? 'none' : resolveDevice(request.opts.device),
    });
    return;
  }

  // A new load supersedes everything queued or in flight.
  queue = [];
  if (active !== null) cancelledJobs.add(active.jobId);
  engine?.cancel();
  if (engine?.dispose) {
    try {
      await engine.dispose();
    } catch {
      // A failing dispose must not block loading a fresh engine.
    }
  }

  const token = ++loadToken;
  const nextEngine = createEngine();
  engine = nextEngine;
  loadedKey = null;
  try {
    await nextEngine.load({
      device: request.opts.device,
      ...(request.opts.wasmPaths === undefined ? {} : { wasmPaths: request.opts.wasmPaths }),
      onProgress: (progress) =>
        postProgress(
          { sessionId: request.sessionId, generationId: request.generationId },
          progress,
        ),
    });
    if (token !== loadToken) return;
    loadedKey = key;
    post({
      type: 'ready',
      sessionId: request.sessionId,
      generationId: request.generationId,
      engine: nextEngine.kind,
      device: nextEngine.kind === 'fake' ? 'none' : resolveDevice(request.opts.device),
    });
  } catch (error) {
    if (token !== loadToken) return;
    engine = null;
    loadedKey = null;
    postError(
      { sessionId: request.sessionId, generationId: request.generationId },
      toEngineError(error),
    );
  }
}

function handleSynthesize(request: EngineSynthesizeRequest): void {
  observe(request);
  if (isStale(request)) return;
  if (engine === null) {
    postError(request, { code: 'load-failed', message: 'Engine is not loaded' });
    return;
  }
  queue.push(request);
  void drain();
}

function handleCancel(request: EngineCancelRequest): void {
  observe(request);
  engine?.cancel();
  for (const job of queue) {
    if (request.jobId === undefined || job.jobId === request.jobId) cancelledJobs.add(job.jobId);
  }
  queue =
    request.jobId === undefined
      ? []
      : queue.filter((job) => job.jobId !== request.jobId);
  if (active !== null && (request.jobId === undefined || active.jobId === request.jobId)) {
    cancelledJobs.add(active.jobId);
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
        post(event);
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
    const known: EngineError['code'][] = [
      'not-implemented',
      'load-failed',
      'synthesis-failed',
      'cancelled',
      'unknown',
    ];
    return {
      code:
        typeof code === 'string' && (known as string[]).includes(code)
          ? (code as EngineError['code'])
          : 'unknown',
      message: error.message,
    };
  }
  return { code: 'unknown', message: String(error) };
}

function postError(scope: Scope, error: EngineError, jobId?: string): void {
  const event: EngineErrorEvent = {
    type: 'error',
    sessionId: scope.sessionId,
    generationId: scope.generationId,
    error,
    ...(jobId === undefined ? {} : { jobId }),
  };
  post(event);
}

workerScope.addEventListener('message', (message: MessageEvent<unknown>) => {
  const request: unknown = message.data;
  if (!isEngineWorkerRequest(request)) return;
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
