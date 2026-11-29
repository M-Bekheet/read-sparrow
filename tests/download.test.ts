import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHUNK_BYTES,
  DownloadError,
  createMemoryCache,
  createMemoryStore,
  downloadFile,
  isModelCached,
  modelFiles,
  modelFileUrl,
  modelBytes,
  packProgress,
  readCachedBytes,
  voicesFile,
  type FetchLike,
  type ModelFileSpec,
} from '../src/engine/download';
import { sha256Hex } from '../src/engine/sha256';

function makeBytes(length: number, seed = 7): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) bytes[index] = (index * seed + 13) % 256;
  return bytes;
}

interface MockOptions {
  ignoreRange?: boolean;
  failAfter?: number;
  status?: number;
  /** Requests made, for assertions. */
  requests?: { url: string; method: string; range: string | null }[];
  /** Set when the response body was cancelled by the downloader. */
  cancelled?: { value: boolean };
}

function remoteFile(bytes: Uint8Array, options: MockOptions = {}): FetchLike {
  return async (input, init) => {
    const range = new Headers(init?.headers).get('range');
    options.requests?.push({ url: input, method: init?.method ?? 'GET', range });
    if (options.status !== undefined) return new Response('nope', { status: options.status });
    let start = 0;
    const match = range?.match(/^bytes=(\d+)-$/);
    if (match?.[1] !== undefined && options.ignoreRange !== true) start = Number(match[1]);
    const body = bytes.subarray(start);
    const headers = new Headers({ 'content-type': 'application/octet-stream', 'content-length': String(body.length) });
    if (start > 0) headers.set('content-range', `bytes ${start}-${bytes.length - 1}/${bytes.length}`);
    const status = start > 0 ? 206 : 200;
    if (options.failAfter !== undefined) {
      const limit = Math.max(0, Math.min(options.failAfter, body.length));
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          if (limit > 0) controller.enqueue(body.slice(0, limit));
          // Error asynchronously: Streams discards queued chunks when `error()` runs in `start`.
          setTimeout(() => controller.error(new Error('connection reset')), 0);
        },
      });
      return new Response(stream, { status, headers });
    }
    if (options.cancelled !== undefined) {
      const flag = options.cancelled;
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= body.length) {
            controller.close();
            return;
          }
          controller.enqueue(body.slice(sent, sent + 4));
          sent += 4;
        },
        cancel() {
          flag.value = true;
        },
      });
      return new Response(stream, { status, headers });
    }
    return new Response(body.slice(), { status, headers });
  };
}

function specFor(bytes: Uint8Array, path = 'kitten_tts_2_nano_en.onnx'): ModelFileSpec {
  return { path, url: modelFileUrl(path), bytes: bytes.length, sha256: sha256Hex(bytes) };
}

async function readCached(cache: ReturnType<typeof createMemoryCache>, url: string): Promise<Uint8Array> {
  const response = await cache.match(url);
  expect(response).toBeDefined();
  return new Uint8Array(await (response as Response).arrayBuffer());
}

describe('downloadFile', () => {
  it('resumes an interrupted download from the last complete chunk', async () => {
    const bytes = makeBytes(25);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const requests: MockOptions['requests'] = [];
    const spec = specFor(bytes);

    const first = downloadFile(spec, { fetch: remoteFile(bytes, { failAfter: 15, requests }), cache, store, chunkSize: 10 });
    await expect(first).rejects.toMatchObject({ code: 'network' });
    // Chunk 0 (10 bytes) is persisted; the 5 buffered bytes are deliberately not.
    expect(await store.listChunkIndexes(spec.path)).toEqual([0]);
    expect(await cache.match(spec.url)).toBeUndefined();

    await expect(downloadFile(spec, { fetch: remoteFile(bytes, { requests }), cache, store, chunkSize: 10 })).resolves.toBe(25);
    expect(await readCached(cache, spec.url)).toEqual(bytes);
    // The resume asked for the remaining bytes instead of restarting.
    expect(requests.map((request) => request.range)).toEqual([null, 'bytes=10-']);
    // Staging data is cleaned up after publishing.
    expect(await store.listChunkIndexes(spec.path)).toEqual([]);
    expect(await store.getMeta(spec.path)).toBeUndefined();
  });

  it('keeps completed chunks when the download is aborted, then resumes', async () => {
    const bytes = makeBytes(25);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    const abort = new AbortController();
    // A body that delivers 15 bytes, then waits until the abort errors the stream.
    const stalling: FetchLike = async (_input, init) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.slice(0, 15));
          init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-length': '25' } });
    };
    const first = downloadFile(spec, { fetch: stalling, cache, store, chunkSize: 10, signal: abort.signal });
    await new Promise((resolve) => setTimeout(resolve, 5));
    abort.abort();
    await expect(first).rejects.not.toBeInstanceOf(DownloadError);
    expect(await store.listChunkIndexes(spec.path)).toEqual([0]);

    await expect(downloadFile(spec, { fetch: remoteFile(bytes), cache, store, chunkSize: 10 })).resolves.toBe(25);
    expect(await readCached(cache, spec.url)).toEqual(bytes);
  });

  it('restarts the file when the host ignores the Range header', async () => {
    const bytes = makeBytes(30);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await expect(downloadFile(spec, { fetch: remoteFile(bytes, { failAfter: 12 }), cache, store, chunkSize: 10 })).rejects.toBeInstanceOf(DownloadError);

    const requests: MockOptions['requests'] = [];
    await expect(
      downloadFile(spec, { fetch: remoteFile(bytes, { ignoreRange: true, requests }), cache, store, chunkSize: 10 }),
    ).resolves.toBe(30);
    expect(requests.map((request) => request.range)).toEqual(['bytes=10-']);
    expect(await readCached(cache, spec.url)).toEqual(bytes);
  });

  it('rejects a file of the right size whose SHA-256 differs from the pinned one', async () => {
    const bytes = makeBytes(40);
    const other = makeBytes(40, 11);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await expect(downloadFile(spec, { fetch: remoteFile(other), cache, store, chunkSize: 16 })).rejects.toMatchObject({ code: 'integrity' });
    expect(await cache.match(spec.url)).toBeUndefined();
    // Rejected bytes are dropped so nothing can ever resume from them.
    expect(await store.listChunkIndexes(spec.path)).toEqual([]);
    expect(await store.getMeta(spec.path)).toBeUndefined();
  });

  it('stops reading a body longer than the pinned size and discards it', async () => {
    const bytes = makeBytes(20);
    const longer = new Uint8Array(400);
    longer.set(bytes);
    const cancelled = { value: false };
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await expect(downloadFile(spec, { fetch: remoteFile(longer, { cancelled }), cache, store, chunkSize: 8 })).rejects.toMatchObject({ code: 'size' });
    expect(cancelled.value).toBe(true);
    expect(await cache.match(spec.url)).toBeUndefined();
    expect(await store.listChunkIndexes(spec.path)).toEqual([]);
  });

  it('treats a body that ends early as an interrupted download, never as a complete file', async () => {
    const bytes = makeBytes(20);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await expect(downloadFile(spec, { fetch: remoteFile(bytes.slice(0, 13)), cache, store, chunkSize: 8 })).rejects.toMatchObject({ code: 'network' });
    expect(await cache.match(spec.url)).toBeUndefined();
    // Only the one full chunk is kept; the 5-byte tail was never staged.
    expect(await store.listChunkIndexes(spec.path)).toEqual([0]);
  });

  it('never makes a metadata request: one GET per file, to the file itself', async () => {
    const bytes = makeBytes(12);
    const requests: MockOptions['requests'] = [];
    const spec = specFor(bytes);
    await downloadFile(spec, { fetch: remoteFile(bytes, { requests }), cache: createMemoryCache(), store: createMemoryStore() });
    expect(requests).toEqual([{ url: spec.url, method: 'GET', range: null }]);
  });

  it('does not resume chunks staged for a different pinned file', async () => {
    const bytes = makeBytes(30);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await store.putMeta({ path: spec.path, bytes: 30, sha256: 'a'.repeat(64), chunkSize: 10 });
    await store.putChunk(spec.path, 0, new Blob([new Uint8Array(10)]));
    const requests: MockOptions['requests'] = [];
    await expect(downloadFile(spec, { fetch: remoteFile(bytes, { requests }), cache, store, chunkSize: 10 })).resolves.toBe(30);
    expect(requests.map((request) => request.range)).toEqual([null]);
    expect(await readCached(cache, spec.url)).toEqual(bytes);
  });

  it('ignores a byte range that does not start where the staged bytes end', async () => {
    const bytes = makeBytes(30);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await expect(downloadFile(spec, { fetch: remoteFile(bytes, { failAfter: 12 }), cache, store, chunkSize: 10 })).rejects.toBeInstanceOf(DownloadError);
    const wrongRange: FetchLike = async () =>
      new Response(bytes.slice(5), { status: 206, headers: { 'content-range': `bytes 5-29/30` } });
    await expect(downloadFile(spec, { fetch: wrongRange, cache, store, chunkSize: 10 })).rejects.toMatchObject({ code: 'http' });
    // The staged chunk is still good for a later resume.
    expect(await store.listChunkIndexes(spec.path)).toEqual([0]);
  });

  it('skips the network when the file is already cached', async () => {
    const bytes = makeBytes(5);
    const cache = createMemoryCache();
    const spec = specFor(bytes);
    await cache.put(spec.url, new Response(bytes.slice(), { headers: { 'content-length': String(bytes.length) } }));
    let calls = 0;
    const size = await downloadFile(spec, {
      fetch: async () => {
        calls += 1;
        throw new Error('must not fetch');
      },
      cache,
      store: createMemoryStore(),
    });
    expect(size).toBe(5);
    expect(calls).toBe(0);
  });

  it('surfaces quota errors with the bytes needed', async () => {
    const bytes = makeBytes(30);
    const cache = createMemoryCache();
    cache.put = async () => {
      throw new DOMException('quota', 'QuotaExceededError');
    };
    const failure = downloadFile(specFor(bytes), { fetch: remoteFile(bytes), cache, store: createMemoryStore(), chunkSize: 10 });
    await expect(failure).rejects.toMatchObject({ code: 'quota', neededBytes: 30 });
  });

  it('reports HTTP failures', async () => {
    const bytes = makeBytes(10);
    const failure = downloadFile(specFor(bytes), {
      fetch: remoteFile(bytes, { status: 503 }),
      cache: createMemoryCache(),
      store: createMemoryStore(),
    });
    await expect(failure).rejects.toMatchObject({ code: 'http' });
  });

  it('reports progress from zero to the full size', async () => {
    const bytes = makeBytes(25);
    const progress: number[] = [];
    await downloadFile(specFor(bytes), {
      fetch: remoteFile(bytes),
      cache: createMemoryCache(),
      store: createMemoryStore(),
      chunkSize: 10,
      onProgress: (event) => progress.push(event.loaded),
    });
    expect(progress[0]).toBe(0);
    expect(progress[progress.length - 1]).toBe(25);
  });

  it('uses an 8 MB chunk by default', async () => {
    expect(DEFAULT_CHUNK_BYTES).toBe(8 * 1024 * 1024);
  });
});

describe('packProgress', () => {
  it('reports against the whole pack on every file, so the bar only moves forward', () => {
    const total = modelBytes();
    const [first, second] = modelFiles();
    expect(packProgress(total, 0, 1_000)).toEqual({ loaded: 1_000, total });
    // Halfway into the second file: the first file's bytes plus the second's, out of the pack.
    const mid = packProgress(total, first?.bytes ?? 0, 2_000);
    expect(mid).toEqual({ loaded: (first?.bytes ?? 0) + 2_000, total });
    expect(mid.loaded / mid.total).toBeLessThan(0.5);
    expect(second).toBeDefined();
    // The total never moves; a guard keeps the bar at or below 100%.
    expect(packProgress(10, 8, 5)).toEqual({ loaded: 10, total: 10 });
  });
});

describe('model metadata', () => {
  it('pins the size and SHA-256 of every file', () => {
    expect(modelFiles().map((file) => [file.path, file.bytes, file.sha256])).toEqual([
      ['kitten_tts_2_nano_en.onnx', 17364795, '3a63a18b3f5cb1dbd99d7f53cb60fdb995e23a21e98d21f9f32d378668dab98e'],
      ['voices_en.npz', 5224846, '8dd673489b0130f23dd32d8c8b7cd49cf454cad029eaa6f0cd8c0f386c374e3e'],
      ['kitten_tts_2_nano_es.onnx', 17364795, '7efddfea453df71990aa8f89ba2cebb9d2e5cdba87175055cbb6af5e1079e9fa'],
      ['voices_es.npz', 2089950, 'e88542f65387a9b00700ba0b65361ac6329cfc35a97386a6cd232267f8e50052'],
    ]);
  });

  it('lists the pack: one model and one voice archive per language, pinned sizes', () => {
    expect(modelFiles().map((file) => file.path)).toEqual([
      'kitten_tts_2_nano_en.onnx',
      'voices_en.npz',
      'kitten_tts_2_nano_es.onnx',
      'voices_es.npz',
    ]);
    expect(modelBytes()).toBe(17364795 * 2 + 5224846 + 2089950);
  });

  it('pins every file to the reviewed revision', () => {
    expect(modelFileUrl('voices_es.npz')).toBe(
      'https://huggingface.co/KittenML/kitten-tts-2-nano/resolve/0843ae614780b04e4260c91b601e374c4b81250d/voices_es.npz',
    );
    // Distinct paths: the path is the staging key in IndexedDB.
    const paths = modelFiles().map((file) => file.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('reports cache presence without the network', async () => {
    const cache = createMemoryCache();
    expect(await isModelCached('int8', cache)).toBe(false);
    for (const file of modelFiles()) {
      await cache.put(file.url, new Response('x'));
    }
    expect(await isModelCached('int8', cache)).toBe(true);
  });

  it('reads a cached file and rejects one of the wrong size', async () => {
    const cache = createMemoryCache();
    const spec = voicesFile('es');
    await cache.put(spec.url, new Response(new Uint8Array(spec.bytes)));
    expect((await readCachedBytes(spec, cache)).byteLength).toBe(spec.bytes);
    await cache.put(spec.url, new Response(new Uint8Array(10)));
    await expect(readCachedBytes(spec, cache)).rejects.toThrow(DownloadError);
  });
});
