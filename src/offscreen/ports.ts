/**
 * Injected ports, controller configuration, snapshot types and the default browser factories for
 * `PlaybackController`. Pure declarations plus the two thin browser wrappers (worker, AudioContext);
 * `controller.ts` re-exports everything public from here, so importers never need this path.
 */

import type { OffscreenEvent, PlaybackState } from '../shared/messages';
import type { ModelDownloadEvent } from '../shared/control';
import type { Lang } from '../shared/languages';
import {
  DEFAULT_LOCAL_SETTINGS,
  DEFAULT_SYNC_SETTINGS,
  type LocalSettings,
  type SyncSettings,
} from '../shared/settings';
import { BLOCK_GAP_SECONDS } from './plan';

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

export const IN_MEMORY_SETTINGS: SettingsPort = {
  async load() {
    return { sync: cloneDefaultSync(), local: { ...DEFAULT_LOCAL_SETTINGS } };
  },
  save() {},
};

export function cloneDefaultSync(): SyncSettings {
  return {
    ...DEFAULT_SYNC_SETTINGS,
    voiceByLang: { ...DEFAULT_SYNC_SETTINGS.voiceByLang },
  };
}

/** Shown only after every download source failed; the player pairs it with Try again. */
export const DOWNLOAD_FAILED_MESSAGE = "Couldn't download the voice. Check your internet connection, then try again.";
export const OFFLINE_MESSAGE = "You're offline. Connect to the internet, then try again.";

export async function defaultPersistStorage(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

export function defaultWasmPaths(): string {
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
  downloadSizeBytes?: number;
}
