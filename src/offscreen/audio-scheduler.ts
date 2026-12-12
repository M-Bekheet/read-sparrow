/**
 * Web Audio side of playback: the lazily created `AudioContext`, the scheduled segments, source
 * teardown and the position-clock timer. It owns no playback state; the controller tells it when
 * the clock may tick (`isTicking`) and what to do on a tick (`onTick`).
 */

import type { WordTiming } from '../engine/types';
import type { AudioContextLike, AudioSourceLike } from './ports';

export interface ScheduledSegment {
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

/** One buffered sentence's audio, ready to be placed on the AudioContext timeline. */
export interface SegmentInput {
  index: number;
  textBase: number;
  audio: Float32Array;
  sampleRate: number;
  words: WordTiming[];
  estimated: boolean;
}

export interface AudioSchedulerOptions {
  createAudioContext: () => AudioContextLike;
  /** Position heartbeat while playing. */
  heartbeatMs: number;
  /** Shortest sleep between position timers. */
  minTickMs: number;
  /** True while the position clock should keep ticking (playing or paused). */
  isTicking: () => boolean;
  onTick: () => void;
}

export class AudioScheduler {
  /** Segments in timeline order; the controller reads it, only this class mutates it. */
  scheduled: ScheduledSegment[] = [];
  private ctx: AudioContextLike | null = null;
  /** Voice previews play here, apart from the reading context (which is suspended while paused). */
  private previewCtx: AudioContextLike | null = null;
  /** The voice sample in progress; never part of `scheduled`. */
  private previewSource: AudioSourceLike | null = null;
  private positionTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly options: AudioSchedulerOptions;

  constructor(options: AudioSchedulerOptions) {
    this.options = options;
  }

  // --- context -------------------------------------------------------------------------------

  getContext(): AudioContextLike {
    if (this.ctx === null) this.ctx = this.options.createAudioContext();
    return this.ctx;
  }

  /** `currentTime` of the context, 0 while none has been created. */
  currentTime(): number {
    return this.ctx?.currentTime ?? 0;
  }

  /** Resumes an existing context that is not running (no context is created). */
  resumeContext(): void {
    if (this.ctx !== null && this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {});
    }
  }

  suspendContext(): void {
    if (this.ctx !== null && this.ctx.state !== 'suspended') {
      void this.ctx.suspend().catch(() => {});
    }
  }

  closeContext(): void {
    this.stopPreview();
    if (this.previewCtx !== null) {
      try {
        void this.previewCtx.close();
      } catch {
        // Already closed.
      }
      this.previewCtx = null;
    }
    if (this.ctx === null) return;
    try {
      void this.ctx.close();
    } catch {
      // Already closed.
    }
    this.ctx = null;
  }

  // --- voice preview -------------------------------------------------------------------------

  /**
   * Plays a voice sample on its own source and its own context, so it never touches `scheduled`
   * and is audible while the reading context is suspended (paused). Replaces a preview in
   * progress; `onEnded` fires only when this sample ends by itself (not when it is replaced or
   * stopped).
   */
  playPreview(audio: Float32Array, sampleRate: number, onEnded?: () => void): void {
    this.stopPreview();
    if (this.previewCtx === null) this.previewCtx = this.options.createAudioContext();
    const ctx = this.previewCtx;
    if (ctx.state !== 'running') void ctx.resume().catch(() => {});
    const buffer = ctx.createBuffer(1, audio.length, sampleRate);
    buffer.copyToChannel(audio, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.onended = () => {
      if (this.previewSource !== source) return;
      this.previewSource = null;
      try {
        source.disconnect();
      } catch {
        // Already disconnected.
      }
      onEnded?.();
    };
    this.previewSource = source;
    try {
      source.start();
    } catch {
      // A closed context rejects new sources.
      this.previewSource = null;
    }
  }

  stopPreview(): void {
    const source = this.previewSource;
    if (source === null) return;
    this.previewSource = null;
    source.onended = null;
    try {
      source.stop();
    } catch {
      // Already stopped.
    }
    try {
      source.disconnect();
    } catch {
      // Already disconnected.
    }
  }

  isPreviewing(): boolean {
    return this.previewSource !== null;
  }

  // --- segments ------------------------------------------------------------------------------

  /**
   * Places one sentence on the timeline right after the last segment (or now, when none is
   * scheduled), with `gap` seconds of silence after it. `onEnded` fires when the source finishes.
   */
  schedule(input: SegmentInput, gap: number, onEnded: (segment: ScheduledSegment) => void): void {
    const ctx = this.getContext();
    const last = this.scheduled[this.scheduled.length - 1];
    const startAt = last === undefined ? Math.max(0, ctx.currentTime) : last.endAt;
    const buffer = ctx.createBuffer(1, input.audio.length, input.sampleRate);
    buffer.copyToChannel(input.audio, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    const segment: ScheduledSegment = {
      index: input.index,
      textBase: input.textBase,
      source,
      words: input.words,
      estimated: input.estimated,
      startAt,
      duration: buffer.duration,
      endAt: startAt + buffer.duration + gap,
      ended: false,
      stopped: false,
    };
    source.onended = () => onEnded(segment);
    this.scheduled.push(segment);
    try {
      source.start(startAt);
    } catch {
      // A closed context rejects new sources; the next session creates a fresh one.
    }
  }

  /** Drops a segment that finished playing on its own. */
  removeEnded(segment: ScheduledSegment): void {
    const position = this.scheduled.indexOf(segment);
    if (position >= 0) this.scheduled.splice(position, 1);
  }

  /** Stops and removes the segment for one sentence (its DOM range vanished). */
  stopSegmentAt(index: number): void {
    const segment = this.scheduled.find((candidate) => candidate.index === index);
    if (segment === undefined) return;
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

  stopAllSources(): void {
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

  hasAudioFor(index: number): boolean {
    return this.scheduled.some((segment) => segment.index === index);
  }

  /** The last segment whose start time has been reached. */
  audibleSegment(now: number): ScheduledSegment | null {
    let audible: ScheduledSegment | null = null;
    for (const segment of this.scheduled) {
      if (segment.startAt <= now + 1e-3) audible = segment;
      else break;
    }
    return audible;
  }

  /** Seconds the playhead sentence has been playing (0 without a context or segment). */
  secondsIntoPlayhead(playheadIndex: number): number {
    const ctx = this.ctx;
    if (ctx === null) return 0;
    const now = ctx.currentTime;
    const segment = this.audibleSegment(now) ?? this.scheduled.find((item) => item.index === playheadIndex);
    if (segment === undefined) return 0;
    return Math.max(0, now - segment.startAt);
  }

  // --- position clock ------------------------------------------------------------------------

  startPositionClock(): void {
    this.schedulePositionTick(this.currentTime());
  }

  stopPositionClock(): void {
    if (this.positionTimer !== null) {
      clearTimeout(this.positionTimer);
      this.positionTimer = null;
    }
  }

  /** setTimeout to the next word boundary (or sentence start), with a heartbeat cap (PB position). */
  schedulePositionTick(now: number): void {
    this.stopPositionClock();
    if (!this.options.isTicking()) return;

    let wait = this.options.heartbeatMs / 1000;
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
    const delay = Math.max(this.options.minTickMs, Math.round(wait * 1000));
    this.positionTimer = setTimeout(() => {
      this.positionTimer = null;
      this.options.onTick();
    }, delay);
  }
}
