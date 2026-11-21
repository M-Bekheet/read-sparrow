/**
 * The one interface between the playback controller (offscreen) and the TTS implementation
 * (worker). Keep it free of chrome-API and playback concerns: the engine knows nothing about
 * playback state, sessions or the page.
 */

import type { Lang } from '../shared/languages';

export type EngineKind = 'fake' | 'kokoro';

export type EngineDevice = 'webgpu' | 'wasm' | 'none';

export type EngineErrorCode = 'not-implemented' | 'load-failed' | 'synthesis-failed' | 'cancelled' | 'unknown';

export interface EngineError {
  code: EngineErrorCode;
  message: string;
}

export interface EngineProgress {
  /** Bytes downloaded or model files loaded so far. */
  loaded: number;
  /** Total bytes/files expected, or 0 when unknown. */
  total: number;
  /** File currently being fetched, when known. */
  file?: string;
}

export interface LoadOptions {
  /** `auto` lets the engine pick WebGPU when available and fall back to WASM. */
  device: 'auto' | 'webgpu' | 'wasm';
  /** Extension URL of the directory holding the bundled ONNX Runtime assets (ends with `/`). */
  wasmPaths?: string;
  /** Called while the model downloads or initializes. */
  onProgress?: (progress: EngineProgress) => void;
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
  /** Kokoro voice id, e.g. `af_heart`. */
  voice: string;
  /** 0.5 – 2.0. */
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
  /** Loads the model (or fake engine state). Resolves when `synthesize` can be called. */
  load(options: LoadOptions): Promise<void>;
  /** Resolves with PCM plus optional word timings. Serialized by the worker. */
  synthesize(request: SynthesizeRequest): Promise<SynthesisResult>;
  /** Drops queued work and discards the in-flight result when it eventually finishes. */
  cancel(): void;
  /** Releases model memory. Optional; the worker calls it before going idle in later tasks. */
  dispose?(): Promise<void>;
}
