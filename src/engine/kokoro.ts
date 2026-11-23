/**
 * Kokoro-82M engine.
 *
 * Loads the timestamped ONNX export through `@huggingface/transformers` (`StyleTextToSpeech2Model`
 * + `AutoTokenizer`), phonemizes with our own English/Spanish front-ends, runs the model with the
 * voice style vector and returns PCM plus word timings derived from the model's `durations` output.
 *
 * Device policy (AGENTS.md): WebGPU → fp32, otherwise (or on any GPU failure) WASM → q8
 * (`model_quantized.onnx`). Nothing is loaded from the network as code: the ORT WASM files come
 * from the extension package via `wasmPaths`.
 */

import { AutoTokenizer, StyleTextToSpeech2Model, Tensor, env } from '@huggingface/transformers';
import { getVoice, type Lang } from '../shared/languages';
import { isWebGpuAvailable } from './device';
import {
  fallbackPlan,
  needsGpuProbe,
  planModel,
  type DeviceOption,
  type ModelPlan,
  type VariantPreference,
} from '../shared/model-plan';
import { GpuFailure } from './errors';
import { phonemizeText } from './g2p';
import {
  KOKORO_REPO,
  KOKORO_REVISION,
  DownloadError,
  clearModel,
  downloadModel,
  ensureVoice,
  isModelCached,
  modelBytes,
  dtypeForVariant,
  modelVariantForDevice,
  readCachedText,
  readVoice,
  type CacheLike,
  type ModelVariant,
} from './download';
import { buildTokenChunks, MAX_PHONEME_TOKENS, vocabFromTokenizerJson, type Vocab } from './tokenize';
import { KOKORO_SAMPLE_RATE, wordTimingsFromDurations } from './timing';
import type {
  EngineDevice,
  EngineErrorCode,
  EngineProgress,
  LoadOptions,
  SynthesisResult,
  SynthesizeRequest,
  TtsEngine,
} from './types';

function engineError(
  code: EngineErrorCode,
  message: string,
  neededBytes?: number,
  variant?: ModelVariant,
): Error & { code: EngineErrorCode; neededBytes?: number; variant?: ModelVariant } {
  return Object.assign(new Error(message), {
    code,
    ...(neededBytes === undefined ? {} : { neededBytes }),
    ...(variant === undefined ? {} : { variant }),
  });
}

/** A load that must stop rather than fall back (consent needed, or the user cancelled). */
function isTerminalLoadError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'download-required' || code === 'cancelled';
}

/** Cross-origin isolation (COOP/COEP) makes SharedArrayBuffer — and ORT's threads — available. */
function isCrossOriginIsolated(): boolean {
  return typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
}

/** The model object as we use it (the transformers.js typings do not describe this call). */
interface SpeechModel {
  (inputs: Record<string, Tensor>): Promise<{ waveform?: Tensor; durations?: Tensor }>;
  dispose?: () => Promise<void>;
}

const STYLE_DIM = 256;
const MAX_STYLE_ROW = 509;

function readTensorNumberArray(tensor: Tensor | undefined): number[] | undefined {
  if (tensor === undefined) return undefined;
  const data = tensor.data;
  if (data instanceof Float32Array || data instanceof Float64Array) return Array.from(data);
  if (data instanceof Int32Array) return Array.from(data);
  if (data instanceof BigInt64Array) return Array.from(data, (value) => Number(value));
  return undefined;
}

function concatAudio(parts: readonly Float32Array[]): Float32Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const audio = new Float32Array(length);
  let offset = 0;
  for (const part of parts) {
    audio.set(part, offset);
    offset += part.length;
  }
  return audio;
}

function silence(seconds: number): Float32Array {
  return new Float32Array(Math.max(1, Math.round(seconds * KOKORO_SAMPLE_RATE)));
}

export interface KokoroEngineOptions {
  /** Test seam: override the cache used by the downloader. */
  cache?: CacheLike;
}

export class KokoroEngine implements TtsEngine {
  readonly kind = 'kokoro';
  private model: SpeechModel | null = null;
  private vocab: Vocab | null = null;
  private deviceName: EngineDevice = 'none';
  private dtypeName: 'fp32' | 'q8' | 'q4' | null = null;
  private cancelled = false;
  private onProgress: ((progress: EngineProgress) => void) | null = null;
  private downloadVariant: ModelVariant | undefined;
  private signal: AbortSignal | undefined;
  private readonly voiceData = new Map<string, Float32Array>();
  private readonly cache: CacheLike | undefined;

  constructor(options: KokoroEngineOptions = {}) {
    this.cache = options.cache;
  }

  get device(): EngineDevice {
    return this.deviceName;
  }

  get dtype(): 'fp32' | 'q8' | 'q4' | undefined {
    return this.dtypeName ?? undefined;
  }

  async load(options: LoadOptions): Promise<void> {
    this.onProgress = options.onProgress ?? null;
    this.downloadVariant = options.downloadVariant;
    this.signal = options.signal;
    this.cancelled = false;
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    env.useBrowserCache = true;
    const wasm = env.backends.onnx.wasm;
    if (wasm !== undefined) {
      if (options.wasmPaths !== undefined && options.wasmPaths !== '') {
        wasm.wasmPaths = options.wasmPaths;
      }
      // ORT can only use its thread pool when SharedArrayBuffer is available, which requires the
      // offscreen document to be cross-origin isolated (COOP/COEP manifest keys). Leave one core
      // for the audio/renderer side and cap at 4, matching the WASM benchmark range (ER-6).
      const cores = navigator.hardwareConcurrency ?? 2;
      wasm.numThreads = isCrossOriginIsolated() ? Math.max(1, Math.min(4, cores - 1)) : 1;
      if (__TEST_HOOK__) {
        (globalThis as Record<string, unknown>)['__kokoroEngineDebug'] = {
          isolated: isCrossOriginIsolated(),
          numThreads: wasm.numThreads,
          cores,
        };
      }
    }

    const variantPref = options.variant ?? 'auto';
    const plan = await resolveModelPlan(options.device, variantPref);
    let lastGpuError: unknown;
    if (plan.device === 'webgpu') {
      try {
        await this.loadModel('webgpu', plan.variant);
        return;
      } catch (error) {
        await this.releaseModel();
        // Never fall back to WASM to dodge a consent prompt or a cancel: the WASM variant is a
        // different (also large) download the user has not agreed to.
        if (isTerminalLoadError(error)) {
          this.deviceName = 'none';
          throw error;
        }
        lastGpuError = error;
      }
    }
    const wasmVariant =
      plan.device === 'wasm' ? plan.variant : fallbackPlan(variantPref, modelVariantForDevice('wasm')).variant;
    try {
      await this.loadModel('wasm', wasmVariant);
    } catch (error) {
      await this.releaseModel();
      this.deviceName = 'none';
      if (isTerminalLoadError(error)) throw error;
      // A download/storage failure on the fallback is the actionable error; keep its typed code.
      if (error instanceof DownloadError) throw this.wrapLoadError(error);
      if (lastGpuError !== undefined) {
        throw engineError(
          'load-failed',
          `Could not load Kokoro on WebGPU or WASM: ${messageOf(error)} (GPU: ${messageOf(lastGpuError)})`,
        );
      }
      throw this.wrapLoadError(error);
    }
  }

  private wrapLoadError(error: unknown): Error {
    if (error instanceof DownloadError) {
      if (error.code === 'quota') {
        return engineError('storage-quota', error.message, error.neededBytes);
      }
      return engineError('download-failed', error.message);
    }
    return engineError('load-failed', messageOf(error));
  }

  private async loadModel(device: 'webgpu' | 'wasm', variant: ModelVariant): Promise<void> {
    await this.prepareFiles(variant);
    this.report({ loaded: 1, total: 3, file: 'tokenizer', phase: 'load' });
    // Loading the tokenizer through transformers.js validates tokenizer.json/tokenizer_config.json
    // (and keeps the cache keys warm); the vocabulary itself is read from the cached JSON so we
    // own the character→id mapping.
    await AutoTokenizer.from_pretrained(KOKORO_REPO, { revision: KOKORO_REVISION });
    const tokenizerJson: unknown = JSON.parse(await readCachedText('tokenizer.json', this.cache));
    const vocab = vocabFromTokenizerJson(tokenizerJson);
    if (vocab.byChar.size === 0) throw engineError('load-failed', 'Kokoro tokenizer vocabulary is empty');

    this.report({ loaded: 2, total: 3, file: 'model.onnx', phase: 'load' });
    const model = (await StyleTextToSpeech2Model.from_pretrained(KOKORO_REPO, {
      revision: KOKORO_REVISION,
      device,
      dtype: dtypeForVariant(variant),
    })) as unknown as SpeechModel;

    this.vocab = vocab;
    this.model = model;
    // Record what actually loaded: the WASM path is q8 by default but a `WASM_VARIANT` build can
    // use another variant, and diagnostics must not claim q8 in that case.
    this.deviceName = device;
    this.dtypeName = dtypeForVariant(variant);
    this.report({ loaded: 3, total: 3, file: 'model.onnx', phase: 'load' });
  }

  /** Downloads the variant if needed; reports progress for both the files and the load phases. */
  private async prepareFiles(variant: ModelVariant): Promise<void> {
    if (await isModelCached(variant, this.cache)) return;
    if (variant !== this.downloadVariant) {
      throw engineError(
        'download-required',
        `The ${variant} model is not downloaded yet`,
        modelBytes(variant),
        variant,
      );
    }
    try {
      await this.downloadVariantFiles(variant);
    } catch (error) {
      if (this.signal?.aborted === true) throw engineError('cancelled', 'Download cancelled');
      throw error;
    }
  }

  private async downloadVariantFiles(variant: ModelVariant): Promise<void> {
    await downloadModel(variant, {
      ...(this.cache === undefined ? {} : { cache: this.cache }),
      ...(this.signal === undefined ? {} : { signal: this.signal }),
      onProgress: (progress) =>
        this.report({
          loaded: progress.loaded,
          total: progress.total,
          ...(progress.file === undefined ? {} : { file: progress.file }),
          phase: 'download',
        }),
    });
  }

  private report(progress: EngineProgress): void {
    try {
      this.onProgress?.(progress);
    } catch {
      // A failing progress listener must not break loading.
    }
  }

  private async getVoice(voiceId: string): Promise<Float32Array> {
    const cached = this.voiceData.get(voiceId);
    if (cached !== undefined) return cached;
    let data = await readVoice(voiceId, this.cache);
    if (data === undefined) {
      try {
        await ensureVoice(voiceId, {
          ...(this.cache === undefined ? {} : { cache: this.cache }),
          onProgress: (progress) =>
            this.report({
              loaded: progress.loaded,
              total: progress.total,
              file: `voices/${voiceId}.bin`,
              phase: 'download',
            }),
        });
      } catch (error) {
        if (error instanceof DownloadError && error.code === 'quota') {
          throw engineError('storage-quota', error.message, error.neededBytes);
        }
        throw engineError('download-failed', `Could not download voice ${voiceId}: ${messageOf(error)}`);
      }
      data = await readVoice(voiceId, this.cache);
    }
    if (data === undefined) throw engineError('download-failed', `Voice ${voiceId} is not available`);
    this.voiceData.set(voiceId, data);
    return data;
  }

  async synthesize(request: SynthesizeRequest): Promise<SynthesisResult> {
    if (this.model === null || this.vocab === null || this.deviceName === 'none') {
      throw engineError('load-failed', 'Kokoro engine is not loaded');
    }
    this.assertVoice(request.voice, request.lang);
    const speed = clampSpeed(request.speed);
    this.cancelled = false;

    let result: SynthesisResult;
    try {
      const voice = await this.getVoice(request.voice);
      const phonemes = await phonemizeText(request.text, request.lang, request.voice);
      result = await this.runModel(phonemes, voice, speed);
    } catch (error) {
      if (this.cancelled) throw engineError('cancelled', 'Synthesis cancelled');
      if (hasCode(error)) throw error;
      if (this.deviceName === 'webgpu') throw new GpuFailure(messageOf(error), { cause: error });
      throw engineError('synthesis-failed', messageOf(error));
    }
    return result;
  }

  private assertVoice(voiceId: string, lang: Lang): void {
    assertVoiceForLang(voiceId, lang);
  }

  private async runModel(
    phonemes: { phonemes: string; charToWord: number[]; words: { charStart: number; charEnd: number }[] },
    voice: Float32Array,
    speed: number,
  ): Promise<SynthesisResult> {
    const model = this.model as SpeechModel;
    const vocab = this.vocab as Vocab;
    const chunks = buildTokenChunks(phonemes.phonemes, phonemes.charToWord, vocab, MAX_PHONEME_TOKENS);
    if (chunks.length === 0) {
      return { audio: silence(0.1), sampleRate: KOKORO_SAMPLE_RATE };
    }

    const audioParts: Float32Array[] = [];
    const durations: number[] = [];
    const tokenWords: number[] = [];
    let timingsPossible = true;

    for (const chunk of chunks) {
      if (this.cancelled) throw engineError('cancelled', 'Synthesis cancelled');
      const tokenCount = chunk.inputIds.length;
      const styleRow = Math.min(Math.max(tokenCount - 2, 0), MAX_STYLE_ROW);
      const styleData = voice.slice(styleRow * STYLE_DIM, styleRow * STYLE_DIM + STYLE_DIM);
      const inputIds = new Tensor(
        'int64',
        BigInt64Array.from(chunk.inputIds, (id) => BigInt(id)),
        [1, tokenCount],
      );
      const style = new Tensor('float32', styleData, [1, STYLE_DIM]);
      const speedTensor = new Tensor('float32', Float32Array.of(speed), [1]);
      const output = await model({ input_ids: inputIds, style, speed: speedTensor });
      const waveform = output.waveform;
      if (waveform === undefined || !(waveform.data instanceof Float32Array)) {
        throw engineError('synthesis-failed', 'Model returned no waveform');
      }
      audioParts.push(waveform.data);
      if (timingsPossible) {
        const chunkDurations = readTensorNumberArray(output.durations);
        if (chunkDurations === undefined || chunkDurations.length !== tokenCount) {
          timingsPossible = false;
        } else {
          durations.push(...chunkDurations);
          tokenWords.push(...chunk.tokenWords);
        }
      }
    }

    const audio = concatAudio(audioParts);
    if (!timingsPossible) {
      return { audio, sampleRate: KOKORO_SAMPLE_RATE };
    }
    const words = wordTimingsFromDurations({
      durations,
      tokenWords,
      words: phonemes.words,
      sampleCount: audio.length,
      sampleRate: KOKORO_SAMPLE_RATE,
    });
    return {
      audio,
      sampleRate: KOKORO_SAMPLE_RATE,
      ...(words === undefined ? {} : { words }),
    };
  }

  cancel(): void {
    this.cancelled = true;
  }

  async dispose(): Promise<void> {
    await this.releaseModel();
    this.deviceName = 'none';
    this.dtypeName = null;
  }

  private async releaseModel(): Promise<void> {
    const model = this.model;
    this.model = null;
    this.vocab = null;
    this.voiceData.clear();
    if (model?.dispose !== undefined) {
      try {
        await model.dispose();
      } catch {
        // Disposing is best effort; the controller may be reloading on another device.
      }
    }
  }
}

/**
 * Rejects voices that do not belong to the requested language (or that do not exist). Spanish
 * voices reading English and the reverse are the main quality failure mode, so this is enforced in
 * the engine rather than only in the picker UI.
 */
export function assertVoiceForLang(voiceId: string, lang: Lang): void {
  const info = getVoice(voiceId);
  if (info === undefined) {
    throw engineError('voice-mismatch', `Unknown voice "${voiceId}"`);
  }
  if (info.lang !== lang) {
    throw engineError('voice-mismatch', `Voice "${voiceId}" is ${info.lang}, not ${lang}`);
  }
}

function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1;
  return Math.min(2, Math.max(0.5, Math.round(speed * 10) / 10));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hasCode(error: unknown): error is Error & { code: EngineErrorCode } {
  return (
    error instanceof Error &&
    typeof (error as Error & { code?: unknown }).code === 'string' &&
    (error as Error & { code?: string }).code !== undefined
  );
}

/**
 * Resolves the backend and model file for a device option and variant preference. Probes the GPU
 * only when the answer depends on it.
 */
export async function resolveModelPlan(
  device: DeviceOption,
  variant: VariantPreference,
): Promise<ModelPlan> {
  const gpuAvailable = needsGpuProbe(device, variant) && (await isWebGpuAvailable());
  return planModel({ device, variant, gpuAvailable, wasmDefault: modelVariantForDevice('wasm') });
}

/** Removes the model and voices from the cache (options page). */
export async function removeDownloadedModel(voiceIds: readonly string[]): Promise<void> {
  await clearModel({}, voiceIds);
}

export { GpuFailure, isWebGpuAvailable, modelBytes };
