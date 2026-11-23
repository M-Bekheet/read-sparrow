/**
 * M0 feasibility gate — the REAL Kokoro engine inside Chrome.
 *
 * Opt-in (`REAL_ENGINE=1`) and headed: the point is a real WebGPU adapter and a real
 * `AudioContext` inside the offscreen document. Automation cannot grant `activeTab`, so the
 * content script is loaded as a page script on an extension page whose `<body>` is replaced with a
 * fixture article — the same harness as the other e2e specs. Everything below the content script
 * (port, service-worker relay, offscreen controller, module worker, ONNX Runtime, audio) is real.
 *
 * Requires the TEST_HOOK build so the spec can observe playback state, word positions and
 * synthesis stats without page text:
 *
 *   npm run build:real          # node scripts/build.mjs --test-hook --out=dist-test
 *   REAL_ENGINE=1 npx playwright test e2e/real-engine.spec.ts --headed
 *
 * The build is still the production bundle plus an observability hook: the production build has
 * no hook at all (`__TEST_HOOK__` is folded to false).
 *
 * Phases, in one browser profile:
 *   1. English, default device (WebGPU/fp32), first-run consent + download.
 *   2. English again after Stop → Play on the same page (warm engine, no download).
 *   3. Spanish fixture: real `es` voice (`ef_dora`), timed words, no reload.
 *   4. English forced to WASM/q8 (new variant download).
 *   5. Browser restart with huggingface.co blocked: model must load from the Cache API and play
 *      (AC-ER-5). Every request in every phase is checked for page text and foreign hosts
 *      (AC-PR-1) and every context's console is checked for errors.
 */

import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(HERE, '..', 'dist-test');
const FIXTURES = join(HERE, 'fixtures');

const REAL_ENGINE = process.env.REAL_ENGINE === '1';

/** First download can take minutes on a slow connection. */
const DOWNLOAD_TIMEOUT = 10 * 60_000;
/** Playback of a whole fixture (WASM can be slower than real time). */
const PLAYBACK_TIMEOUT = 4 * 60_000;

const CACHE_NAME = 'transformers-cache';
const MODEL_FILES = [
  'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped/resolve/dd4401a9add81ac692d20e240d22ec9dda82cc29/onnx/model.onnx',
  'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped/resolve/dd4401a9add81ac692d20e240d22ec9dda82cc29/onnx/model_quantized.onnx',
];

// ---------------------------------------------------------------------------------------------
// Hook shapes (TEST_HOOK build; see src/content/index.ts)
// ---------------------------------------------------------------------------------------------

interface HookEvent {
  type: 'state' | 'position' | 'notice' | 'downloadProgress';
  /** Absolute sequence number (stable when the hook's ring buffer drops old events). */
  seq: number;
  at: number;
  state?: string;
  sentenceId?: string;
  wordIndex?: number | null;
  charStart?: number;
  charEnd?: number;
  estimated?: boolean;
  audioTime?: number;
  loaded?: number;
  total?: number;
  file?: string;
}

interface HookStats {
  device?: string;
  dtype?: string;
  lang?: string;
  voice?: string;
  wallSeconds?: number;
  audioSeconds?: number;
  rtf?: number;
  timed?: boolean;
  isolated?: boolean;
}

interface HookSnapshot {
  active: boolean;
  state: string;
  sessionId: string;
  generationId: number;
  consent: boolean;
  error: { code: string; message: string } | null;
  statusText: string;
  sentences: Array<{ id: string; blockId: string; text: string }>;
}

// ---------------------------------------------------------------------------------------------
// Browser-level CDP: console + network of every extension context (page, worker, offscreen, SW)
// ---------------------------------------------------------------------------------------------

interface CollectedConsole {
  at: number;
  targetUrl: string;
  targetType: string;
  text: string;
}

type CollectedException = CollectedConsole;

interface CollectedLog extends CollectedConsole {
  source: string;
}

interface CollectedRequest {
  at: number;
  targetUrl: string;
  targetType: string;
  url: string;
  method: string;
  postData?: string;
}

interface CdpMessage {
  id?: number;
  method?: string;
  sessionId?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

/** Minimal flattened-protocol client over the browser WebSocket (`--remote-debugging-port`). */
class BrowserCdp {
  private readonly socket: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly targets = new Map<string, { type: string; url: string }>();
  readonly consoleErrors: CollectedConsole[] = [];
  readonly exceptions: CollectedException[] = [];
  readonly logEntries: CollectedLog[] = [];
  readonly requests: CollectedRequest[] = [];

  private constructor(socket: WebSocket) {
    this.socket = socket;
    this.socket.addEventListener('message', (event) => this.onMessage(String(event.data)));
  }

  static async connect(port: number): Promise<BrowserCdp> {
    const deadline = Date.now() + 15_000;
    let socketUrl: string | null = null;
    while (socketUrl === null && Date.now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`);
        const info = (await response.json()) as { webSocketDebuggerUrl?: string };
        socketUrl = info.webSocketDebuggerUrl ?? null;
      } catch {
        await sleep(100);
      }
    }
    if (socketUrl === null) throw new Error('Could not reach the browser DevTools endpoint');
    const socket = new WebSocket(socketUrl);
    const cdp = new BrowserCdp(socket);
    await new Promise<void>((ready, fail) => {
      socket.addEventListener('open', () => ready(), { once: true });
      socket.addEventListener('error', () => fail(new Error('DevTools socket failed')), { once: true });
    });
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    await cdp.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
    return cdp;
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> {
    const id = this.nextId++;
    const message: Record<string, unknown> = { id, method, params };
    if (sessionId !== undefined) message.sessionId = sessionId;
    this.socket.send(JSON.stringify(message));
    return new Promise((resolvePromise, rejectPromise) => {
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise });
    });
  }

  private onMessage(raw: string): void {
    let message: CdpMessage;
    try {
      message = JSON.parse(raw) as CdpMessage;
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const entry = this.pending.get(message.id);
      if (entry === undefined) return;
      this.pending.delete(message.id);
      if (message.error !== undefined) entry.reject(new Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
      return;
    }
    const params = message.params ?? {};
    // Auto-attach is reported on the browser session (no `sessionId` of its own); the new target's
    // session id is what every follow-up command and event uses.
    if (message.method === 'Target.attachedToTarget') {
      const info = params['targetInfo'] as { type?: string; url?: string } | undefined;
      const child = typeof params['sessionId'] === 'string' ? params['sessionId'] : undefined;
      if (child === undefined) return;
      this.targets.set(child, { type: info?.type ?? 'unknown', url: info?.url ?? '' });
      void this.send('Runtime.enable', {}, child).catch(() => {});
      void this.send('Log.enable', {}, child).catch(() => {});
      void this.send('Network.enable', {}, child).catch(() => {});
      void this.send(
        'Target.setAutoAttach',
        { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
        child,
      ).catch(() => {});
      return;
    }

    const sessionId = message.sessionId;
    if (sessionId === undefined) return;

    switch (message.method) {
      case 'Runtime.consoleAPICalled': {
        const type = String(params['type']);
        const args = (params['args'] as Array<Record<string, unknown>> | undefined) ?? [];
        const text = args
          .map((arg) => String(arg['value'] ?? arg['description'] ?? arg['unserializableValue'] ?? ''))
          .join(' ');
        if (type === 'error' || type === 'assert') this.consoleErrors.push(this.console(sessionId, text));
        return;
      }
      case 'Runtime.exceptionThrown': {
        const details = params['exceptionDetails'] as
          | { text?: string; exception?: { description?: string } }
          | undefined;
        this.exceptions.push(
          this.console(sessionId, details?.exception?.description ?? details?.text ?? ''),
        );
        return;
      }
      case 'Log.entryAdded': {
        const entry = params['entry'] as
          | { level?: string; source?: string; text?: string }
          | undefined;
        if (entry?.level !== 'error') return;
        this.logEntries.push({
          ...this.console(sessionId, entry.text ?? ''),
          source: entry.source ?? '',
        });
        return;
      }
      case 'Network.requestWillBeSent': {
        const request = params['request'] as
          | { url?: string; method?: string; postData?: string }
          | undefined;
        if (request?.url === undefined) return;
        const target = this.targets.get(sessionId);
        this.requests.push({
          at: Date.now(),
          targetUrl: target?.url ?? '',
          targetType: target?.type ?? 'unknown',
          url: request.url,
          method: request.method ?? 'GET',
          ...(request.postData === undefined ? {} : { postData: request.postData }),
        });
        return;
      }
      default:
        return;
    }
  }

  private console(sessionId: string, text: string): CollectedConsole {
    const target = this.targets.get(sessionId);
    return {
      at: Date.now(),
      targetUrl: target?.url ?? '',
      targetType: target?.type ?? 'unknown',
      text,
    };
  }

  /** Evaluates `expression` in the first matching target (worker/offscreen self-checks). */
  async evaluateMatching(
    match: (target: { type: string; url: string }) => boolean,
    expression: string,
  ): Promise<unknown> {
    for (const [sessionId, target] of this.targets) {
      if (!match(target)) continue;
      try {
        const result = (await this.send(
          'Runtime.evaluate',
          { expression, returnByValue: true },
          sessionId,
        )) as { result?: { value?: unknown } } | undefined;
        return result?.result?.value;
      } catch {
        // Stale session (the worker was replaced): try the next match.
      }
    }
    return undefined;
  }

  /** `type:url` of every target the collector attached to (diagnostics/self-checks). */
  get observedTargets(): string[] {
    return [...new Set([...this.targets.values()].map((target) => `${target.type}:${target.url}`))];
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      // Already closed with the browser.
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

interface Harness {
  context: BrowserContext;
  worker: Worker;
  extensionId: string;
  cdp: BrowserCdp;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

async function launch(userDataDir: string, extraArgs: string[] = []): Promise<Harness> {
  const port = await freePort();
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    // WebGPU and a running AudioContext: headed Chromium on a machine with a GPU.
    headless: false,
    args: [
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      // The offscreen document has no user gesture; let its AudioContext start anyway.
      '--autoplay-policy=no-user-gesture-required',
      // Playback timing comes from AudioContext.currentTime. A host without a usable output
      // device can leave the clock frozen (state "running" but no rendering callbacks), which
      // stalls every position after the first one. The fake sink renders in real time, so the
      // gate measures the pipeline deterministically; audible output is not part of it.
      '--disable-audio-output',
      `--remote-debugging-port=${port}`,
      ...extraArgs,
    ],
  });
  let [worker] = context.serviceWorkers();
  if (worker === undefined) worker = await context.waitForEvent('serviceworker', { timeout: 30_000 });
  const cdp = await BrowserCdp.connect(port);
  return { context, worker, extensionId: new URL(worker.url()).host, cdp };
}

/** Opens a fixture article in the real content script on an extension page (see file header). */
async function openArticle(
  harness: Harness,
  fixture: string,
  label: string,
  lang?: string,
): Promise<{ page: Page; injectedAt: number }> {
  const source = await readFile(join(FIXTURES, fixture), 'utf8');
  const page = await harness.context.newPage();
  await page.goto(`chrome-extension://${harness.extensionId}/options.html#${label}`);
  await page.evaluate(
    ({ html, tag }) => {
      const parsed = new DOMParser().parseFromString(html, 'text/html');
      const article = parsed.querySelector('main');
      document.body.innerHTML = article === null ? html : article.outerHTML;
      if (tag !== undefined) document.documentElement.lang = tag;
    },
    { html: source, tag: lang },
  );
  const injectedAt = Date.now();
  await page.addScriptTag({ url: 'content.js' });
  await expect
    .poll(() => page.evaluate(() => window.__readAloudTest !== undefined), { timeout: 20_000 })
    .toBe(true);
  return { page, injectedAt };
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** Polls `read` until it returns a value; throws with `what` on timeout. */
async function poll<T>(
  what: string,
  timeoutMs: number,
  read: () => Promise<T | null | undefined>,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== null && value !== undefined) return value;
    await sleep(200);
  }
  throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${what}`);
}

function readSnapshot(page: Page): Promise<HookSnapshot | null> {
  return page.evaluate(() => {
    const snapshot = window.__readAloudTest?.snapshot() ?? null;
    return snapshot === null ? null : (snapshot as unknown as HookSnapshot);
  });
}

function readEvents(page: Page): Promise<HookEvent[]> {
  return page.evaluate(() => (window.__readAloudTest?.events() ?? []) as unknown as HookEvent[]);
}

function readStats(page: Page): Promise<HookStats[]> {
  return page.evaluate(() => (window.__readAloudTest?.stats() ?? []) as unknown as HookStats[]);
}

function assertNoPlaybackError(snapshot: HookSnapshot | null): void {
  if (snapshot?.state === 'error') {
    throw new Error(`The engine reported an error: ${snapshot.error?.message ?? 'unknown'}`);
  }
}

/**
 * Waits for the controller's model-status answer, accepts the first-run download if shown, then
 * waits for the first audio. Returns the consent click time (`null` when the model was cached).
 */
async function startReading(
  page: Page,
  options: { label: string; afterSeq: number; allowConsent: boolean; timeoutMs: number },
): Promise<{ consentAt: number | null; playingAt: number }> {
  // Give the controller a few seconds to answer the model-status probe before assuming that a
  // long `loadingModel` phase means "loading from cache".
  const answerDeadline = Date.now() + 3_000;
  const answer = await poll('the model-status answer (consent dialog or engine load)', 60_000, async () => {
    const events = await readEvents(page);
    const slice = events.filter((event) => event.seq > options.afterSeq);
    const snapshot = await readSnapshot(page);
    assertNoPlaybackError(snapshot);
    // The session starts in `loadingModel` before the worker answers the model-status probe; the
    // consent state (or a progress event) arrives a moment later. Do not mistake that transient
    // state for "the model is loading": wait until the controller has actually decided.
    if (slice.some((event) => event.type === 'state' && event.state === 'downloadConsent')) {
      return 'consent';
    }
    if (slice.some((event) => event.type === 'downloadProgress')) return 'loading';
    if (['buffering', 'playing', 'paused', 'finished'].includes(snapshot?.state ?? '')) {
      return 'loading';
    }
    if (Date.now() >= answerDeadline) return 'loading';
    await sleep(100);
    return null;
  });

  let consentAt: number | null = null;
  if (answer === 'consent') {
    if (!options.allowConsent) throw new Error('The model was not cached; a download was requested');
    await page.evaluate(() => window.__readAloudTest?.consent());
    consentAt = Date.now();
    console.log(`[${options.label}] consented to the model download`);
  }

  let lastReport = 0;
  const startedAt = consentAt ?? Date.now();
  try {
    const playing = await poll('the first audio (playing)', options.timeoutMs, async () => {
      const snapshot = await readSnapshot(page);
      assertNoPlaybackError(snapshot);
      const events = await readEvents(page);
      const now = Date.now();
      if (now - lastReport > 10_000) {
        lastReport = now;
        const progress = [...events]
          .reverse()
          .find((event) => event.type === 'downloadProgress' && typeof event.total === 'number');
        const fraction =
          progress?.total !== undefined && progress.total > 0
            ? `${(((progress.loaded ?? 0) / progress.total) * 100).toFixed(0)}%`
            : '—';
        console.log(
          `[${options.label}] ${((now - startedAt) / 1000).toFixed(0)}s state=${snapshot?.state ?? 'none'} ` +
            `progress=${fraction} ${progress?.file ?? ''}`,
        );
      }
      return (
        events
          .filter((event) => event.seq > options.afterSeq)
          .find((event) => event.type === 'state' && event.state === 'playing') ?? null
      );
    });
    return { consentAt, playingAt: playing.at };
  } catch (error) {
    const snapshot = await readSnapshot(page);
    const events = await readEvents(page);
    const last = events
      .slice(-6)
      .map((event) => `${event.type}${event.state === undefined ? '' : `:${event.state}`}`)
      .join(', ');
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} (state=${snapshot?.state ?? 'none'}; recent events: ${last})`,
      { cause: error },
    );
  }
}

/** Waits until the controller reports the end of the article. */
async function waitForFinished(page: Page, label: string, timeoutMs: number): Promise<void> {
  let lastReport = 0;
  await poll('the end of playback', timeoutMs, async () => {
    const snapshot = await readSnapshot(page);
    assertNoPlaybackError(snapshot);
    if (snapshot?.state === 'finished') return true;
    if (Date.now() - lastReport > 10_000) {
      lastReport = Date.now();
      const events = await readEvents(page);
      const positions = events.filter((event) => event.type === 'position');
      const stats = await readStats(page);
      console.log(
        `[${label}] ${snapshot?.state ?? 'none'} positions=${positions.length} ` +
          `audioTime=${positions.at(-1)?.audioTime ?? '—'} stats=${stats.length}`,
      );
    }
    return null;
  });
}

// ---------------------------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------------------------

interface PhaseMetrics {
  label: string;
  device: string;
  dtype: string;
  /** Consent click → first audio (cold start, download included). */
  ttfaSeconds: number;
  /** Last model-file download → first audio (engine initialization only). */
  afterDownloadSeconds: number | null;
  downloadSeconds: number | null;
  downloadMegabytes: number | null;
  /** Mean and median real-time factor over the phase's synthesized sentences. */
  meanRtf: number | null;
  medianRtf: number | null;
  /** Sentences whose timings came from the model (not character-proportional). */
  timedPercent: number | null;
  /** Position messages that pointed at a timed word. */
  timedWordPercent: number | null;
  distinctWords: number;
  sentences: number;
  voices: string[];
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const value =
    sorted.length % 2 === 0
      ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
      : (sorted[middle] ?? 0);
  return value;
}

function modelDownloads(events: readonly HookEvent[]): Array<HookEvent & { file: string; total: number }> {
  return events.filter(
    (event): event is HookEvent & { file: string; total: number } =>
      event.type === 'downloadProgress' &&
      typeof event.file === 'string' &&
      typeof event.total === 'number' &&
      (event.file.startsWith('onnx/') || event.file.startsWith('voices/')),
  );
}

/**
 * The model files and a voice download are separate transfers minutes apart (the voice is fetched
 * on the first synthesis), so report the model group when there is one and the voice otherwise.
 */
function downloadGroup(
  downloads: Array<HookEvent & { file: string; total: number }>,
): Array<HookEvent & { file: string; total: number }> {
  const model = downloads.filter((event) => event.file.startsWith('onnx/'));
  return model.length > 0 ? model : downloads.filter((event) => event.file.startsWith('voices/'));
}

function summarize(
  label: string,
  events: readonly HookEvent[],
  stats: readonly HookStats[],
  timing: { startedAt: number; playingAt: number },
): PhaseMetrics {
  const downloads = downloadGroup(modelDownloads(events));
  const firstDownload = downloads[0];
  const lastDownload = [...downloads].reverse().find((event) => event.loaded === event.total);
  const downloadSeconds =
    firstDownload === undefined || lastDownload === undefined
      ? null
      : (lastDownload.at - firstDownload.at) / 1000;
  const downloadMegabytes =
    downloads.length === 0 ? null : Math.max(...downloads.map((event) => event.total)) / 1_000_000;
  const afterDownloadSeconds =
    lastDownload === undefined ? null : (timing.playingAt - lastDownload.at) / 1000;

  const rtf = stats.map((entry) => entry.rtf).filter((value): value is number => typeof value === 'number');
  const timedStats = stats.filter((entry) => entry.timed === true).length;

  const wordPositions = events.filter(
    (event) => event.type === 'position' && typeof event.wordIndex === 'number',
  );
  const timedWordPositions = wordPositions.filter((event) => event.estimated === false).length;
  const distinct = new Set<string>();
  for (const event of wordPositions) {
    distinct.add(`${event.sentenceId ?? ''}#${String(event.wordIndex)}`);
  }
  const sentences = new Set(wordPositions.map((event) => event.sentenceId ?? '')).size;
  const voices = [...new Set(stats.map((entry) => entry.voice).filter((v): v is string => typeof v === 'string'))];

  return {
    label,
    device: stats.find((entry) => typeof entry.device === 'string')?.device ?? 'unknown',
    dtype: stats.find((entry) => typeof entry.dtype === 'string')?.dtype ?? 'unknown',
    ttfaSeconds: (timing.playingAt - timing.startedAt) / 1000,
    afterDownloadSeconds,
    downloadSeconds,
    downloadMegabytes,
    meanRtf: rtf.length === 0 ? null : rtf.reduce((sum, value) => sum + value, 0) / rtf.length,
    medianRtf: median(rtf),
    timedPercent: stats.length === 0 ? null : (timedStats / stats.length) * 100,
    timedWordPercent: wordPositions.length === 0 ? null : (timedWordPositions / wordPositions.length) * 100,
    distinctWords: distinct.size,
    sentences,
    voices,
  };
}

/** Distinct word indices must advance within a sentence: proof that positions track words. */
function wordProgression(events: readonly HookEvent[]): { sentences: number; distinctWords: number } {
  const bySentence = new Map<string, number[]>();
  for (const event of events) {
    if (event.type !== 'position' || typeof event.wordIndex !== 'number') continue;
    const key = event.sentenceId ?? '';
    const list = bySentence.get(key) ?? [];
    list.push(event.wordIndex);
    bySentence.set(key, list);
  }
  let advanced = 0;
  for (const indices of bySentence.values()) {
    const distinct: number[] = [];
    for (const index of indices) {
      if (distinct[distinct.length - 1] !== index) distinct.push(index);
    }
    expect(distinct, 'word positions must move forward inside a sentence').toEqual(
      [...distinct].sort((a, b) => a - b),
    );
    advanced += new Set(indices).size;
  }
  return { sentences: bySentence.size, distinctWords: advanced };
}

function formatTable(rows: readonly PhaseMetrics[]): string {
  const header = [
    'phase',
    'device',
    'dtype',
    'download',
    'TTFA',
    'after DL',
    'RTF mean',
    'RTF med',
    'timed words',
    'timed sents',
    'voices',
  ];
  const cells = rows.map((row) => [
    row.label,
    row.device,
    row.dtype,
    row.downloadSeconds === null
      ? '—'
      : `${row.downloadSeconds.toFixed(1)}s/${(row.downloadMegabytes ?? 0).toFixed(0)}MB`,
    `${row.ttfaSeconds.toFixed(2)}s`,
    row.afterDownloadSeconds === null ? '—' : `${row.afterDownloadSeconds.toFixed(2)}s`,
    row.meanRtf === null ? '—' : row.meanRtf.toFixed(2),
    row.medianRtf === null ? '—' : row.medianRtf.toFixed(2),
    row.timedWordPercent === null ? '—' : `${row.timedWordPercent.toFixed(0)}%`,
    row.timedPercent === null ? '—' : `${row.timedPercent.toFixed(0)}%`,
    row.voices.join(',') || '—',
  ]);
  const widths = header.map((title, column) =>
    Math.max(title.length, ...cells.map((row) => (row[column] ?? '').length)),
  );
  const line = (row: readonly string[]): string =>
    row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join('  ');
  return [line(header), line(widths.map((width) => '─'.repeat(width))), ...cells.map(line)].join('\n');
}

// ---------------------------------------------------------------------------------------------
// Assertions shared by the phases
// ---------------------------------------------------------------------------------------------

function isExtensionTarget(target: { targetUrl: string; targetType: string }): boolean {
  if (target.targetUrl.startsWith('chrome-extension://')) return true;
  // Offscreen documents are reported as type `other` without a URL.
  return target.targetType === 'other';
}

/** ONNX Runtime logs its own warnings through `console.error` ("[W:onnxruntime: ...]"). */
function isOrtMessage(text: string): boolean {
  return /\[[WIEF]:onnxruntime:/.test(text);
}

function assertNoConsoleErrors(cdp: BrowserCdp): void {
  const errors = cdp.consoleErrors
    .filter((entry) => isExtensionTarget(entry))
    .filter((entry) => !isOrtMessage(entry.text));
  const exceptions = cdp.exceptions
    .filter((entry) => isExtensionTarget(entry))
    .filter((entry) => !/The browser is shutting down/i.test(entry.text));
  expect(errors, `extension console errors:\n${errors.map((e) => `${e.targetUrl}: ${e.text}`).join('\n')}`).toEqual([]);
  expect(
    exceptions,
    `extension exceptions:\n${exceptions.map((e) => `${e.targetUrl}: ${e.text}`).join('\n')}`,
  ).toEqual([]);
}

function assertNoCspViolations(cdp: BrowserCdp): void {
  const violations = cdp.logEntries
    .filter((entry) => isExtensionTarget(entry))
    .filter((entry) => entry.source === 'security' || /Content Security Policy/i.test(entry.text));
  expect(violations.map((entry) => entry.text)).toEqual([]);
}

function assertOnlyModelTraffic(cdp: BrowserCdp, since: number, fixtureWords: readonly string[]): void {
  const requests = cdp.requests.filter((request) => request.at >= since && isExtensionTarget(request));
  const foreign = requests.filter((request) => {
    if (/^(chrome-extension|data|blob|about):/.test(request.url)) return false;
    try {
      const host = new URL(request.url).hostname;
      return !(host === 'huggingface.co' || host.endsWith('.hf.co'));
    } catch {
      return true;
    }
  });
  expect(foreign.map((request) => `${request.method} ${request.url}`)).toEqual([]);

  const writes = requests.filter((request) => request.method !== 'GET' && request.method !== 'HEAD');
  expect(writes.map((request) => `${request.method} ${request.url}`)).toEqual([]);

  // Extension asset URLs are fixed files (`chrome-extension://…/content.js`); their scheme even
  // contains the word "extension". Page text could only leak through an external URL or a body.
  const leaked = requests.filter((request) => {
    const body = request.postData ?? '';
    const external = !/^(chrome-extension|data|blob|about):/.test(request.url);
    const haystack = (external ? `${request.url} ${body}` : body).toLowerCase();
    return fixtureWords.some((word) => haystack.includes(word.toLowerCase()));
  });
  expect(leaked.map((request) => `${request.method} ${request.url}`)).toEqual([]);
}

/** Distinctive words of the fixture, used to prove no request carries page text. */
function distinctiveWords(html: string): string[] {
  const text = html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ');
  return [...new Set(text.match(/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]{8,}/g) ?? [])].slice(0, 12);
}

// ---------------------------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------------------------

test.describe('real Kokoro engine (M0 feasibility gate)', () => {
  test.skip(!REAL_ENGINE, 'Set REAL_ENGINE=1 and build with `npm run build:real` to run the real engine.');

  test('WebGPU + WASM, English + Spanish, offline reload with no page text on the wire', async () => {
    test.setTimeout(20 * 60_000);

    await expect(readFile(join(DIST, 'manifest.json'), 'utf8')).resolves.toContain('Kokoro Read Aloud');
    const contentBundle = await readFile(join(DIST, 'content.js'), 'utf8');
    if (!contentBundle.includes('__readAloudTest')) {
      throw new Error(
        'This spec needs the TEST_HOOK build: run `npm run build:real` before `REAL_ENGINE=1 npx playwright test e2e/real-engine.spec.ts`.',
      );
    }

    const englishFixture = await readFile(join(FIXTURES, 'article.html'), 'utf8');
    const spanishFixture = await readFile(join(FIXTURES, 'spanish-article.html'), 'utf8');
    const fixtureWords = [...distinctiveWords(englishFixture), ...distinctiveWords(spanishFixture)];

    const userDataDir = await mkdtemp(join(tmpdir(), 'kokoro-real-engine-'));
    const rows: PhaseMetrics[] = [];
    let harness: Harness | null = null;
    let extensionId: string | null;
    let onlineStartedAt: number;

    try {
      harness = await launch(userDataDir);
      extensionId = harness.extensionId;
      onlineStartedAt = Date.now();

      // --- Phase 1: English, default device (WebGPU), first-run download -----------------------
      const cold = await openArticle(harness, 'article.html', 'en-cold');
      const coldStart = await startReading(cold.page, {
        label: 'en webgpu cold',
        afterSeq: 0,
        allowConsent: true,
        timeoutMs: DOWNLOAD_TIMEOUT,
      });
      expect(coldStart.consentAt, 'a fresh profile must ask for the download').not.toBeNull();

      await waitForFinished(cold.page, 'en webgpu cold', PLAYBACK_TIMEOUT);
      const coldEvents = await readEvents(cold.page);
      const coldStats = await readStats(cold.page);
      const coldMetrics = summarize('en webgpu (cold)', coldEvents, coldStats, {
        startedAt: coldStart.consentAt ?? cold.injectedAt,
        playingAt: coldStart.playingAt,
      });
      rows.push(coldMetrics);

      expect(coldMetrics.device, 'the default device must be WebGPU').toBe('webgpu');
      expect(coldMetrics.dtype).toBe('fp32');
      expect(coldStats.length, 'sentences must have been synthesized').toBeGreaterThan(2);
      expect(coldMetrics.voices).toContain('af_heart');
      expect(coldMetrics.timedPercent ?? 0, 'most sentences must have model timings').toBeGreaterThanOrEqual(80);
      expect(coldMetrics.timedWordPercent ?? 0, 'most words must be timed').toBeGreaterThanOrEqual(80);
      const coldWords = wordProgression(coldEvents);
      expect(coldWords.distinctWords, 'positions must advance through words').toBeGreaterThan(10);
      // The AudioContext clock advanced: audioTime grows inside a sentence while it plays.
      const coldTimes = coldEvents
        .filter((event) => event.type === 'position' && typeof event.audioTime === 'number')
        .map((event) => event.audioTime as number);
      expect(Math.max(...coldTimes) - Math.min(...coldTimes)).toBeGreaterThan(1);
      expect(coldMetrics.meanRtf ?? 0).toBeGreaterThan(0);

      // --- Phase 2: English warm start (Stop → Play, engine already loaded) --------------------
      const warmEventsBefore = await readEvents(cold.page);
      const warmEventBase = warmEventsBefore[warmEventsBefore.length - 1]?.seq ?? 0;
      const warmStart = Date.now();
      await cold.page.evaluate(() => window.__readAloudTest?.stop());
      await expect.poll(() => readSnapshot(cold.page).then((s) => s === null || !s.active), { timeout: 20_000 }).toBe(true);
      await cold.page.evaluate(() => window.__readAloudTest?.toggle());
      const warmStart2 = await startReading(cold.page, {
        label: 'en webgpu warm',
        afterSeq: warmEventBase,
        allowConsent: false,
        timeoutMs: 60_000,
      });
      expect(warmStart2.consentAt).toBeNull();
      const warmEvents = (await readEvents(cold.page)).filter(
        (event) => event.seq > warmEventBase,
      );
      const warmStats = await readStats(cold.page);
      const warmMetrics = summarize(
        'en webgpu (warm)',
        warmEvents,
        warmStats.slice(coldStats.length),
        { startedAt: warmStart, playingAt: warmStart2.playingAt },
      );
      rows.push(warmMetrics);
      expect(warmMetrics.device).toBe('webgpu');
      // Warm start: no model download, first audio quickly.
      expect(warmMetrics.downloadSeconds).toBeNull();
      expect(warmMetrics.ttfaSeconds, 'warm start must not wait for the model').toBeLessThan(20);
      await cold.page.evaluate(() => window.__readAloudTest?.stop());
      await cold.page.close();

      // --- Phase 3: Spanish, same WebGPU engine -------------------------------------------------
      const spanish = await openArticle(harness, 'spanish-article.html', 'es', 'es');
      const spanishStart = await startReading(spanish.page, {
        label: 'es webgpu',
        afterSeq: 0,
        allowConsent: false,
        timeoutMs: 120_000,
      });
      expect(spanishStart.consentAt, 'the English model is cached; Spanish only downloads a voice').toBeNull();
      await waitForFinished(spanish.page, 'es webgpu', PLAYBACK_TIMEOUT);
      const spanishEvents = await readEvents(spanish.page);
      const spanishStats = await readStats(spanish.page);
      const spanishMetrics = summarize('es webgpu', spanishEvents, spanishStats, {
        startedAt: spanish.injectedAt,
        playingAt: spanishStart.playingAt,
      });
      rows.push(spanishMetrics);
      expect(spanishMetrics.device).toBe('webgpu');
      expect(spanishStats.length, 'Spanish sentences must be synthesized').toBeGreaterThan(2);
      expect(spanishStats.every((entry) => entry.lang === 'es')).toBe(true);
      expect(spanishMetrics.voices, 'Spanish must use the ef_dora voice').toEqual(['ef_dora']);
      expect(spanishMetrics.timedWordPercent ?? 0, 'most Spanish words must be timed').toBeGreaterThanOrEqual(80);
      expect(wordProgression(spanishEvents).distinctWords).toBeGreaterThan(10);
      await spanish.page.evaluate(() => window.__readAloudTest?.stop());
      await spanish.page.close();

      // --- Phase 4: English forced to WASM/q8 ---------------------------------------------------
      await harness.worker.evaluate(async () => chrome.storage.local.set({ backend: 'wasm' }));
      const wasm = await openArticle(harness, 'article.html', 'en-wasm');
      const wasmStart = await startReading(wasm.page, {
        label: 'en wasm',
        afterSeq: 0,
        allowConsent: true,
        timeoutMs: DOWNLOAD_TIMEOUT,
      });
      // ORT's WASM thread pool needs SharedArrayBuffer: both the offscreen document (COOP/COEP
      // manifest keys) and the worker it spawns must be cross-origin isolated.
      const workerDebug = (await harness.cdp.evaluateMatching(
        (target) => target.url.endsWith('/engine-worker.js'),
        'globalThis.__kokoroEngineDebug',
      )) as { isolated?: boolean; numThreads?: number; cores?: number } | undefined;
      const offscreenIsolated = await harness.cdp.evaluateMatching(
        (target) => target.type === 'other' || target.url.includes('/offscreen.html'),
        'crossOriginIsolated',
      );
      expect(offscreenIsolated, 'the offscreen document must be cross-origin isolated').toBe(true);
      expect(workerDebug?.isolated, 'the engine worker must be cross-origin isolated').toBe(true);
      expect(workerDebug?.numThreads, 'ORT must run with a thread pool').toBeGreaterThan(1);
      console.log(
        `isolation: offscreen=true worker=true numThreads=${workerDebug?.numThreads} cores=${workerDebug?.cores}`,
      );

      await waitForFinished(wasm.page, 'en wasm', PLAYBACK_TIMEOUT);
      const wasmEvents = await readEvents(wasm.page);
      const wasmStats = await readStats(wasm.page);
      const wasmMetrics = summarize('en wasm', wasmEvents, wasmStats, {
        startedAt: wasmStart.consentAt ?? wasm.injectedAt,
        playingAt: wasmStart.playingAt,
      });
      rows.push(wasmMetrics);
      expect(wasmMetrics.device, 'the engine setting must force WASM').toBe('wasm');
      expect(wasmMetrics.dtype).toBe('q8');
      expect(wasmStats.every((entry) => entry.isolated === true)).toBe(true);
      expect(wasmStats.length).toBeGreaterThan(2);
      expect(wasmMetrics.timedWordPercent ?? 0, 'WASM must still produce timings').toBeGreaterThanOrEqual(80);
      expect(wordProgression(wasmEvents).distinctWords).toBeGreaterThan(10);
      await wasm.page.evaluate(() => window.__readAloudTest?.stop());
      await wasm.page.close();

      // Both variants and both voices are now in the Cache API under the Transformers.js keys.
      const cached = await harness.worker.evaluate(async (cacheName) => {
        const cache = await caches.open(cacheName);
        return (await cache.keys()).map((request) => request.url);
      }, CACHE_NAME);
      for (const url of MODEL_FILES) expect(cached).toContain(url);
      expect(cached.some((url) => url.endsWith('/voices/af_heart.bin'))).toBe(true);
      expect(cached.some((url) => url.endsWith('/voices/ef_dora.bin'))).toBe(true);

      const onlineRequestsStart = onlineStartedAt;
      assertOnlyModelTraffic(harness.cdp, onlineRequestsStart, fixtureWords);
      assertNoCspViolations(harness.cdp);
      // AC-PR-1 is only meaningful if the collector really saw the model traffic and every
      // extension context: assert the observation worked, not just that nothing was found.
      const onlinePaths = harness.cdp.requests.map((request) => new URL(request.url).pathname);
      expect(onlinePaths.filter((path) => path.endsWith('/onnx/model.onnx')).length).toBeGreaterThan(0);
      expect(onlinePaths.filter((path) => path.endsWith('/onnx/model_quantized.onnx')).length).toBeGreaterThan(0);
      expect(onlinePaths.some((path) => path.endsWith('/voices/af_heart.bin'))).toBe(true);
      expect(onlinePaths.some((path) => path.endsWith('/voices/ef_dora.bin'))).toBe(true);
      const onlineTargets = harness.cdp.observedTargets;
      expect(onlineTargets.some((target) => target.endsWith('/background.js'))).toBe(true);
      expect(onlineTargets.some((target) => target.endsWith('/engine-worker.js'))).toBe(true);
      // Offscreen documents are type `other` and may report an empty URL.
      expect(onlineTargets.some((target) => target.startsWith('other:'))).toBe(true);

      // --- Phase 5: restart the browser with huggingface.co blocked (AC-ER-5) ------------------
      const onlineCdp = harness.cdp;
      console.log(`online contexts: ${onlineTargets.join(', ')}`);
      await harness.context.close();
      onlineCdp.close();
      assertNoConsoleErrors(onlineCdp);
      harness = null;

      harness = await launch(userDataDir, [
        // Every model host resolves to "name not found": the model must come from the Cache API.
        '--host-resolver-rules=MAP huggingface.co ~NOTFOUND, MAP *.huggingface.co ~NOTFOUND, MAP *.hf.co ~NOTFOUND',
      ]);
      expect(harness.extensionId, 'the reloaded context must be the same extension').toBe(extensionId);

      // Sanity check that the blocker is in force.
      const probe = await harness.context.newPage();
      await probe.goto(`chrome-extension://${harness.extensionId}/popup.html`);
      const blocked = await probe.evaluate(async () => {
        try {
          await fetch('https://huggingface.co/api/models?limit=1', { cache: 'no-store' });
          return false;
        } catch {
          return true;
        }
      });
      expect(blocked, 'huggingface.co must be unreachable in the offline phase').toBe(true);
      await probe.close();

      const offlineCached = await harness.worker.evaluate(async (cacheName) => {
        const cache = await caches.open(cacheName);
        return (await cache.keys()).map((request) => request.url);
      }, CACHE_NAME);
      for (const url of MODEL_FILES) expect(offlineCached).toContain(url);

      const offlineRequestsStart = Date.now();
      const offline = await openArticle(harness, 'article.html', 'en-offline');
      const offlineStart = await startReading(offline.page, {
        label: 'en offline',
        afterSeq: 0,
        allowConsent: false,
        timeoutMs: 3 * 60_000,
      });
      expect(offlineStart.consentAt).toBeNull();
      await expect
        .poll(() => readSnapshot(offline.page).then((snapshot) => snapshot?.state), { timeout: 30_000 })
        .not.toBe('error');
      await waitForFinished(offline.page, 'en offline', PLAYBACK_TIMEOUT);
      const offlineEvents = await readEvents(offline.page);
      const offlineStats = await readStats(offline.page);
      const offlineMetrics = summarize('en wasm (offline)', offlineEvents, offlineStats, {
        startedAt: offline.injectedAt,
        playingAt: offlineStart.playingAt,
      });
      rows.push(offlineMetrics);

      console.log(`\nM0 real-engine summary\n\n${formatTable(rows)}\n`);

      expect(offlineMetrics.device).toBe('wasm');
      expect(offlineMetrics.dtype).toBe('q8');
      expect(modelDownloads(offlineEvents), 'a cached model must not download').toEqual([]);
      expect(offlineMetrics.timedWordPercent ?? 0).toBeGreaterThanOrEqual(80);
      expect(offlineStats.length).toBeGreaterThan(2);
      const offlineModelRequests = harness.cdp.requests.filter(
        (request) =>
          request.at >= offlineRequestsStart &&
          isExtensionTarget(request) &&
          /huggingface\.co|\/onnx\/|\/voices\//.test(request.url),
      );
      expect(
        offlineModelRequests.map((request) => request.url),
        'the offline session must not touch the network for the model',
      ).toEqual([]);

      // --- Final checks -----------------------------------------------------------------------
      assertNoCspViolations(harness.cdp);
      assertOnlyModelTraffic(harness.cdp, offlineRequestsStart, fixtureWords);
      expect(harness.cdp.observedTargets.some((target) => target.endsWith('/engine-worker.js'))).toBe(
        true,
      );
      assertNoConsoleErrors(harness.cdp);

      const fetched = new Set(
        onlinePaths.filter((path) =>
          /\/(onnx\/model(_quantized)?\.onnx|voices\/[a-z]{2}_[a-z]+\.bin)$/.test(path),
        ),
      );
      console.log(`model/voice fetches observed: ${[...fetched].sort().join(', ')}`);
      console.log(`offline contexts: ${harness.cdp.observedTargets.join(', ')}`);
      console.log(
        `isolation: offscreen=${String(offscreenIsolated)} worker=${String(workerDebug?.isolated)} threads=${String(workerDebug?.numThreads)}`,
      );

      await harness.context.close();
      harness = null;
    } finally {
      harness?.cdp.close();
      await harness?.context.close().catch(() => {});
      await rm(userDataDir, { recursive: true, force: true });
    }
  });
});
