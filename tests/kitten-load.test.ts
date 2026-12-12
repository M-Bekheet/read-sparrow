import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type * as OrtWasm from 'onnxruntime-web/wasm';
import type * as NpzModule from '../src/engine/npz';
import type * as DownloadModule from '../src/engine/download';
import { DownloadError, createMemoryCache, modelBytes, modelFiles } from '../src/engine/download';
import { KittenEngine } from '../src/engine/kitten';

vi.stubGlobal('__TEST_HOOK__', false);

// Stand-ins for ONNX Runtime and the cached files, active only in the "lazy languages" tests.
const lazy = vi.hoisted(() => ({
  enabled: false,
  reads: [] as string[],
  created: 0,
  released: 0,
  gate: null as Promise<void> | null,
}));

vi.mock('onnxruntime-web/wasm', async (importOriginal) => {
  const actual = await importOriginal<typeof OrtWasm>();
  const create = async (): Promise<unknown> => {
    if (!lazy.enabled) throw new Error('unexpected session');
    await lazy.gate;
    lazy.created += 1;
    return {
      release: async () => {
        lazy.released += 1;
      },
      run: async (feeds: { input_ids: { dims: number[] } }) => {
        const n = feeds.input_ids.dims[1] ?? 1;
        return {
          waveform: { data: new Float32Array(n * 600).fill(0.1) },
          durations: { data: Float32Array.from({ length: n }, () => 1) },
        };
      },
    };
  };
  return { ...actual, InferenceSession: { create }, env: { wasm: {} } };
});

vi.mock('../src/engine/download', async (importOriginal) => {
  const actual = await importOriginal<typeof DownloadModule>();
  return {
    ...actual,
    isModelCached: (...args: Parameters<typeof actual.isModelCached>) =>
      lazy.enabled ? Promise.resolve(true) : actual.isModelCached(...args),
    readCachedBytes: (...args: Parameters<typeof actual.readCachedBytes>) => {
      if (!lazy.enabled) return actual.readCachedBytes(...args);
      lazy.reads.push(args[0].path);
      return Promise.resolve(new ArrayBuffer(8));
    },
  };
});

vi.mock('../src/engine/npz', async (importOriginal) => {
  const actual = await importOriginal<typeof NpzModule>();
  return {
    ...actual,
    readNpz: (buffer: ArrayBuffer) => {
      if (!lazy.enabled) return actual.readNpz(buffer);
      const data = new Float32Array(510 * 256);
      return new Map(
        ['eleanor', 'sofia', 'lucia'].map((name) => [name, { shape: [510, 256], data }]),
      ) as ReturnType<typeof actual.readNpz>;
    },
  };
});

vi.mock('../src/engine/g2p', () => ({
  phonemizeText: async (text: string) => ({
    phonemes: 'həloʊ',
    charToWord: Array.from({ length: 5 }, () => 0),
    words: [{ charStart: 0, charEnd: text.length }],
  }),
}));

/** How a reading session's load reports download problems to the controller. */
describe('KittenEngine.load: download failures', () => {
  it('asks for consent with the size of the files that are missing', async () => {
    const cache = createMemoryCache();
    const [first] = modelFiles();
    await cache.put(first?.url ?? '', new Response('x', { headers: { 'content-length': String(first?.bytes) } }));
    const engine = new KittenEngine({ cache, downloadPack: async () => {} });
    await expect(engine.load({})).rejects.toMatchObject({
      code: 'download-required',
      neededBytes: modelBytes() - (first?.bytes ?? 0),
    });
  });

  it('maps "every source failed" to download-failed (not the raw downloader error)', async () => {
    const engine = new KittenEngine({
      cache: createMemoryCache(),
      downloadPack: async () => {
        throw new DownloadError('unavailable', 'voices_en.npz could not be downloaded from any source');
      },
    });
    await expect(engine.load({ downloadVariant: 'nano' })).rejects.toMatchObject({ code: 'download-failed' });
  });

  it('maps a full disk to storage-quota with the bytes needed', async () => {
    const engine = new KittenEngine({
      cache: createMemoryCache(),
      downloadPack: async () => {
        throw new DownloadError('quota', 'Not enough storage', 17_364_795);
      },
    });
    await expect(engine.load({ downloadVariant: 'nano' })).rejects.toMatchObject({ code: 'storage-quota', neededBytes: 17_364_795 });
  });

  it('reports a cancelled download as cancelled', async () => {
    const abort = new AbortController();
    const engine = new KittenEngine({
      cache: createMemoryCache(),
      downloadPack: async (_variant, signal) => {
        abort.abort();
        throw signal?.reason ?? new DOMException('Aborted', 'AbortError');
      },
    });
    await expect(engine.load({ downloadVariant: 'nano', signal: abort.signal })).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('a damaged cached file is deleted and the user is asked to download it again', async () => {
    const cache = createMemoryCache();
    // Entries that claim the pinned length but hold other bytes.
    for (const file of modelFiles()) {
      await cache.put(file.url, new Response('damaged', { headers: { 'content-length': String(file.bytes) } }));
    }
    const engine = new KittenEngine({ cache, downloadPack: async () => {} });
    const failure = engine.load({});
    await expect(failure).rejects.toMatchObject({ code: 'download-required' });
    const error = (await failure.catch((caught: unknown) => caught)) as { neededBytes?: number };
    expect(error.neededBytes).toBeGreaterThan(0);
  });
});

describe('KittenEngine: lazy language sessions', () => {
  const setup = (): KittenEngine => {
    lazy.enabled = true;
    lazy.reads = [];
    lazy.created = 0;
    lazy.released = 0;
    lazy.gate = null;
    return new KittenEngine({ cache: createMemoryCache() });
  };
  const request = (lang: 'en' | 'es') => ({
    text: 'hola',
    lang,
    voice: lang === 'en' ? 'eleanor' : 'sofia',
    speed: 1,
  });

  it('load({ lang: "en" }) creates only the English session', async () => {
    const engine = setup();
    try {
      const progress: Array<[number, number]> = [];
      await engine.load({ lang: 'en', onProgress: (p) => progress.push([p.loaded, p.total]) });
      expect(lazy.created).toBe(1);
      expect(lazy.reads.some((path) => path.includes('_es') || path.includes('voices_es'))).toBe(false);
      expect(lazy.reads.length).toBe(2);
      expect(progress).toEqual([[0, 1], [1, 1]]);
    } finally {
      lazy.enabled = false;
    }
  });

  it('loads Spanish once, on first use, and reuses it', async () => {
    const engine = setup();
    try {
      await engine.load({ lang: 'en' });
      await engine.synthesize(request('es'));
      expect(lazy.created).toBe(2);
      await engine.synthesize(request('es'));
      await engine.synthesize(request('en'));
      expect(lazy.created).toBe(2);
    } finally {
      lazy.enabled = false;
    }
  });

  it('concurrent first requests for one language share a single session', async () => {
    const engine = setup();
    try {
      await engine.load({ lang: 'en' });
      await Promise.all([engine.synthesize(request('es')), engine.synthesize(request('es'))]);
      expect(lazy.created).toBe(2);
    } finally {
      lazy.enabled = false;
    }
  });

  it('releases a session that finishes loading after dispose()', async () => {
    const engine = setup();
    try {
      await engine.load({ lang: 'en' });
      let open!: () => void;
      lazy.gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const pending = engine.synthesize(request('es'));
      const settled = pending.catch((error: unknown) => error);
      await engine.dispose();
      open();
      await expect(settled).resolves.toMatchObject({ code: expect.any(String) });
      expect(lazy.released).toBe(2); // English at dispose + the orphaned Spanish one
    } finally {
      lazy.enabled = false;
    }
  });
});

describe('KittenEngine: mini shares one session', () => {
  const setup = (): KittenEngine => {
    lazy.enabled = true;
    lazy.reads = [];
    lazy.created = 0;
    lazy.released = 0;
    lazy.gate = null;
    return new KittenEngine({ cache: createMemoryCache() });
  };
  const request = (lang: 'en' | 'es', voice: string) => ({ text: 'hola', lang, voice, speed: 1 });

  it("creates the one session on load and loads each language's voices lazily", async () => {
    const engine = setup();
    try {
      await engine.load({ variant: 'mini', lang: 'en' });
      expect(lazy.created).toBe(1);
      expect([...lazy.reads].sort()).toEqual(['kitten_tts_2_mini.onnx', 'voices_en.npz']);
      lazy.reads = [];
      await engine.synthesize(request('es', 'lucia'));
      await engine.synthesize(request('en', 'eleanor'));
      await engine.synthesize(request('es', 'lucia'));
      expect(lazy.created).toBe(1);
      expect(lazy.reads).toEqual(['voices_es.npz']);
    } finally {
      lazy.enabled = false;
    }
  });

  it('releases the shared session exactly once on dispose()', async () => {
    const engine = setup();
    try {
      await engine.load({ variant: 'mini', lang: 'en' });
      await engine.synthesize(request('es', 'lucia'));
      await engine.dispose();
      expect(lazy.released).toBe(1);
      await engine.dispose();
      expect(lazy.released).toBe(1);
    } finally {
      lazy.enabled = false;
    }
  });

  it('accepts the cross-lingual voices in Spanish and rejects nano-only voices', async () => {
    const engine = setup();
    try {
      await engine.load({ variant: 'mini', lang: 'en' });
      await expect(engine.synthesize(request('es', 'eleanor'))).resolves.toBeDefined();
      await expect(engine.synthesize(request('es', 'sofia'))).rejects.toMatchObject({ code: 'voice-mismatch' });
    } finally {
      lazy.enabled = false;
    }
  });

  it('switching between nano and mini disposes the old sessions', async () => {
    const engine = setup();
    try {
      await engine.load({ variant: 'nano', lang: 'en' });
      await engine.synthesize(request('es', 'sofia'));
      expect(lazy.created).toBe(2);
      await engine.load({ variant: 'mini', lang: 'en' });
      expect(lazy.released).toBe(2);
      expect(lazy.created).toBe(3);
      await engine.synthesize(request('es', 'lucia'));
      await expect(engine.synthesize(request('es', 'sofia'))).rejects.toMatchObject({ code: 'voice-mismatch' });
      await engine.load({ variant: 'nano', lang: 'es' });
      expect(lazy.released).toBe(3);
      await expect(engine.synthesize(request('es', 'lucia'))).rejects.toMatchObject({ code: 'voice-mismatch' });
    } finally {
      lazy.enabled = false;
    }
  });

  it('a download consent for one pack is not consent for the other', async () => {
    const engine = new KittenEngine({ cache: createMemoryCache(), downloadPack: async () => {} });
    await expect(engine.load({ variant: 'mini', downloadVariant: 'nano' })).rejects.toMatchObject({
      code: 'download-required',
      neededBytes: modelBytes('mini'),
    });
  });
});

describe('offscreen bundle stays free of ONNX Runtime', () => {
  it('no src/offscreen module imports kitten.ts or onnxruntime-web', () => {
    const dir = join(__dirname, '..', 'src', 'offscreen');
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.ts'))) {
      const source = readFileSync(join(dir, file), 'utf8');
      expect(source, file).not.toMatch(/from\s+['"][^'"]*(engine\/kitten|onnxruntime-web)/);
    }
  });
});
