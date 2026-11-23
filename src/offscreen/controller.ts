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
import { KOKORO_REVISION, modelBytes, type ModelVariant } from '../engine/download';
import {
  isBenchmarkEvent,
  isDownloadedEvent,
  isInventoryEvent,
  isSystemInfoEvent,
  type BenchmarkEvent,
  type SystemInfoEvent,
  isModelClearedEvent,
  isModelStatusEvent,
  isVariantDeletedEvent,
  type InventoryEvent,
  type ModelStatusEvent,
} from '../engine/protocol';
import {
  MODEL_DOWNLOAD_CHANNEL,
  type BenchmarkResult,
  type ModelDownloadEvent,
  type ModelInventory,
  type SystemInfo,
} from '../shared/control';
import { estimateWordTimings } from '../engine/timing';
import { RateMeter } from '../shared/rate';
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
import {
  defaultVoiceFor,
  normalizeVoiceForLang,
  type Lang,
} from '../shared/languages';
import {
  DEFAULT_LOCAL_SETTINGS,
  DEFAULT_SPEED,
  DEFAULT_SYNC_SETTINGS,
  clampSpeed,
  effectiveSpeed,
  resolveVoice,
  type EngineDevice as SettingsDevice,
  type LangOverride,
  type LocalSettings,
  type SyncSettings,
} from '../shared/settings';
import { deviceOption, type DeviceOption } from '../shared/model-plan';
import {
  BLOCK_GAP_SECONDS,
  areValidWordTimings,
  blockGap,
  clamp,
  nextBlockStart,
  previousBlockTarget,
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

// ---------------------------------------------------------------------------------------------
// Injected ports
// ---------------------------------------------------------------------------------------------

/** The playback-controller view of the TTS worker. Injectable for tests. */
export interface EnginePort {
  post(message: unknown): void;
  onMessage(handler: (data: unknown) => void): void;
  onError(handler: (error: unknown) => void): void;
  terminate(): void;
}

export interface AudioBufferLike {
  readonly duration: number;
  copyToChannel(source: Float32Array, channel: number): void;
}

export interface AudioSourceLike {
  buffer: AudioBufferLike | null;
  onended: (() => void) | null;
  connect(destination: unknown): void;
  disconnect(): void;
  start(when?: number, offset?: number): void;
  stop(): void;
}

/** The slice of `AudioContext` the controller uses; a fake clock in tests implements the same. */
export interface AudioContextLike {
  readonly currentTime: number;
  readonly state: string;
  readonly destination: unknown;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): AudioSourceLike;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): void | Promise<void>;
}

export interface ControllerSettings {
  sync: SyncSettings;
  local: LocalSettings;
}

/** Settings access (offscreen has no `chrome.storage`; the real port talks to the service worker). */
export interface SettingsPort {
  load(): Promise<ControllerSettings>;
  save(patch: Partial<LocalSettings>): Promise<void> | void;
}

export interface ControllerConfig {
  /** Sentences requested ahead of the playhead (PB-4: current + 2). */
  lookAhead: number;
  /** Silence after headings / between blocks (PB-5). */
  blockGapSeconds: number;
  /** Position heartbeat while playing (PB: 250 ms). */
  heartbeatMs: number;
  /** Shortest sleep between position timers. */
  minTickMs: number;
  /** Interrupts inside this window share one synthesis request (rapid Next / slider drags). */
  requestDelayMs: number;
  modelStatusTimeoutMs: number;
  loadTimeoutMs: number;
  synthesisTimeoutMs: number;
  /** A paused session stops itself after this long. */
  pausedTimeoutMs: number;
}

export const DEFAULT_CONTROLLER_CONFIG: ControllerConfig = {
  lookAhead: 2,
  blockGapSeconds: BLOCK_GAP_SECONDS,
  heartbeatMs: 250,
  minTickMs: 20,
  requestDelayMs: 25,
  modelStatusTimeoutMs: 15_000,
  loadTimeoutMs: 120_000,
  synthesisTimeoutMs: 45_000,
  pausedTimeoutMs: 10 * 60_000,
};

export interface PlaybackControllerDeps {
  /** Where controller events go (the offscreen document posts them to the service worker). */
  emit: (event: OffscreenEvent) => void;
  createEngine?: () => EnginePort;
  createAudioContext?: () => AudioContextLike;
  settings?: SettingsPort;
  now?: () => number;
  /** Called when the 5-minute idle timer fires; the service worker closes the offscreen document. */
  closeOffscreen?: () => void;
  /** Broadcasts options/onboarding download progress to every extension page. */
  broadcast?: (event: ModelDownloadEvent) => void;
  /** Asks the browser to keep the model storage (navigator.storage.persist), best effort. */
  persistStorage?: () => Promise<boolean>;
  /** navigator.onLine, to tell "offline" from other network failures. */
  isOnline?: () => boolean;
  /** Extension URL of `dist/ort/` (with a trailing slash). */
  wasmPaths?: () => string;
  config?: Partial<ControllerConfig>;
  /** TEST_HOOK builds only: one measurement per synthesized sentence (M0 feasibility numbers). */
  onSynthesisStats?: (stats: SynthesisStats) => void;
}

/** TEST_HOOK builds only: synthesis measurement with no page text (ids, device and numbers). */
export interface SynthesisStats {
  device: string;
  dtype?: 'fp32' | 'q8' | 'q4';
  lang: Lang;
  voice: string;
  /** Synthesis seconds inside the worker (look-ahead queueing excluded). */
  wallSeconds: number;
  /** Audio duration of the result. */
  audioSeconds: number;
  /** Real-time factor (wall / audio); below 1 is faster than real time. */
  rtf: number;
  /** True when the model's durations were used instead of character-proportional estimates. */
  timed: boolean;
  /** Offscreen document cross-origin isolation (ORT threads need it). */
  isolated: boolean;
}

const IN_MEMORY_SETTINGS: SettingsPort = {
  async load() {
    return { sync: cloneDefaultSync(), local: { ...DEFAULT_LOCAL_SETTINGS } };
  },
  save() {},
};

function cloneDefaultSync(): SyncSettings {
  return {
    ...DEFAULT_SYNC_SETTINGS,
    voiceByLang: { ...DEFAULT_SYNC_SETTINGS.voiceByLang },
  };
}

/** The scope options/onboarding downloads run under; never a reading session's id. */
const DOWNLOAD_SCOPE = { sessionId: 'ra_download', generationId: 0 } as const;
const CONTROL_SCOPE = { sessionId: 'ra_control', generationId: 0 } as const;

async function defaultPersistStorage(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

function defaultWasmPaths(): string {
  try {
    return chrome.runtime.getURL('ort/');
  } catch {
    return '';
  }
}

/** Wraps the module worker in the small port the controller needs. */
export function createWorkerEnginePort(): EnginePort {
  const worker = new Worker(chrome.runtime.getURL('engine-worker.js'), { type: 'module' });
  const messageHandlers = new Set<(data: unknown) => void>();
  const errorHandlers = new Set<(error: unknown) => void>();
  worker.addEventListener('message', (event: MessageEvent<unknown>) => {
    for (const handler of [...messageHandlers]) handler(event.data);
  });
  worker.addEventListener('error', (event: ErrorEvent) => {
    for (const handler of [...errorHandlers]) handler(event.error ?? event.message);
  });
  return {
    post(message: unknown): void {
      worker.postMessage(message);
    },
    onMessage(handler): void {
      messageHandlers.add(handler);
    },
    onError(handler): void {
      errorHandlers.add(handler);
    },
    terminate(): void {
      messageHandlers.clear();
      errorHandlers.clear();
      worker.terminate();
    },
  };
}

/** The real browser AudioContext, narrowed to `AudioContextLike`. */
export function createBrowserAudioContext(): AudioContextLike {
  return new AudioContext() as unknown as AudioContextLike;
}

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

interface ScheduledSegment {
  index: number;
  textBase: number;
  source: AudioSourceLike;
  words: WordTiming[];
  estimated: boolean;
  /** AudioContext time the sentence starts. */
  startAt: number;
  /** Playable audio duration in seconds. */
  duration: number;
  /** Start of the next segment (audio + PB-5 silence). */
  endAt: number;
  ended: boolean;
  stopped: boolean;
}

export interface ControllerSnapshot {
  state: PlaybackState;
  sessionId: string | null;
  generationId: number | null;
  /** Playhead sentence index. */
  index: number;
  /** Sentence indices with audio scheduled in the AudioContext. */
  scheduled: number[];
  buffered: number[];
  requested: number[];
  autoplay: boolean;
  device: DeviceOption;
  downloadSizeBytes?: number;
}

/** Commands that should ask the content script to resend a lost session (ER-8 / idle close). */
const RESYNC_COMMANDS: ReadonlySet<ContentCommand['type']> = new Set<ContentCommand['type']>([
  'play',
  'resume',
  'seek',
  'nextBlock',
  'prevBlock',
]);

const ONCE_NOTICES: ReadonlySet<NoticeKind> = new Set<NoticeKind>([
  'slowerMode',
  'languageUnsupported',
  'slowDevice',
  'engineReloaded',
  'speedCapped',
]);

function formatMegabytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '';
  const megabytes = Math.ceil(bytes / (1024 * 1024));
  return `${megabytes} MB`;
}

/**
 * Controller. One per offscreen document; one active session at a time (PB-6).
 */
export class PlaybackController {
  private readonly emitEvent: (event: OffscreenEvent) => void;
  private readonly createEngine: () => EnginePort;
  private readonly createAudioContext: () => AudioContextLike;
  private readonly settings: SettingsPort;
  private readonly now: () => number;
  private readonly closeOffscreen: (() => void) | undefined;
  private readonly broadcast: (event: ModelDownloadEvent) => void;
  private readonly persistStorage: () => Promise<boolean>;
  private readonly isOnline: () => boolean;
  /** A download started from the options page / onboarding (not tied to a reading session). */
  private controlDownload: { variant: ModelVariant; loaded: number; total: number } | null = null;
  private readonly controlRate = new RateMeter();
  private readonly workerWaiters = new Set<{
    match: (raw: unknown) => boolean;
    resolve: (raw: unknown) => void;
  }>();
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
  private engineDtype: 'fp32' | 'q8' | 'q4' | undefined;
  /** Machine-local engine settings (backend, variant, learned GPU failure). */
  private local: LocalSettings = { ...DEFAULT_LOCAL_SETTINGS };
  private lastSavedDevice: SettingsDevice | null = null;
  private pendingStatus: {
    promise: Promise<ModelStatusEvent>;
    resolve: (event: ModelStatusEvent) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private pendingClear: { promise: Promise<void>; finish: () => void } | null = null;
  /** Bumped whenever the worker is replaced; stale model-status waits are ignored. */
  private engineEpoch = 0;

  private voices: Record<Lang, string> = {
    en: defaultVoiceFor('en'),
    es: defaultVoiceFor('es'),
  };
  private speed = DEFAULT_SPEED;
  private langOverride: LangOverride = 'auto';

  private buffered = new Map<number, BufferedSentence>();
  private requested = new Set<number>();
  private jobs = new Map<string, JobInfo>();
  private scheduled: ScheduledSegment[] = [];
  private skipped = new Set<number>();

  private ctx: AudioContextLike | null = null;
  private positionTimer: ReturnType<typeof setTimeout> | null = null;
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
  private sessionToken = 0;
  private gpuFallbackUsed = false;
  private workerRecoveryUsed = false;
  private readonly noticesSent = new Set<NoticeKind>();
  private rtfSamples: number[] = [];
  private slowDeviceNotified = false;
  private downloadBytes: number | undefined;
  private disposed = false;
  private lastResyncAt = -Infinity;
  /**
   * The variant the user agreed to download in this offscreen document (retrying a failed download
   * must not re-ask). Consent is per variant: agreeing to the 326 MB WebGPU model is not consent to
   * the 92 MB WASM one that a GPU fallback needs.
   */
  private consentedVariant: ModelVariant | null = null;
  /** The variant the consent prompt currently asks about. */
  private pendingVariant: ModelVariant | null = null;
  /** True while the worker reports download progress for the load in flight. */
  private downloading = false;
  private readonly downloadRate = new RateMeter();

  constructor(deps: PlaybackControllerDeps) {
    this.emitEvent = deps.emit;
    this.createEngine = deps.createEngine ?? createWorkerEnginePort;
    this.createAudioContext = deps.createAudioContext ?? createBrowserAudioContext;
    this.settings = deps.settings ?? IN_MEMORY_SETTINGS;
    this.now = deps.now ?? (() => Date.now());
    this.closeOffscreen = deps.closeOffscreen;
    this.broadcast = deps.broadcast ?? (() => {});
    this.persistStorage = deps.persistStorage ?? defaultPersistStorage;
    this.isOnline = deps.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
    this.wasmPaths = deps.wasmPaths ?? defaultWasmPaths;
    this.config = { ...DEFAULT_CONTROLLER_CONFIG, ...deps.config };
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
      scheduled: this.scheduled.map((segment) => segment.index),
      buffered: [...this.buffered.keys()],
      requested: [...this.requested],
      autoplay: this.machine.autoplay,
      device: this.engineDeviceOption(),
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
        if (command.variant !== undefined && command.variant !== this.pendingVariant) {
          // The user picked the smaller model: remember it so later sessions use it too.
          this.local = { ...this.local, modelVariant: command.variant };
          void this.settings.save({ modelVariant: command.variant });
          this.pendingVariant = command.variant;
        }
        this.consentedVariant = this.pendingVariant;
        this.downloadRate.reset();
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
    this.gpuFallbackUsed = false;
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
    this.applySettings(loaded.sync);
    this.local = loaded.local;
    this.ensureEngine();

    const epoch = this.engineEpoch;
    let status: ModelStatusEvent;
    try {
      status = await this.queryModelStatus();
    } catch {
      // A recovery (GPU fallback / worker restart) replaces the worker while this wait is open;
      // the recovery path already owns the next load.
      if (epoch !== this.engineEpoch) return;
      if (!this.disposed && token === this.sessionToken) {
        this.fail('engine', 'The voice engine did not respond. Press play to try again.');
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
    this.voices = { en: resolveVoice(sync, 'en'), es: resolveVoice(sync, 'es') };
    this.speed = clampSpeed(sync.speed);
    this.langOverride = sync.langOverride;
  }

  private startEngineLoad(): void {
    const scope = this.scope;
    if (scope === null) return;
    this.ensureEngine();
    this.engineReady = false;
    const request = {
      type: 'load',
      sessionId: scope.sessionId,
      generationId: scope.generationId,
      opts: {
        device: this.engineDeviceOption(),
        variant: this.local.modelVariant,
        wasmPaths: this.wasmPaths(),
        ...(this.consentedVariant === null ? {} : { downloadVariant: this.consentedVariant }),
      },
    };
    this.engine?.post(request);
    this.armLoadTimer();
  }

  private engineDeviceOption(): DeviceOption {
    return deviceOption(this.local.backend, this.local.gpuFailed);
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
    if (this.pendingStatus !== null) {
      const pending = this.pendingStatus;
      this.pendingStatus = null;
      clearTimeout(pending.timer);
      pending.reject(new Error('engine replaced'));
    }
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
    this.stopAllSources();
    this.clearQueue();
    this.stopPositionClock();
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

  queryModelStatus(): Promise<ModelStatusEvent> {
    if (this.pendingStatus !== null) return this.pendingStatus.promise;
    this.ensureEngine();
    const engine = this.engine;
    if (engine === null) return Promise.reject(new Error('no engine'));
    const scope = this.scope ?? { sessionId: 'ra_control', generationId: 0 };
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
    }, this.config.modelStatusTimeoutMs);
    this.pendingStatus = {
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
      sessionId: scope.sessionId,
      generationId: scope.generationId,
      device: this.engineDeviceOption(),
      variant: this.local.modelVariant,
    });
    return promise;
  }

  /** Options page: engine/model variant and download status (UI-5). */
  async modelStatus(): Promise<{
    device: 'webgpu' | 'wasm';
    variant: ModelVariant;
    cached: boolean;
    bytes: number;
  }> {
    // The options page may have just changed the backend or variant; never answer from a stale copy.
    if (this.scope === null) await this.reloadLocalSettings();
    const status = await this.queryModelStatus();
    // No session was started just for an options-page query: let the idle timer close the document.
    this.syncLifecycleTimers();
    const device: 'webgpu' | 'wasm' = status.device ?? (status.variant === 'fp32' ? 'webgpu' : 'wasm');
    return { device, variant: status.variant, cached: status.cached, bytes: status.bytes };
  }

  private async reloadLocalSettings(): Promise<void> {
    try {
      this.local = (await this.settings.load()).local;
    } catch {
      // Keep the last known settings.
    }
  }

  // --- download manager (options page / onboarding) ----------------------------------------------

  /** Sends a worker request and waits for the first event `match` accepts. */
  private requestWorker<T>(
    message: Record<string, unknown>,
    match: (raw: unknown) => raw is T,
    timeoutMs = this.config.modelStatusTimeoutMs,
  ): Promise<T> {
    this.ensureEngine();
    const engine = this.engine;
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

  /** What is installed: variants with sizes on disk, cached voices, the pinned revision. */
  async modelInventory(): Promise<ModelInventory> {
    const event = await this.requestWorker<InventoryEvent>(
      { type: 'inventory', ...CONTROL_SCOPE },
      isInventoryEvent,
    );
    this.syncLifecycleTimers();
    return {
      variants: event.variants,
      voices: event.voices,
      voiceBytes: event.voiceBytes,
      revision: KOKORO_REVISION,
      activeDownload: this.controlDownload === null ? null : { ...this.controlDownload },
    };
  }

  /**
   * Starts a download from the options page or onboarding. Returns once it has started; progress,
   * completion, cancellation and errors are broadcast on MODEL_DOWNLOAD_CHANNEL.
   */
  async downloadModel(variant: ModelVariant): Promise<void> {
    if (this.downloading) throw new Error('The voice model is already downloading for the page being read.');
    if (this.controlDownload !== null) {
      if (this.controlDownload.variant === variant) return;
      throw new Error('Another model is downloading. Cancel it first.');
    }
    // Best effort: ask Chrome not to evict hundreds of megabytes under storage pressure.
    await this.persistStorage().catch(() => false);
    this.ensureEngine();
    const engine = this.engine;
    if (engine === null) throw new Error('The voice engine could not start.');
    this.controlDownload = { variant, loaded: 0, total: 0 };
    this.controlRate.reset();
    this.syncLifecycleTimers();
    engine.post({ type: 'download', ...DOWNLOAD_SCOPE, variant });
  }

  cancelModelDownload(): void {
    if (this.controlDownload === null) return;
    this.engine?.post({ type: 'abortDownload', ...DOWNLOAD_SCOPE });
  }

  async deleteVariant(variant: ModelVariant): Promise<void> {
    if (this.controlDownload?.variant === variant) this.cancelModelDownload();
    if (this.scope !== null) this.stopSession();
    await this.requestWorker(
      { type: 'deleteVariant', ...CONTROL_SCOPE, variant },
      isVariantDeletedEvent,
    );
    this.engineReady = false;
    if (this.consentedVariant === variant) this.consentedVariant = null;
    this.syncLifecycleTimers();
  }

  /** System check: WebGPU adapter, isolation/threads, and what the current settings would load. */
  async systemInfo(): Promise<SystemInfo> {
    if (this.scope === null) await this.reloadLocalSettings();
    const event = await this.requestWorker<SystemInfoEvent>(
      { type: 'systemInfo', ...CONTROL_SCOPE, device: this.engineDeviceOption(), variant: this.local.modelVariant },
      isSystemInfoEvent,
    );
    this.syncLifecycleTimers();
    return { gpu: event.gpu, isolated: event.isolated, cores: event.cores, threads: event.threads, plan: event.plan };
  }

  /**
   * The ~5 s benchmark. Refused while reading (it would compete for the engine) and never
   * downloads: an uncached model answers "download it first".
   */
  async benchmark(): Promise<BenchmarkResult['benchmark']> {
    if (this.scope !== null && this.machine.state !== 'finished' && this.machine.state !== 'error') {
      throw new Error('Stop reading first, then run the benchmark.');
    }
    if (this.scope !== null) this.stopSession();
    await this.reloadLocalSettings();
    let event: BenchmarkEvent;
    try {
      event = await this.requestWorker<BenchmarkEvent>(
        {
          type: 'benchmark',
          ...CONTROL_SCOPE,
          device: this.engineDeviceOption(),
          variant: this.local.modelVariant,
          wasmPaths: this.wasmPaths(),
        },
        isBenchmarkEvent,
        this.config.loadTimeoutMs,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/not downloaded/i.test(message)) {
        throw new Error('Download the voice model first, then run the benchmark.', { cause: error });
      }
      throw error;
    } finally {
      this.syncLifecycleTimers();
    }
    // The benchmark left a loaded engine in the worker; the next session reuses it.
    return {
      device: event.device,
      ...(event.dtype === undefined ? {} : { dtype: event.dtype }),
      loadMs: event.loadMs,
      firstMs: event.firstMs,
      audioSeconds: event.audioSeconds,
      wallSeconds: event.wallSeconds,
      rtf: event.rtf,
    };
  }

  /** Worker events for the options/onboarding download; true when consumed. */
  private handleControlDownloadMessage(raw: unknown): boolean {
    const download = this.controlDownload;
    if (download === null || typeof raw !== 'object' || raw === null) return false;
    if ((raw as { sessionId?: unknown }).sessionId !== DOWNLOAD_SCOPE.sessionId) return false;
    const finish = (event: Omit<ModelDownloadEvent, 'channel' | 'variant' | 'loaded' | 'total'>): void => {
      this.controlDownload = null;
      this.broadcast({ channel: MODEL_DOWNLOAD_CHANNEL, variant: download.variant, loaded: download.loaded, total: download.total, ...event });
      this.syncLifecycleTimers();
    };
    if (isDownloadedEvent(raw)) {
      download.loaded = download.total;
      void this.settings.save({ modelDownloaded: true });
      finish({ phase: 'done' });
      return true;
    }
    if (!isEngineWorkerEvent(raw)) return false;
    if (raw.type === 'progress') {
      download.loaded = raw.loaded;
      download.total = raw.total;
      this.controlRate.add(this.now(), raw.loaded);
      const rate = this.controlRate.bytesPerSecond();
      this.broadcast({
        channel: MODEL_DOWNLOAD_CHANNEL,
        variant: download.variant,
        phase: 'downloading',
        loaded: raw.loaded,
        total: raw.total,
        ...(rate === undefined ? {} : { bytesPerSecond: Math.round(rate) }),
      });
      return true;
    }
    if (raw.type === 'error') {
      if (raw.error.code === 'cancelled') {
        finish({ phase: 'cancelled' });
        return true;
      }
      const offline = raw.error.code === 'download-failed' && !this.isOnline();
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

  /** Options page: release the model + voices and reset download state. */
  async clearModel(): Promise<void> {
    if (this.scope !== null) this.stopSession();
    this.ensureEngine();
    const engine = this.engine;
    if (engine === null) return;
    const scope = this.scope ?? { sessionId: 'ra_control', generationId: 0 };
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
      }, this.config.modelStatusTimeoutMs);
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
    this.engineReady = false;
    this.consentedVariant = null;
    await this.settings.save({ modelDownloaded: false });
  }

  // --- engine messages -----------------------------------------------------------------------

  private handleEngineMessage(raw: unknown): void {
    for (const waiter of [...this.workerWaiters]) {
      if (waiter.match(raw)) {
        this.workerWaiters.delete(waiter);
        waiter.resolve(raw);
        return;
      }
    }
    if (this.handleControlDownloadMessage(raw)) return;
    if (isModelStatusEvent(raw)) {
      this.pendingStatus?.resolve(raw);
      return;
    }
    if (isModelClearedEvent(raw)) {
      this.pendingClear?.finish();
      return;
    }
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
    this.engineDtype = event.dtype;
    if (event.device === 'webgpu' || event.device === 'wasm') {
      void this.persistDevice(event.device);
    }
    if (this.scope === null) return;
    this.transition({ type: 'ready' });
    this.requestLookAhead();
  }

  private async persistDevice(device: SettingsDevice): Promise<void> {
    if (this.lastSavedDevice === device) return;
    this.lastSavedDevice = device;
    try {
      await this.settings.save({ lastDevice: device, modelDownloaded: true });
    } catch {
      // Remembering the device must never break playback.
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
    const wall = (this.now() - info.startedAt) / 1000;
    if (!Number.isFinite(wall) || wall < 0) return;
    const ratio = wall / duration;
    this.rtfSamples.push(ratio);
    if (this.rtfSamples.length > 3) this.rtfSamples.shift();
    if (__TEST_HOOK__) {
      // Prefer the worker's own timing: the request-to-result time includes look-ahead queueing.
      const measured =
        synthesisMs !== undefined && Number.isFinite(synthesisMs) && synthesisMs >= 0
          ? synthesisMs / 1000
          : wall;
      this.onSynthesisStats?.({
        device: this.engineDevice,
        ...(this.engineDtype === undefined ? {} : { dtype: this.engineDtype }),
        lang,
        voice: this.voiceFor(lang),
        wallSeconds: measured,
        audioSeconds: duration,
        rtf: measured / duration,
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
      case 'gpu-failure':
        this.fallbackToWasm();
        return;
      case 'download-required':
        // B2: another variant is needed (typically the WASM model after a GPU failure). Ask again
        // with the real size instead of downloading behind the user's back.
        this.clearLoadTimer();
        this.engineReady = false;
        this.pendingVariant = error.variant ?? null;
        if (error.neededBytes !== undefined) this.downloadBytes = error.neededBytes;
        this.transition({ type: 'needDownload', sizeBytes: this.downloadBytes ?? 0 });
        return;
      case 'storage-quota': {
        const needed = formatMegabytes(error.neededBytes ?? this.downloadBytes);
        this.fail(
          'storage',
          needed === ''
            ? 'Not enough storage for the voice model. Free up space and press play to retry.'
            : `Not enough storage for the voice model (${needed} needed). Free up space and press play to retry.`,
        );
        return;
      }
      case 'download-failed':
        this.fail(
          'network',
          this.isOnline()
            ? 'The voice model download failed. Press play to retry.'
            : "You're offline. Connect to the internet and press play to retry.",
        );
        return;
      case 'load-failed':
        this.fail('engine', 'The voice engine could not start. Press play to retry.');
        return;
      case 'synthesis-failed':
        this.fail('engine', 'The voice engine could not generate speech. Press play to retry.');
        return;
      case 'not-implemented':
      case 'voice-mismatch':
      case 'unknown':
      default:
        this.fail('engine', error.message || 'The voice engine failed. Press play to retry.');
        return;
    }
  }

  /** ER-5: reload on WASM once, continue from the current sentence, one-time notice. */
  private fallbackToWasm(): void {
    if (this.scope === null) return;
    const option = this.engineDeviceOption();
    if (option === 'wasm' || this.gpuFallbackUsed) {
      this.fail('engine', 'The voice engine failed. Press play to try again.');
      return;
    }
    if (option === 'webgpu') {
      // WebGPU was forced in settings (troubleshooting): report it instead of silently overriding.
      this.fail('engine', 'WebGPU failed. Set the backend to Auto in Settings to use WASM instead.');
      return;
    }
    this.gpuFallbackUsed = true;
    this.lastSavedDevice = null;
    // Remembered so later sessions start on WASM instead of failing on the GPU again; the options
    // page's "Try WebGPU again" clears it.
    this.local = { ...this.local, gpuFailed: true };
    this.emitNotice('slowerMode');
    void this.settings.save({ gpuFailed: true });
    this.reloadEngine();
  }

  /** ER-8: recreate the worker once, reload from cache and resume the current sentence. */
  private handleEngineCrash(_error: unknown): void {
    if (this.scope === null) {
      this.destroyEngine();
      return;
    }
    if (this.workerRecoveryUsed) {
      this.fail('engine', 'The voice engine stopped responding. Press play to try again.');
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
      this.scheduled.some((segment) => segment.index === index)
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

  /** The requested speed, capped at 2× on WASM (it cannot synthesize 3× in real time; D4). */
  private synthesisSpeed(): number {
    const speed = effectiveSpeed(this.speed, this.engineDevice);
    if (speed < this.speed) this.emitNotice('speedCapped');
    return speed;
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

  private getContext(): AudioContextLike {
    if (this.ctx === null) this.ctx = this.createAudioContext();
    return this.ctx;
  }

  /**
   * Schedules every buffered sentence that follows the playhead, back to back, adding the PB-5
   * silence as scheduling space between blocks. Called after every result so the next sentence is
   * already queued while the current one plays (PB-4).
   */
  private pump(): void {
    if (this.scope === null || this.buffered.size === 0) return;
    const ctx = this.getContext();
    let guard = 0;
    while (guard < this.sentences.length + 2) {
      guard += 1;
      const last = this.scheduled[this.scheduled.length - 1];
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

      const startAt = last === undefined ? Math.max(0, ctx.currentTime) : last.endAt;
      const buffer = ctx.createBuffer(1, entry.audio.length, entry.sampleRate);
      buffer.copyToChannel(entry.audio, 0);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      const gap = blockGap(
        this.sentences[nextIndex],
        this.sentences[nextIndex + 1],
        this.config.blockGapSeconds,
      );
      const segment: ScheduledSegment = {
        index: nextIndex,
        textBase: entry.textBase,
        source,
        words: entry.words,
        estimated: entry.estimated,
        startAt,
        duration: buffer.duration,
        endAt: startAt + buffer.duration + gap,
        ended: false,
        stopped: false,
      };
      source.onended = () => this.handleSegmentEnded(segment);
      this.scheduled.push(segment);
      try {
        source.start(startAt);
      } catch {
        // A closed context rejects new sources; the next session creates a fresh one.
      }
    }

    const hasTarget = this.scheduled.some((segment) => segment.index === this.index);
    if (!hasTarget) return;
    this.transition({ type: 'audioReady' });
    if (this.machine.autoplay) {
      const ctxState = this.getContext().state;
      if (ctxState !== 'running') {
        void this.getContext()
          .resume()
          .catch(() => {
            // Autoplay may be blocked until the next user gesture; the next state event retries.
          });
      }
      this.startPositionClock();
    } else {
      this.emitPosition(this.getContext().currentTime);
    }
  }

  private handleSegmentEnded(segment: ScheduledSegment): void {
    if (segment.ended || segment.stopped) return;
    segment.ended = true;
    const position = this.scheduled.indexOf(segment);
    if (position >= 0) this.scheduled.splice(position, 1);
    if (this.scope === null) return;

    if (segment.index >= this.sentences.length - 1) {
      this.finish();
      return;
    }
    if (this.scheduled.some((candidate) => candidate.index > segment.index)) return;

    // The next sentence is not ready: show buffering instead of a silent gap (ER-6).
    this.index = segment.index + 1;
    this.textBase = 0;
    this.transition({ type: 'audioMissing' });
    this.requestLookAhead();
    this.schedulePositionTick(this.ctx?.currentTime ?? 0);
  }

  private finish(): void {
    if (this.scope === null) return;
    this.stopAllSources();
    this.clearQueue();
    this.sendCancel(this.scope);
    this.transition({ type: 'finish' });
  }

  private stopAllSources(): void {
    const segments = this.scheduled;
    this.scheduled = [];
    for (const segment of segments) {
      segment.stopped = true;
      segment.source.onended = null;
      try {
        segment.source.stop();
      } catch {
        // Already stopped.
      }
      try {
        segment.source.disconnect();
      } catch {
        // Already disconnected.
      }
    }
  }

  private clearQueue(): void {
    this.buffered.clear();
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
    if (playing) {
      if (this.ctx !== null && this.ctx.state !== 'running') {
        void this.ctx.resume().catch(() => {});
      }
    }
    if (emitPosition) this.emitSentencePosition();
    this.deferRequest();
  }

  /** Increments the generation, drops audio and cancels queued/in-flight engine work. */
  private bumpGeneration(): void {
    const scope = this.scope;
    if (scope === null) return;
    this.scope = { sessionId: scope.sessionId, generationId: nextGeneration(scope.generationId) };
    this.stopAllSources();
    this.clearQueue();
    this.stopPositionClock();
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
        this.transition({ type: 'play', audioReady: this.hasAudioForPlayhead() });
        if (this.machine.state === 'playing') this.startPositionClock();
        return;
    }
  }

  private pause(): void {
    const state = this.machine.state;
    if (state !== 'playing' && state !== 'buffering' && state !== 'loadingModel') return;
    if (state === 'playing') this.emitPosition(this.ctx?.currentTime ?? 0);
    this.stopPositionClock();
    if (this.ctx !== null && this.ctx.state !== 'suspended') {
      void this.ctx.suspend().catch(() => {});
    }
    this.transition({ type: 'pause' });
  }

  private resume(): void {
    if (this.machine.state !== 'paused') return;
    const ready = this.hasAudioForPlayhead();
    this.transition({ type: 'resume', audioReady: ready });
    if (!ready) {
      this.requestLookAhead();
      return;
    }
    if (this.ctx !== null && this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {});
    }
    this.startPositionClock();
  }

  private retry(): void {
    this.gpuFallbackUsed = false;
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
    const target = previousBlockTarget(this.sentences, this.index, this.secondsIntoPlayhead());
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
    this.voices = { ...this.voices, [lang]: normalizeVoiceForLang(voice, lang) };
    // VC-3: the new voice starts at the current sentence. After the end it only applies to the
    // next play, which must not be turned into a paused session.
    if (this.isLivePlaybackState()) this.restartAt(this.index, 0, this.machine.autoplay, false);
  }

  private setSpeed(speed: number): void {
    if (this.sentences.length === 0) return;
    this.speed = clampSpeed(speed);
    // SP-2: regenerate the current sentence at the new speed.
    if (this.isLivePlaybackState()) this.restartAt(this.index, 0, this.machine.autoplay, false);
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
    this.requested.delete(index);
    const segment = this.scheduled.find((candidate) => candidate.index === index);
    if (segment !== undefined) {
      segment.stopped = true;
      segment.source.onended = null;
      try {
        segment.source.stop();
        segment.source.disconnect();
      } catch {
        // Already gone.
      }
      this.scheduled = this.scheduled.filter((candidate) => candidate !== segment);
    }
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

  private hasAudioForPlayhead(): boolean {
    return this.scheduled.some((segment) => segment.index === this.index);
  }

  private audibleSegment(now: number): ScheduledSegment | null {
    let audible: ScheduledSegment | null = null;
    for (const segment of this.scheduled) {
      if (segment.startAt <= now + 1e-3) audible = segment;
      else break;
    }
    return audible;
  }

  private secondsIntoPlayhead(): number {
    const ctx = this.ctx;
    if (ctx === null) return 0;
    const now = ctx.currentTime;
    const segment = this.audibleSegment(now) ?? this.scheduled.find((item) => item.index === this.index);
    if (segment === undefined) return 0;
    return Math.max(0, now - segment.startAt);
  }

  private startPositionClock(): void {
    this.schedulePositionTick(this.ctx?.currentTime ?? 0);
  }

  private stopPositionClock(): void {
    if (this.positionTimer !== null) {
      clearTimeout(this.positionTimer);
      this.positionTimer = null;
    }
  }

  /** setTimeout to the next word boundary (or sentence start), with a heartbeat cap (PB position). */
  private schedulePositionTick(now: number): void {
    this.stopPositionClock();
    if (this.machine.state !== 'playing' && this.machine.state !== 'paused') return;

    let wait = this.config.heartbeatMs / 1000;
    for (const segment of this.scheduled) {
      const delta = segment.startAt - now;
      if (delta > 0.001 && delta < wait) wait = delta;
      if (segment.startAt <= now + 1e-3) {
        for (const word of segment.words) {
          const boundary = segment.startAt + word.start - now;
          if (boundary > 0.001 && boundary < wait) {
            wait = boundary;
            break;
          }
        }
      }
    }
    const delay = Math.max(this.config.minTickMs, Math.round(wait * 1000));
    this.positionTimer = setTimeout(() => {
      this.positionTimer = null;
      this.onPositionTick();
    }, delay);
  }

  private onPositionTick(): void {
    if (this.disposed) return;
    if (this.machine.state !== 'playing' && this.machine.state !== 'paused') return;
    const now = this.ctx?.currentTime ?? 0;
    const audible = this.audibleSegment(now);
    if (audible !== null) {
      if (audible.index !== this.index && audible.index > this.index) {
        this.index = audible.index;
        this.textBase = audible.textBase;
        this.requestLookAhead();
      }
      this.emitPosition(now);
    } else if (this.scheduled.length === 0 && this.machine.state === 'playing') {
      this.transition({ type: 'audioMissing' });
    }
    this.schedulePositionTick(now);
  }

  private emitPosition(now: number): void {
    const scope = this.scope;
    if (scope === null) return;
    const segment = this.audibleSegment(now) ?? this.scheduled[0];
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
      if (this.pendingVariant === 'fp32') {
        message.downloadAlternative = { variant: 'q8', bytes: modelBytes('q8') };
      }
    }
    this.emitEvent(message);
  }

  private fail(code: PlaybackError['code'], message: string): void {
    if (this.scope === null) return;
    this.stopAllSources();
    this.clearQueue();
    this.stopPositionClock();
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
   * offscreen document asks the service worker to close it after 5 minutes (frees GPU memory; the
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
      this.controlDownload === null && (state === 'idle' || state === 'finished' || state === 'error');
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
    this.stopAllSources();
    this.clearQueue();
    this.stopPositionClock();
    this.clearLoadTimer();
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    if (this.pausedTimer !== null) clearTimeout(this.pausedTimer);
    this.idleTimer = null;
    this.pausedTimer = null;
    this.destroyEngine();
    if (this.ctx !== null) {
      try {
        void this.ctx.close();
      } catch {
        // Already closed.
      }
      this.ctx = null;
    }
    this.scope = null;
    this.sentences = [];
    this.machine = { ...INITIAL_MACHINE_STATE };
  }
}
