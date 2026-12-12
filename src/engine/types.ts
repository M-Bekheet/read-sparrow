/**
 * The one interface between the playback controller (offscreen) and the TTS implementation
 * (worker). Keep it free of chrome-API and playback concerns: the engine knows nothing about
 * playback state, sessions or the page.
 */

import type { Lang } from '../shared/languages';
import type { ModelVariant } from './download';

export type EngineKind = 'fake' | 'kitten';

export type EngineDevice = 'wasm' | 'none';

export type EngineErrorCode =
  | 'not-implemented'
  | 'load-failed'
  | 'synthesis-failed'
  | 'cancelled'
  /** The requested voice does not belong to the requested language. */
  | 'voice-mismatch'
  /** The model or a voice file could not be downloaded (ER-3). */
  | 'download-failed'
  /** Not enough storage for the model download (ER-4). */
  | 'storage-quota'
  /** The model is not cached and the user has not agreed to download it. */
  | 'download-required'
  | 'unknown';

export interface EngineError {
  code: EngineErrorCode;
  message: string;
  /** For `storage-quota` and `download-required`: bytes the model needs (ER-4). */
  neededBytes?: number;
}

export interface EngineProgress {
  /** Bytes downloaded or model files loaded so far. */
  loaded: number;
  /** Total bytes/files expected, or 0 when unknown. */
  total: number;
  /** File currently being fetched, when known. */
  file?: string;
  /** `download` while fetching model files, `load` while initializing the ONNX sessions. */
  phase?: 'download' | 'load';
  /** Download only: true once the files come from the backup source. */
  backup?: boolean;
}

export interface LoadOptions {
  /** Extension URL of the directory holding the bundled ONNX Runtime assets (ends with `/`). */
  wasmPaths?: string;
  /** Called while the model downloads or initializes. */
  onProgress?: (progress: EngineProgress) => void;
  /** The model to load (default `nano`). Switching to another model disposes the loaded one. */
  variant?: ModelVariant;
  /** Set to the pack the user agreed to download during this load (see `WorkerLoadOptions`). */
  downloadVariant?: ModelVariant;
  /** Language to load up front (default `en`); the other loads on first use. */
  lang?: Lang;
  /** Aborts an in-flight download; staged chunks are kept for a later resume. */
  signal?: AbortSignal;
}

export interface WordTiming {
  /** Start time in seconds relative to the start of the synthesized audio. */
  start: number;
  /** End time in seconds relative to the start of the synthesized audio. */
  end: number;
  /** Character offset into the synthesized text (inclusive). */
  charStart: number;
  /** Character offset into the synthesized text (exclusive). */
  charEnd: number;
}

export interface SynthesizeRequest {
  text: string;
  lang: Lang;
  /** Voice id, e.g. `eleanor`. */
  voice: string;
  /** 0.5 – 3.0. */
  speed: number;
}

export interface SynthesisResult {
  /** Mono PCM at `sampleRate`. */
  audio: Float32Array;
  sampleRate: number;
  /**
   * Word timings when they passed validation. When absent or invalid, the engine omits them and
   * the UI falls back to estimated (character-proportional) timing.
   */
  words?: WordTiming[];
}

export interface TtsEngine {
  readonly kind: EngineKind;
  /** Device the engine is actually running on once loaded (`none` for the fake engine). */
  readonly device?: EngineDevice;
  /** Loads the model (or fake engine state). Resolves when `synthesize` can be called. */
  load(options: LoadOptions): Promise<void>;
  /** Resolves with PCM plus optional word timings. Serialized by the worker. */
  synthesize(request: SynthesizeRequest): Promise<SynthesisResult>;
  /** Drops queued work and discards the in-flight result when it eventually finishes. */
  cancel(): void;
  /** Releases model memory. Optional; the worker calls it before going idle in later tasks. */
  dispose?(): Promise<void>;
}
