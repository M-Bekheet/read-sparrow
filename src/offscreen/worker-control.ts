/**
 * Control channel to the TTS worker: request/response waiters, model status/inventory/delete/clear,
 * system info and benchmark, and the options/onboarding model download (progress broadcast with
 * rate metering). Reading-session traffic (load, synthesize, results) stays in the controller; the
 * controller offers every worker message to `handleMessage` first.
 */

import { DEFAULT_MODEL_VARIANT, KITTEN_REVISION, type ModelVariant } from '../engine/download';
import {
  isBenchmarkEvent,
  isDownloadedEvent,
  isInventoryEvent,
  isModelClearedEvent,
  isModelStatusEvent,
  isPreviewErrorEvent,
  isPreviewResultEvent,
  isSystemInfoEvent,
  isVariantDeletedEvent,
  type BenchmarkEvent,
  type InventoryEvent,
  type ModelStatusEvent,
  type SystemInfoEvent,
} from '../engine/protocol';
import {
  MODEL_DOWNLOAD_CHANNEL,
  type BenchmarkResult,
  type ModelDownloadEvent,
  type ModelInventory,
  type SystemInfo,
} from '../shared/control';
import type { Scope } from '../shared/ids';
import { previewSampleText, type Lang } from '../shared/languages';
import { isEngineWorkerEvent, type PlaybackState } from '../shared/messages';
import { RateMeter } from '../shared/rate';
import type { ControllerConfig, EnginePort, SettingsPort } from './ports';

/** The scope options/onboarding downloads run under; never a reading session's id. */
const DOWNLOAD_SCOPE = { sessionId: 'ra_download', generationId: 0 } as const;
const CONTROL_SCOPE = { sessionId: 'ra_control', generationId: 0 } as const;

/** What the control channel needs from the controller (it never owns this state itself). */
export interface WorkerControlHost {
  scope(): Scope | null;
  playbackState(): PlaybackState;
  /** Creates the worker if needed and returns it (null if there is none). */
  acquireEngine(): EnginePort | null;
  /** The current worker without creating one. */
  currentEngine(): EnginePort | null;
  /** True while a model load for the page being read is downloading. */
  isSessionDownloading(): boolean;
  stopSession(): void;
  syncLifecycleTimers(): void;
  /** The loaded engine was invalidated by a delete/clear. */
  markEngineNotReady(): void;
  /** Forget the consent for `variant` (or any variant when omitted). */
  forgetConsent(variant?: ModelVariant): void;
}

export interface WorkerControlOptions {
  host: WorkerControlHost;
  config: ControllerConfig;
  settings: SettingsPort;
  now: () => number;
  broadcast: (event: ModelDownloadEvent) => void;
  persistStorage: () => Promise<boolean>;
  isOnline: () => boolean;
  wasmPaths: () => string;
}

export class WorkerControl {
  /** A download started from the options page / onboarding (not tied to a reading session). */
  private controlDownload: { variant: ModelVariant; loaded: number; total: number } | null = null;
  private readonly controlRate = new RateMeter();
  private readonly workerWaiters = new Set<{
    match: (raw: unknown) => boolean;
    resolve: (raw: unknown) => void;
  }>();
  private pendingStatus: {
    variant: ModelVariant;
    promise: Promise<ModelStatusEvent>;
    resolve: (event: ModelStatusEvent) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private previewSeq = 0;
  private pendingClear: { promise: Promise<void>; finish: () => void } | null = null;
  private readonly o: WorkerControlOptions;

  constructor(options: WorkerControlOptions) {
    this.o = options;
  }

  /** True while an options/onboarding download keeps the document alive. */
  hasActiveDownload(): boolean {
    return this.controlDownload !== null;
  }

  /** The worker was replaced: a model-status wait on the old one can never be answered. */
  rejectPendingStatus(): void {
    if (this.pendingStatus === null) return;
    const pending = this.pendingStatus;
    this.pendingStatus = null;
    clearTimeout(pending.timer);
    pending.reject(new Error('engine replaced'));
  }

  /**
   * Offers a worker message to the control channel; true when consumed (a waiter, the control
   * download, a model-status answer or a model-cleared answer).
   */
  handleMessage(raw: unknown): boolean {
    for (const waiter of [...this.workerWaiters]) {
      if (waiter.match(raw)) {
        this.workerWaiters.delete(waiter);
        waiter.resolve(raw);
        return true;
      }
    }
    if (this.handleControlDownloadMessage(raw)) return true;
    if (isModelStatusEvent(raw)) {
      // An answer for another pack than the one asked about is not this wait's answer.
      if (this.pendingStatus?.variant === raw.variant) this.pendingStatus.resolve(raw);
      return true;
    }
    if (isModelClearedEvent(raw)) {
      this.pendingClear?.finish();
      return true;
    }
    return false;
  }

  // --- model status / options -----------------------------------------------------------------

  queryModelStatus(variant: ModelVariant = DEFAULT_MODEL_VARIANT): Promise<ModelStatusEvent> {
    if (this.pendingStatus !== null) {
      if (this.pendingStatus.variant === variant) return this.pendingStatus.promise;
      // One status wait at a time: ask about this pack once the other answer is in (or failed).
      return this.pendingStatus.promise.then(
        () => this.queryModelStatus(variant),
        () => this.queryModelStatus(variant),
      );
    }
    const engine = this.o.host.acquireEngine();
    if (engine === null) return Promise.reject(new Error('no engine'));
    const scope = this.o.host.scope() ?? { sessionId: 'ra_control', generationId: 0 };
    let resolveFn: (event: ModelStatusEvent) => void = () => {};
    let rejectFn: (error: Error) => void = () => {};
    const promise = new Promise<ModelStatusEvent>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    const timer = setTimeout(() => {
      if (this.pendingStatus === null) return;
      this.pendingStatus = null;
      rejectFn(new Error('model status timed out'));
    }, this.o.config.modelStatusTimeoutMs);
    this.pendingStatus = {
      variant,
      promise,
      timer,
      resolve: (event) => {
        clearTimeout(timer);
        this.pendingStatus = null;
        resolveFn(event);
      },
      reject: (error) => {
        clearTimeout(timer);
        this.pendingStatus = null;
        rejectFn(error);
      },
    };
    engine.post({
      type: 'modelStatus',
      variant,
      sessionId: scope.sessionId,
      generationId: scope.generationId,
    });
    return promise;
  }

  /** Options page: model download status (UI-5). */
  async modelStatus(variant: ModelVariant = DEFAULT_MODEL_VARIANT): Promise<{ variant: ModelVariant; cached: boolean; bytes: number }> {
    const status = await this.queryModelStatus(variant);
    // No session was started just for an options-page query: let the idle timer close the document.
    this.o.host.syncLifecycleTimers();
    return { variant: status.variant, cached: status.cached, bytes: status.bytes };
  }

  // --- download manager (options page / onboarding) ----------------------------------------------

  /** Sends a worker request and waits for the first event `match` accepts. */
  private requestWorker<T>(
    message: Record<string, unknown>,
    match: (raw: unknown) => raw is T,
    timeoutMs = this.o.config.modelStatusTimeoutMs,
  ): Promise<T> {
    const engine = this.o.host.acquireEngine();
    if (engine === null) return Promise.reject(new Error('no engine'));
    return new Promise<T>((resolve, reject) => {
      const waiter = {
        match: (raw: unknown) =>
          match(raw) ||
          // A failure answer for the same request scope.
          (typeof raw === 'object' && raw !== null && (raw as { type?: unknown }).type === 'error' &&
            (raw as { sessionId?: unknown }).sessionId === message.sessionId &&
            (raw as { jobId?: unknown }).jobId === undefined),
        resolve: (raw: unknown) => {
          clearTimeout(timer);
          if (match(raw)) resolve(raw);
          else reject(new Error((raw as { error?: { message?: string } }).error?.message ?? 'worker error'));
        },
      };
      const timer = setTimeout(() => {
        this.workerWaiters.delete(waiter);
        reject(new Error('The voice engine did not answer in time.'));
      }, timeoutMs);
      this.workerWaiters.add(waiter);
      engine.post(message);
    });
  }

  /** What is installed: the pack's size on disk and the pinned revision. */
  async modelInventory(): Promise<ModelInventory> {
    const event = await this.requestWorker<InventoryEvent>(
      { type: 'inventory', ...CONTROL_SCOPE },
      isInventoryEvent,
    );
    this.o.host.syncLifecycleTimers();
    return {
      variants: event.variants,
      revision: KITTEN_REVISION,
      activeDownload: this.controlDownload === null ? null : { ...this.controlDownload },
    };
  }

  /**
   * Starts a download from the options page or onboarding. Returns once it has started; progress,
   * completion, cancellation and errors are broadcast on MODEL_DOWNLOAD_CHANNEL.
   */
  async downloadModel(variant: ModelVariant): Promise<void> {
    if (this.o.host.isSessionDownloading()) {
      throw new Error('The voice model is already downloading for the page being read.');
    }
    if (this.controlDownload !== null) {
      if (this.controlDownload.variant === variant) return;
      throw new Error('Another model is downloading. Cancel it first.');
    }
    // Claimed before the first await: a second request arriving meanwhile must see it, or it would
    // post a second `download` whose cancellation of the first would orphan this one's events.
    const download = { variant, loaded: 0, total: 0 };
    this.controlDownload = download;
    this.controlRate.reset();
    this.o.host.syncLifecycleTimers();
    // Best effort: ask the browser not to evict the model under storage pressure.
    await this.o.persistStorage().catch(() => false);
    if (this.controlDownload !== download) return;
    const engine = this.o.host.acquireEngine();
    if (engine === null) {
      this.controlDownload = null;
      this.o.host.syncLifecycleTimers();
      throw new Error('The voice engine could not start.');
    }
    engine.post({ type: 'download', ...DOWNLOAD_SCOPE, variant });
  }

  cancelModelDownload(): void {
    if (this.controlDownload === null) return;
    this.o.host.currentEngine()?.post({ type: 'abortDownload', ...DOWNLOAD_SCOPE });
  }

  async deleteVariant(variant: ModelVariant): Promise<void> {
    if (this.controlDownload?.variant === variant) this.cancelModelDownload();
    if (this.o.host.scope() !== null) this.o.host.stopSession();
    await this.requestWorker(
      { type: 'deleteVariant', ...CONTROL_SCOPE, variant },
      isVariantDeletedEvent,
    );
    this.o.host.markEngineNotReady();
    this.o.host.forgetConsent(variant);
    this.o.host.syncLifecycleTimers();
  }

  /** System check: isolation and the threads the engine gets. */
  async systemInfo(): Promise<SystemInfo> {
    const event = await this.requestWorker<SystemInfoEvent>(
      { type: 'systemInfo', ...CONTROL_SCOPE },
      isSystemInfoEvent,
    );
    this.o.host.syncLifecycleTimers();
    return { isolated: event.isolated, cores: event.cores, threads: event.threads, memoryGb: event.memoryGb };
  }

  /**
   * The ~5 s benchmark. Refused while reading (it would compete for the engine) and never
   * downloads: an uncached model answers "download it first".
   */
  async benchmark(variant: ModelVariant = DEFAULT_MODEL_VARIANT): Promise<BenchmarkResult['benchmark']> {
    const state = this.o.host.playbackState();
    if (this.o.host.scope() !== null && state !== 'finished' && state !== 'error') {
      throw new Error('Stop reading first, then run the benchmark.');
    }
    if (this.o.host.scope() !== null) this.o.host.stopSession();
    let event: BenchmarkEvent;
    try {
      event = await this.requestWorker<BenchmarkEvent>(
        { type: 'benchmark', ...CONTROL_SCOPE, variant, wasmPaths: this.o.wasmPaths() },
        isBenchmarkEvent,
        this.o.config.loadTimeoutMs,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/not downloaded/i.test(message)) {
        throw new Error('Download the voice model first, then run the benchmark.', { cause: error });
      }
      throw error;
    } finally {
      this.o.host.syncLifecycleTimers();
    }
    // The benchmark left a loaded engine in the worker; the next session reuses it.
    return {
      variant: event.variant,
      device: event.device,
      loadMs: event.loadMs,
      firstMs: event.firstMs,
      audioSeconds: event.audioSeconds,
      wallSeconds: event.wallSeconds,
      rtf: event.rtf,
    };
  }

  /**
   * Synthesizes the sample sentence for one voice. The worker never downloads for it: an uncached
   * pack rejects with the "Download the voice model first" message. Paired by `requestId`, so a
   * reading session's results and errors can never be mistaken for the answer.
   */
  preview(lang: Lang, voice: string, variant: ModelVariant): Promise<{ audio: Float32Array; sampleRate: number }> {
    const engine = this.o.host.acquireEngine();
    if (engine === null) return Promise.reject(new Error('no engine'));
    this.previewSeq += 1;
    const requestId = `preview_${this.previewSeq}`;
    return new Promise((resolve, reject) => {
      const waiter = {
        match: (raw: unknown) =>
          (isPreviewResultEvent(raw) || isPreviewErrorEvent(raw)) && raw.requestId === requestId,
        resolve: (raw: unknown) => {
          clearTimeout(timer);
          if (isPreviewResultEvent(raw)) resolve({ audio: raw.audio, sampleRate: raw.sampleRate });
          else if (isPreviewErrorEvent(raw)) reject(new Error(raw.error.message));
        },
      };
      const timer = setTimeout(() => {
        this.workerWaiters.delete(waiter);
        reject(new Error('The voice engine did not answer in time.'));
      }, this.o.config.loadTimeoutMs);
      this.workerWaiters.add(waiter);
      engine.post({
        type: 'preview',
        requestId,
        lang,
        voice,
        variant,
        text: previewSampleText(lang),
        wasmPaths: this.o.wasmPaths(),
      });
    });
  }

  /** Worker events for the options/onboarding download; true when consumed. */
  private handleControlDownloadMessage(raw: unknown): boolean {
    const download = this.controlDownload;
    if (download === null || typeof raw !== 'object' || raw === null) return false;
    if ((raw as { sessionId?: unknown }).sessionId !== DOWNLOAD_SCOPE.sessionId) return false;
    const finish = (event: Omit<ModelDownloadEvent, 'channel' | 'variant' | 'loaded' | 'total'>): void => {
      this.controlDownload = null;
      this.o.broadcast({ channel: MODEL_DOWNLOAD_CHANNEL, variant: download.variant, loaded: download.loaded, total: download.total, ...event });
      this.o.host.syncLifecycleTimers();
    };
    if (isDownloadedEvent(raw)) {
      download.loaded = download.total;
      void this.o.settings.save({ modelDownloaded: true });
      finish({ phase: 'done' });
      return true;
    }
    if (!isEngineWorkerEvent(raw)) return false;
    if (raw.type === 'progress') {
      download.loaded = raw.loaded;
      download.total = raw.total;
      this.controlRate.add(this.o.now(), raw.loaded);
      const rate = this.controlRate.bytesPerSecond();
      this.o.broadcast({
        channel: MODEL_DOWNLOAD_CHANNEL,
        variant: download.variant,
        phase: 'downloading',
        loaded: raw.loaded,
        total: raw.total,
        ...(rate === undefined ? {} : { bytesPerSecond: Math.round(rate) }),
        ...(raw.backup === true ? { backup: true } : {}),
      });
      return true;
    }
    if (raw.type === 'error') {
      if (raw.error.code === 'cancelled') {
        finish({ phase: 'cancelled' });
        return true;
      }
      const offline = raw.error.code === 'download-failed' && !this.o.isOnline();
      finish({
        phase: 'error',
        error: {
          code: offline ? 'offline' : raw.error.code,
          message: offline ? "You're offline. Connect to the internet and try again." : raw.error.message,
          ...(raw.error.neededBytes === undefined ? {} : { neededBytes: raw.error.neededBytes }),
        },
      });
      return true;
    }
    return false;
  }

  /** An options/onboarding download whose worker died: tell the pages, or they wait forever. */
  failControlDownload(): void {
    const download = this.controlDownload;
    if (download === null) return;
    this.controlDownload = null;
    this.o.broadcast({
      channel: MODEL_DOWNLOAD_CHANNEL,
      variant: download.variant,
      phase: 'error',
      loaded: download.loaded,
      total: download.total,
      error: { code: 'download-failed', message: 'The voice engine stopped during the download.' },
    });
  }

  /** Options page: release the model + voices and reset download state. */
  async clearModel(): Promise<void> {
    if (this.o.host.scope() !== null) this.o.host.stopSession();
    // The worker also waits for the download to settle before deleting anything.
    this.cancelModelDownload();
    const engine = this.o.host.acquireEngine();
    if (engine === null) return;
    const scope = this.o.host.scope() ?? { sessionId: 'ra_control', generationId: 0 };
    if (this.pendingClear !== null) {
      await this.pendingClear.promise;
      return;
    }
    let finish: () => void = () => {};
    const promise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingClear === null) return;
        this.pendingClear = null;
        reject(new Error('clearing the model timed out'));
      }, this.o.config.modelStatusTimeoutMs);
      finish = () => {
        clearTimeout(timer);
        this.pendingClear = null;
        resolve();
      };
    });
    this.pendingClear = { promise, finish };
    engine.post({
      type: 'clearModel',
      sessionId: scope.sessionId,
      generationId: scope.generationId,
    });
    await promise;
    this.o.host.markEngineNotReady();
    this.o.host.forgetConsent();
    await this.o.settings.save({ modelDownloaded: false });
  }
}
