/**
 * Every message that crosses a context boundary is declared here, as a discriminated union.
 *
 * Transport map:
 *   content ──port──▶ service worker ──runtime.sendMessage──▶ offscreen
 *   content ◀──port or tabs.sendMessage── service worker ◀──runtime.sendMessage── offscreen
 *   offscreen ──Worker.postMessage──▶ TTS worker
 *
 * Every playback-related message carries its `(sessionId, generationId)` scope. The controller in
 * the offscreen document owns the generation counter: any seek, paragraph jump, voice/speed/
 * language change increments it and drops everything tagged with an older one.
 */

import type {
  EngineDevice,
  EngineError,
  EngineKind,
  EngineProgress,
  EngineErrorCode,
  SynthesisResult,
  SynthesizeRequest,
} from '../engine/types';
import type { ModelVariant } from '../engine/download';
import type { Scope } from './ids';
import type { Lang } from './languages';
import type { LangOverride } from './settings';

// ---------------------------------------------------------------------------------------------
// Shared playback vocabulary
// ---------------------------------------------------------------------------------------------

export type PlaybackState =
  | 'idle'
  | 'loadingModel'
  | 'downloadConsent'
  | 'buffering'
  | 'playing'
  | 'paused'
  | 'finished'
  | 'error';

export const PLAYBACK_STATES: readonly PlaybackState[] = [
  'idle',
  'loadingModel',
  'downloadConsent',
  'buffering',
  'playing',
  'paused',
  'finished',
  'error',
];

export type PlaybackErrorCode =
  | 'restricted-page'
  | 'no-content'
  | 'engine'
  | 'network'
  | 'storage'
  | 'unknown';

export interface PlaybackError {
  code: PlaybackErrorCode;
  message: string;
}

/** Block kinds a sentence can come from; used for the post-heading / post-paragraph pause (PB-5). */
export type SentenceKind = 'heading' | 'paragraph' | 'listItem' | 'quote' | 'caption' | 'cell';

export const SENTENCE_KINDS: readonly SentenceKind[] = [
  'heading',
  'paragraph',
  'listItem',
  'quote',
  'caption',
  'cell',
];

/** One sentence handed from the content script to the controller. Contains text, never DOM. */
export interface SessionSentence {
  /** Id unique within the session. */
  id: string;
  /** Paragraph / heading / list-item id, used for next/prev block navigation. */
  blockId: string;
  text: string;
  lang: Lang;
  /** Optional block kind so the controller can add the PB-5 pause after headings/paragraphs. */
  kind?: SentenceKind;
  /** True for the first sentence of a block (PB-5 pause, NV-2 previous-block reset). */
  blockStart?: boolean;
  /**
   * The page/block is in a language other than English or Spanish, so it is read with the default
   * voice (LG-4). The controller shows the "language not supported" notice once.
   */
  langUnsupported?: boolean;
}

export type NoticeKind =
  | 'downloadConsent'
  | 'downloadStarted'
  | 'languageUnsupported'
  | 'sessionReplaced'
  | 'slowDevice'
  | 'engineReloaded';

// ---------------------------------------------------------------------------------------------
// content → offscreen (commands)
// ---------------------------------------------------------------------------------------------

export interface StartSessionMessage extends Scope {
  type: 'startSession';
  sentences: SessionSentence[];
  /** Index into `sentences` where playback begins. */
  startSentence: number;
  /** Character offset into `sentences[startSentence].text` where playback begins. */
  startChar: number;
}

/**
 * More sentences after the ones `startSession` carried (PDF pages prepared while reading). Not
 * interrupting: playback, the generation and queued audio are untouched.
 */
export interface AppendSentencesMessage extends Scope {
  type: 'appendSentences';
  sentences: SessionSentence[];
}

export interface PlayMessage extends Scope {
  type: 'play';
}

export interface PauseMessage extends Scope {
  type: 'pause';
}

export interface ResumeMessage extends Scope {
  type: 'resume';
}

export interface StopMessage extends Scope {
  type: 'stop';
}

export interface SeekMessage extends Scope {
  type: 'seek';
  sentenceId: string;
  /** Character offset into the sentence text. */
  charOffset: number;
}

export interface NextBlockMessage extends Scope {
  type: 'nextBlock';
}

export interface PrevBlockMessage extends Scope {
  type: 'prevBlock';
}

/** Shift+←: restart the current sentence, or go to the previous one within two seconds of its start. */
export interface PrevSentenceMessage extends Scope {
  type: 'prevSentence';
}

/** Shift+→: the next sentence; on the last one the session finishes. */
export interface NextSentenceMessage extends Scope {
  type: 'nextSentence';
}

/**
 * Audition a voice (player voice menu). Not a reading command: it plays a short sample on its own
 * audio source and pauses active playback first, without changing the session's generation.
 */
export interface PreviewVoiceMessage extends Scope {
  type: 'previewVoice';
  lang: Lang;
  voice: string;
}

export interface SetVoiceMessage extends Scope {
  type: 'setVoice';
  voice: string;
}

export interface SetSpeedMessage extends Scope {
  type: 'setSpeed';
  /** 0.5 – 2.0. */
  speed: number;
}

export interface SetLangOverrideMessage extends Scope {
  type: 'setLangOverride';
  langOverride: LangOverride;
}

/**
 * The page DOM no longer lets us build a highlight range for this sentence (EX-7 / AC-HL-6), so
 * the controller should move on. Sent at most once per sentence by the content script.
 */
export interface SkipSentenceMessage extends Scope {
  type: 'skipSentence';
  sentenceId: string;
}

/** The user accepted the one-time model download in the player (first-run consent). */
export interface ConsentDownloadMessage extends Scope {
  type: 'consentDownload';
  /** The model the user chose in the consent banner; omitted = the one the controller proposed. */
  variant?: ModelVariant;
}

/** The user declined the one-time model download; the controller leaves the consent state. */
export interface DeclineDownloadMessage extends Scope {
  type: 'declineDownload';
}

/**
 * The user cancelled a running model download. The controller aborts it (completed chunks stay
 * staged, so the next Download resumes) and returns to the consent state.
 */
export interface CancelDownloadMessage extends Scope {
  type: 'cancelDownload';
}

export type ContentCommand =
  | StartSessionMessage
  | AppendSentencesMessage
  | PlayMessage
  | PauseMessage
  | ResumeMessage
  | StopMessage
  | SeekMessage
  | NextBlockMessage
  | PrevBlockMessage
  | NextSentenceMessage
  | PrevSentenceMessage
  | PreviewVoiceMessage
  | SetVoiceMessage
  | SetSpeedMessage
  | SetLangOverrideMessage
  | SkipSentenceMessage
  | ConsentDownloadMessage
  | DeclineDownloadMessage
  | CancelDownloadMessage;

export type ContentCommandType = ContentCommand['type'];

/** Commands that must interrupt in-flight work and bump the generation. */
export const INTERRUPTING_COMMANDS: readonly ContentCommandType[] = [
  'seek',
  'nextBlock',
  'prevBlock',
  'nextSentence',
  'prevSentence',
  'setVoice',
  'setSpeed',
  'setLangOverride',
];

// ---------------------------------------------------------------------------------------------
// offscreen → content (events)
// ---------------------------------------------------------------------------------------------

export interface StateMessage extends Scope {
  type: 'state';
  state: PlaybackState;
  error?: PlaybackError;
  /**
   * Size of the model that would be downloaded, for the first-run consent prompt and progress
   * labels ("Download voice model (42 MB, one time)?"). Optional: the UI degrades gracefully.
   */
  downloadSizeBytes?: number;
}

export interface PositionMessage extends Scope {
  type: 'position';
  sentenceId: string;
  /** Index into the sentence's word timings, or null when between words / no timing. */
  wordIndex: number | null;
  /** Character range of the current word, or of the sentence when no word is known. */
  charStart: number;
  charEnd: number;
  /** True when word timing is estimated from characters, false when it came from the model. */
  estimated: boolean;
  /** Seconds since the start of the current sentence's audio. */
  audioTime: number;
}

export interface DownloadProgressMessage extends Scope {
  type: 'downloadProgress';
  loaded: number;
  total: number;
  file?: string;
  /** Smoothed download rate, once enough samples exist to estimate it. */
  bytesPerSecond?: number;
  /** True once the files come from the backup source ("Still downloading from a backup source…"). */
  backup?: boolean;
}

export interface NoticeMessage extends Scope {
  type: 'notice';
  kind: NoticeKind;
  message?: string;
}

/**
 * The controller was recreated (the offscreen document was closed after idling, or Chrome
 * discarded it) and no longer knows this session. The content script answers by re-sending
 * `startSession` from its current sentence (ER-8).
 */
export interface ResyncMessage extends Scope {
  type: 'resync';
}

export type OffscreenEvent =
  | StateMessage
  | PositionMessage
  | DownloadProgressMessage
  | NoticeMessage
  | ResyncMessage;

// ---------------------------------------------------------------------------------------------
// offscreen ↔ engine worker
// ---------------------------------------------------------------------------------------------

/** Serializable subset of `LoadOptions`; the `onProgress` callback is re-attached in the worker. */
export interface WorkerLoadOptions {
  /** Extension URL of `dist/ort/` (with a trailing slash). */
  wasmPaths?: string;
  /**
   * Set when the user agreed to download the model pack. Without it, a load that finds the pack
   * missing fails with `download-required` instead of downloading without consent.
   */
  downloadVariant?: ModelVariant;
  /** The model to load (default `nano`). */
  variant?: ModelVariant;
  /** Language to load up front; the other one loads on first use. */
  lang?: Lang;
}

export interface EngineLoadRequest extends Scope {
  type: 'load';
  opts: WorkerLoadOptions;
}

export interface EngineSynthesizeRequest extends Scope {
  type: 'synthesize';
  jobId: string;
  request: SynthesizeRequest;
}

export interface EngineCancelRequest extends Scope {
  type: 'cancel';
  /** Cancel one job, or every job of the scope when omitted. */
  jobId?: string;
}

export type EngineWorkerRequest = EngineLoadRequest | EngineSynthesizeRequest | EngineCancelRequest;

export interface EngineReadyEvent extends Scope {
  type: 'ready';
  engine: EngineKind;
  device: EngineDevice;
}

export interface EngineProgressEvent extends Scope, EngineProgress {
  type: 'progress';
  phase: 'download' | 'load';
}

export interface EngineResultEvent extends Scope {
  type: 'result';
  jobId: string;
  result: SynthesisResult;
  /**
   * Wall time this synthesis took inside the worker, queue wait excluded: the controller's
   * real-time factor (slow-device notice, M0 RTF). Its own request-to-result time also covers
   * look-ahead queueing, which is not a measure of engine speed. Optional for older workers.
   */
  synthesisMs?: number;
}

export interface EngineErrorEvent extends Scope {
  type: 'error';
  jobId?: string;
  error: EngineError;
}

export type EngineWorkerEvent = EngineReadyEvent | EngineProgressEvent | EngineResultEvent | EngineErrorEvent;

export type {
  EngineDevice,
  EngineError,
  EngineErrorCode,
  EngineKind,
  EngineProgress,
  SynthesisResult,
  SynthesizeRequest,
};

// ---------------------------------------------------------------------------------------------
// Runtime type guards
//
// These are used at every context boundary (worker, offscreen, service worker) so a malformed or
// unrelated message is dropped instead of crashing a context.
// ---------------------------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isModelVariant(value: unknown): value is ModelVariant {
  return value === 'nano' || value === 'mini';
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function hasScope(value: Record<string, unknown>): boolean {
  return isString(value.sessionId) && isNumber(value.generationId);
}

function isWordIndex(value: unknown): value is number | null {
  return value === null || (isNumber(value) && Number.isInteger(value) && value >= 0);
}

function isScope(value: unknown): value is Scope {
  return isRecord(value) && hasScope(value);
}

function isSentenceKind(value: unknown): value is SentenceKind {
  return typeof value === 'string' && (SENTENCE_KINDS as readonly string[]).includes(value);
}

function isSentence(value: unknown): value is SessionSentence {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isString(value.blockId) &&
    isString(value.text) &&
    (value.lang === 'en' || value.lang === 'es') &&
    (value.kind === undefined || isSentenceKind(value.kind)) &&
    (value.blockStart === undefined || typeof value.blockStart === 'boolean') &&
    (value.langUnsupported === undefined || typeof value.langUnsupported === 'boolean')
  );
}

export function isPlaybackState(value: unknown): value is PlaybackState {
  return typeof value === 'string' && (PLAYBACK_STATES as readonly string[]).includes(value);
}

export function isPlaybackError(value: unknown): value is PlaybackError {
  return isRecord(value) && isString(value.code) && isString(value.message);
}

function hasVariant(value: Record<string, unknown>, type: string): boolean {
  return value.type === type && hasScope(value);
}

export function isContentCommand(value: unknown): value is ContentCommand {
  if (!isRecord(value) || !isString(value.type)) return false;
  switch (value.type) {
    case 'startSession':
      return (
        hasVariant(value, 'startSession') &&
        Array.isArray(value.sentences) &&
        value.sentences.every(isSentence) &&
        isNumber(value.startSentence) &&
        isNumber(value.startChar)
      );
    case 'appendSentences':
      return (
        hasVariant(value, 'appendSentences') &&
        Array.isArray(value.sentences) &&
        value.sentences.every(isSentence)
      );
    case 'play':
    case 'pause':
    case 'resume':
    case 'stop':
    case 'nextBlock':
    case 'prevBlock':
    case 'nextSentence':
    case 'prevSentence':
      return hasVariant(value, value.type);
    case 'previewVoice':
      return (
        hasVariant(value, 'previewVoice') &&
        (value.lang === 'en' || value.lang === 'es') &&
        isString(value.voice)
      );
    case 'seek':
      return (
        hasVariant(value, 'seek') && isString(value.sentenceId) && isNumber(value.charOffset)
      );
    case 'setVoice':
      return hasVariant(value, 'setVoice') && isString(value.voice);
    case 'setSpeed':
      return hasVariant(value, 'setSpeed') && isNumber(value.speed);
    case 'setLangOverride':
      return (
        hasVariant(value, 'setLangOverride') &&
        (value.langOverride === 'auto' || value.langOverride === 'en' || value.langOverride === 'es')
      );
    case 'skipSentence':
      return hasVariant(value, 'skipSentence') && isString(value.sentenceId);
    case 'consentDownload':
      return hasVariant(value, 'consentDownload') && (value.variant === undefined || isModelVariant(value.variant));
    case 'declineDownload':
    case 'cancelDownload':
      return hasVariant(value, value.type);
    default:
      return false;
  }
}

export function isOffscreenEvent(value: unknown): value is OffscreenEvent {
  if (!isRecord(value) || !isString(value.type) || !hasScope(value)) return false;
  switch (value.type) {
    case 'state':
      return (
        isPlaybackState(value.state) &&
        (value.error === undefined || isPlaybackError(value.error)) &&
        (value.downloadSizeBytes === undefined || isNumber(value.downloadSizeBytes))
      );
    case 'position':
      return (
        isString(value.sentenceId) &&
        isWordIndex(value.wordIndex) &&
        isNumber(value.charStart) &&
        isNumber(value.charEnd) &&
        typeof value.estimated === 'boolean' &&
        isNumber(value.audioTime)
      );
    case 'downloadProgress':
      return (
        isNumber(value.loaded) &&
        isNumber(value.total) &&
        (value.file === undefined || isString(value.file)) &&
        (value.bytesPerSecond === undefined || isNumber(value.bytesPerSecond)) &&
        (value.backup === undefined || typeof value.backup === 'boolean')
      );
    case 'notice':
      return isString(value.kind) && (value.message === undefined || isString(value.message));
    case 'resync':
      return true;
    default:
      return false;
  }
}

function isSynthesizeRequest(value: unknown): value is SynthesizeRequest {
  return (
    isRecord(value) &&
    isString(value.text) &&
    (value.lang === 'en' || value.lang === 'es') &&
    isString(value.voice) &&
    isNumber(value.speed)
  );
}

function isSynthesisResult(value: unknown): value is SynthesisResult {
  return (
    isRecord(value) &&
    value.audio instanceof Float32Array &&
    isNumber(value.sampleRate) &&
    (value.words === undefined || Array.isArray(value.words))
  );
}

export function isEngineWorkerRequest(value: unknown): value is EngineWorkerRequest {
  if (!isRecord(value) || !isString(value.type) || !hasScope(value)) return false;
  switch (value.type) {
    case 'load':
      return (
        isRecord(value.opts) &&
        (value.opts.wasmPaths === undefined || isString(value.opts.wasmPaths)) &&
        (value.opts.downloadVariant === undefined || isModelVariant(value.opts.downloadVariant)) &&
        (value.opts.variant === undefined || isModelVariant(value.opts.variant)) &&
        (value.opts.lang === undefined || value.opts.lang === 'en' || value.opts.lang === 'es')
      );
    case 'synthesize':
      return isString(value.jobId) && isSynthesizeRequest(value.request);
    case 'cancel':
      return value.jobId === undefined || isString(value.jobId);
    default:
      return false;
  }
}

export function isEngineWorkerEvent(value: unknown): value is EngineWorkerEvent {
  if (!isRecord(value) || !isString(value.type) || !hasScope(value)) return false;
  switch (value.type) {
    case 'ready':
      return isString(value.engine) && isString(value.device);
    case 'progress':
      return (
        (value.phase === 'download' || value.phase === 'load') &&
        isNumber(value.loaded) &&
        isNumber(value.total) &&
        (value.file === undefined || isString(value.file)) &&
        (value.backup === undefined || typeof value.backup === 'boolean')
      );
    case 'result':
      return isString(value.jobId) && isSynthesisResult(value.result);
    case 'error':
      return (
        (value.jobId === undefined || isString(value.jobId)) &&
        isRecord(value.error) &&
        isString(value.error.code) &&
        isString(value.error.message)
      );
    default:
      return false;
  }
}

/** Exposed for tests and for contexts that only need to check a scope. */
export { isScope };
