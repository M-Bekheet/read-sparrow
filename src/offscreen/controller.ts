/**
 * Playback controller — the single owner of playback state, the sentence queue, the position clock
 * and Web Audio scheduling in the offscreen document (PRD "Playback state machine", "Interruption
 * and stale work", "Memory and lifecycle").
 *
 * Structure:
 *   - `state-machine.ts` is the pure reducer for the visible state; this file only feeds it events.
 *   - `plan.ts` holds the pure navigation / gap / seek arithmetic.
 *   - Chrome glue is kept to injected ports (`EnginePort`, `SettingsPort`, `AudioContextLike`), so
 *     the whole controller runs in unit tests with a fake worker and a fake audio clock.
 *
 * Interruption is one rule: every seek, paragraph jump, voice/speed/language change and sentence
 * skip increments `generationId`, immediately stops and disconnects every scheduled source, clears
 * the queue, cancels the engine and requests audio from the new position. Anything tagged with an
 * older (sessionId, generationId) is dropped on arrival. Synthesis requests are coalesced so a
 * burst of Next presses or slider steps only synthesizes the final target.
 */

import type { EngineError, SynthesisResult, WordTiming } from '../engine/types';
import { DEFAULT_MODEL_VARIANT, type ModelVariant } from '../engine/download';
import type { ModelStatusEvent } from '../engine/protocol';
import type { BenchmarkResult, ModelDownloadEvent, ModelInventory, SystemInfo } from '../shared/control';
import { applySpeed } from '../engine/stretch';
import { estimateWordTimings } from '../engine/timing';
import type { Scope } from '../shared/ids';
import { nextGeneration } from '../shared/ids';
import type {
  ContentCommand,
  EngineWorkerEvent,
  NoticeKind,
  OffscreenEvent,
  PlaybackError,
  PlaybackState,
  SessionSentence,
  StateMessage,
} from '../shared/messages';
import { isEngineWorkerEvent } from '../shared/messages';
import { RateMeter } from '../shared/rate';
import {
  defaultVoiceFor,
  normalizeVoiceForLang,
  type Lang,
} from '../shared/languages';
import {
  DEFAULT_LOCAL_SETTINGS,
  DEFAULT_SPEED,
  clampSpeed,
  resolveVoice,
  type LangOverride,
  type LocalSettings,
  type SyncSettings,
} from '../shared/settings';
import {
  areValidWordTimings,
  blockGap,
  clamp,
  nextBlockStart,
  nextSentenceTarget,
  previousBlockTarget,
  previousSentenceTarget,
  rebaseWords,
  seekWindow,
  wordIndexAtTime,
} from './plan';
import {
  INITIAL_MACHINE_STATE,
  machineStateChanged,
  reducePlayback,
  type MachineEvent,
  type MachineState,
} from './state-machine';
import { AudioScheduler, type ScheduledSegment } from './audio-scheduler';
import {
  DEFAULT_CONTROLLER_CONFIG,
  DOWNLOAD_FAILED_MESSAGE,
  IN_MEMORY_SETTINGS,
  OFFLINE_MESSAGE,
  cloneDefaultSync,
  createBrowserAudioContext,
  createWorkerEnginePort,
  defaultPersistStorage,
  defaultWasmPaths,
  type ControllerConfig,
  type ControllerSettings,
  type ControllerSnapshot,
  type EnginePort,
  type PlaybackControllerDeps,
  type SettingsPort,
  type SynthesisStats,
} from './ports';
import { WorkerControl } from './worker-control';

// Public surface: everything that used to be declared here is still importable from this module.
export type {
  AudioBufferLike,
  AudioContextLike,
  AudioSourceLike,
  ControllerConfig,
  ControllerSettings,
  ControllerSnapshot,
  EnginePort,
  PlaybackControllerDeps,
  SettingsPort,
  SynthesisStats,
} from './ports';
export {
  DEFAULT_CONTROLLER_CONFIG,
  DOWNLOAD_FAILED_MESSAGE,
  OFFLINE_MESSAGE,
  createBrowserAudioContext,
  createWorkerEnginePort,
} from './ports';

// ---------------------------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------------------------

interface BufferedSentence {
  index: number;
  /** Character offset in the sentence text where the synthesized text starts (seek remainder). */
  textBase: number;
  audio: Float32Array;
  sampleRate: number;
  duration: number;
  words: WordTiming[];
  estimated: boolean;
}

interface JobInfo {
  index: number;
  textBase: number;
  /** `now()` when the request was sent, for the real-time-factor measurement (ER-6). */
  startedAt: number;
}

/** Commands that should ask the content script to resend a lost session (ER-8 / idle close). */
const RESYNC_COMMANDS: ReadonlySet<ContentCommand['type']> = new Set<ContentCommand['type']>([
  'play',
  'resume',
  'seek',
  'nextBlock',
  'prevBlock',
  'nextSentence',
  'prevSentence',
]);

const ONCE_NOTICES: ReadonlySet<NoticeKind> = new Set<NoticeKind>([
  'languageUnsupported',
  'slowDevice',
  'engineReloaded',
]);

function formatMegabytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '';
  const megabytes = Math.ceil(bytes / 1_000_000);
  return `${megabytes} MB`;
}

/**
 * Controller. One per offscreen document; one active session at a time (PB-6).
 */
export class PlaybackController {
  private readonly emitEvent: (event: OffscreenEvent) => void;
  private readonly createEngine: () => EnginePort;
  private readonly settings: SettingsPort;
  private readonly now: () => number;
  private readonly closeOffscreen: (() => void) | undefined;
  private readonly broadcast: (event: ModelDownloadEvent) => void;
  private readonly persistStorage: () => Promise<boolean>;
  private readonly isOnline: () => boolean;
  private readonly wasmPaths: () => string;
  private readonly config: ControllerConfig;
  /** TEST_HOOK builds only; `declare` keeps the field out of the emitted class. */
  declare private onSynthesisStats: ((stats: SynthesisStats) => void) | undefined;

  private machine: MachineState = { ...INITIAL_MACHINE_STATE };
  private scope: Scope | null = null;
  private sentences: SessionSentence[] = [];
  private index = 0;
  private textBase = 0;

  private engine: EnginePort | null = null;
  private engineReady = false;
  private engineDevice: string = 'none';
  /** Machine-local settings (download hint, idle unload). */
  private local: LocalSettings = { ...DEFAULT_LOCAL_SETTINGS };
  /** Bumped whenever the worker is replaced; stale model-status waits are ignored. */
  private engineEpoch = 0;

  /** The voices in use: `storedVoices` mapped to the model that is loaded. */
  private voices: Record<Lang, string> = {
    en: defaultVoiceFor('en'),
    es: defaultVoiceFor('es'),
  };
  /** The user's voice per language as stored (not model specific), kept so switching models keeps it. */
  private storedVoices: Record<Lang, string> = { ...this.voices };
  /** The model reading uses (`local.modelVariant`; changed by a consent that names another one). */
  private modelVariant: ModelVariant = DEFAULT_MODEL_VARIANT;
  private speed = DEFAULT_SPEED;
  private langOverride: LangOverride = 'auto';

  private buffered = new Map<number, BufferedSentence>();
  /**
   * The raw 1× audio of every sentence currently on the timeline (playing + look-ahead). The
   * scheduled copy is the 1× audio stretched to `speed`; a speed change re-stretches from here
   * instead of asking the worker again. Entries leave when their sentence ends or the queue clears.
   */
  private rawCache = new Map<number, BufferedSentence>();
  private requested = new Set<number>();
  private jobs = new Map<string, JobInfo>();
  private skipped = new Set<number>();

  private readonly audio: AudioScheduler;
  private readonly control: WorkerControl;
  private requestTimer: ReturnType<typeof setTimeout> | null = null;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * One watchdog for the whole synthesis queue. The worker runs jobs one at a time, so a job's
   * request-to-result time includes the look-ahead jobs ahead of it; a per-job timer would
   * therefore declare a healthy (but slow) engine dead and reload the model mid-playback. The
   * watchdog only fires when *no* result has arrived for `synthesisTimeoutMs` while work is
   * outstanding.
   */
  private synthesisTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private pausedTimer: ReturnType<typeof setTimeout> | null = null;

  private jobSeq = 0;
  /** Bumped by every preview request and stop; a sample with a stale token is never played. */
  private previewToken = 0;
  private sessionToken = 0;
  private workerRecoveryUsed = false;
  private readonly noticesSent = new Set<NoticeKind>();
  private rtfSamples: number[] = [];
  private slowDeviceNotified = false;
  private downloadBytes: number | undefined;
  private disposed = false;
  private lastResyncAt = -Infinity;
  /**
   * Set once the user agreed to download the model pack in this offscreen document (retrying a
   * failed download must not re-ask).
   */
  private consentedVariant: ModelVariant | null = null;
  /** The pack the consent prompt currently asks about. */
  private pendingVariant: ModelVariant | null = null;
  /** True while the worker reports download progress for the load in flight. */
  private downloading = false;
  private readonly downloadRate = new RateMeter();

  constructor(deps: PlaybackControllerDeps) {
    this.emitEvent = deps.emit;
    this.createEngine = deps.createEngine ?? createWorkerEnginePort;
    this.settings = deps.settings ?? IN_MEMORY_SETTINGS;
    this.now = deps.now ?? (() => Date.now());
    this.closeOffscreen = deps.closeOffscreen;
    this.broadcast = deps.broadcast ?? (() => {});
    this.persistStorage = deps.persistStorage ?? defaultPersistStorage;
    this.isOnline = deps.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
    this.wasmPaths = deps.wasmPaths ?? defaultWasmPaths;
    this.config = { ...DEFAULT_CONTROLLER_CONFIG, ...deps.config };
    this.audio = new AudioScheduler({
      createAudioContext: deps.createAudioContext ?? createBrowserAudioContext,
      heartbeatMs: this.config.heartbeatMs,
      minTickMs: this.config.minTickMs,
      isTicking: () => this.machine.state === 'playing' || this.machine.state === 'paused',
      onTick: () => this.onPositionTick(),
    });
    this.control = new WorkerControl({
      host: {
        scope: () => this.scope,
        playbackState: () => this.machine.state,
        acquireEngine: () => {
          this.ensureEngine();
          return this.engine;
        },
        currentEngine: () => this.engine,
        isSessionDownloading: () => this.downloading,
        stopSession: () => this.stopSession(),
        syncLifecycleTimers: () => this.syncLifecycleTimers(),
        markEngineNotReady: () => {
          this.engineReady = false;
        },
        forgetConsent: (variant) => {
          if (variant === undefined || this.consentedVariant === variant) this.consentedVariant = null;
        },
      },
      config: this.config,
      settings: this.settings,
      now: this.now,
      broadcast: this.broadcast,
      persistStorage: this.persistStorage,
      isOnline: this.isOnline,
      wasmPaths: this.wasmPaths,
    });
    // Compile-time branch: a normal build has no sink, no field and no stats code.
    if (__TEST_HOOK__) this.onSynthesisStats = deps.onSynthesisStats;
  }

  // --- introspection -------------------------------------------------------------------------

  getState(): PlaybackState {
    return this.machine.state;
  }

  getScope(): Scope | null {
    return this.scope;
  }

  snapshot(): ControllerSnapshot {
    const scope = this.scope;
    return {
      state: this.machine.state,
      sessionId: scope?.sessionId ?? null,
      generationId: scope?.generationId ?? null,
      index: this.index,
      scheduled: this.audio.scheduled.map((segment) => segment.index),
      buffered: [...this.buffered.keys()],
      requested: [...this.requested],
      autoplay: this.machine.autoplay,
      ...(this.machine.downloadSizeBytes === undefined
        ? {}
        : { downloadSizeBytes: this.machine.downloadSizeBytes }),
    };
  }

  // --- commands ------------------------------------------------------------------------------

  handleCommand(command: ContentCommand): void {
    if (this.disposed) return;
    if (command.type === 'startSession') {
      this.beginSession(command);
      return;
    }
    if (command.type === 'previewVoice') {
      // A sample, not a reading command: it needs no session and never changes the generation.
      void this.previewVoice(command.lang, command.voice).catch((error: unknown) => {
        this.emitNotice('downloadConsent', error instanceof Error ? error.message : String(error));
      });
      return;
    }
    const scope = this.scope;
    if (scope === null) {
      if (RESYNC_COMMANDS.has(command.type)) this.requestResync(command);
      // A late consent answer for an already-ended session must not resurrect it.
      return;
    }
    if (command.sessionId !== scope.sessionId) return;
    // A generation the controller has not produced yet cannot be legitimate; older ones are
    // still accepted because the content echoes the last generation it saw.
    if (command.generationId > scope.generationId) return;

    switch (command.type) {
      case 'appendSentences':
        this.appendSentences(command.sentences);
        break;
      case 'play':
        this.play();
        break;
      case 'pause':
        this.pause();
        break;
      case 'resume':
        this.resume();
        break;
      case 'stop':
        this.stopSession();
        break;
      case 'seek':
        this.seek(command.sentenceId, command.charOffset);
        break;
      case 'nextBlock':
        this.navigate(1);
        break;
      case 'prevBlock':
        this.navigate(-1);
        break;
      case 'nextSentence':
        this.navigateSentence(1);
        break;
      case 'prevSentence':
        this.navigateSentence(-1);
        break;
      case 'setVoice':
        this.setVoice(command.voice);
        break;
      case 'setSpeed':
        this.setSpeed(command.speed);
        break;
      case 'setLangOverride':
        this.setLangOverride(command.langOverride);
        break;
      case 'skipSentence':
        this.skipSentence(command.sentenceId);
        break;
      case 'consentDownload':
        if (this.machine.state !== 'downloadConsent') return;
        this.consentedVariant = command.variant ?? this.pendingVariant;
        if (command.variant !== undefined) this.useModelVariant(command.variant);
        this.downloadRate.reset();
        // Best effort, like the Settings download: ask the browser not to evict the model.
        void this.persistStorage().catch(() => false);
        this.transition({ type: 'consent' });
        this.startEngineLoad();
        break;
      case 'cancelDownload':
        this.cancelDownload();
        break;
      case 'declineDownload':
        if (this.machine.state !== 'downloadConsent') return;
        this.emitNotice('downloadConsent', 'Voice model not downloaded. Press play to download it.');
        this.stopSession();
        break;
      default:
        break;
    }
  }

  // --- session lifecycle ---------------------------------------------------------------------

  private beginSession(command: Extract<ContentCommand, { type: 'startSession' }>): void {
    // PB-6: one active session per profile. The replaced tab is told to show "Stopped".
    this.endSession({ notifyPrevious: true });
    this.sessionToken += 1;
    this.scope = {
      sessionId: command.sessionId,
      generationId: Number.isInteger(command.generationId) ? Math.max(0, command.generationId) : 0,
    };
    this.sentences = Array.isArray(command.sentences) ? command.sentences.slice() : [];
    this.index = this.clampIndex(command.startSentence);
    this.textBase = this.clampTextBase(this.index, command.startChar);
    this.workerRecoveryUsed = false;
    this.rtfSamples = [];
    this.slowDeviceNotified = false;
    this.skipped.clear();

    if (this.sentences.length === 0) {
      this.transition({ type: 'start' });
      this.transition({ type: 'finish' });
      return;
    }
    if (this.sentences.some((sentence) => sentence.langUnsupported === true)) {
      this.emitNotice('languageUnsupported');
    }
    void this.prepareModel(this.sessionToken);
  }

  /**
   * Asks the worker whether the model is cached (AC-ER-1). Not cached → consent state; cached →
   * load. Settings come from the service worker because offscreen documents only get
   * `chrome.runtime`.
   */
  private async prepareModel(token: number): Promise<void> {
    this.transition({ type: 'start' });
    let loaded: ControllerSettings;
    try {
      loaded = await this.settings.load();
    } catch {
      loaded = { sync: cloneDefaultSync(), local: { ...DEFAULT_LOCAL_SETTINGS } };
    }
    if (this.disposed || token !== this.sessionToken || this.scope === null) return;
    this.local = loaded.local;
    this.modelVariant = loaded.local.modelVariant;
    this.applySettings(loaded.sync);
    this.ensureEngine();

    const epoch = this.engineEpoch;
    let status: ModelStatusEvent;
    try {
      status = await this.queryModelStatus(this.modelVariant);
    } catch {
      // A recovery (worker restart) replaces the worker while this wait is open;
      // the recovery path already owns the next load.
      if (epoch !== this.engineEpoch) return;
      if (!this.disposed && token === this.sessionToken) {
        this.fail('engine', 'The voice engine did not respond. Try again.');
      }
      return;
    }
    if (this.disposed || token !== this.sessionToken || this.scope === null) return;
    this.downloadBytes = status.bytes;
    if (!status.cached && this.consentedVariant !== status.variant) {
      this.pendingVariant = status.variant;
      this.transition({ type: 'needDownload', sizeBytes: status.bytes });
      return;
    }
    // Consent was already given (retry after a failed download) or the model is cached.
    this.startEngineLoad();
  }

  private applySettings(sync: SyncSettings): void {
    this.storedVoices = { ...sync.voiceByLang };
    this.voices = this.voicesForVariant();
    this.speed = clampSpeed(sync.speed);
    this.langOverride = sync.langOverride;
  }

  private voicesForVariant(): Record<Lang, string> {
    const sync = { voiceByLang: this.storedVoices } as SyncSettings;
    return {
      en: resolveVoice(sync, 'en', this.modelVariant),
      es: resolveVoice(sync, 'es', this.modelVariant),
    };
  }

  /** The user chose another model in the consent prompt: use it from now on and remember it. */
  private useModelVariant(variant: ModelVariant): void {
    this.modelVariant = variant;
    this.voices = this.voicesForVariant();
    this.local = { ...this.local, modelVariant: variant };
    void Promise.resolve(this.settings.save({ modelVariant: variant })).catch(() => {});
  }

  private startEngineLoad(): void {
    const scope = this.scope;
    if (scope === null) return;
    this.ensureEngine();
    this.engineReady = false;
    const first = this.sentences[this.index];
    const request = {
      type: 'load',
      sessionId: scope.sessionId,
      generationId: scope.generationId,
      opts: {
        wasmPaths: this.wasmPaths(),
        variant: this.modelVariant,
        lang: first === undefined ? 'en' : this.langFor(first),
        ...(this.consentedVariant === null ? {} : { downloadVariant: this.consentedVariant }),
      },
    };
    this.engine?.post(request);
    this.armLoadTimer();
  }

  private ensureEngine(): void {
    if (this.engine !== null) return;
    const engine = this.createEngine();
    engine.onMessage((data) => {
      if (this.engine === engine) this.handleEngineMessage(data);
    });
    engine.onError((error) => {
      if (this.engine === engine) this.handleEngineCrash(error);
    });
    this.engine = engine;
    this.engineReady = false;
  }

  private destroyEngine(): void {
    const engine = this.engine;
    this.engine = null;
    this.engineReady = false;
    this.engineEpoch += 1;
    this.clearSynthesisWatchdog();
    this.control.rejectPendingStatus();
    if (engine !== null) {
      try {
        engine.terminate();
      } catch {
        // Terminating a dead worker is not an error.
      }
    }
    this.clearLoadTimer();
  }

  /**
   * Stops a running model download (B3). Without this the worker would keep fetching hundreds of
   * megabytes for a session that no longer exists. Loads that are past the download (initializing
   * ONNX from the cache) are left alone: aborting them would only waste the work.
   */
  private abortDownload(): boolean {
    if (!this.downloading || this.engine === null) return false;
    const scope = this.scope ?? { sessionId: 'ra_control', generationId: 0 };
    this.engine.post({ type: 'abortLoad', sessionId: scope.sessionId, generationId: scope.generationId });
    this.downloading = false;
    this.engineReady = false;
    this.downloadRate.reset();
    this.clearLoadTimer();
    return true;
  }

  /** The player's Cancel during the download: back to the consent prompt, chunks kept for resume. */
  private cancelDownload(): void {
    if (this.machine.state !== 'loadingModel' || !this.abortDownload()) return;
    this.pendingVariant = this.consentedVariant;
    this.consentedVariant = null;
    this.transition({ type: 'needDownload', sizeBytes: this.downloadBytes ?? 0 });
  }

  /** Ends the current session, optionally telling the replaced tab that it was stopped. */
  private endSession(options: { notifyPrevious: boolean }): void {
    this.abortDownload();
    this.sessionToken += 1;
    const scope = this.scope;
    this.stopPreview();
    this.audio.stopAllSources();
    this.clearQueue();
    this.audio.stopPositionClock();
    if (scope !== null) {
      this.sendCancel(scope);
      if (options.notifyPrevious) {
        this.emitEvent({ type: 'state', ...scope, state: 'idle' });
      }
    }
    this.scope = null;
    this.sentences = [];
    this.index = 0;
    this.textBase = 0;
    this.machine = { ...INITIAL_MACHINE_STATE };
    this.syncLifecycleTimers();
  }

  private stopSession(): void {
    this.endSession({ notifyPrevious: true });
    this.downloadBytes = undefined;
  }

  // --- model status / options -----------------------------------------------------------------

  queryModelStatus(variant: ModelVariant = this.modelVariant): Promise<ModelStatusEvent> {
    return this.control.queryModelStatus(variant);
  }

  /** Options page: model download status (UI-5). */
  modelStatus(variant: ModelVariant = this.modelVariant): Promise<{ variant: ModelVariant; cached: boolean; bytes: number }> {
    return this.control.modelStatus(variant);
  }

  // --- download manager (options page / onboarding) ----------------------------------------------

  /** What is installed: the pack's size on disk and the pinned revision. */
  modelInventory(): Promise<ModelInventory> {
    return this.control.modelInventory();
  }

  /**
   * Starts a download from the options page or onboarding. Returns once it has started; progress,
   * completion, cancellation and errors are broadcast on MODEL_DOWNLOAD_CHANNEL.
   */
  downloadModel(variant: ModelVariant): Promise<void> {
    return this.control.downloadModel(variant);
  }

  cancelModelDownload(): void {
    this.control.cancelModelDownload();
  }

  deleteVariant(variant: ModelVariant): Promise<void> {
    return this.control.deleteVariant(variant);
  }

  /** System check: isolation and the threads the engine gets. */
  systemInfo(): Promise<SystemInfo> {
    return this.control.systemInfo();
  }

  /**
   * The ~5 s benchmark. Refused while reading (it would compete for the engine) and never
   * downloads: an uncached model answers "download it first".
   */
  benchmark(variant: ModelVariant = this.modelVariant): Promise<BenchmarkResult['benchmark']> {
    return this.control.benchmark(variant);
  }

  /**
   * Plays the sample sentence in `voice`. Resolves once the audio started (or rejects); a download
   * is never started for it. An active reading is paused first so two voices never overlap; a
   * paused or idle session stays as it is. Does not touch the reading queue or generation.
   */
  async previewVoice(lang: Lang, voice: string, variant: ModelVariant = this.modelVariant): Promise<void> {
    if (this.disposed) return;
    this.audio.stopPreview();
    this.previewToken += 1;
    const token = this.previewToken;
    if (this.machine.state === 'playing') this.pause();
    try {
      const sample = await this.control.preview(lang, normalizeVoiceForLang(voice, lang, variant), variant);
      if (this.disposed || token !== this.previewToken) return;
      this.audio.playPreview(sample.audio, sample.sampleRate);
    } finally {
      this.syncLifecycleTimers();
    }
  }

  /** Stops a voice sample, and drops one that is still being synthesized. */
  stopPreview(): void {
    this.previewToken += 1;
    this.audio.stopPreview();
  }

  /** Options page: release the model + voices and reset download state. */
  clearModel(): Promise<void> {
    return this.control.clearModel();
  }

  // --- engine messages -----------------------------------------------------------------------

  private handleEngineMessage(raw: unknown): void {
    if (this.control.handleMessage(raw)) return;
    if (!isEngineWorkerEvent(raw)) return;
    switch (raw.type) {
      case 'ready':
        this.handleReady(raw);
        break;
      case 'progress': {
        const scope = this.scope;
        if (scope === null || raw.sessionId !== scope.sessionId) break;
        // A long download is not a hung worker: keep the watchdog alive while bytes arrive.
        if (this.loadTimer !== null) this.armLoadTimer();
        // Only the model load counts: voice files also report `download` progress, but they belong
        // to synthesis and must not make a stop abort (and un-ready) a loaded engine.
        this.downloading = !this.engineReady && raw.phase === 'download' && raw.loaded < raw.total;
        if (raw.phase !== 'download') break;
        this.downloadRate.add(this.now(), raw.loaded);
        const bytesPerSecond = this.downloadRate.bytesPerSecond();
        this.emitEvent({
          type: 'downloadProgress',
          ...scope,
          loaded: raw.loaded,
          total: raw.total,
          ...(raw.file === undefined ? {} : { file: raw.file }),
          ...(bytesPerSecond === undefined ? {} : { bytesPerSecond: Math.round(bytesPerSecond) }),
          ...(raw.backup === true ? { backup: true } : {}),
        });
        break;
      }
      case 'result':
        this.handleResult(raw);
        break;
      case 'error':
        this.handleEngineError(raw);
        break;
      default:
        break;
    }
  }

  private handleReady(event: Extract<EngineWorkerEvent, { type: 'ready' }>): void {
    this.clearLoadTimer();
    this.downloading = false;
    this.engineReady = true;
    this.engineDevice = event.device;
    if (event.device === 'wasm') void this.rememberDownloaded();
    if (this.scope === null) return;
    this.transition({ type: 'ready' });
    this.requestLookAhead();
  }

  private async rememberDownloaded(): Promise<void> {
    if (this.local.modelDownloaded) return;
    this.local = { ...this.local, modelDownloaded: true };
    try {
      await this.settings.save({ modelDownloaded: true });
    } catch {
      // A missing hint must never break playback.
    }
  }

  private handleResult(event: Extract<EngineWorkerEvent, { type: 'result' }>): void {
    const scope = this.scope;
    if (scope === null) return;
    if (event.sessionId !== scope.sessionId || event.generationId !== scope.generationId) return;
    const info = this.jobs.get(event.jobId);
    if (info === undefined) return;
    this.jobs.delete(event.jobId);
    this.noteSynthesisProgress();
    this.requested.delete(info.index);
    const sentence = this.sentences[info.index];
    if (sentence === undefined) return;

    const audio = event.result.audio;
    const sampleRate = event.result.sampleRate > 0 ? event.result.sampleRate : 24000;
    const duration = audio.length / sampleRate;
    const { words, estimated } = this.resolveWords(sentence, info.textBase, event.result, duration);
    this.buffered.set(info.index, {
      index: info.index,
      textBase: info.textBase,
      audio,
      sampleRate,
      duration,
      words,
      estimated,
    });
    this.measureRealTimeFactor(info, duration, !estimated, sentence.lang, event.synthesisMs);
    this.pump();
    this.requestLookAhead();
  }

  private resolveWords(
    sentence: SessionSentence,
    textBase: number,
    result: SynthesisResult,
    duration: number,
  ): { words: WordTiming[]; estimated: boolean } {
    const synthesized = sentence.text.slice(textBase);
    if (areValidWordTimings(result.words, synthesized.length)) {
      return { words: rebaseWords(result.words, textBase), estimated: false };
    }
    const estimate = estimateWordTimings(synthesized, duration);
    return { words: rebaseWords(estimate, textBase), estimated: true };
  }

  private measureRealTimeFactor(
    info: JobInfo,
    duration: number,
    timed: boolean,
    lang: Lang,
    synthesisMs?: number,
  ): void {
    if (!(duration > 0)) return;
    // The worker's own timing: the request-to-result time also covers waiting behind look-ahead
    // jobs, which says nothing about engine speed (three queued short sentences would otherwise
    // look "slower than real time" on a fast machine).
    const measured =
      synthesisMs !== undefined && Number.isFinite(synthesisMs) && synthesisMs >= 0
        ? synthesisMs / 1000
        : (this.now() - info.startedAt) / 1000;
    if (!Number.isFinite(measured) || measured < 0) return;
    const ratio = measured / duration;
    this.rtfSamples.push(ratio);
    if (this.rtfSamples.length > 3) this.rtfSamples.shift();
    if (__TEST_HOOK__) {
      this.onSynthesisStats?.({
        device: this.engineDevice,
        lang,
        voice: this.voiceFor(lang),
        wallSeconds: measured,
        audioSeconds: duration,
        rtf: ratio,
        timed,
        isolated: typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated,
      });
    }
    if (
      !this.slowDeviceNotified &&
      this.engineDevice === 'wasm' &&
      this.rtfSamples.length === 3 &&
      this.rtfSamples.every((ratio) => ratio > 1)
    ) {
      this.slowDeviceNotified = true;
      this.emitNotice('slowDevice');
    }
  }

  private handleEngineError(event: Extract<EngineWorkerEvent, { type: 'error' }>): void {
    const error: EngineError = event.error;
    if (error.code === 'cancelled') return;
    if (event.jobId === undefined) this.downloading = false;
    const scope = this.scope;
    if (scope === null || event.sessionId !== scope.sessionId) return;
    if (event.jobId !== undefined) {
      const info = this.jobs.get(event.jobId);
      if (info === undefined) return;
      this.jobs.delete(event.jobId);
      this.noteSynthesisProgress();
      this.requested.delete(info.index);
    }

    switch (error.code) {
      case 'download-required':
        // B2: the pack is missing (deleted from the options page, or evicted). Ask again with the
        // real size instead of downloading behind the user's back.
        this.clearLoadTimer();
        this.engineReady = false;
        this.pendingVariant = this.modelVariant;
        if (error.neededBytes !== undefined) this.downloadBytes = error.neededBytes;
        this.transition({ type: 'needDownload', sizeBytes: this.downloadBytes ?? 0 });
        return;
      case 'storage-quota': {
        const needed = formatMegabytes(error.neededBytes ?? this.downloadBytes);
        this.fail(
          'storage',
          needed === ''
            ? 'Not enough storage for the voice. Free up some space, then try again.'
            : `Not enough storage for the voice (${needed} needed). Free up some space, then try again.`,
        );
        return;
      }
      case 'download-failed':
        // Every source failed (a failing primary alone never gets here: the worker moves on to
        // the backup by itself). The player offers Try again, which resumes what was saved.
        this.fail('network', this.isOnline() ? DOWNLOAD_FAILED_MESSAGE : OFFLINE_MESSAGE);
        return;
      case 'load-failed':
        this.fail('engine', 'The voice engine could not start. Try again.');
        return;
      case 'synthesis-failed':
        this.fail('engine', 'The voice engine could not generate speech. Try again.');
        return;
      case 'not-implemented':
      case 'voice-mismatch':
      case 'unknown':
      default:
        this.fail('engine', 'The voice engine stopped unexpectedly. Try again.');
        return;
    }
  }

  /** ER-8: recreate the worker once, reload from cache and resume the current sentence. */
  private handleEngineCrash(_error: unknown): void {
    this.control.failControlDownload();
    if (this.scope === null) {
      this.destroyEngine();
      return;
    }
    if (this.workerRecoveryUsed) {
      this.fail('engine', 'The voice engine stopped responding. Try again.');
      return;
    }
    this.workerRecoveryUsed = true;
    this.emitNotice('engineReloaded');
    this.destroyEngine();
    this.reloadEngine();
  }

  private reloadEngine(): void {
    if (this.scope === null) return;
    this.bumpGeneration();
    this.transition({ type: 'reload' });
    this.ensureEngine();
    this.startEngineLoad();
  }

  /**
   * Later pages of a PDF arrive while reading. Only grows the list: no interruption, no new
   * generation, and a finished session stays finished.
   */
  private appendSentences(sentences: SessionSentence[]): void {
    if (!Array.isArray(sentences) || sentences.length === 0) return;
    this.sentences.push(...sentences);
    const state = this.machine.state;
    if (state === 'playing' || state === 'buffering' || state === 'paused') this.requestLookAhead();
  }

  // --- synthesis queue -----------------------------------------------------------------------

  private requestLookAhead(): void {
    if (this.scope === null || !this.engineReady) return;
    // A looked-ahead sentence whose DOM range vanished is never played: step over it and keep
    // going (EX-7 / AC-HL-6). Finishing is the only alternative when it was the last sentence.
    while (this.index < this.sentences.length && this.skipped.has(this.index)) {
      this.index += 1;
      this.textBase = 0;
    }
    if (this.index >= this.sentences.length) {
      this.finish();
      return;
    }
    for (let offset = 0; offset <= this.config.lookAhead; offset += 1) {
      const index = this.index + offset;
      if (index >= this.sentences.length) break;
      if (this.skipped.has(index)) continue;
      if (this.isKnown(index)) continue;
      this.requestSentence(index);
    }
    // Empty/whitespace sentences are "buffered" instantly; schedule past them.
    this.pump();
  }

  private isKnown(index: number): boolean {
    return (
      this.requested.has(index) ||
      this.buffered.has(index) ||
      this.audio.scheduled.some((segment) => segment.index === index)
    );
  }

  private requestSentence(index: number): void {
    const scope = this.scope;
    const sentence = this.sentences[index];
    if (scope === null || sentence === undefined) return;
    if (this.isKnown(index)) return;
    const textBase = index === this.index ? this.textBase : 0;
    const text = sentence.text.slice(textBase);
    if (text.trim() === '') {
      this.buffered.set(index, {
        index,
        textBase,
        audio: new Float32Array(0),
        sampleRate: 24000,
        duration: 0,
        words: [],
        estimated: true,
      });
      return;
    }
    const lang = this.langFor(sentence);
    const jobId = `${scope.sessionId}:${scope.generationId}:${index}:${++this.jobSeq}`;
    this.jobs.set(jobId, { index, textBase, startedAt: this.now() });
    this.requested.add(index);
    this.engine?.post({
      type: 'synthesize',
      sessionId: scope.sessionId,
      generationId: scope.generationId,
      jobId,
      request: {
        text,
        lang,
        voice: this.voiceFor(lang),
        speed: this.synthesisSpeed(),
      },
    });
    this.armSynthesisWatchdog();
  }

  /**
   * The worker always synthesizes at 1×; `pump` time-stretches to `this.speed`, so a speed change
   * never invalidates buffered or in-flight audio.
   */
  private synthesisSpeed(): number {
    return 1;
  }

  /** Coalesces a burst of interruptions into one synthesis request for the final target. */
  private deferRequest(): void {
    if (this.requestTimer !== null) clearTimeout(this.requestTimer);
    this.requestTimer = setTimeout(() => {
      this.requestTimer = null;
      this.requestLookAhead();
    }, this.config.requestDelayMs);
  }

  private langFor(sentence: SessionSentence): Lang {
    return this.langOverride === 'auto' ? sentence.lang : this.langOverride;
  }

  private voiceFor(lang: Lang): string {
    return this.voices[lang] ?? defaultVoiceFor(lang);
  }

  // --- audio scheduling ----------------------------------------------------------------------

  /**
   * Schedules every buffered sentence that follows the playhead, back to back, adding the PB-5
   * silence as scheduling space between blocks. Called after every result so the next sentence is
   * already queued while the current one plays (PB-4).
   */
  private pump(): void {
    if (this.scope === null || this.buffered.size === 0) return;
    this.audio.getContext();
    let guard = 0;
    while (guard < this.sentences.length + 2) {
      guard += 1;
      const last = this.audio.scheduled[this.audio.scheduled.length - 1];
      let nextIndex = last === undefined ? this.index : last.index + 1;

      // Sentences whose DOM range vanished are stepped over and never scheduled (EX-7).
      while (nextIndex < this.sentences.length && this.skipped.has(nextIndex)) {
        this.buffered.delete(nextIndex);
        if (last === undefined) {
          this.index = nextIndex + 1;
          this.textBase = 0;
        }
        nextIndex += 1;
      }
      if (nextIndex >= this.sentences.length) {
        if (last === undefined && this.index >= this.sentences.length) {
          this.finish();
          return;
        }
        break;
      }

      const entry = this.buffered.get(nextIndex);
      if (entry === undefined) break;
      this.buffered.delete(nextIndex);

      if (entry.duration <= 0) {
        if (nextIndex === this.index && last === undefined) {
          this.index = nextIndex + 1;
          this.textBase = 0;
          if (this.index >= this.sentences.length) {
            this.finish();
            return;
          }
          continue;
        }
        continue;
      }

      const gap = blockGap(
        this.sentences[nextIndex],
        this.sentences[nextIndex + 1],
        this.config.blockGapSeconds,
      );
      this.rawCache.set(nextIndex, entry);
      const stretched = applySpeed(
        { audio: entry.audio, sampleRate: entry.sampleRate, words: entry.words },
        this.speed,
      );
      this.audio.schedule(
        {
          index: nextIndex,
          textBase: entry.textBase,
          audio: stretched.audio,
          sampleRate: stretched.sampleRate,
          words: stretched.words ?? entry.words,
          estimated: entry.estimated,
        },
        gap,
        (segment) => this.handleSegmentEnded(segment),
      );
    }

    const hasTarget = this.audio.scheduled.some((segment) => segment.index === this.index);
    if (!hasTarget) return;
    this.transition({ type: 'audioReady' });
    if (this.machine.autoplay) {
      // Autoplay may be blocked until the next user gesture; the next state event retries.
      this.audio.resumeContext();
      this.audio.startPositionClock();
    } else {
      this.emitPosition(this.audio.getContext().currentTime);
    }
  }

  private handleSegmentEnded(segment: ScheduledSegment): void {
    if (segment.ended || segment.stopped) return;
    segment.ended = true;
    this.audio.removeEnded(segment);
    this.rawCache.delete(segment.index);
    if (this.scope === null) return;

    if (segment.index >= this.sentences.length - 1) {
      this.finish();
      return;
    }
    if (this.audio.scheduled.some((candidate) => candidate.index > segment.index)) return;

    // The next sentence is not ready: show buffering instead of a silent gap (ER-6).
    this.index = segment.index + 1;
    this.textBase = 0;
    this.transition({ type: 'audioMissing' });
    this.requestLookAhead();
    this.audio.schedulePositionTick(this.audio.currentTime());
  }

  private finish(): void {
    if (this.scope === null) return;
    this.audio.stopAllSources();
    this.clearQueue();
    this.sendCancel(this.scope);
    this.transition({ type: 'finish' });
  }

  private clearQueue(): void {
    this.buffered.clear();
    this.rawCache.clear();
    this.requested.clear();
    this.jobs.clear();
    if (this.requestTimer !== null) {
      clearTimeout(this.requestTimer);
      this.requestTimer = null;
    }
    this.clearSynthesisWatchdog();
  }

  /** Interrupts and moves playback to a new position, requesting audio after a short coalescing window. */
  private restartAt(index: number, textBase: number, playing: boolean, emitPosition: boolean): void {
    if (this.scope === null || this.sentences.length === 0) return;
    const target = this.clampIndex(index);
    this.bumpGeneration();
    this.index = target;
    this.textBase = this.clampTextBase(target, textBase);
    this.transition({ type: 'restart', playing });
    if (playing) this.audio.resumeContext();
    if (emitPosition) this.emitSentencePosition();
    this.deferRequest();
  }

  /** Increments the generation, drops audio and cancels queued/in-flight engine work. */
  private bumpGeneration(): void {
    const scope = this.scope;
    if (scope === null) return;
    this.scope = { sessionId: scope.sessionId, generationId: nextGeneration(scope.generationId) };
    this.audio.stopAllSources();
    this.clearQueue();
    this.audio.stopPositionClock();
    this.sendCancel(this.scope);
  }

  /**
   * The offscreen document no longer knows this session (it was closed after idling or discarded by
   * Chrome). Ask the content script to resend it, throttled so a burst of commands asks once.
   */
  private requestResync(command: ContentCommand): void {
    if (this.disposed) return;
    const now = this.now();
    if (now - this.lastResyncAt < 1_000) return;
    this.lastResyncAt = now;
    this.emitEvent({
      type: 'resync',
      sessionId: command.sessionId,
      generationId: command.generationId,
    });
  }

  private sendCancel(scope: Scope): void {
    this.engine?.post({
      type: 'cancel',
      sessionId: scope.sessionId,
      generationId: scope.generationId,
    });
  }

  // --- playback commands ---------------------------------------------------------------------

  private play(): void {
    this.stopPreview();
    switch (this.machine.state) {
      case 'paused':
        this.resume();
        return;
      case 'finished':
        this.restartAt(0, 0, true, true);
        return;
      case 'error':
        this.retry();
        return;
      case 'idle':
      case 'downloadConsent':
        return;
      default:
        this.transition({ type: 'play', audioReady: this.audio.hasAudioFor(this.index) });
        if (this.machine.state === 'playing') this.audio.startPositionClock();
        return;
    }
  }

  private pause(): void {
    const state = this.machine.state;
    if (state !== 'playing' && state !== 'buffering' && state !== 'loadingModel') return;
    if (state === 'playing') this.emitPosition(this.audio.currentTime());
    this.audio.stopPositionClock();
    this.audio.suspendContext();
    this.transition({ type: 'pause' });
  }

  private resume(): void {
    if (this.machine.state !== 'paused') return;
    this.stopPreview();
    // A speed change while paused leaves the sentences in `buffered` (nothing is scheduled).
    if (!this.audio.hasAudioFor(this.index)) this.pump();
    const ready = this.audio.hasAudioFor(this.index);
    this.transition({ type: 'resume', audioReady: ready });
    if (!ready) {
      this.requestLookAhead();
      return;
    }
    this.audio.resumeContext();
    this.audio.startPositionClock();
  }

  private retry(): void {
    this.workerRecoveryUsed = false;
    this.rtfSamples = [];
    this.textBase = 0;
    void this.prepareModel(this.sessionToken);
  }

  private seek(sentenceId: string, charOffset: number): void {
    const index = this.sentences.findIndex((sentence) => sentence.id === sentenceId);
    const sentence = this.sentences[index];
    if (sentence === undefined) return;
    const window = seekWindow(sentence.text, charOffset);
    // SK-4: seeking always starts playback, even while paused.
    this.restartAt(index, window.start, true, true);
  }

  private navigate(direction: 1 | -1): void {
    if (this.sentences.length === 0) return;
    // After the end (or an error) the player offers Play/Read again; Next/Previous must not
    // resurrect a paused session.
    if (this.machine.state === 'finished' || this.machine.state === 'error') return;
    const playing = this.machine.autoplay;
    if (direction === 1) {
      const target = nextBlockStart(this.sentences, this.index);
      // NV-4: Next on the last block ends the session like PB-8.
      if (target === null) {
        this.finish();
        return;
      }
      this.restartAt(target, 0, playing, true);
      return;
    }
    const target = previousBlockTarget(this.sentences, this.index, this.audio.secondsIntoPlayhead(this.index));
    this.restartAt(target, 0, playing, true);
  }

  /** Shift+←/→: one sentence at a time; keeps a paused session paused (NV-3). */
  private navigateSentence(direction: 1 | -1): void {
    if (this.sentences.length === 0) return;
    if (this.machine.state === 'finished' || this.machine.state === 'error') return;
    const playing = this.machine.autoplay;
    if (direction === 1) {
      const target = nextSentenceTarget(this.sentences, this.index, this.skipped);
      // Next on the last sentence ends the session like PB-8.
      if (target === null) {
        this.finish();
        return;
      }
      this.restartAt(target, 0, playing, true);
      return;
    }
    const target = previousSentenceTarget(
      this.sentences,
      this.index,
      this.audio.secondsIntoPlayhead(this.index),
      this.skipped,
    );
    this.restartAt(target, 0, playing, true);
  }

  /** True while re-synthesizing from a position makes sense (not finished/error/consent). */
  private isLivePlaybackState(): boolean {
    const state = this.machine.state;
    return state === 'playing' || state === 'buffering' || state === 'paused' || state === 'loadingModel';
  }

  private setVoice(voice: string): void {
    const sentence = this.sentences[this.index];
    if (sentence === undefined) return;
    const lang = this.langFor(sentence);
    const chosen = normalizeVoiceForLang(voice, lang, this.modelVariant);
    this.voices = { ...this.voices, [lang]: chosen };
    this.storedVoices = { ...this.storedVoices, [lang]: chosen };
    // VC-3: the new voice starts at the current sentence. After the end it only applies to the
    // next play, which must not be turned into a paused session.
    if (this.isLivePlaybackState()) this.restartAt(this.index, 0, this.machine.autoplay, false);
  }

  private setSpeed(speed: number): void {
    if (this.sentences.length === 0) return;
    this.speed = clampSpeed(speed);
    if (!this.isLivePlaybackState()) return;
    // SP-2: synthesis is always 1×, so the new speed is a re-stretch of the cached PCM: same
    // generation, no cancel, look-ahead and in-flight jobs stay valid.
    this.audio.stopAllSources();
    this.audio.stopPositionClock();
    for (const [index, entry] of this.rawCache) {
      if (index >= this.index && !this.buffered.has(index)) this.buffered.set(index, entry);
    }
    this.rawCache.clear();
    if (this.machine.state === 'paused') return;
    if (this.machine.autoplay || this.machine.state === 'playing') {
      if (this.machine.state === 'playing' && !this.buffered.has(this.index)) {
        this.transition({ type: 'audioMissing' });
      }
      this.pump();
      this.requestLookAhead();
    }
  }

  private setLangOverride(langOverride: LangOverride): void {
    if (this.sentences.length === 0) return;
    this.langOverride = langOverride;
    // LG-3: applies from the current sentence.
    if (this.isLivePlaybackState()) this.restartAt(this.index, 0, this.machine.autoplay, false);
  }

  /**
   * The content script reports a sentence whose DOM range vanished (EX-7 / AC-HL-6). Skips it at
   * most once, and never plays it later as look-ahead.
   */
  private skipSentence(sentenceId: string): void {
    const index = this.sentences.findIndex((sentence) => sentence.id === sentenceId);
    if (index < 0) return;
    if (index === this.index) {
      const next = index + 1;
      if (next >= this.sentences.length) {
        this.finish();
        return;
      }
      this.restartAt(next, 0, this.machine.autoplay, true);
      return;
    }
    if (index < this.index) return;
    this.skipped.add(index);
    this.buffered.delete(index);
    this.rawCache.delete(index);
    this.requested.delete(index);
    this.audio.stopSegmentAt(index);
    for (const [jobId, info] of [...this.jobs.entries()]) {
      if (info.index !== index) continue;
      this.jobs.delete(jobId);
      this.noteSynthesisProgress();
      const scope = this.scope;
      if (scope !== null) {
        this.engine?.post({
          type: 'cancel',
          sessionId: scope.sessionId,
          generationId: scope.generationId,
          jobId,
        });
      }
    }
  }

  // --- position clock ------------------------------------------------------------------------

  private onPositionTick(): void {
    if (this.disposed) return;
    if (this.machine.state !== 'playing' && this.machine.state !== 'paused') return;
    const now = this.audio.currentTime();
    const audible = this.audio.audibleSegment(now);
    if (audible !== null) {
      if (audible.index !== this.index && audible.index > this.index) {
        this.index = audible.index;
        this.textBase = audible.textBase;
        this.requestLookAhead();
      }
      this.emitPosition(now);
    } else if (this.audio.scheduled.length === 0 && this.machine.state === 'playing') {
      this.transition({ type: 'audioMissing' });
    }
    this.audio.schedulePositionTick(now);
  }

  private emitPosition(now: number): void {
    const scope = this.scope;
    if (scope === null) return;
    const segment = this.audio.audibleSegment(now) ?? this.audio.scheduled[0];
    if (segment === undefined) return;
    const sentence = this.sentences[segment.index];
    if (sentence === undefined) return;
    const audioTime = clamp(now - segment.startAt, 0, segment.duration);
    const wordIndex = wordIndexAtTime(segment.words, audioTime);
    const word = wordIndex === null ? undefined : segment.words[wordIndex];
    this.emitEvent({
      type: 'position',
      ...scope,
      sentenceId: sentence.id,
      wordIndex,
      charStart: word?.charStart ?? segment.textBase,
      charEnd: word?.charEnd ?? sentence.text.length,
      estimated: segment.estimated,
      audioTime: Math.round(audioTime * 1000) / 1000,
    });
  }

  private emitSentencePosition(): void {
    const scope = this.scope;
    const sentence = this.sentences[this.index];
    if (scope === null || sentence === undefined) return;
    // Immediate feedback for NV-1 / NV-3: the sentence highlight moves before synthesis finishes.
    this.emitEvent({
      type: 'position',
      ...scope,
      sentenceId: sentence.id,
      wordIndex: null,
      charStart: this.clampTextBase(this.index, this.textBase),
      charEnd: sentence.text.length,
      estimated: false,
      audioTime: 0,
    });
  }

  // --- state / events ------------------------------------------------------------------------

  private transition(event: MachineEvent): void {
    const previous = this.machine;
    const next = reducePlayback(previous, event);
    this.machine = next;
    if (machineStateChanged(previous, next) && this.scope !== null) {
      this.emitState();
    }
    this.syncLifecycleTimers();
  }

  private emitState(): void {
    const scope = this.scope;
    if (scope === null) return;
    const message: StateMessage = { type: 'state', ...scope, state: this.machine.state };
    if (this.machine.error !== undefined && this.machine.state === 'error') {
      message.error = this.machine.error;
    }
    if (this.machine.state === 'downloadConsent' && this.machine.downloadSizeBytes !== undefined) {
      message.downloadSizeBytes = this.machine.downloadSizeBytes;
    }
    this.emitEvent(message);
  }

  private fail(code: PlaybackError['code'], message: string): void {
    if (this.scope === null) return;
    this.audio.stopAllSources();
    this.clearQueue();
    this.audio.stopPositionClock();
    this.transition({ type: 'fail', error: { code, message } });
  }

  private emitNotice(kind: NoticeKind, message?: string): void {
    const scope = this.scope;
    if (scope === null) return;
    if (ONCE_NOTICES.has(kind)) {
      if (this.noticesSent.has(kind)) return;
      this.noticesSent.add(kind);
    }
    this.emitEvent({
      type: 'notice',
      ...scope,
      kind,
      ...(message === undefined ? {} : { message }),
    });
  }

  // --- timers --------------------------------------------------------------------------------

  private armLoadTimer(): void {
    this.clearLoadTimer();
    this.loadTimer = setTimeout(() => {
      this.loadTimer = null;
      this.handleEngineCrash(new Error('engine load timed out'));
    }, this.config.loadTimeoutMs);
  }

  private clearLoadTimer(): void {
    if (this.loadTimer !== null) {
      clearTimeout(this.loadTimer);
      this.loadTimer = null;
    }
  }

  private armSynthesisWatchdog(): void {
    if (this.synthesisTimer !== null || this.jobs.size === 0) return;
    this.synthesisTimer = setTimeout(() => {
      this.synthesisTimer = null;
      if (this.jobs.size === 0) return;
      this.handleEngineCrash(new Error('synthesis timed out'));
    }, this.config.synthesisTimeoutMs);
  }

  /** A job finished (or was dropped): restart the no-progress window for the remaining queue. */
  private noteSynthesisProgress(): void {
    this.clearSynthesisWatchdog();
    this.armSynthesisWatchdog();
  }

  private clearSynthesisWatchdog(): void {
    if (this.synthesisTimer === null) return;
    clearTimeout(this.synthesisTimer);
    this.synthesisTimer = null;
  }

  /**
   * Memory and lifecycle: a paused session stops after 10 minutes, and an idle/finished/error
   * offscreen document asks the service worker to close it after 5 minutes (frees the model's memory; the
   * next play recreates the document and reloads the model from cache).
   */
  private syncLifecycleTimers(): void {
    if (this.disposed) return;
    const state = this.machine.state;
    if (state === 'paused') {
      if (this.pausedTimer === null) {
        this.pausedTimer = setTimeout(() => {
          this.pausedTimer = null;
          if (this.machine.state === 'paused') this.stopSession();
        }, this.config.pausedTimeoutMs);
      }
    } else if (this.pausedTimer !== null) {
      clearTimeout(this.pausedTimer);
      this.pausedTimer = null;
    }

    // A download started from the options page keeps the document (and its worker) alive.
    const idle =
      !this.control.hasActiveDownload() && (state === 'idle' || state === 'finished' || state === 'error');
    // The user picks the idle unload delay in Settings (0 = keep the model loaded).
    const idleMinutes = this.local.idleUnloadMin;
    if (idle && idleMinutes > 0) {
      if (this.idleTimer === null) {
        this.idleTimer = setTimeout(() => {
          this.idleTimer = null;
          this.closeOffscreen?.();
          this.dispose();
        }, idleMinutes * 60_000);
      }
    } else if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  // --- misc ----------------------------------------------------------------------------------

  private clampIndex(index: number): number {
    const last = Math.max(0, this.sentences.length - 1);
    if (!Number.isFinite(index)) return 0;
    return clamp(Math.round(index), 0, last);
  }

  private clampTextBase(index: number, textBase: number): number {
    const sentence = this.sentences[index];
    const length = sentence?.text.length ?? 0;
    if (!Number.isFinite(textBase)) return 0;
    return clamp(Math.round(textBase), 0, length);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sessionToken += 1;
    this.stopPreview();
    this.audio.stopAllSources();
    this.clearQueue();
    this.audio.stopPositionClock();
    this.clearLoadTimer();
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    if (this.pausedTimer !== null) clearTimeout(this.pausedTimer);
    this.idleTimer = null;
    this.pausedTimer = null;
    this.destroyEngine();
    this.audio.closeContext();
    this.scope = null;
    this.sentences = [];
    this.machine = { ...INITIAL_MACHINE_STATE };
  }
}