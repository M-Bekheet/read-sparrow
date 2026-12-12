import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ContentCommand,
  EngineWorkerEvent,
  OffscreenEvent,
  PlaybackState,
  SessionSentence,
  StateMessage,
  NoticeKind,
} from '../src/shared/messages';
import type { EngineError } from '../src/engine/types';
import { fakeAudioLength, fakeWordTimings } from '../src/engine/fake';
import {
  PlaybackController,
  type AudioBufferLike,
  type AudioContextLike,
  type AudioSourceLike,
  type ControllerSettings,
  type EnginePort,
  type SettingsPort,
} from '../src/offscreen/controller';
import { DEFAULT_CONTROLLER_CONFIG, DOWNLOAD_FAILED_MESSAGE } from '../src/offscreen/controller';
import { DEFAULT_LOCAL_SETTINGS, type LocalSettings } from '../src/shared/settings';

const SESSION = 'ra_controller_test';

// ---------------------------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------------------------

interface PostedRequest {
  type: string;
  sessionId?: string;
  generationId?: number;
  jobId?: string;
  request?: { text: string; lang: string; voice: string; speed: number };
  variant?: string;
  requestId?: string;
  lang?: string;
  voice?: string;
  text?: string;
  opts?: { wasmPaths?: string; downloadVariant?: string; variant?: string };
}

class FakeBuffer implements AudioBufferLike {
  readonly duration: number;
  readonly length: number;
  constructor(length: number, sampleRate: number) {
    this.length = length;
    this.duration = sampleRate > 0 ? length / sampleRate : 0;
  }
  copyToChannel(): void {}
}

class FakeSource implements AudioSourceLike {
  buffer: AudioBufferLike | null = null;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stopped = false;
  disconnected = false;
  ended = false;
  connect(): void {}
  disconnect(): void {
    this.disconnected = true;
  }
  start(when = 0): void {
    this.startedAt = when;
  }
  stop(): void {
    this.stopped = true;
  }
}

class FakeAudioContext implements AudioContextLike {
  currentTime = 0;
  state = 'running';
  destination = {};
  readonly sources: FakeSource[] = [];
  resumeCalls = 0;
  suspendCalls = 0;
  closed = false;
  createBuffer(_channels: number, length: number, sampleRate: number): AudioBufferLike {
    return new FakeBuffer(length, sampleRate);
  }
  createBufferSource(): AudioSourceLike {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }
  async resume(): Promise<void> {
    this.resumeCalls += 1;
    this.state = 'running';
  }
  async suspend(): Promise<void> {
    this.suspendCalls += 1;
    this.state = 'suspended';
  }
  close(): void {
    this.closed = true;
    this.state = 'closed';
  }
  /** Moves the clock and fires onended for sources that reached their end. */
  advance(seconds: number): void {
    this.currentTime += seconds;
    for (const source of this.sources) {
      if (source.stopped || source.ended || source.startedAt === null || source.buffer === null) continue;
      if (this.currentTime >= source.startedAt + source.buffer.duration) {
        source.ended = true;
        source.onended?.();
      }
    }
  }
}

type PendingSynthesis = {
  jobId: string;
  sessionId: string;
  generationId: number;
  request: NonNullable<PostedRequest['request']>;
};

class FakeEnginePort implements EnginePort {
  readonly posted: PostedRequest[] = [];
  private messageHandler: ((data: unknown) => void) | null = null;
  private errorHandler: ((error: unknown) => void) | null = null;
  terminated = false;
  cached = true;
  bytes = 92_000_000;
  device: 'none' | 'wasm' = 'wasm';
  kind: 'fake' | 'kitten' = 'fake';
  /** When true, `load` gets no answer (a download in progress); use `send` to drive it. */
  holdLoad = false;
  /** When true, synthesis results are held until `deliver`. */
  holdSynthesis = false;
  readonly pending: PendingSynthesis[] = [];
  readonly loadErrors: EngineError[] = [];
  /** Called for each synthesis request before its result is produced (RTF simulation). */
  onSynthesize: ((request: PendingSynthesis) => void) | null = null;
  /** The worker's own synthesis time sent with each result (absent: like an older worker). */
  synthesisMs: number | undefined = undefined;
  /** Answer every voice preview with this error (null: a one-second sample). */
  previewError: EngineError | null = null;
  /** When true, previews are held until `answerPreviews`. */
  holdPreview = false;
  readonly heldPreviews: PostedRequest[] = [];

  post(message: unknown): void {
    const request = message as PostedRequest;
    this.posted.push(request);
    if (request.type === 'modelStatus') {
      this.reply({
        type: 'modelStatus',
        sessionId: request.sessionId ?? '',
        generationId: request.generationId ?? 0,
        variant: request.variant ?? 'nano',
        cached: this.cached,
        bytes: this.bytes,
      });
      return;
    }
    if (request.type === 'preview') {
      if (this.holdPreview) this.heldPreviews.push(request);
      else this.answerPreview(request);
      return;
    }
    if (request.type === 'load') {
      if (this.holdLoad) return;
      const error = this.loadErrors.shift();
      this.reply(
        error === undefined
          ? {
              type: 'ready',
              sessionId: request.sessionId ?? '',
              generationId: request.generationId ?? 0,
              engine: this.kind,
              device: this.device,
            }
          : {
              type: 'error',
              sessionId: request.sessionId ?? '',
              generationId: request.generationId ?? 0,
              error,
            },
      );
      return;
    }
    if (request.type === 'synthesize' && request.request !== undefined && request.jobId !== undefined) {
      const pendingJob: PendingSynthesis = {
        jobId: request.jobId,
        sessionId: request.sessionId ?? '',
        generationId: request.generationId ?? 0,
        request: request.request,
      };
      if (this.holdSynthesis) {
        this.pending.push(pendingJob);
        return;
      }
      this.deliver(pendingJob);
    }
  }

  deliver(job: PendingSynthesis): void {
    this.onSynthesize?.(job);
    const words = fakeWordTimings(job.request.text, { speed: job.request.speed });
    const result = {
      audio: new Float32Array(fakeAudioLength(words)),
      sampleRate: 24000,
      words,
    };
    this.reply({
      type: 'result',
      sessionId: job.sessionId,
      generationId: job.generationId,
      jobId: job.jobId,
      result,
      ...(this.synthesisMs === undefined ? {} : { synthesisMs: this.synthesisMs }),
    });
  }

  private answerPreview(request: PostedRequest): void {
    if (this.previewError !== null) {
      this.reply({ type: 'previewError', requestId: request.requestId, error: this.previewError });
      return;
    }
    this.reply({ type: 'previewResult', requestId: request.requestId, audio: new Float32Array(24_000), sampleRate: 24_000 });
  }

  answerPreviews(): void {
    for (const request of this.heldPreviews.splice(0)) this.answerPreview(request);
  }

  deliverPending(): void {
    const jobs = this.pending.splice(0);
    for (const job of jobs) this.deliver(job);
  }

  /** Delivers an arbitrary worker event (progress, ready, error). */
  send(event: Record<string, unknown>): void {
    this.reply(event);
  }

  triggerError(error: unknown): void {
    this.errorHandler?.(error);
  }

  private reply(event: EngineWorkerEvent | Record<string, unknown>): void {
    queueMicrotask(() => {
      if (!this.terminated) this.messageHandler?.(event);
    });
  }

  onMessage(handler: (data: unknown) => void): void {
    this.messageHandler = handler;
  }
  onError(handler: (error: unknown) => void): void {
    this.errorHandler = handler;
  }
  terminate(): void {
    this.terminated = true;
  }
}

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

const SENTENCES: SessionSentence[] = [
  { id: 's0', blockId: 'b0', text: 'First paragraph sentence one.', lang: 'en', kind: 'paragraph', blockStart: true },
  { id: 's1', blockId: 'b0', text: 'First paragraph sentence two.', lang: 'en', kind: 'paragraph' },
  { id: 's2', blockId: 'b1', text: 'Second paragraph starts here.', lang: 'en', kind: 'paragraph', blockStart: true },
  { id: 's3', blockId: 'b2', text: 'Third paragraph is a heading.', lang: 'en', kind: 'heading', blockStart: true },
  { id: 's4', blockId: 'b3', text: 'Fourth paragraph ends the article.', lang: 'en', kind: 'paragraph', blockStart: true },
];

interface Harness {
  controller: PlaybackController;
  ports: FakeEnginePort[];
  engine(): FakeEnginePort;
  ctx: FakeAudioContext;
  events: OffscreenEvent[];
  saved: Array<Partial<LocalSettings>>;
  states(): PlaybackState[];
  stateMessages(): StateMessage[];
  lastState(): PlaybackState | undefined;
  notices(): NoticeKind[];
  flush(rounds?: number): Promise<void>;
  command(payload: Record<string, unknown> & { type: string }): void;
  start(options?: { sentences?: SessionSentence[]; startSentence?: number; startChar?: number; sessionId?: string }): Promise<void>;
  advance(seconds: number): Promise<void>;
  closeCalls(): number;
  settings: { sync: ControllerSettings['sync'] };
}

let closed = 0;

async function createHarness(
  options: {
    sync?: Partial<ControllerSettings['sync']>;
    local?: Partial<LocalSettings>;
    cached?: boolean;
    sentences?: SessionSentence[];
    config?: Partial<typeof DEFAULT_CONTROLLER_CONFIG>;
    persistStorage?: () => Promise<boolean>;
  } = {},
): Promise<Harness> {
  closed = 0;
  const unused = [new FakeEnginePort()];
  const ports: FakeEnginePort[] = [];
  const ctx = new FakeAudioContext();
  const events: OffscreenEvent[] = [];
  const saved: Harness['saved'] = [];
  const settingsState = {
    sync: {
      voiceByLang: { en: 'eleanor', es: 'sofia' },
      speed: 1,
      langOverride: 'auto' as const,
      autoScroll: true,
      highlight: 'word' as const,
      highlightColor: '#eab308',
      ...options.sync,
    },
  };
  const settings: SettingsPort = {
    load: async () => ({
      sync: { ...settingsState.sync, voiceByLang: { ...settingsState.sync.voiceByLang } },
      local: { ...DEFAULT_LOCAL_SETTINGS, ...options.local },
    }),
    save: async (patch) => {
      saved.push(patch);
    },
  };
  const controller = new PlaybackController({
    emit: (event) => events.push(event),
    createEngine: () => {
      const port = unused.shift() ?? new FakeEnginePort();
      port.cached = options.cached ?? true;
      ports.push(port);
      return port;
    },
    createAudioContext: () => ctx,
    settings,
    now: () => 1_000,
    closeOffscreen: () => {
      closed += 1;
    },
    config: { ...DEFAULT_CONTROLLER_CONFIG, requestDelayMs: 0, ...options.config },
    ...(options.persistStorage === undefined ? {} : { persistStorage: options.persistStorage }),
  });

  const harness: Harness = {
    controller,
    ports,
    engine: () => (ports[ports.length - 1] ?? unused[0]) as FakeEnginePort,
    ctx,
    events,
    saved,
    settings: settingsState,
    states: () =>
      events
        .filter((event): event is StateMessage => event.type === 'state')
        .map((event) => event.state),
    stateMessages: () => events.filter((event): event is StateMessage => event.type === 'state'),
    lastState: () => harness.states()[harness.states().length - 1],
    notices: () =>
      events
        .filter((event): event is Extract<OffscreenEvent, { type: 'notice' }> => event.type === 'notice')
        .map((event) => event.kind),
    async flush(rounds = 30): Promise<void> {
      for (let round = 0; round < rounds; round += 1) {
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(0);
      }
    },
    command(payload): void {
      const scope = controller.getScope();
      controller.handleCommand({
        ...payload,
        sessionId: scope?.sessionId ?? SESSION,
        generationId: scope?.generationId ?? 0,
      } as ContentCommand);
    },
    async start(startOptions = {}): Promise<void> {
      controller.handleCommand({
        type: 'startSession',
        sessionId: startOptions.sessionId ?? SESSION,
        generationId: 0,
        sentences: startOptions.sentences ?? options.sentences ?? SENTENCES,
        startSentence: startOptions.startSentence ?? 0,
        startChar: startOptions.startChar ?? 0,
      });
      await harness.flush();
    },
    async advance(seconds): Promise<void> {
      const step = 0.1;
      let remaining = seconds;
      while (remaining > 1e-9) {
        const delta = Math.min(step, remaining);
        ctx.advance(delta);
        await vi.advanceTimersByTimeAsync(Math.round(delta * 1000));
        remaining -= delta;
      }
      await harness.flush(3);
    },
    closeCalls: () => closed,
  };
  return harness;
}

function synthesizeRequests(engine: FakeEnginePort, generationId?: number): PostedRequest[] {
  return engine.posted.filter(
    (message) =>
      message.type === 'synthesize' &&
      (generationId === undefined || message.generationId === generationId),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('controller: start and look-ahead', () => {
  it('asks the worker for the model status, loads, and plays the first sentence', async () => {
    const h = await createHarness();
    await h.start();

    const engine = h.engine();
    expect(engine.posted.map((message) => message.type)).toEqual(
      expect.arrayContaining(['modelStatus', 'load', 'synthesize']),
    );
    expect(h.states()).toEqual(expect.arrayContaining(['loadingModel', 'buffering', 'playing']));
    expect(h.lastState()).toBe('playing');
    expect(h.ctx.sources.length).toBeGreaterThan(0);
    expect(h.controller.snapshot().index).toBe(0);
  });

  it('always synthesizes at 1× and stretches to 3× itself, with no notice', async () => {
    const h = await createHarness({ sync: { speed: 3 } });
    await h.start();
    await h.flush();
    expect(synthesizeRequests(h.engine())[0]?.request?.speed).toBe(1);
    const raw = fakeAudioLength(fakeWordTimings(SENTENCES[0]!.text, { speed: 1 }));
    expect(h.ctx.sources[0]?.buffer?.duration).toBeCloseTo(Math.round(raw / 3) / 24000, 6);
    expect(h.notices()).toEqual([]);
  });

  it('requests the current sentence plus two look-ahead sentences (PB-4)', async () => {
    const h = await createHarness();
    h.engine().holdSynthesis = true;
    await h.start();
    await h.flush();

    const jobs = synthesizeRequests(h.engine());
    expect(jobs.map((job) => job.jobId?.split(':')[2])).toEqual(['0', '1', '2']);
    expect(h.lastState()).toBe('buffering');
  });

  it('schedules consecutive sentences back to back with the PB-5 gap between blocks', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();

    expect(h.ctx.sources.length).toBeGreaterThanOrEqual(3);
    const first = h.ctx.sources[0] as FakeSource;
    const second = h.ctx.sources[1] as FakeSource;
    const third = h.ctx.sources[2] as FakeSource;

    // s0 and s1 share a block: gapless.
    expect(second.startedAt).toBeCloseTo((first.startedAt ?? 0) + (first.buffer?.duration ?? 0), 5);
    // s1 ends block b0 and s2 starts b1: 300 ms of silence (PB-5).
    expect(third.startedAt).toBeCloseTo((second.startedAt ?? 0) + (second.buffer?.duration ?? 0) + 0.3, 5);
  });
});

describe('controller: appendSentences (progressive PDF pages)', () => {
  const MORE: SessionSentence[] = [
    { id: 's5', blockId: 'b4', text: 'Appended page sentence one.', lang: 'en', kind: 'paragraph', blockStart: true },
    { id: 's6', blockId: 'b4', text: 'Appended page sentence two.', lang: 'en', kind: 'paragraph' },
  ];

  it('appends without interrupting playback or bumping the generation', async () => {
    const h = await createHarness();
    await h.start();
    const generation = h.controller.getScope()?.generationId;
    const sources = h.ctx.sources.slice();

    h.command({ type: 'appendSentences', sentences: MORE });
    await h.flush();

    expect(h.controller.getScope()?.generationId).toBe(generation);
    expect(h.lastState()).toBe('playing');
    expect(h.controller.snapshot().index).toBe(0);
    expect(sources.every((source) => h.ctx.sources.includes(source))).toBe(true);
  });

  it('ignores an empty list', async () => {
    const h = await createHarness();
    await h.start();
    const posted = h.engine().posted.length;
    h.command({ type: 'appendSentences', sentences: [] });
    await h.flush();
    expect(h.engine().posted.length).toBe(posted);
    expect(h.lastState()).toBe('playing');
  });

  it('keeps playing past the original last sentence into the appended ones', async () => {
    const h = await createHarness({ sentences: [SENTENCES[0] as SessionSentence, SENTENCES[1] as SessionSentence] });
    await h.start();
    h.command({ type: 'appendSentences', sentences: MORE });
    await h.flush();
    const requested = synthesizeRequests(h.engine()).map((job) => job.jobId?.split(':')[2]);
    expect(requested).toEqual(expect.arrayContaining(['2']));

    await h.advance(30);
    expect(h.controller.snapshot().index).toBeGreaterThanOrEqual(2);
  });

  it('does not restart a finished session', async () => {
    const h = await createHarness({ sentences: [SENTENCES[0] as SessionSentence] });
    await h.start();
    await h.flush();
    await h.advance(5);
    expect(h.lastState()).toBe('finished');
    const posted = h.engine().posted.length;

    h.command({ type: 'appendSentences', sentences: MORE });
    await h.flush();
    expect(h.lastState()).toBe('finished');
    expect(h.engine().posted.length).toBe(posted);
  });
});

describe('controller: model consent', () => {
  it('shows downloadConsent with the size and loads after consentDownload', async () => {
    const h = await createHarness({ cached: false });
    await h.start();

    expect(h.lastState()).toBe('downloadConsent');
    const consent = h
      .stateMessages()
      .find((message) => message.state === 'downloadConsent');
    expect(consent?.downloadSizeBytes).toBe(92_000_000);

    h.command({ type: 'consentDownload' });
    await h.flush();
    expect(h.lastState()).toBe('playing');
    expect(h.engine().posted.some((message) => message.type === 'load')).toBe(true);
  });

  it('asks the browser to keep the model (persistent storage) when the user consents in the player', async () => {
    let persisted = 0;
    const h = await createHarness({
      cached: false,
      persistStorage: async () => {
        persisted += 1;
        return true;
      },
    });
    await h.start();
    expect(persisted).toBe(0);
    h.command({ type: 'consentDownload' });
    await h.flush();
    expect(persisted).toBe(1);
    expect(h.lastState()).toBe('playing');
  });

  it('passes the consented variant to the load', async () => {
    const h = await createHarness({ cached: false });
    await h.start();
    h.command({ type: 'consentDownload' });
    await h.flush();
    const load = h.engine().posted.find((message) => message.type === 'load');
    expect(load?.opts?.downloadVariant).toBe('nano');
  });

  it('uses the stored model for the status query, the load and the voice', async () => {
    const h = await createHarness({ local: { modelVariant: 'mini' }, sync: { voiceByLang: { en: 'eleanor', es: 'sofia' } } });
    await h.start();
    const posted = h.engine().posted;
    expect(posted.find((message) => message.type === 'modelStatus')?.variant).toBe('mini');
    expect(posted.find((message) => message.type === 'load')?.opts?.variant).toBe('mini');
    expect(h.lastState()).toBe('playing');
  });

  it('defaults to nano and sends the nano variant', async () => {
    const h = await createHarness();
    await h.start();
    expect(h.engine().posted.find((message) => message.type === 'modelStatus')?.variant).toBe('nano');
    expect(h.engine().posted.find((message) => message.type === 'load')?.opts?.variant).toBe('nano');
  });

  it('a consent that names mini downloads mini, loads it and remembers the choice', async () => {
    const h = await createHarness({ cached: false });
    await h.start();
    expect(h.lastState()).toBe('downloadConsent');
    h.command({ type: 'consentDownload', variant: 'mini' });
    await h.flush();
    const load = h.engine().posted.filter((message) => message.type === 'load').at(-1);
    expect(load?.opts).toMatchObject({ variant: 'mini', downloadVariant: 'mini' });
    expect(h.saved).toContainEqual({ modelVariant: 'mini' });
    expect(h.lastState()).toBe('playing');
  });

  it('asks again when the load finds the model missing after a cached status (B2)', async () => {
    const h = await createHarness();
    h.engine().loadErrors.push({ code: 'download-required', message: 'missing', neededBytes: 42_044_386 });
    await h.start();
    await h.flush();

    expect(h.lastState()).toBe('downloadConsent');
    expect(h.stateMessages().at(-1)?.downloadSizeBytes).toBe(42_044_386);
    const loads = h.engine().posted.filter((message) => message.type === 'load');
    expect(loads.every((message) => message.opts?.downloadVariant === undefined)).toBe(true);

    h.command({ type: 'consentDownload' });
    await h.flush();
    expect(h.engine().posted.filter((message) => message.type === 'load').at(-1)?.opts?.downloadVariant).toBe('nano');
    expect(h.lastState()).toBe('playing');
  });

  it('aborts the download when the session stops mid-download (B3)', async () => {
    const h = await createHarness({ cached: false });
    await h.start();
    h.engine().holdLoad = true;
    h.command({ type: 'consentDownload' });
    await h.flush();
    const scope = h.controller.getScope();
    h.engine().send({ type: 'progress', phase: 'download', loaded: 10, total: 100, ...scope });
    await h.flush();
    h.command({ type: 'stop' });
    await h.flush();
    expect(h.engine().posted.some((message) => message.type === 'abortLoad')).toBe(true);
  });

  it('does not abort a load that is past the download', async () => {
    const h = await createHarness({ cached: true });
    h.engine().holdLoad = true;
    await h.start();
    const scope = h.controller.getScope();
    h.engine().send({ type: 'progress', phase: 'load', loaded: 1, total: 3, ...scope });
    await h.flush();
    h.command({ type: 'stop' });
    await h.flush();
    expect(h.engine().posted.some((message) => message.type === 'abortLoad')).toBe(false);
  });

  it('cancelDownload aborts and returns to the consent prompt; Download resumes', async () => {
    const h = await createHarness({ cached: false });
    await h.start();
    h.engine().holdLoad = true;
    h.command({ type: 'consentDownload' });
    await h.flush();
    const scope = h.controller.getScope();
    h.engine().send({ type: 'progress', phase: 'download', loaded: 10, total: 92_000_000, ...scope });
    await h.flush();
    h.command({ type: 'cancelDownload' });
    await h.flush();

    expect(h.engine().posted.some((message) => message.type === 'abortLoad')).toBe(true);
    expect(h.lastState()).toBe('downloadConsent');
    expect(h.controller.getScope()).not.toBeNull();

    h.engine().holdLoad = false;
    h.command({ type: 'consentDownload' });
    await h.flush();
    expect(h.engine().posted.filter((message) => message.type === 'load').at(-1)?.opts?.downloadVariant).toBe('nano');
    expect(h.lastState()).toBe('playing');
  });

  it('forwards only download-phase progress, with a rate once measurable', async () => {
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const h = await createHarness({ cached: false });
    await h.start();
    h.engine().holdLoad = true;
    h.command({ type: 'consentDownload' });
    await h.flush();
    const scope = h.controller.getScope();
    h.engine().send({ type: 'progress', phase: 'load', loaded: 1, total: 3, ...scope });
    await h.flush();
    expect(h.events.filter((event) => event.type === 'downloadProgress')).toHaveLength(0);
    now = 0;
    h.engine().send({ type: 'progress', phase: 'download', loaded: 0, total: 10_000_000, ...scope });
    await h.flush();
    const progress = h.events.filter((event) => event.type === 'downloadProgress');
    expect(progress).toHaveLength(1);
    expect(progress[0]).not.toHaveProperty('bytesPerSecond');
  });

  it('passes the backup-source flag through to the player', async () => {
    const h = await createHarness({ cached: false });
    await h.start();
    h.engine().holdLoad = true;
    h.command({ type: 'consentDownload' });
    await h.flush();
    const scope = h.controller.getScope();
    h.engine().send({ type: 'progress', phase: 'download', loaded: 5, total: 100, backup: true, ...scope });
    await h.flush();
    expect(h.events.filter((event) => event.type === 'downloadProgress').at(-1)).toMatchObject({ loaded: 5, total: 100, backup: true });
    expect(h.lastState()).toBe('loadingModel');
  });

  it('after every source failed: a plain error, and Try again resumes without asking again', async () => {
    const h = await createHarness({ cached: false });
    await h.start();
    h.engine().loadErrors.push({ code: 'download-failed', message: 'kitten_tts_2_nano_en.onnx could not be downloaded from any source' });
    h.command({ type: 'consentDownload' });
    await h.flush();
    expect(h.lastState()).toBe('error');
    expect(h.stateMessages().at(-1)?.error).toEqual({ code: 'network', message: DOWNLOAD_FAILED_MESSAGE });

    // Try again (the player sends play), twice in a row: one new load, with the consent kept.
    const loadsBefore = h.engine().posted.filter((message) => message.type === 'load').length;
    h.command({ type: 'play' });
    h.command({ type: 'play' });
    await h.flush();
    const loads = h.engine().posted.filter((message) => message.type === 'load');
    expect(loads).toHaveLength(loadsBefore + 1);
    expect(loads.at(-1)?.opts?.downloadVariant).toBe('nano');
    expect(h.lastState()).toBe('playing');
  });

  it('returns to idle with a message on declineDownload', async () => {
    const h = await createHarness({ cached: false });
    await h.start();
    h.command({ type: 'declineDownload' });
    await h.flush();

    expect(h.lastState()).toBe('idle');
    expect(h.controller.getScope()).toBeNull();
    const notice = h.events.find(
      (event): event is Extract<OffscreenEvent, { type: 'notice' }> => event.type === 'notice',
    );
    expect(notice?.message).toContain('Voice model not downloaded');
  });
});

describe('controller: download manager (options / onboarding)', () => {
  function makeController(port: FakeEnginePort, broadcasts: unknown[], online = true): PlaybackController {
    return new PlaybackController({
      emit: () => {},
      createEngine: () => port,
      createAudioContext: () => new FakeAudioContext(),
      broadcast: (event) => broadcasts.push(event),
      persistStorage: async () => true,
      isOnline: () => online,
      now: () => 0,
    });
  }

  it('reports the inventory from the worker', async () => {
    const port = new FakeEnginePort();
    const controller = makeController(port, []);
    const pending = controller.modelInventory();
    await Promise.resolve();
    const request = port.posted.find((message) => message.type === 'inventory');
    expect(request).toBeDefined();
    port.send({
      type: 'inventory',
      sessionId: request?.sessionId,
      generationId: 0,
      variants: [{ variant: 'nano', revision: '0843ae614780b04e4260c91b601e374c4b81250d', bytes: 42, cached: true, onDisk: 42 }],
    });
    await vi.advanceTimersByTimeAsync(0);
    const inventory = await pending;
    expect(inventory.variants).toEqual([{ variant: 'nano', revision: '0843ae614780b04e4260c91b601e374c4b81250d', bytes: 42, cached: true, onDisk: 42 }]);
    expect(inventory.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(inventory.activeDownload).toBeNull();
  });

  it('broadcasts progress and completion, and keeps the document alive meanwhile', async () => {
    const port = new FakeEnginePort();
    const broadcasts: Array<{ phase: string; loaded: number }> = [];
    const controller = makeController(port, broadcasts);
    await controller.downloadModel('nano');
    const request = port.posted.find((message) => message.type === 'download') as { sessionId: string; variant?: string } | undefined;
    expect(request?.variant).toBe('nano');
    port.send({ type: 'progress', phase: 'download', sessionId: request?.sessionId, generationId: 0, loaded: 50, total: 100 });
    await vi.advanceTimersByTimeAsync(0);
    expect(broadcasts.at(-1)).toMatchObject({ phase: 'downloading', loaded: 50 });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(controller.snapshot().state).toBe('idle');
    port.send({ type: 'downloaded', sessionId: request?.sessionId, generationId: 0, variant: 'nano' });
    await vi.advanceTimersByTimeAsync(0);
    expect(broadcasts.at(-1)).toMatchObject({ phase: 'done', variant: 'nano' });
  });

  it('cancels and reports offline failures in plain words', async () => {
    const port = new FakeEnginePort();
    const broadcasts: Array<{ phase: string; error?: { code: string; message: string } }> = [];
    const controller = makeController(port, broadcasts, false);
    await controller.downloadModel('nano');
    controller.cancelModelDownload();
    expect(port.posted.some((message) => message.type === 'abortDownload')).toBe(true);
    const scope = (port.posted.find((message) => message.type === 'download') as { sessionId: string }).sessionId;
    port.send({ type: 'error', sessionId: scope, generationId: 0, error: { code: 'cancelled', message: 'x' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(broadcasts.at(-1)?.phase).toBe('cancelled');

    await controller.downloadModel('nano');
    port.send({ type: 'error', sessionId: scope, generationId: 0, error: { code: 'download-failed', message: 'fetch failed' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(broadcasts.at(-1)).toMatchObject({ phase: 'error', error: { code: 'offline' } });
  });

  it('claims the download before awaiting storage persistence, so a second request cannot start another', async () => {
    const port = new FakeEnginePort();
    let release: (value: boolean) => void = () => {};
    const controller = new PlaybackController({
      emit: () => {},
      createEngine: () => port,
      createAudioContext: () => new FakeAudioContext(),
      persistStorage: () => new Promise<boolean>((resolve) => (release = resolve)),
      now: () => 0,
    });
    const first = controller.downloadModel('nano');
    const second = controller.downloadModel('nano');
    release(true);
    await Promise.all([first, second]);
    expect(port.posted.filter((message) => message.type === 'download')).toHaveLength(1);
  });

  it('reports a failed options download when the worker crashes, instead of leaving it running', async () => {
    const port = new FakeEnginePort();
    const broadcasts: Array<{ phase: string }> = [];
    const controller = makeController(port, broadcasts);
    await controller.downloadModel('nano');
    port.triggerError(new Error('worker died'));
    expect(broadcasts.at(-1)).toMatchObject({ phase: 'error' });
    // Not stuck as "already downloading": Try again starts a new download.
    await controller.downloadModel('nano');
    expect(port.posted.filter((message) => message.type === 'download')).toHaveLength(2);
  });

  it('cancels an options download before deleting the model', async () => {
    const port = new FakeEnginePort();
    const controller = makeController(port, []);
    await controller.downloadModel('nano');
    void controller.clearModel().catch(() => {});
    await Promise.resolve();
    const types = port.posted.map((message) => message.type);
    expect(types.indexOf('abortDownload')).toBeGreaterThan(-1);
    expect(types.indexOf('abortDownload')).toBeLessThan(types.indexOf('clearModel'));
  });

  it('treats a second request for the same download as a no-op', async () => {
    const port = new FakeEnginePort();
    const controller = makeController(port, []);
    await controller.downloadModel('nano');
    await expect(controller.downloadModel('nano')).resolves.toBeUndefined();
    expect(port.posted.filter((message) => message.type === 'download')).toHaveLength(1);
  });
});

describe('controller: interruption and stale work', () => {
  it('drops a result from a superseded generation', async () => {
    const h = await createHarness();
    h.engine().holdSynthesis = true;
    await h.start();
    await h.flush();
    const oldJob = h.engine().pending.find((job) => job.jobId.includes(':0:'));
    expect(oldJob).toBeDefined();
    const oldGeneration = h.controller.getScope()?.generationId ?? 0;

    h.command({ type: 'nextBlock' });
    await h.flush();
    const generation = h.controller.getScope()?.generationId ?? 0;
    expect(generation).toBe(oldGeneration + 1);
    const newJob = h.engine().pending.find((job) => job.generationId === generation);
    expect(newJob).toBeDefined();

    const sourcesBefore = h.ctx.sources.length;
    h.engine().deliver(oldJob!);
    await h.flush();
    // The stale audio never reaches the AudioContext and the player keeps buffering.
    expect(h.ctx.sources.length).toBe(sourcesBefore);
    expect(h.lastState()).toBe('buffering');

    h.engine().deliver(newJob!);
    await h.flush();
    expect(h.lastState()).toBe('playing');
  });

  it('coalesces ten rapid Next presses into one synthesis request for the last target', async () => {
    const blocks: SessionSentence[] = Array.from({ length: 12 }, (_value, index) => ({
      id: `s${index}`,
      blockId: `b${index}`,
      text: `Paragraph number ${index} has a few words.`,
      lang: 'en' as const,
      kind: 'paragraph' as const,
      blockStart: true,
    }));
    const h = await createHarness({ sentences: blocks });
    await h.start({ sentences: blocks });
    await h.flush();
    h.engine().holdSynthesis = true;
    h.engine().pending.length = 0;

    for (let index = 0; index < 10; index += 1) h.command({ type: 'nextBlock' });
    await h.flush();

    const generation = h.controller.getScope()?.generationId ?? 0;
    const indices = synthesizeRequests(h.engine(), generation).map((job) => job.jobId?.split(':')[2]);
    // Every sentence is its own block: ten presses land on the eleventh block (index 10), and the
    // intermediate targets 1..9 never reach the engine.
    expect(indices).toEqual(['10', '11']);
    expect(h.controller.snapshot().index).toBe(10);
  });

  it('seeks to the word at the offset and rebases word character spans', async () => {
    const h = await createHarness();
    h.engine().holdSynthesis = true;
    await h.start();
    await h.flush();
    h.engine().pending.length = 0;

    h.command({ type: 'seek', sentenceId: 's0', charOffset: 22 });
    await h.flush();
    const generation = h.controller.getScope()?.generationId ?? 0;
    const requests = synthesizeRequests(h.engine(), generation).filter(
      (job) => job.jobId?.split(':')[2] === '0',
    );
    const request = requests.at(-1);
    const original = SENTENCES[0]?.text ?? '';
    expect(request?.request?.text).toBe(original.slice(16));
    expect(request?.request?.text).toBe('sentence one.');

    const job = h.engine().pending.find(
      (candidate) => candidate.generationId === generation && candidate.jobId.split(':')[2] === '0',
    );
    expect(job).toBeDefined();
    h.engine().deliver(job!);
    await h.flush();

    const positions = h.events.filter(
      (event): event is Extract<OffscreenEvent, { type: 'position' }> => event.type === 'position',
    );
    const last = positions.at(-1);
    expect(last?.sentenceId).toBe('s0');
    expect(last?.charStart).toBeGreaterThanOrEqual(16);
    expect(last?.estimated).toBe(false);
  });

  it('skips a vanished look-ahead sentence instead of stalling (EX-7)', async () => {
    const h = await createHarness({ sentences: SENTENCES.slice(0, 3) });
    h.engine().holdSynthesis = true;
    await h.start();
    await h.flush();

    h.command({ type: 'skipSentence', sentenceId: 's1' });
    await h.flush();

    for (const job of [...h.engine().pending]) {
      if (job.jobId.includes(':1:')) h.engine().pending.splice(h.engine().pending.indexOf(job), 1);
      else h.engine().deliver(job);
    }
    await h.flush();

    expect(h.controller.snapshot().scheduled).toEqual([0, 2]);
    expect(h.lastState()).toBe('playing');
  });

  it('restarts the current sentence on voice and language changes', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();
    h.engine().holdSynthesis = true;

    let generation = h.controller.getScope()?.generationId ?? 0;
    h.command({ type: 'setVoice', voice: 'martha' });
    await h.flush();
    expect(synthesizeRequests(h.engine(), generation + 1).at(-1)?.request?.voice).toBe('martha');

    generation = h.controller.getScope()?.generationId ?? 0;
    h.command({ type: 'setLangOverride', langOverride: 'es' });
    await h.flush();
    expect(synthesizeRequests(h.engine(), generation + 1).at(-1)?.request?.lang).toBe('es');
  });
});

describe('controller: pause and resume', () => {
  it('freezes the audio clock on pause and continues from the same point', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();

    await h.advance(1);
    h.command({ type: 'pause' });
    await h.flush();

    expect(h.ctx.suspendCalls).toBeGreaterThan(0);
    expect(h.ctx.state).toBe('suspended');
    expect(h.lastState()).toBe('paused');
    const pausedPosition = h.events
      .filter((event): event is Extract<OffscreenEvent, { type: 'position' }> => event.type === 'position')
      .at(-1);
    expect(pausedPosition?.sentenceId).toBe('s0');
    expect(pausedPosition?.audioTime).toBeCloseTo(1, 1);

    // Suspended time does not advance the clock.
    await vi.advanceTimersByTimeAsync(5_000);
    h.command({ type: 'resume' });
    await h.flush();
    expect(h.ctx.state).toBe('running');
    expect(h.lastState()).toBe('playing');

    await h.advance(0.5);
    const resumedPosition = h.events
      .filter((event): event is Extract<OffscreenEvent, { type: 'position' }> => event.type === 'position')
      .at(-1);
    expect(resumedPosition?.sentenceId).toBe('s0');
    expect(resumedPosition?.audioTime).toBeCloseTo(1.5, 1);
  });

  it('navigation while paused moves the position but stays paused (NV-3)', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();
    h.command({ type: 'pause' });
    await h.flush();
    h.engine().holdSynthesis = true;

    h.command({ type: 'nextBlock' });
    await h.flush();
    expect(h.lastState()).toBe('paused');
    const positions = h.events.filter(
      (event): event is Extract<OffscreenEvent, { type: 'position' }> => event.type === 'position',
    );
    expect(positions.at(-1)?.sentenceId).toBe('s2');
  });
});

describe('controller: navigation', () => {
  it('uses the two-second rule for Previous (NV-2)', async () => {
    const longText =
      'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo';
    const sentences: SessionSentence[] = [
      { id: 's0', blockId: 'b0', text: 'Opening paragraph.', lang: 'en', kind: 'paragraph', blockStart: true },
      { id: 's1', blockId: 'b1', text: longText, lang: 'en', kind: 'paragraph', blockStart: true },
      { id: 's2', blockId: 'b1', text: 'Second sentence of block one.', lang: 'en', kind: 'paragraph' },
      { id: 's3', blockId: 'b2', text: 'Last paragraph.', lang: 'en', kind: 'paragraph', blockStart: true },
    ];
    const h = await createHarness({ sentences });
    await h.start({ sentences, startSentence: 1 });
    await h.flush();
    await h.advance(1);

    // Within two seconds of the block start: the previous block.
    h.command({ type: 'prevBlock' });
    await h.flush();
    expect(h.controller.snapshot().index).toBe(0);

    // Five seconds in: restart the current block instead.
    h.command({ type: 'seek', sentenceId: 's1', charOffset: 0 });
    await h.flush();
    await h.advance(5);
    h.command({ type: 'prevBlock' });
    await h.flush();
    expect(h.controller.snapshot().index).toBe(1);
  });

  it('finishes the session on Next from the last block (NV-4)', async () => {
    const h = await createHarness({
      sentences: [SENTENCES[4] as SessionSentence, SENTENCES[4] as SessionSentence],
    });
    await h.start();
    await h.flush();
    h.command({ type: 'nextBlock' });
    await h.flush();
    expect(h.lastState()).toBe('finished');
  });

  describe('instant speed changes (cached 1× PCM)', () => {
    const rawLength = (index: number): number =>
      fakeAudioLength(fakeWordTimings(SENTENCES[index]!.text, { speed: 1 }));

    it('re-stretches playing and look-ahead audio with zero extra synthesis', async () => {
      const h = await createHarness();
      await h.start();
      await h.flush();
      const generation = h.controller.getScope()?.generationId;
      const before = synthesizeRequests(h.engine()).length;
      const scheduledBefore = h.controller.snapshot().scheduled;
      expect(scheduledBefore.length).toBeGreaterThan(1);
      const sourcesBefore = h.ctx.sources.length;

      h.command({ type: 'setSpeed', speed: 2 });
      await h.flush();

      expect(h.controller.getScope()?.generationId).toBe(generation);
      expect(h.engine().posted.some((m) => m.type === 'cancel' && m.generationId !== generation)).toBe(false);
      expect(synthesizeRequests(h.engine()).length).toBe(before);
      expect(h.controller.snapshot().scheduled).toEqual(scheduledBefore);
      expect(h.lastState()).toBe('playing');
      const fresh = h.ctx.sources.slice(sourcesBefore);
      expect(fresh.length).toBe(scheduledBefore.length);
      scheduledBefore.forEach((index, i) => {
        expect(fresh[i]?.buffer?.duration).toBeCloseTo(Math.round(rawLength(index) / 2) / 24000, 6);
      });
      expect(h.ctx.sources.slice(0, sourcesBefore).every((source) => source.stopped)).toBe(true);
    });

    it('stays paused on a speed change and resumes at the new speed without synthesis', async () => {
      const h = await createHarness();
      await h.start();
      await h.flush();
      h.command({ type: 'pause' });
      await h.flush();
      const before = synthesizeRequests(h.engine()).length;
      const sourcesBefore = h.ctx.sources.length;

      h.command({ type: 'setSpeed', speed: 2 });
      await h.flush();
      expect(h.lastState()).toBe('paused');
      expect(h.ctx.sources.length).toBe(sourcesBefore);
      expect(h.controller.snapshot().scheduled).toEqual([]);

      h.command({ type: 'resume' });
      await h.flush();
      expect(h.lastState()).toBe('playing');
      expect(synthesizeRequests(h.engine()).length).toBe(before);
      expect(h.ctx.sources[sourcesBefore]?.buffer?.duration).toBeCloseTo(Math.round(rawLength(0) / 2) / 24000, 6);
    });

    it('lets an in-flight 1× job finish and schedules it at the new speed', async () => {
      const h2 = await createHarness();
      await h2.start();
      await h2.flush();
      h2.engine().holdSynthesis = true;
      h2.command({ type: 'seek', sentenceId: 's3', charOffset: 0 });
      await h2.flush();
      expect(h2.engine().pending.length).toBeGreaterThan(0);
      const generation = h2.controller.getScope()?.generationId;
      const before = synthesizeRequests(h2.engine()).length;

      h2.command({ type: 'setSpeed', speed: 2 });
      await h2.flush();
      expect(h2.controller.getScope()?.generationId).toBe(generation);
      expect(synthesizeRequests(h2.engine()).length).toBe(before);
      expect(h2.lastState()).toBe('buffering');

      const sourcesBefore = h2.ctx.sources.length;
      h2.engine().deliverPending();
      await h2.flush();
      expect(h2.lastState()).toBe('playing');
      expect(h2.ctx.sources[sourcesBefore]?.buffer?.duration).toBeCloseTo(Math.round(rawLength(3) / 2) / 24000, 6);
    });

    it('evicts a sentence\'s raw audio when it ends', async () => {
      const h = await createHarness({ sentences: [SENTENCES[0]!, SENTENCES[1]!, SENTENCES[2]!] });
      await h.start();
      await h.flush();
      const cache = (): Map<number, unknown> =>
        (h.controller as unknown as { rawCache: Map<number, unknown> }).rawCache;
      expect([...cache().keys()].sort()).toEqual([0, 1, 2]);
      await h.advance(rawLength(0) / 24000 + 0.1);
      await h.flush();
      expect(cache().has(0)).toBe(false);
      expect(cache().has(1)).toBe(true);
      h.command({ type: 'stop' });
      expect(cache().size).toBe(0);
    });
  });

  it('keeps a finished session finished when settings or navigation arrive', async () => {
    const h = await createHarness({ sentences: [SENTENCES[0] as SessionSentence] });
    await h.start();
    await h.flush();
    await h.advance(5);
    expect(h.lastState()).toBe('finished');

    h.command({ type: 'setSpeed', speed: 1.6 });
    h.command({ type: 'nextBlock' });
    h.command({ type: 'prevBlock' });
    await h.flush();
    expect(h.lastState()).toBe('finished');
  });

  it('finishes at the end and restarts from zero on play (PB-8)', async () => {
    const h = await createHarness({ sentences: [SENTENCES[0] as SessionSentence] });
    await h.start();
    await h.flush();
    await h.advance(5);

    expect(h.lastState()).toBe('finished');
    const generation = h.controller.getScope()?.generationId ?? 0;
    const before = h.ctx.sources.length;

    h.command({ type: 'play' });
    await h.flush();
    expect(h.controller.getScope()?.generationId).toBe(generation + 1);
    expect(h.ctx.sources.length).toBeGreaterThan(before);
    expect(h.lastState()).toBe('playing');
    expect(h.controller.snapshot().index).toBe(0);
  });
});

describe('controller: one active session (PB-6)', () => {
  it('ends the previous session and tells its tab it stopped', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();

    h.controller.handleCommand({
      type: 'startSession',
      sessionId: 'ra_other_tab',
      generationId: 0,
      sentences: SENTENCES,
      startSentence: 0,
      startChar: 0,
    });
    await h.flush();

    const stopped = h
      .stateMessages()
      .find((message) => message.sessionId === SESSION && message.state === 'idle');
    expect(stopped).toBeDefined();
    expect(h.controller.getScope()?.sessionId).toBe('ra_other_tab');
    expect(h.lastState()).toBe('playing');
  });
});

describe('controller: errors and recovery', () => {
  it('shows an error when the model fails to load', async () => {
    const h = await createHarness();
    h.engine().loadErrors.push({ code: 'load-failed', message: 'broken' });
    await h.start();
    await h.flush();
    expect(h.lastState()).toBe('error');
  });

  it('reports a storage quota error with the needed size (ER-4)', async () => {
    const h = await createHarness();
    h.engine().loadErrors.push({ code: 'storage-quota', message: 'full', neededBytes: 96_000_000 });
    await h.start();
    await h.flush();

    const error = h.stateMessages().at(-1)?.error;
    expect(h.lastState()).toBe('error');
    expect(error?.code).toBe('storage');
    expect(error?.message).toContain('96 MB');
  });

  it('recovers from a worker crash once, then reports an error (ER-8)', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();
    expect(h.ports).toHaveLength(1);

    h.engine().triggerError(new Error('crash'));
    await h.flush();
    expect(h.ports).toHaveLength(2);
    expect(h.notices()).toContain('engineReloaded');
    expect(h.lastState()).toBe('playing');

    h.engine().triggerError(new Error('crash again'));
    await h.flush();
    expect(h.lastState()).toBe('error');
  });

  it('recreates the worker when a synthesis request times out (ER-8)', async () => {
    const h = await createHarness({
      config: { synthesisTimeoutMs: 5_000, loadTimeoutMs: 5_000 },
    });
    h.engine().holdSynthesis = true;
    await h.start();
    await h.flush();
    expect(h.ports).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(5_500);
    await h.flush();
    expect(h.ports).toHaveLength(2);
    expect(h.notices()).toContain('engineReloaded');
  });

  it('does not mistake look-ahead queueing for a stalled engine (ER-8)', async () => {
    const h = await createHarness({
      config: { synthesisTimeoutMs: 5_000, loadTimeoutMs: 5_000 },
    });
    h.engine().holdSynthesis = true;
    await h.start();
    await h.flush();
    expect(h.ports).toHaveLength(1);

    // The worker is healthy but slow: the first of three look-ahead jobs finishes after 4 s.
    // A per-job watchdog would fire at 5 s for the jobs still queued behind it.
    await vi.advanceTimersByTimeAsync(4_000);
    const first = h.engine().pending.shift();
    expect(first).toBeDefined();
    if (first !== undefined) h.engine().deliver(first);
    await h.flush();
    await vi.advanceTimersByTimeAsync(4_000);
    await h.flush();
    expect(h.ports, 'progress keeps the worker alive').toHaveLength(1);
    expect(h.notices()).not.toContain('engineReloaded');

    // No progress at all after that: the watchdog still recreates the worker.
    await vi.advanceTimersByTimeAsync(1_500);
    await h.flush();
    expect(h.ports).toHaveLength(2);
    expect(h.notices()).toContain('engineReloaded');
  });

  it('emits the slow-device notice after three slow WASM sentences (ER-6)', async () => {
    const h = await createHarness();
    let wall = 1_000;
    const controller = new PlaybackController({
      emit: (event) => h.events.push(event),
      createEngine: () => {
        const port = new FakeEnginePort();
        port.device = 'wasm';
        port.onSynthesize = () => {
          wall += 20_000;
        };
        h.ports.push(port);
        return port;
      },
      createAudioContext: () => h.ctx,
      settings: {
        load: async () => ({ sync: h.settings.sync, local: { ...DEFAULT_LOCAL_SETTINGS, backend: 'wasm' } }),
        save: async () => {},
      },
      now: () => wall,
      config: { ...DEFAULT_CONTROLLER_CONFIG, requestDelayMs: 0 },
    });
    controller.handleCommand({
      type: 'startSession',
      sessionId: SESSION,
      generationId: 0,
      sentences: SENTENCES,
      startSentence: 0,
      startChar: 0,
    });
    await h.flush(40);

    expect(h.notices()).toContain('slowDevice');
    expect(h.notices().filter((kind) => kind === 'slowDevice')).toHaveLength(1);
    controller.dispose();
  });

  /** A controller whose engine answers after `queueMs` of wall time, reporting `synthesisMs`. */
  async function timedController(queueMs: number, synthesisMs: number): Promise<{ h: Harness; controller: PlaybackController }> {
    const h = await createHarness();
    let wall = 1_000;
    const controller = new PlaybackController({
      emit: (event) => h.events.push(event),
      createEngine: () => {
        const port = new FakeEnginePort();
        port.device = 'wasm';
        port.synthesisMs = synthesisMs;
        port.onSynthesize = () => {
          wall += queueMs;
        };
        h.ports.push(port);
        return port;
      },
      createAudioContext: () => h.ctx,
      settings: {
        load: async () => ({ sync: h.settings.sync, local: { ...DEFAULT_LOCAL_SETTINGS, backend: 'wasm' } }),
        save: async () => {},
      },
      now: () => wall,
      config: { ...DEFAULT_CONTROLLER_CONFIG, requestDelayMs: 0 },
    });
    controller.handleCommand({
      type: 'startSession',
      sessionId: SESSION,
      generationId: 0,
      sentences: SENTENCES,
      startSentence: 0,
      startChar: 0,
    });
    await h.flush(40);
    return { h, controller };
  }

  it('measures engine speed by the worker\'s synthesis time, not the wait behind look-ahead jobs', async () => {
    // Every result arrives 20 s after its request (queued), but the engine took 50 ms for it.
    const { h, controller } = await timedController(20_000, 50);
    expect(h.notices()).not.toContain('slowDevice');
    controller.dispose();
  });

  it('still warns when the worker itself synthesizes slower than real time', async () => {
    const { h, controller } = await timedController(0, 60_000);
    expect(h.notices().filter((kind) => kind === 'slowDevice')).toHaveLength(1);
    controller.dispose();
  });
});

describe('controller: session resync (ER-8)', () => {
  it('asks the content script to resend a session it does not know', async () => {
    const h = await createHarness();
    h.controller.handleCommand({ type: 'play', sessionId: 'ra_lost', generationId: 4 });

    const resync = h.events.find(
      (event): event is Extract<OffscreenEvent, { type: 'resync' }> => event.type === 'resync',
    );
    expect(resync).toMatchObject({ sessionId: 'ra_lost', generationId: 4, type: 'resync' });

    // Pause/stop cannot recreate a session: no resync for them.
    const before = h.events.length;
    h.controller.handleCommand({ type: 'pause', sessionId: 'ra_lost', generationId: 4 });
    h.controller.handleCommand({ type: 'stop', sessionId: 'ra_lost', generationId: 4 });
    expect(h.events.slice(before)).toEqual([]);
  });

  it('does not ask for consent twice when retrying a failed download', async () => {
    const h = await createHarness({ cached: false });
    await h.start();
    expect(h.lastState()).toBe('downloadConsent');
    h.command({ type: 'consentDownload' });
    await h.flush();
    expect(h.lastState()).toBe('playing');
    expect(h.engine().posted.filter((message) => message.type === 'load')).toHaveLength(1);
  });
});

describe('controller: lifecycle', () => {
  it('stops a paused session after ten minutes and closes the offscreen document later', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();
    h.command({ type: 'pause' });
    await h.flush();

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.lastState()).toBe('idle');
    expect(h.closeCalls()).toBe(0);

    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
    expect(h.closeCalls()).toBe(1);
  });

  it('closes the offscreen document five minutes after finishing', async () => {
    const h = await createHarness({ sentences: [SENTENCES[0] as SessionSentence] });
    await h.start();
    await h.flush();
    await h.advance(5);
    expect(h.lastState()).toBe('finished');

    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
    expect(h.closeCalls()).toBe(1);
  });

  it('ignores commands with an unknown session or a future generation', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();
    const generation = h.controller.getScope()?.generationId ?? 0;

    h.controller.handleCommand({ type: 'pause', sessionId: 'ra_nope', generationId: 0 });
    expect(h.lastState()).toBe('playing');

    h.controller.handleCommand({ type: 'pause', sessionId: SESSION, generationId: generation + 5 });
    expect(h.lastState()).toBe('playing');

    h.controller.handleCommand({ type: 'pause', sessionId: SESSION, generationId: generation });
    expect(h.lastState()).toBe('paused');
  });
});

describe('controller: sentence navigation (Shift+←/→)', () => {
  const positions = (h: Harness): Array<Extract<OffscreenEvent, { type: 'position' }>> =>
    h.events.filter((event): event is Extract<OffscreenEvent, { type: 'position' }> => event.type === 'position');

  it('nextSentence moves one sentence (not one block) while playing', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();
    h.command({ type: 'nextSentence' });
    await h.flush();
    expect(h.controller.snapshot().index).toBe(1);
    expect(h.lastState()).toBe('playing');
    expect(positions(h).at(-1)?.sentenceId).toBe('s1');
  });

  it('bumps the generation like any other jump', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();
    const before = h.controller.getScope()?.generationId ?? 0;
    h.command({ type: 'nextSentence' });
    await h.flush();
    expect(h.controller.getScope()?.generationId).toBeGreaterThan(before);
  });

  it('prevSentence within two seconds goes to the previous sentence', async () => {
    const h = await createHarness();
    await h.start({ startSentence: 2 });
    await h.flush();
    await h.advance(1);
    h.command({ type: 'prevSentence' });
    await h.flush();
    expect(h.controller.snapshot().index).toBe(1);
  });

  it('prevSentence after two seconds restarts the current sentence', async () => {
    const longText =
      'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo';
    const sentences: SessionSentence[] = [
      { id: 's0', blockId: 'b0', text: 'Short opening.', lang: 'en', kind: 'paragraph', blockStart: true },
      { id: 's1', blockId: 'b0', text: longText, lang: 'en', kind: 'paragraph' },
    ];
    const h = await createHarness({ sentences });
    await h.start({ sentences, startSentence: 1 });
    await h.flush();
    await h.advance(5);
    h.command({ type: 'prevSentence' });
    await h.flush();
    expect(h.controller.snapshot().index).toBe(1);
  });

  it('prevSentence on the first sentence stays at 0', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();
    h.command({ type: 'prevSentence' });
    await h.flush();
    expect(h.controller.snapshot().index).toBe(0);
  });

  it('keeps a paused session paused for both directions (NV-3)', async () => {
    const h = await createHarness();
    await h.start({ startSentence: 2 });
    await h.flush();
    h.command({ type: 'pause' });
    await h.flush();
    h.engine().holdSynthesis = true;

    h.command({ type: 'nextSentence' });
    await h.flush();
    expect(h.lastState()).toBe('paused');
    expect(positions(h).at(-1)?.sentenceId).toBe('s3');

    h.command({ type: 'prevSentence' });
    await h.flush();
    expect(h.lastState()).toBe('paused');
    expect(positions(h).at(-1)?.sentenceId).toBe('s2');
  });

  it('finishes the session on nextSentence from the last sentence', async () => {
    const h = await createHarness();
    await h.start({ startSentence: SENTENCES.length - 1 });
    await h.flush();
    h.command({ type: 'nextSentence' });
    await h.flush();
    expect(h.lastState()).toBe('finished');
  });

  it('does not resurrect a finished session', async () => {
    const h = await createHarness({ sentences: [SENTENCES[0] as SessionSentence] });
    await h.start();
    await h.flush();
    await h.advance(5);
    expect(h.lastState()).toBe('finished');
    h.command({ type: 'prevSentence' });
    h.command({ type: 'nextSentence' });
    await h.flush();
    expect(h.lastState()).toBe('finished');
  });
});

describe('controller: voice preview', () => {
  const previews = (h: Harness): PostedRequest[] => h.engine().posted.filter((message) => message.type === 'preview');
  const DOWNLOAD_MESSAGE = 'Download the voice model first to preview voices.';

  it('plays the sample on its own source and leaves the reading queue and generation alone', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();
    h.command({ type: 'pause' });
    await h.flush();
    const before = h.controller.snapshot();
    const sourcesBefore = h.ctx.sources.length;

    h.command({ type: 'previewVoice', lang: 'es', voice: 'sofia' });
    await h.flush();

    expect(previews(h)).toHaveLength(1);
    expect(previews(h)[0]).toMatchObject({ lang: 'es', voice: 'sofia', variant: 'nano' });
    expect(previews(h)[0]?.text).toBe('Read Sparrow lee artículos y documentos en voz alta en tu ordenador.');
    expect(h.ctx.sources).toHaveLength(sourcesBefore + 1);
    expect(h.ctx.sources.at(-1)?.startedAt).not.toBeNull();
    const after = h.controller.snapshot();
    expect(after.scheduled).toEqual(before.scheduled);
    expect(after.buffered).toEqual(before.buffered);
    expect(after.generationId).toBe(before.generationId);
    expect(after.state).toBe('paused');
    // The reading sources were not stopped by the preview.
    expect(h.ctx.sources.slice(0, sourcesBefore).some((source) => source.stopped)).toBe(false);
  });

  it('pauses active playback so two voices never overlap', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();
    expect(h.lastState()).toBe('playing');

    h.command({ type: 'previewVoice', lang: 'en', voice: 'martha' });
    await h.flush();
    expect(h.lastState()).toBe('paused');
    expect(h.ctx.sources.at(-1)?.startedAt).not.toBeNull();
  });

  it('works without any reading session', async () => {
    const h = await createHarness();
    await h.controller.previewVoice('en', 'eleanor', 'nano');
    expect(previews(h)).toHaveLength(1);
    expect(h.ctx.sources).toHaveLength(1);
    expect(h.controller.getScope()).toBeNull();
  });

  it('replaces a sample in progress', async () => {
    const h = await createHarness();
    await h.controller.previewVoice('en', 'eleanor', 'nano');
    const first = h.ctx.sources[0];
    await h.controller.previewVoice('en', 'martha', 'nano');
    expect(first?.stopped).toBe(true);
    expect(h.ctx.sources.at(-1)?.stopped).toBe(false);
  });

  it('stopPreview stops the sample and drops one still being synthesized', async () => {
    const h = await createHarness();
    await h.controller.previewVoice('en', 'eleanor', 'nano');
    h.controller.stopPreview();
    expect(h.ctx.sources[0]?.stopped).toBe(true);

    h.engine().holdPreview = true;
    const pending = h.controller.previewVoice('en', 'martha', 'nano');
    await h.flush();
    h.controller.stopPreview();
    h.engine().answerPreviews();
    await pending;
    await h.flush();
    expect(h.ctx.sources).toHaveLength(1);
  });

  it('resuming the reading stops the sample', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();
    h.command({ type: 'previewVoice', lang: 'en', voice: 'martha' });
    await h.flush();
    const preview = h.ctx.sources.at(-1);
    h.command({ type: 'resume' });
    await h.flush();
    expect(preview?.stopped).toBe(true);
    expect(h.lastState()).toBe('playing');
  });

  it('starting a session stops the sample', async () => {
    const h = await createHarness();
    await h.controller.previewVoice('en', 'eleanor', 'nano');
    await h.start();
    expect(h.ctx.sources[0]?.stopped).toBe(true);
  });

  it('rejects with the download message when the pack is not cached, and plays nothing', async () => {
    const h = await createHarness();
    h.engine().previewError = { code: 'download-required', message: DOWNLOAD_MESSAGE };
    await expect(h.controller.previewVoice('en', 'eleanor', 'nano')).rejects.toThrow(DOWNLOAD_MESSAGE);
    expect(h.ctx.sources).toHaveLength(0);
  });

  it('from the player a failed preview becomes a notice, not an exception', async () => {
    const h = await createHarness();
    await h.start();
    await h.flush();
    h.engine().previewError = { code: 'download-required', message: DOWNLOAD_MESSAGE };
    h.command({ type: 'previewVoice', lang: 'en', voice: 'martha' });
    await h.flush();
    const notice = h.events.find((event) => event.type === 'notice');
    expect(notice).toMatchObject({ message: DOWNLOAD_MESSAGE });
  });

  it('maps a voice of the wrong language to the language default', async () => {
    const h = await createHarness();
    await h.controller.previewVoice('es', 'eleanor', 'nano');
    expect(previews(h)[0]?.voice).toBe('sofia');
  });
});
