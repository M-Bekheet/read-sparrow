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
    request: { text: 'Hola mundo.', lang: 'es', voice: 'ef_dora', speed: 1 },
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
    harness.send({ type: 'modelStatus', ...scope(1), device: 'auto' });
    await flush();
    const status = harness.posted.find((entry) => entry.event.type === 'modelStatus');
    expect(status?.event).toMatchObject({ cached: true, bytes: 0, type: 'modelStatus' });
  });

  it('ignores malformed and unrelated messages', async () => {
    harness.send({ type: 'nonsense' });
    harness.send(null);
    harness.send({ type: 'synthesize', sessionId, generationId: 1 });
    await flush();
    expect(harness.posted).toHaveLength(0);
  });
});

describe('engine worker: system check and download manager (fake engine)', () => {
  it('reports system info with the plan for the given preferences', async () => {
    harness.send({ type: 'systemInfo', ...scope(0), device: 'wasm', variant: 'auto' });
    await flush();
    const info = harness.posted.map((entry) => entry.event).find((event) => event.type === 'systemInfo') as
      | { plan: { device: string; variant: string }; threads: number; gpu: { available: boolean } }
      | undefined;
    expect(info?.plan).toEqual({ device: 'wasm', variant: 'q8' });
    expect(info?.threads).toBeGreaterThanOrEqual(1);
  });

  it('runs a benchmark and reports a real-time factor', async () => {
    harness.send({ type: 'benchmark', ...scope(0), device: 'wasm', variant: 'auto' });
    await flush(200);
    const result = harness.posted.map((entry) => entry.event).find((event) => event.type === 'benchmark') as
      | { rtf: number; audioSeconds: number; firstMs: number }
      | undefined;
    expect(result).toBeDefined();
    expect(result?.audioSeconds).toBeGreaterThan(0);
    expect(result?.rtf).toBeGreaterThanOrEqual(0);
  });

  it('reports inventory, deletes and re-downloads a variant', async () => {
    harness.send({ type: 'inventory', ...scope(0) });
    await flush();
    const first = harness.posted.map((entry) => entry.event).filter((event) => event.type === 'inventory').at(-1) as
      | { variants: Array<{ variant: string; cached: boolean }> }
      | undefined;
    expect(first?.variants.find((entry) => entry.variant === 'q8')?.cached).toBe(true);

    harness.send({ type: 'deleteVariant', ...scope(0), variant: 'q8' });
    await flush();
    expect(harness.posted.some((entry) => entry.event.type === 'variantDeleted')).toBe(true);

    harness.send({ type: 'download', ...scope(0), variant: 'q8' });
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    await flush();
    expect(harness.posted.some((entry) => entry.event.type === 'downloaded')).toBe(true);
    expect(harness.posted.some((entry) => entry.event.type === 'progress')).toBe(true);
  });
});
