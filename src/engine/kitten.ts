/**
 * Kitten TTS 2 engine (KittenML/kitten-tts-2-nano and -mini, Apache-2.0), run with ONNX Runtime's
 * WASM backend on the CPU in both browsers. Nano is one 17 MB int8 ONNX model and one voice archive
 * per language; mini is ONE 83 MB int8 model shared by both languages (same input/output contract)
 * plus one voice archive per language. One engine instance serves one model at a time.
 *
 * Synthesis follows the vendor implementation (kittenml 0.9.8, `kittentts2_tiny/model.py`):
 *   - input ids `[0] + phonemes + [10] + [0]`, at most 350 phonemes per model call;
 *   - style = row `min(tokens - 1, 509)` of the voice's [510, 256] table;
 *   - samples per duration frame = round(samples / Σ durations); the end token's frames (all but
 *     one) are cut, and so are the start pad's frames on every chunk but the first;
 *   - clipped to [-1, 1], ~5 ms linear fades, 0.15 s of silence between chunks.
 * Word timings come from the same `durations` output (token → word map), shifted by the trims.
 *
 * Speed: the model always runs at 1× and the result is time-stretched (WSOLA, `stretch.ts`),
 * because Kitten's own `speed` input loses intelligibility fast. Measured with Whisper-small on a
 * 30-sentence corpus (WER, English / Spanish): model speed 2× 15% / 33%, 3× 33% / 46%; WSOLA from
 * 1× audio at 2× 1.6% / 2.6%, against 1.2% / 1.3% at normal speed.
 *
 * Nothing is loaded from the network as code: the ORT WASM files come from the extension package
 * via `wasmPaths`, and the model files from the Cache API (downloaded with the user's consent).
 */

import * as ort from 'onnxruntime-web/wasm';
import { getVoice, type Lang } from '../shared/languages';
import { clampSpeed } from '../shared/settings';
import { wasmThreadCount } from '../shared/system-check';
import {
  DEFAULT_MODEL_VARIANT,
  DownloadError,
  downloadModel,
  isModelCached,
  missingBytes,
  onnxFile,
  readCachedBytes,
  voicesFile,
  type CacheLike,
  type DownloadProgress,
  type ModelVariant,
} from './download';
import { phonemizeText } from './g2p';
import { readNpz } from './npz';
import { applySpeed } from './stretch';
import { buildTokenChunks, kittenVocab, type Vocab } from './tokenize';
import { SAMPLE_RATE, wordTimingsFromDurations } from './timing';
import type {
  EngineErrorCode,
  EngineProgress,
  LoadOptions,
  SynthesisResult,
  SynthesizeRequest,
  TtsEngine,
  WordTiming,
} from './types';

const STYLE_DIM = 256;
const STYLE_ROWS = 510;
const CHUNK_GAP_SECONDS = 0.15;
const MAX_FADE_SAMPLES = 120;

function engineError(
  code: EngineErrorCode,
  message: string,
  neededBytes?: number,
): Error & { code: EngineErrorCode; neededBytes?: number } {
  return Object.assign(new Error(message), {
    code,
    ...(neededBytes === undefined ? {} : { neededBytes }),
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hasCode(error: unknown): error is Error & { code: EngineErrorCode } {
  return error instanceof Error && typeof (error as Error & { code?: unknown }).code === 'string';
}

/** Cross-origin isolation (COOP/COEP) makes SharedArrayBuffer — and ORT's threads — available. */
function isCrossOriginIsolated(): boolean {
  return typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
}

/** Threads ORT may use; the rule lives in `wasmThreadCount` (shared with the System check). */
export function wasmThreads(isolated: boolean, cores: number): number {
  return wasmThreadCount(isolated, cores);
}

/** One model call's output after the vendor's post-processing. */
export interface ProcessedChunk {
  audio: Float32Array;
  /** Word timings relative to the start of `audio`, or undefined when they failed validation. */
  words: WordTiming[] | undefined;
}

/**
 * Applies the vendor's trims, clipping and fades to one model output and derives its word timings.
 * Pure; exported for tests.
 */
export function processChunk(input: {
  waveform: Float32Array;
  durations: readonly number[];
  tokenWords: readonly number[];
  words: readonly { charStart: number; charEnd: number }[];
  keepStart: boolean;
}): ProcessedChunk {
  const { waveform, durations } = input;
  const totalFrames = durations.reduce((sum, value) => sum + value, 0);
  const samplesPerFrame = Math.max(1, Math.round(waveform.length / Math.max(totalFrames, 1)));
  const first = durations[0] ?? 0;
  const last = durations[durations.length - 1] ?? 0;
  let lead = input.keepStart ? 0 : Math.max(0, first - 1) * samplesPerFrame;
  let trail = Math.max(0, last - 1) * samplesPerFrame;
  if (lead + trail + samplesPerFrame >= waveform.length) {
    lead = 0;
    trail = 0;
  }
  const audio = waveform.slice(lead, waveform.length - trail);
  for (let index = 0; index < audio.length; index += 1) {
    const sample = audio[index] as number;
    if (sample > 1) audio[index] = 1;
    else if (sample < -1) audio[index] = -1;
  }
  const fade = Math.min(MAX_FADE_SAMPLES, Math.floor(audio.length / 8));
  if (fade > 1) {
    for (let index = 0; index < fade; index += 1) {
      const gain = index / (fade - 1);
      audio[index] = (audio[index] as number) * gain;
      const tail = audio.length - 1 - index;
      audio[tail] = (audio[tail] as number) * gain;
    }
  }

  const timings = wordTimingsFromDurations({
    durations,
    frameSeconds: samplesPerFrame / SAMPLE_RATE,
    tokenWords: input.tokenWords,
    words: input.words,
    sampleCount: waveform.length,
    sampleRate: SAMPLE_RATE,
  });
  const shift = lead / SAMPLE_RATE;
  const duration = audio.length / SAMPLE_RATE;
  const words = timings?.map((word) => ({
    ...word,
    start: Math.min(duration, Math.max(0, word.start - shift)),
    end: Math.min(duration, Math.max(0, word.end - shift)),
  }));
  return { audio, words };
}

/** Joins chunk outputs with the vendor's silence gap, offsetting their word timings. */
export function joinChunks(chunks: readonly ProcessedChunk[]): SynthesisResult {
  const gap = Math.round(CHUNK_GAP_SECONDS * SAMPLE_RATE);
  const total = chunks.reduce((sum, chunk) => sum + chunk.audio.length, 0) + gap * Math.max(0, chunks.length - 1);
  const audio = new Float32Array(Math.max(1, total));
  const words: WordTiming[] = [];
  let timingsValid = chunks.length > 0;
  let offset = 0;
  for (const [index, chunk] of chunks.entries()) {
    if (index > 0) offset += gap;
    audio.set(chunk.audio, offset);
    if (chunk.words === undefined) timingsValid = false;
    else if (timingsValid) {
      const seconds = offset / SAMPLE_RATE;
      for (const word of chunk.words) {
        words.push({
          ...word,
          start: Math.round((word.start + seconds) * 1000) / 1000,
          end: Math.round((word.end + seconds) * 1000) / 1000,
        });
      }
    }
    offset += chunk.audio.length;
  }
  return {
    audio,
    sampleRate: SAMPLE_RATE,
    ...(timingsValid && words.length > 0 ? { words } : {}),
  };
}

function tensorNumbers(tensor: ort.Tensor | undefined): number[] | undefined {
  if (tensor === undefined) return undefined;
  const data = tensor.data;
  if (data instanceof BigInt64Array) return Array.from(data, (value) => Number(value));
  if (data instanceof Float32Array || data instanceof Int32Array || data instanceof Float64Array) {
    return Array.from(data);
  }
  return undefined;
}

export interface KittenEngineOptions {
  /** Test seam: override the cache the model files are read from. */
  cache?: CacheLike;
  /**
   * Downloads the pack. The worker passes its single shared download (`pack-download.ts`), so a
   * reading session and the options page never download at the same time.
   */
  downloadPack?: (
    variant: ModelVariant,
    signal: AbortSignal | undefined,
    onProgress: (progress: DownloadProgress) => void,
  ) => Promise<void>;
}

interface LanguageModel {
  session: ort.InferenceSession;
  voices: Map<string, Float32Array>;
  /** False for mini's shared session: it belongs to the engine, not to one language. */
  ownsSession: boolean;
}

export class KittenEngine implements TtsEngine {
  readonly kind = 'kitten';
  private readonly models = new Map<Lang, LanguageModel>();
  private readonly vocab: Vocab = kittenVocab();
  private readonly cache: CacheLike | undefined;
  private readonly downloadPack: NonNullable<KittenEngineOptions['downloadPack']>;
  private readonly loadingLangs = new Map<Lang, Promise<LanguageModel>>();
  private sharedLoading: Promise<ort.InferenceSession> | null = null;
  private activeVariant: ModelVariant = DEFAULT_MODEL_VARIANT;
  /** Mini only: the one session both languages run on, created by `load()`. */
  private sharedSession: ort.InferenceSession | null = null;
  /** Bumped by `dispose()`, so a session created meanwhile is released instead of adopted. */
  private epoch = 0;
  private loaded = false;
  private cancelled = false;
  private onProgress: ((progress: EngineProgress) => void) | null = null;

  constructor(options: KittenEngineOptions = {}) {
    this.cache = options.cache;
    this.downloadPack =
      options.downloadPack ??
      ((variant, signal, onProgress) =>
        downloadModel(variant, {
          ...(this.cache === undefined ? {} : { cache: this.cache }),
          ...(signal === undefined ? {} : { signal }),
          onProgress,
        }));
  }

  get device(): 'wasm' | 'none' {
    return this.loaded ? 'wasm' : 'none';
  }

  async load(options: LoadOptions): Promise<void> {
    const variant = options.variant ?? DEFAULT_MODEL_VARIANT;
    // One model at a time: a different one replaces the loaded one (its sessions are released).
    if (this.loaded && this.activeVariant !== variant) await this.dispose();
    this.activeVariant = variant;
    this.onProgress = options.onProgress ?? null;
    this.cancelled = false;
    const wasm = ort.env.wasm;
    if (options.wasmPaths !== undefined && options.wasmPaths !== '') wasm.wasmPaths = options.wasmPaths;
    const isolated = isCrossOriginIsolated();
    wasm.numThreads = wasmThreads(isolated, navigator.hardwareConcurrency ?? 2);
    if (__TEST_HOOK__) {
      (globalThis as Record<string, unknown>)['__kittenEngineDebug'] = { isolated, numThreads: wasm.numThreads };
    }

    try {
      await this.ensureFiles(options, variant);
      if (variant === 'mini') {
        this.report({ loaded: 0, total: 1, file: 'model', phase: 'load' });
        await this.ensureSharedSession();
      }
      // Only the language the session starts in; the other one is created on first use
      // (`synthesize`), so a monolingual session never pays for its session or its RAM
      // (mini: its voices only, the session is shared).
      const initialLang = options.lang ?? 'en';
      this.report({ loaded: 0, total: 1, file: 'model', phase: 'load' });
      await this.ensureLanguage(initialLang);
      this.report({ loaded: 1, total: 1, file: onnxFile(initialLang, variant).path, phase: 'load' });
      this.loaded = true;
    } catch (error) {
      await this.dispose();
      // DownloadError also has a string `code`; map it before the engine-error passthrough.
      if (error instanceof DownloadError) throw await this.downloadFailure(error);
      if (hasCode(error)) throw error;
      throw engineError('load-failed', `Could not load the voice model: ${messageOf(error)}`);
    }
  }

  private async downloadFailure(error: DownloadError): Promise<Error> {
    switch (error.code) {
      case 'quota':
        return engineError('storage-quota', error.message, error.neededBytes);
      case 'missing':
      case 'size':
      case 'integrity':
        // A cached file vanished or no longer matches its pinned SHA-256 (it was deleted): the
        // user is asked to download what is missing again.
        return engineError('download-required', error.message, await missingBytes(this.activeVariant, this.cache));
      default:
        return engineError('download-failed', error.message);
    }
  }

  /** Downloads the pack when the user agreed to it; otherwise asks for consent. */
  private async ensureFiles(options: LoadOptions, variant: ModelVariant): Promise<void> {
    if (await isModelCached(variant, this.cache)) return;
    if (options.downloadVariant !== variant) {
      throw engineError('download-required', 'The voice model is not downloaded yet', await missingBytes(variant, this.cache));
    }
    try {
      await this.downloadPack(variant, options.signal, (progress) =>
        this.report({
          loaded: progress.loaded,
          total: progress.total,
          ...(progress.file === undefined ? {} : { file: progress.file }),
          ...(progress.backup === true ? { backup: true } : {}),
          phase: 'download',
        }),
      );
    } catch (error) {
      if (options.signal?.aborted === true) throw engineError('cancelled', 'Download cancelled');
      throw error;
    }
  }

  /** One load per language: concurrent callers share the promise, so no duplicate ORT session. */
  private ensureLanguage(lang: Lang): Promise<LanguageModel> {
    const ready = this.models.get(lang);
    if (ready !== undefined) return Promise.resolve(ready);
    const pending = this.loadingLangs.get(lang);
    if (pending !== undefined) return pending;
    const task = this.loadLanguage(lang)
      .then(async (model) => {
        if (this.loadingLangs.get(lang) !== task) {
          // dispose() ran while this was loading: nobody owns the session any more.
          if (model.ownsSession) await model.session.release().catch(() => {});
          throw engineError('cancelled', 'Engine disposed while loading');
        }
        this.models.set(lang, model);
        return model;
      })
      .finally(() => {
        if (this.loadingLangs.get(lang) === task) this.loadingLangs.delete(lang);
      });
    this.loadingLangs.set(lang, task);
    return task;
  }

  /** Mini: creates the one session (idempotent; concurrent callers share the work). */
  private ensureSharedSession(): Promise<ort.InferenceSession> {
    if (this.sharedSession !== null) return Promise.resolve(this.sharedSession);
    this.sharedLoading ??= this.createSharedSession().finally(() => {
      this.sharedLoading = null;
    });
    return this.sharedLoading;
  }

  private async createSharedSession(): Promise<ort.InferenceSession> {
    const epoch = this.epoch;
    const session = await createSession(await readCachedBytes(onnxFile('en', 'mini'), this.cache));
    if (epoch !== this.epoch) {
      await session.release().catch(() => {});
      throw engineError('cancelled', 'Engine disposed while loading');
    }
    this.sharedSession = session;
    return session;
  }

  private async loadLanguage(lang: Lang): Promise<LanguageModel> {
    const variant = this.activeVariant;
    const shared = variant === 'mini';
    const [modelBytesBuffer, voicesBuffer] = await Promise.all([
      shared ? Promise.resolve(null) : readCachedBytes(onnxFile(lang, variant), this.cache),
      readCachedBytes(voicesFile(lang, variant), this.cache),
    ]);
    const voices = new Map<string, Float32Array>();
    for (const [name, array] of readNpz(voicesBuffer)) {
      if (array.shape.length !== 2 || array.shape[0] !== STYLE_ROWS || array.shape[1] !== STYLE_DIM) {
        throw new Error(`Voice ${name} has an unexpected shape ${array.shape.join('×')}`);
      }
      voices.set(name, array.data);
    }
    if (modelBytesBuffer === null) return { session: await this.ensureSharedSession(), voices, ownsSession: false };
    return { session: await createSession(modelBytesBuffer), voices, ownsSession: true };
  }

  private report(progress: EngineProgress): void {
    try {
      this.onProgress?.(progress);
    } catch {
      // A failing progress listener must not break loading.
    }
  }

  async synthesize(request: SynthesizeRequest): Promise<SynthesisResult> {
    if (!this.loaded) throw engineError('load-failed', 'The voice model is not loaded');
    let model = this.models.get(request.lang);
    if (model === undefined) {
      try {
        model = await this.ensureLanguage(request.lang);
      } catch (error) {
        if (hasCode(error)) throw error;
        throw engineError('load-failed', `Could not load the voice model: ${messageOf(error)}`);
      }
      if (!this.loaded) throw engineError('cancelled', 'Engine disposed while loading');
    }
    assertVoiceForLang(request.voice, request.lang, this.activeVariant);
    const voice = model.voices.get(request.voice);
    if (voice === undefined) throw engineError('voice-mismatch', `Voice "${request.voice}" is not in the model`);
    const speed = clampSpeed(request.speed);
    this.cancelled = false;
    try {
      const phonemes = await phonemizeText(request.text, request.lang);
      const chunks = buildTokenChunks(phonemes.phonemes, phonemes.charToWord, this.vocab);
      const processed: ProcessedChunk[] = [];
      for (const [index, chunk] of chunks.entries()) {
        if (this.cancelled) throw engineError('cancelled', 'Synthesis cancelled');
        const tokenCount = chunk.inputIds.length;
        const row = Math.min(tokenCount - 1, STYLE_ROWS - 1);
        const output = await model.session.run({
          input_ids: new ort.Tensor('int64', BigInt64Array.from(chunk.inputIds, (id) => BigInt(id)), [1, tokenCount]),
          style: new ort.Tensor('float32', voice.slice(row * STYLE_DIM, (row + 1) * STYLE_DIM), [1, STYLE_DIM]),
          speed: new ort.Tensor('float32', Float32Array.of(1), [1]),
        });
        const waveform = output['waveform']?.data;
        if (!(waveform instanceof Float32Array)) throw engineError('synthesis-failed', 'Model returned no waveform');
        const durations = tensorNumbers(output['durations']);
        processed.push(
          durations !== undefined && durations.length === tokenCount
            ? processChunk({
                waveform,
                durations,
                tokenWords: chunk.tokenWords,
                words: phonemes.words,
                keepStart: index === 0,
              })
            : { audio: waveform.slice(), words: undefined },
        );
      }
      if (processed.length === 0) {
        return { audio: new Float32Array(Math.round(0.1 * SAMPLE_RATE)), sampleRate: SAMPLE_RATE };
      }
      return applySpeed(joinChunks(processed), speed);
    } catch (error) {
      if (this.cancelled) throw engineError('cancelled', 'Synthesis cancelled');
      if (hasCode(error)) throw error;
      throw engineError('synthesis-failed', messageOf(error));
    }
  }

  cancel(): void {
    this.cancelled = true;
  }

  async dispose(): Promise<void> {
    this.loaded = false;
    this.epoch += 1;
    this.loadingLangs.clear();
    // Mini's languages share one session: release each distinct session once.
    const sessions = new Set<ort.InferenceSession>([...this.models.values()].map((model) => model.session));
    if (this.sharedSession !== null) sessions.add(this.sharedSession);
    this.models.clear();
    this.sharedSession = null;
    this.sharedLoading = null;
    for (const session of sessions) {
      try {
        await session.release();
      } catch {
        // Releasing is best effort.
      }
    }
  }
}

/**
 * Rejects voices that do not belong to the requested language (or that do not exist). A Spanish
 * voice reading English (and the reverse) is the main quality failure mode, so this is enforced in
 * the engine rather than only in the picker UI.
 */
export function assertVoiceForLang(voiceId: string, lang: Lang, variant: ModelVariant = DEFAULT_MODEL_VARIANT): void {
  const info = getVoice(voiceId, variant, lang);
  if (info !== undefined) return;
  const other = getVoice(voiceId, variant);
  if (other === undefined) throw engineError('voice-mismatch', `Unknown voice "${voiceId}"`);
  throw engineError('voice-mismatch', `Voice "${voiceId}" is ${other.lang}, not ${lang}`);
}

function createSession(bytes: ArrayBuffer): Promise<ort.InferenceSession> {
  return ort.InferenceSession.create(new Uint8Array(bytes), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
}
