/**
 * Placeholder playback controller (task 1).
 *
 * It owns the state machine, the worker, the AudioContext and position messages, but only the
 * simplest version of each: one sentence at a time (no look-ahead yet), immediate synthesis, and
 * restart-from-current-sentence on every interruption. The real controller lands in a later task
 * and should keep the same message contract and generation rules.
 */

import type { Scope } from '../shared/ids';
import { nextGeneration } from '../shared/ids';
import type {
  ContentCommand,
  EngineWorkerEvent,
  OffscreenEvent,
  PlaybackError,
  PlaybackState,
  SessionSentence,
} from '../shared/messages';
import { isEngineWorkerEvent } from '../shared/messages';
import { defaultVoiceFor, type Lang } from '../shared/languages';
import {
  DEFAULT_SPEED,
  clampSpeed,
  getSyncSettings,
  resolveVoice,
  type LangOverride,
} from '../shared/settings';
import type { WordTiming } from '../engine/types';

const POSITION_INTERVAL_MS = 100;
const DEFAULT_VOICE_BY_LANG: Record<Lang, string> = {
  en: defaultVoiceFor('en'),
  es: defaultVoiceFor('es'),
};

export interface PlaybackControllerDeps {
  /** Where controller events go (the offscreen document posts them to the service worker). */
  emit: (event: OffscreenEvent) => void;
  /** Creates the module worker. Injectable so tests can substitute a fake. */
  createWorker?: () => Worker;
}

function createDefaultWorker(): Worker {
  return new Worker(chrome.runtime.getURL('engine-worker.js'), { type: 'module' });
}

function defaultWasmPaths(): string {
  try {
    return chrome.runtime.getURL('ort/');
  } catch {
    return '';
  }
}

/** Last word whose start is at or before `time`. Pure so timing behaviour is testable. */
export function wordIndexAtTime(words: readonly WordTiming[], time: number): number | null {
  if (words.length === 0) return null;
  const first = words[0];
  if (first === undefined || time < first.start) return null;
  let low = 0;
  let high = words.length - 1;
  let found = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const word = words[middle];
    if (word === undefined) break;
    if (word.start <= time) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

/** Character range of the word a listener is probably hearing, by character proportion. */
export function estimateCharRange(text: string, progress: number): { charStart: number; charEnd: number } {
  const clamped = Math.min(1, Math.max(0, progress));
  const target = Math.floor(clamped * text.length);
  const start = text.lastIndexOf(' ', Math.max(0, target - 1)) + 1;
  const nextSpace = text.indexOf(' ', target);
  const end = nextSpace === -1 ? text.length : nextSpace;
  return { charStart: Math.min(start, end), charEnd: Math.max(start, end) };
}

export class PlaybackController {
  private readonly emit: (event: OffscreenEvent) => void;
  private readonly createWorker: () => Worker;
  private worker: Worker | null = null;
  private ctx: AudioContext | null = null;
  private scope: Scope | null = null;
  private state: PlaybackState = 'idle';
  private sentences: SessionSentence[] = [];
  private index = 0;
  private seekChar: number | null = null;
  private voices: Record<Lang, string> = { ...DEFAULT_VOICE_BY_LANG };
  private speed = DEFAULT_SPEED;
  private langOverride: LangOverride = 'auto';
  private words: WordTiming[] | null = null;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private startedAt = 0;
  private startOffset = 0;
  private currentJobId: string | null = null;
  private jobSeq = 0;
  private positionTimer: ReturnType<typeof setInterval> | null = null;
  private autoPlay = true;
  private awaitingReady = false;

  constructor(deps: PlaybackControllerDeps) {
    this.emit = deps.emit;
    this.createWorker = deps.createWorker ?? createDefaultWorker;
  }

  getState(): PlaybackState {
    return this.state;
  }

  getScope(): Scope | null {
    return this.scope;
  }

  handleCommand(command: ContentCommand): void {
    if (command.type === 'startSession') {
      this.startSession(command);
      return;
    }
    if (this.scope === null) return;
    if (command.sessionId !== this.scope.sessionId) return;
    // A generation the controller has not produced yet cannot be legitimate.
    if (command.generationId > this.scope.generationId) return;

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
        this.stop();
        break;
      case 'seek':
        this.seek(command.sentenceId, command.charOffset);
        break;
      case 'nextBlock':
        this.jumpBlock(1);
        break;
      case 'prevBlock':
        this.jumpBlock(-1);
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
    }
  }

  dispose(): void {
    this.stopAudio();
    this.worker?.terminate();
    this.worker = null;
    void this.ctx?.close();
    this.ctx = null;
    this.scope = null;
    this.state = 'idle';
  }

  // --- session -------------------------------------------------------------------------------

  private startSession(command: Extract<ContentCommand, { type: 'startSession' }>): void {
    this.stopAudio();
    this.scope = { sessionId: command.sessionId, generationId: command.generationId };
    this.sentences = command.sentences;
    this.index = Math.min(Math.max(0, command.startSentence), Math.max(0, command.sentences.length - 1));
    this.seekChar = command.startChar >= 0 ? command.startChar : null;
    this.currentJobId = null;
    this.words = null;
    this.autoPlay = true;
    if (this.sentences.length === 0) {
      this.setState('finished');
      return;
    }
    // Drop any work left over from a previous session before the new one loads.
    this.cancelEngineWork();
    this.setState('loadingModel');
    void this.beginPlayback();
  }

  /**
   * Reads the user's settings, then asks the worker to load the engine. The worker's `load` is
   * idempotent, so the model is only downloaded/initialized once per offscreen document.
   */
  private async beginPlayback(): Promise<void> {
    await this.loadSettings();
    const scope = this.scope;
    if (scope === null) return;
    this.awaitingReady = true;
    this.setupWorker();
    this.postToWorker({
      type: 'load',
      sessionId: scope.sessionId,
      generationId: scope.generationId,
      opts: { device: 'auto', wasmPaths: defaultWasmPaths() },
    });
  }

  private async loadSettings(): Promise<void> {
    try {
      const settings = await getSyncSettings();
      this.voices = { en: resolveVoice(settings, 'en'), es: resolveVoice(settings, 'es') };
      this.speed = clampSpeed(settings.speed);
      this.langOverride = settings.langOverride;
    } catch {
      // Defaults are already in place; settings failures must not block reading.
    }
  }

  private setupWorker(): void {
    if (this.worker !== null) return;
    const worker = this.createWorker();
    worker.addEventListener('message', (message: MessageEvent<unknown>) => {
      if (!isEngineWorkerEvent(message.data)) return;
      this.handleWorkerEvent(message.data);
    });
    this.worker = worker;
  }

  private handleWorkerEvent(event: EngineWorkerEvent): void {
    const scope = this.scope;
    if (scope === null || event.sessionId !== scope.sessionId) return;

    switch (event.type) {
      case 'ready':
        if (!this.awaitingReady) return;
        this.awaitingReady = false;
        this.synthesizeCurrent();
        break;
      case 'progress':
        this.emit({ type: 'downloadProgress', ...scope, loaded: event.loaded, total: event.total, ...(event.file === undefined ? {} : { file: event.file }) });
        break;
      case 'result':
        if (event.jobId !== this.currentJobId) return;
        if (event.generationId < scope.generationId) return;
        this.playResult(event.result.audio, event.result.sampleRate, event.result.words);
        break;
      case 'error':
        if (event.jobId !== undefined && event.jobId !== this.currentJobId) return;
        if (event.generationId < scope.generationId) return;
        this.currentJobId = null;
        this.setState('error', { code: 'engine', message: event.error.message });
        break;
    }
  }

  // --- generation / synthesis ----------------------------------------------------------------

  private requireScope(): Scope {
    const scope = this.scope;
    if (scope === null) throw new Error('No active session');
    return scope;
  }

  /** Increments the generation, drops audio and queued/in-flight engine work. */
  private interrupt(): Scope {
    const scope = this.requireScope();
    const wasPlaying =
      this.state === 'playing' || this.state === 'buffering' || this.state === 'loadingModel';
    this.scope = { sessionId: scope.sessionId, generationId: nextGeneration(scope.generationId) };
    this.currentJobId = null;
    this.autoPlay = wasPlaying;
    this.stopAudio();
    const next = this.scope;
    this.postToWorker({ type: 'cancel', sessionId: next.sessionId, generationId: next.generationId });
    return next;
  }

  private sentenceLang(sentence: SessionSentence): Lang {
    return this.langOverride === 'auto' ? sentence.lang : this.langOverride;
  }

  private voiceForLang(lang: Lang): string {
    return this.voices[lang] ?? defaultVoiceFor(lang);
  }

  private synthesizeCurrent(): void {
    if (this.scope === null) return;
    const sentence = this.sentences[this.index];
    if (sentence === undefined) {
      this.finish();
      return;
    }
    const lang = this.sentenceLang(sentence);
    const jobId = `${this.scope.sessionId}:${this.scope.generationId}:${this.index}:${++this.jobSeq}`;
    this.currentJobId = jobId;
    this.setState('buffering');
    this.postToWorker({
      type: 'synthesize',
      sessionId: this.scope.sessionId,
      generationId: this.scope.generationId,
      jobId,
      request: {
        text: sentence.text,
        lang,
        voice: this.voiceForLang(lang),
        speed: this.speed,
      },
    });
  }

  private postToWorker(message: Parameters<Worker['postMessage']>[0]): void {
    this.worker?.postMessage(message);
  }

  private cancelEngineWork(): void {
    if (this.scope === null) return;
    this.postToWorker({
      type: 'cancel',
      sessionId: this.scope.sessionId,
      generationId: this.scope.generationId,
    });
  }

  // --- playback ------------------------------------------------------------------------------

  private ensureAudioContext(): AudioContext {
    if (this.ctx === null) this.ctx = new AudioContext();
    return this.ctx;
  }

  private playResult(audio: Float32Array, sampleRate: number, words?: WordTiming[]): void {
    this.stopAudio();
    if (audio.length === 0) {
      this.advance();
      return;
    }
    const ctx = this.ensureAudioContext();
    const buffer = ctx.createBuffer(1, audio.length, sampleRate);
    // The engine hands over a plain Float32Array; AudioBuffer.copyToChannel narrows the buffer type.
    buffer.copyToChannel(audio as Float32Array<ArrayBuffer>, 0);
    this.buffer = buffer;
    this.words = words !== undefined && words.length > 0 ? words : null;

    // Seeking to a character starts playback at the matching word.
    this.startOffset = 0;
    if (this.seekChar !== null && this.words !== null) {
      const target = this.words.find((word) => word.charEnd > (this.seekChar ?? 0));
      this.startOffset = target?.start ?? 0;
    }
    this.seekChar = null;

    if (!this.autoPlay) {
      this.setState('paused');
      this.emitPosition(this.startOffset);
      return;
    }
    this.startSource(ctx, buffer);
  }

  private startSource(ctx: AudioContext, buffer: AudioBuffer): void {
    void ctx.resume();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.onended = (): void => {
      if (this.source !== source) return;
      this.source = null;
      this.stopPositionTimer();
      this.advance();
    };
    this.source = source;
    this.startedAt = ctx.currentTime;
    source.start(0, Math.min(this.startOffset, Math.max(0, buffer.duration - 0.01)));
    this.setState('playing');
    this.startPositionTimer();
  }

  private advance(): void {
    this.currentJobId = null;
    this.index += 1;
    if (this.index >= this.sentences.length) {
      this.finish();
      return;
    }
    this.words = null;
    this.buffer = null;
    this.autoPlay = true;
    this.synthesizeCurrent();
  }

  private finish(): void {
    this.stopAudio();
    this.currentJobId = null;
    this.setState('finished');
  }

  private play(): void {
    if (this.state === 'playing') return;
    if (this.state === 'paused' && this.ctx !== null && this.buffer !== null) {
      this.resume();
      return;
    }
    if (this.state === 'buffering' || this.state === 'loadingModel') {
      this.autoPlay = true;
      return;
    }
    this.autoPlay = true;
    if (this.state === 'finished') this.index = 0;
    this.rewind();
  }

  private pause(): void {
    if (this.state === 'playing') {
      this.emitPosition();
      this.stopPositionTimer();
      if (this.ctx !== null) void this.ctx.suspend();
      this.setState('paused');
      return;
    }
    // Pausing while the current sentence is still loading: remember the intent, show the pause
    // immediately, and start paused once the audio arrives.
    if (this.state === 'buffering') {
      this.autoPlay = false;
      this.setState('paused');
    } else if (this.state === 'loadingModel') {
      this.autoPlay = false;
    }
  }

  private resume(): void {
    if (this.state !== 'paused') return;
    this.autoPlay = true;
    if (this.source !== null && this.ctx !== null) {
      void this.ctx.resume();
      this.setState('playing');
      this.startPositionTimer();
      return;
    }
    if (this.buffer !== null) {
      this.startSource(this.ensureAudioContext(), this.buffer);
      return;
    }
    if (this.currentJobId !== null) {
      // Paused while a synthesis is in flight: the result will start when it arrives.
      this.setState('buffering');
      return;
    }
    // Paused while waiting: re-request the current sentence.
    this.rewind();
  }

  private stop(): void {
    const scope = this.scope;
    this.stopAudio();
    this.cancelEngineWork();
    this.currentJobId = null;
    this.sentences = [];
    this.index = 0;
    this.words = null;
    this.buffer = null;
    this.autoPlay = true;
    if (scope !== null) {
      this.scope = scope;
      this.setState('idle');
    }
    this.scope = null;
  }

  private seek(sentenceId: string, charOffset: number): void {
    const target = this.sentences.findIndex((sentence) => sentence.id === sentenceId);
    if (target === -1) return;
    this.interrupt();
    this.index = target;
    this.seekChar = Math.max(0, charOffset);
    this.autoPlay = true;
    this.rewind();
  }

  private jumpBlock(direction: 1 | -1): void {
    if (this.sentences.length === 0) return;
    this.interrupt();
    const current = this.sentences[this.index];
    let target = this.index;
    if (current === undefined) {
      target = direction === 1 ? this.sentences.length - 1 : 0;
    } else if (direction === 1) {
      for (let i = this.index + 1; i < this.sentences.length; i += 1) {
        if (this.sentences[i]?.blockId !== current.blockId) {
          target = i;
          break;
        }
      }
      if (target === this.index) target = this.sentences.length - 1;
    } else {
      // First press restarts the current block; at a block start it goes to the previous block.
      const blockStart = this.sentences.findIndex((sentence) => sentence.blockId === current.blockId);
      if (this.index > blockStart) {
        target = blockStart;
      } else {
        let previous = 0;
        for (let i = blockStart - 1; i >= 0; i -= 1) {
          if (this.sentences[i]?.blockId !== current.blockId) {
            previous = i;
            break;
          }
        }
        target = previous;
      }
    }
    this.index = target;
    this.seekChar = null;
    this.rewind();
  }

  private setVoice(voice: string): void {
    const sentence = this.sentences[this.index];
    if (sentence === undefined) return;
    const lang = this.sentenceLang(sentence);
    this.interrupt();
    this.voices = { ...this.voices, [lang]: voice };
    this.rewind();
  }

  private setSpeed(speed: number): void {
    if (this.sentences.length === 0) return;
    this.interrupt();
    this.speed = clampSpeed(speed);
    this.rewind();
  }

  private setLangOverride(langOverride: LangOverride): void {
    if (this.sentences.length === 0) return;
    this.interrupt();
    this.langOverride = langOverride;
    this.rewind();
  }

  /** Drops current audio and re-synthesizes the current sentence from its start. */
  private rewind(): void {
    this.stopAudio();
    this.words = null;
    this.buffer = null;
    if (this.scope !== null) this.synthesizeCurrent();
  }

  private stopAudio(): void {
    this.stopPositionTimer();
    if (this.source !== null) {
      const source = this.source;
      this.source = null;
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
      source.disconnect();
    }
    this.startOffset = 0;
    this.startedAt = 0;
  }

  // --- positions -----------------------------------------------------------------------------

  private startPositionTimer(): void {
    this.stopPositionTimer();
    this.positionTimer = setInterval(() => this.emitPosition(), POSITION_INTERVAL_MS);
  }

  private stopPositionTimer(): void {
    if (this.positionTimer !== null) {
      clearInterval(this.positionTimer);
      this.positionTimer = null;
    }
  }

  private elapsed(): number {
    if (this.ctx === null) return this.startOffset;
    return this.startOffset + Math.max(0, this.ctx.currentTime - this.startedAt);
  }

  private emitPosition(progressOverride?: number): void {
    const sentence = this.sentences[this.index];
    const scope = this.scope;
    if (sentence === undefined || scope === null) return;
    const audioTime = progressOverride !== undefined ? progressOverride : this.elapsed();
    const duration = this.buffer?.duration ?? 0;

    if (this.words !== null) {
      const wordIndex = wordIndexAtTime(this.words, audioTime);
      const word = wordIndex === null ? undefined : this.words[wordIndex];
      this.emit({
        type: 'position',
        ...scope,
        sentenceId: sentence.id,
        wordIndex,
        charStart: word?.charStart ?? 0,
        charEnd: word?.charEnd ?? 0,
        estimated: false,
        audioTime,
      });
      return;
    }

    const range =
      duration > 0
        ? estimateCharRange(sentence.text, audioTime / duration)
        : { charStart: 0, charEnd: sentence.text.length };
    this.emit({
      type: 'position',
      ...scope,
      sentenceId: sentence.id,
      wordIndex: null,
      charStart: range.charStart,
      charEnd: range.charEnd,
      estimated: true,
      audioTime,
    });
  }

  private setState(state: PlaybackState, error?: PlaybackError): void {
    this.state = state;
    const scope = this.scope;
    if (scope === null) return;
    this.emit({
      type: 'state',
      ...scope,
      state,
      ...(error === undefined ? {} : { error }),
    });
  }
}
