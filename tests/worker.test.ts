import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineWorkerEvent } from '../src/shared/messages';

interface Posted {
  event: EngineWorkerEvent | Record<string, unknown>;
  transfer?: readonly Transferable[];
}

interface Harness {
  posted: Posted[];
  send: (message: unknown) => void;
  results: () => Extract<EngineWorkerEvent, { type: 'result' }>[];
  errors: () => Extract<EngineWorkerEvent, { type: 'error' }>[];
  ready: () => Extract<EngineWorkerEvent, { type: 'ready' }>[];
}

const sessionId = 'session-1';

function scope(generationId: number): { sessionId: string; generationId: number } {
  return { sessionId, generationId };
}

function request(type: 'synthesize', jobId: string, generationId: number): Record<string, unknown> {
  return {
    type,
    ...scope(generationId),
    jobId,
    request: { text: 'Hola mundo.', lang: 'es', voice: 'sofia', speed: 1 },
  };
}

async function installHarness(): Promise<Harness> {
  const listeners: ((event: MessageEvent<unknown>) => void)[] = [];
  const posted: Posted[] = [];
  const fakeSelf = {
    addEventListener: (_type: string, listener: (event: MessageEvent<unknown>) => void): void => {
      listeners.push(listener);
    },
    postMessage: (event: unknown, transfer?: readonly Transferable[]): void => {
      posted.push({ event: event as Posted['event'], transfer });
    },
  };
  vi.stubGlobal('self', fakeSelf);
  vi.stubGlobal('__FAKE_ENGINE__', true);
  await import('../src/engine/worker');
  const harness: Harness = {
    posted,
    send: (message) => {
      for (const listener of listeners) listener({ data: message } as MessageEvent<unknown>);
    },
    results: () => posted.map((entry) => entry.event).filter((event) => event.type === 'result') as Harness['results'] extends () => infer R ? R : never,
    errors: () => posted.map((entry) => entry.event).filter((event) => event.type === 'error') as never,
    ready: () => posted.map((entry) => entry.event).filter((event) => event.type === 'ready') as never,
  };
  return harness;
}

async function flush(rounds = 25): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

let harness: Harness;

beforeEach(async () => {
  vi.resetModules();
  harness = await installHarness();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('engine worker (fake engine)', () => {
  it('loads and reports the fake device', async () => {
    harness.send({ type: 'load', ...scope(1), opts: { device: 'auto' } });
    await flush();
    const ready = harness.ready();
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ engine: 'fake', device: 'none', generationId: 1 });
  });

  it('rejects synthesis before the engine is loaded', async () => {
    harness.send(request('synthesize', 'job-1', 1));
    await flush();
    const errors = harness.errors();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ jobId: 'job-1', error: { code: 'load-failed' } });
    expect(harness.results()).toHaveLength(0);
  });

  it('drops queued work of the cancelled generation and keeps newer generations', async () => {
    harness.send({ type: 'load', ...scope(1), opts: { device: 'auto' } });
    await flush();
    harness.send(request('synthesize', 'old', 1));
    harness.send(request('synthesize', 'new', 2));
    harness.send({ type: 'cancel', ...scope(1) });
    await flush();

    const results = harness.results();
    expect(results.map((result) => result.jobId)).toEqual(['new']);
    expect(results[0]?.generationId).toBe(2);
    expect(harness.errors()).toHaveLength(0);
    // The result audio was transferred, not copied.
    const transferred = harness.posted.find((entry) => entry.event.type === 'result');
    expect(transferred?.transfer).toHaveLength(1);
    expect(transferred?.transfer?.[0]).toBeInstanceOf(ArrayBuffer);
  });

  it('drops a stale synthesize that arrives after a newer generation started', async () => {
    harness.send({ type: 'load', ...scope(1), opts: { device: 'auto' } });
    await flush();
    harness.send({ type: 'cancel', ...scope(5) });
    harness.send(request('synthesize', 'stale', 3));
    await flush();
    expect(harness.results()).toHaveLength(0);
    harness.send(request('synthesize', 'current', 5));
    await flush();
    expect(harness.results().map((result) => result.jobId)).toEqual(['current']);
  });

  it('cancels a single job without touching the others', async () => {
    harness.send({ type: 'load', ...scope(1), opts: { device: 'auto' } });
    await flush();
    harness.send(request('synthesize', 'a', 1));
    harness.send(request('synthesize', 'b', 1));
    harness.send(request('synthesize', 'c', 1));
    harness.send({ type: 'cancel', ...scope(1), jobId: 'a' });
    await flush();
    const ids = harness.results().map((result) => result.jobId);
    expect(ids).not.toContain('a');
    expect(ids).toContain('b');
    expect(ids).toContain('c');
  });

  it('answers modelStatus for the fake engine without downloading anything', async () => {
    harness.send({ type: 'modelStatus', ...scope(1) });
    await flush();
    const status = harness.posted.find((entry) => entry.event.type === 'modelStatus');
    expect(status?.event).toMatchObject({ cached: true, variant: 'nano', type: 'modelStatus' });
    harness.send({ type: 'modelStatus', ...scope(1), variant: 'mini' });
    await flush();
    const mini = harness.posted.map((entry) => entry.event).filter((event) => event.type === 'modelStatus').at(-1);
    expect(mini).toMatchObject({ cached: false, variant: 'mini' });
    expect((mini as { bytes: number }).bytes).toBeGreaterThan(90_000_000);
  });

  it('ignores malformed and unrelated messages', async () => {
    harness.send({ type: 'nonsense' });
    harness.send(null);
    harness.send({ type: 'synthesize', sessionId, generationId: 1 });
    await flush();
    expect(harness.posted).toHaveLength(0);
  });
});

describe('engine worker: voice preview (fake engine)', () => {
  const preview = (requestId: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    type: 'preview',
    requestId,
    lang: 'en',
    voice: 'eleanor',
    variant: 'nano',
    text: 'Read Sparrow reads articles and PDFs aloud on your own computer.',
    wasmPaths: 'chrome-extension://id/ort/',
    ...extra,
  });
  const previewEvents = (): Array<Record<string, unknown>> =>
    harness.posted
      .map((entry) => entry.event as Record<string, unknown>)
      .filter((event) => event.type === 'previewResult' || event.type === 'previewError');

  it('synthesizes a cached voice and transfers the PCM', async () => {
    harness.send(preview('p1'));
    await flush();
    const events = previewEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'previewResult', requestId: 'p1' });
    const audio = events[0]?.['audio'] as Float32Array;
    expect(audio).toBeInstanceOf(Float32Array);
    expect(audio.length).toBeGreaterThan(0);
    expect(events[0]?.['sampleRate']).toBeGreaterThan(0);
    const posted = harness.posted.find((entry) => entry.event.type === 'previewResult');
    expect(posted?.transfer).toHaveLength(1);
    expect(posted?.transfer?.[0]).toBeInstanceOf(ArrayBuffer);
    // A preview is not a session: no ready, result or error events for any scope.
    expect(harness.ready()).toHaveLength(0);
    expect(harness.results()).toHaveLength(0);
    expect(harness.errors()).toHaveLength(0);
  });

  it('answers download-required for an uncached pack, without downloading anything', async () => {
    harness.send(preview('p2', { variant: 'mini', voice: 'diana' }));
    await flush();
    const events = previewEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'previewError',
      requestId: 'p2',
      error: { code: 'download-required', message: 'Download the voice model first to preview voices.' },
    });
    expect(harness.posted.some((entry) => entry.event.type === 'progress')).toBe(false);
    expect(harness.posted.some((entry) => entry.event.type === 'downloaded')).toBe(false);
    harness.send({ type: 'modelStatus', ...scope(1), variant: 'mini' });
    await flush();
    const status = harness.posted.map((entry) => entry.event).filter((event) => event.type === 'modelStatus').at(-1);
    expect(status).toMatchObject({ cached: false, variant: 'mini' });
  });

  it('leaves the session scope and queued work alone', async () => {
    harness.send({ type: 'load', ...scope(1), opts: { device: 'auto' } });
    await flush();
    harness.send({ type: 'cancel', ...scope(5) });
    harness.send(preview('p3'));
    await flush();
    expect(previewEvents()[0]).toMatchObject({ type: 'previewResult' });
    // The newest generation is still 5: older work is dropped, current work runs.
    harness.send(request('synthesize', 'stale', 3));
    harness.send(request('synthesize', 'current', 5));
    await flush();
    expect(harness.results().map((result) => result.jobId)).toEqual(['current']);
  });

  it('reuses the loaded engine instead of reloading it', async () => {
    harness.send({ type: 'load', ...scope(1), opts: { variant: 'nano' } });
    await flush();
    harness.send(preview('p4'));
    await flush();
    expect(previewEvents()[0]).toMatchObject({ type: 'previewResult' });
    // Still ready for the session: synthesis works without another load.
    harness.send(request('synthesize', 'after', 1));
    await flush();
    expect(harness.results().map((result) => result.jobId)).toEqual(['after']);
    expect(harness.ready()).toHaveLength(1);
  });

  it('ignores malformed preview requests', async () => {
    harness.send(preview('p5', { lang: 'fr' }));
    harness.send(preview('p6', { variant: 'int4' }));
    await flush();
    expect(harness.posted).toHaveLength(0);
  });
});

describe('engine worker: system check and download manager (fake engine)', () => {
  it('reports system info: isolation, cores and the WASM thread count', async () => {
    harness.send({ type: 'systemInfo', ...scope(0) });
    await flush();
    const info = harness.posted.map((entry) => entry.event).find((event) => event.type === 'systemInfo') as
      | { isolated: boolean; cores: number; threads: number; memoryGb: number | null }
      | undefined;
    expect(typeof info?.isolated).toBe('boolean');
    expect(info?.memoryGb).toBeNull();
    expect(info?.threads).toBeGreaterThanOrEqual(1);
  });

  it('reports navigator.deviceMemory when it is a positive finite number', async () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 8 });
    harness.send({ type: 'systemInfo', ...scope(0) });
    await flush();
    const info = harness.posted.map((entry) => entry.event).find((event) => event.type === 'systemInfo') as { memoryGb: number | null };
    expect(info.memoryGb).toBe(8);
    for (const bad of [0, -2, Number.NaN, '8', undefined]) {
      vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: bad });
      harness.send({ type: 'systemInfo', ...scope(0) });
      await flush();
      const last = harness.posted.map((entry) => entry.event).filter((event) => event.type === 'systemInfo').at(-1) as { memoryGb: number | null };
      expect(last.memoryGb).toBeNull();
    }
    vi.unstubAllGlobals();
  });

  it('runs a benchmark and reports a real-time factor', async () => {
    harness.send({ type: 'benchmark', ...scope(0) });
    await flush(200);
    const result = harness.posted.map((entry) => entry.event).find((event) => event.type === 'benchmark') as
      | { rtf: number; audioSeconds: number; firstMs: number; variant: string }
      | undefined;
    expect(result).toBeDefined();
    expect(result?.variant).toBe('nano');
    expect(result?.audioSeconds).toBeGreaterThan(0);
    expect(result?.rtf).toBeGreaterThanOrEqual(0);
  });

  it('runs a benchmark against the requested model, never downloading it', async () => {
    harness.send({ type: 'benchmark', ...scope(0), variant: 'mini' });
    await flush(200);
    expect(harness.posted.some((entry) => entry.event.type === 'benchmark')).toBe(false);
    expect(harness.errors().at(-1)?.error).toMatchObject({ code: 'download-required' });

    harness.send({ type: 'download', ...scope(0), variant: 'mini' });
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    await flush();
    harness.send({ type: 'benchmark', ...scope(0), variant: 'mini' });
    await flush(200);
    const result = harness.posted.map((entry) => entry.event).find((event) => event.type === 'benchmark') as { variant: string } | undefined;
    expect(result?.variant).toBe('mini');
  });

  it('reports both packs in the inventory, with their own revision and size', async () => {
    harness.send({ type: 'inventory', ...scope(0) });
    await flush();
    const inventory = harness.posted.map((entry) => entry.event).filter((event) => event.type === 'inventory').at(-1) as {
      variants: Array<{ variant: string; revision: string; bytes: number; cached: boolean; onDisk: number }>;
    };
    expect(inventory.variants.map((entry) => entry.variant)).toEqual(['nano', 'mini']);
    const [nano, mini] = inventory.variants;
    expect(nano).toMatchObject({ revision: '0843ae614780b04e4260c91b601e374c4b81250d', cached: true });
    expect(nano?.onDisk).toBe(nano?.bytes);
    expect(mini).toMatchObject({ revision: '8e89ae2a718ee4bb893c67d67657e520e6112faf', cached: false, onDisk: 0 });
    expect(mini?.bytes).toBe(82711386 + 5747328 + 6792300);
  });

  it('downloads and deletes mini without touching nano', async () => {
    harness.send({ type: 'download', ...scope(0), variant: 'mini' });
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    await flush();
    expect(harness.posted.some((entry) => entry.event.type === 'downloaded' && entry.event.variant === 'mini')).toBe(true);
    harness.send({ type: 'inventory', ...scope(0) });
    await flush();
    const afterDownload = harness.posted.map((entry) => entry.event).filter((event) => event.type === 'inventory').at(-1) as {
      variants: Array<{ variant: string; cached: boolean }>;
    };
    expect(afterDownload.variants.map((entry) => entry.cached)).toEqual([true, true]);

    harness.send({ type: 'deleteVariant', ...scope(0), variant: 'mini' });
    await flush();
    harness.send({ type: 'inventory', ...scope(0) });
    await flush();
    const afterDelete = harness.posted.map((entry) => entry.event).filter((event) => event.type === 'inventory').at(-1) as {
      variants: Array<{ variant: string; cached: boolean }>;
    };
    expect(afterDelete.variants.map((entry) => entry.cached)).toEqual([true, false]);
  });

  it('asks for consent per model: loading uncached mini fails with download-required', async () => {
    harness.send({ type: 'load', ...scope(1), opts: { variant: 'mini' } });
    await flush();
    expect(harness.errors()[0]?.error).toMatchObject({ code: 'download-required' });
    harness.send({ type: 'load', ...scope(2), opts: { variant: 'mini', downloadVariant: 'nano' } });
    await flush();
    expect(harness.errors().at(-1)?.error).toMatchObject({ code: 'download-required' });
  });

  it('reports inventory, deletes and re-downloads the pack', async () => {
    harness.send({ type: 'inventory', ...scope(0) });
    await flush();
    const first = harness.posted.map((entry) => entry.event).filter((event) => event.type === 'inventory').at(-1) as
      | { variants: Array<{ variant: string; cached: boolean }> }
      | undefined;
    expect(first?.variants.find((entry) => entry.variant === 'nano')?.cached).toBe(true);

    harness.send({ type: 'deleteVariant', ...scope(0), variant: 'nano' });
    await flush();
    expect(harness.posted.some((entry) => entry.event.type === 'variantDeleted')).toBe(true);

    harness.send({ type: 'download', ...scope(0), variant: 'nano' });
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    await flush();
    expect(harness.posted.some((entry) => entry.event.type === 'downloaded')).toBe(true);
    expect(harness.posted.some((entry) => entry.event.type === 'progress')).toBe(true);
  });
});
