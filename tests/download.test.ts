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
  etag?: string | null;
  /** A plain `etag` header (after the HF redirect the CDN's value is the Xet hash). */
  plainEtag?: string;
  status?: number;
  /** Content-Length reported by HEAD, when it differs from the body (size verification test). */
  headLength?: number;
  /** Bodies of the requests, for assertions. */
  requests?: { method: string; range: string | null }[];
}

function remoteFile(bytes: Uint8Array, options: MockOptions = {}): FetchLike {
  const sha = options.etag === undefined ? sha256Hex(bytes) : options.etag;
  const headers = (total: number): Headers =>
    new Headers({
      'content-type': 'application/octet-stream',
      'content-length': String(total),
      ...(sha === null ? {} : { 'x-linked-etag': `"${sha}"` }),
      ...(options.plainEtag === undefined ? {} : { etag: `"${options.plainEtag}"` }),
    });
  return async (_input, init) => {
    const requestHeaders = new Headers(init?.headers);
    const range = requestHeaders.get('range');
    options.requests?.push({ method: init?.method ?? 'GET', range });
    if (init?.method === 'HEAD') {
      const length = options.headLength ?? bytes.length;
      const headHeaders = headers(length);
      headHeaders.set('content-length', String(length));
      return new Response(null, { status: 200, headers: headHeaders });
    }
    if (options.status !== undefined) {
      return new Response('nope', { status: options.status });
    }
    let start = 0;
    const match = range?.match(/^bytes=(\d+)-$/);
    if (match?.[1] !== undefined && options.ignoreRange !== true) start = Number(match[1]);
    const body = bytes.subarray(start);
    const responseHeaders = headers(bytes.length);
    if (start > 0) {
      responseHeaders.set('content-range', `bytes ${start}-${bytes.length - 1}/${bytes.length}`);
    }
    if (options.failAfter !== undefined) {
      const limit = Math.max(0, Math.min(options.failAfter, body.length));
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          if (limit > 0) controller.enqueue(body.slice(0, limit));
          // Error asynchronously: Streams discards queued chunks when `error()` runs in `start`.
          setTimeout(() => controller.error(new Error('connection reset')), 0);
        },
      });
      return new Response(stream, {
        status: start > 0 ? 206 : 200,
        headers: responseHeaders,
      });
    }
    return new Response(body.slice(), {
      status: start > 0 ? 206 : 200,
      headers: responseHeaders,
    });
  };
}

function specFor(bytes: Uint8Array): ModelFileSpec {
  return { path: 'kitten_tts_2_nano_en.onnx', url: modelFileUrl('kitten_tts_2_nano_en.onnx'), bytes: bytes.length };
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

    const first = downloadFile(spec, {
      fetch: remoteFile(bytes, { failAfter: 15, requests }),
      cache,
      store,
      chunkSize: 10,
    });
    await expect(first).rejects.toBeInstanceOf(DownloadError);
    // Chunk 0 (10 bytes) is persisted; the 5 buffered bytes are deliberately not.
    expect(await store.listChunkIndexes(spec.path)).toEqual([0]);
    expect(await cache.match(spec.url)).toBeUndefined();

    const second = downloadFile(spec, {
      fetch: remoteFile(bytes, { requests }),
      cache,
      store,
      chunkSize: 10,
    });
    await expect(second).resolves.toBe(25);
    expect(await readCached(cache, spec.url)).toEqual(bytes);
    // The resume asked for the remaining bytes instead of restarting.
    expect(requests.some((request) => request.range === 'bytes=10-')).toBe(true);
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
    const stalling: FetchLike = async (input, init) => {
      if (init?.method === 'HEAD') return remoteFile(bytes)(input, init);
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

  it('restarts when the host ignores the Range header', async () => {
    const bytes = makeBytes(30);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await expect(
      downloadFile(spec, {
        fetch: remoteFile(bytes, { failAfter: 12 }),
        cache,
        store,
        chunkSize: 10,
      }),
    ).rejects.toBeInstanceOf(DownloadError);

    const requests: MockOptions['requests'] = [];
    await expect(
      downloadFile(spec, {
        fetch: remoteFile(bytes, { ignoreRange: true, requests }),
        cache,
        store,
        chunkSize: 10,
      }),
    ).resolves.toBe(30);
    expect(requests.some((request) => request.range === 'bytes=10-')).toBe(true);
    expect(await readCached(cache, spec.url)).toEqual(bytes);
  });

  it('verifies the SHA-256 provided by the host', async () => {
    const bytes = makeBytes(40);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    // The store meta is written from the probe; a wrong etag must fail publication.
    await expect(
      downloadFile(specFor(bytes), {
        fetch: remoteFile(bytes, { etag: 'f'.repeat(64) }),
        cache,
        store,
        chunkSize: 16,
      }),
    ).rejects.toMatchObject({ code: 'integrity' });
    expect(await cache.match(specFor(bytes).url)).toBeUndefined();
    // Corrupt staging data is dropped so a retry starts cleanly.
    expect(await store.listChunkIndexes(specFor(bytes).path)).toEqual([]);
  });

  it('verifies against the repository metadata when the CDN hides x-linked-etag', async () => {
    const bytes = makeBytes(40);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    let lookups = 0;
    // huggingface.co answers `resolve` with a 302 to the Xet CDN; fetch exposes only the CDN
    // response, whose `etag` is the Xet hash (also 64 hex chars), not the file's SHA-256.
    const size = await downloadFile(specFor(bytes), {
      fetch: remoteFile(bytes, { etag: null, plainEtag: 'e'.repeat(64) }),
      fileInfo: async () => {
        lookups += 1;
        return { sha256: sha256Hex(bytes), size: bytes.length };
      },
      cache,
      store,
      chunkSize: 16,
    });
    expect(size).toBe(40);
    expect(lookups).toBe(1);
    expect(await readCached(cache, specFor(bytes).url)).toEqual(bytes);
  });

  it('never treats a bare etag as a SHA-256', async () => {
    const bytes = makeBytes(16);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    // Without metadata and without x-linked-etag there is nothing to verify against; the Xet
    // etag must not be compared to the content hash (that rejected every real download).
    await expect(
      downloadFile(specFor(bytes), {
        fetch: remoteFile(bytes, { etag: null, plainEtag: 'e'.repeat(64) }),
        cache,
        store,
        chunkSize: 8,
      }),
    ).resolves.toBe(16);
  });

  it('verifies the final size against Content-Length', async () => {
    const bytes = makeBytes(20);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await expect(
      downloadFile(spec, {
        fetch: remoteFile(bytes, { headLength: 25 }),
        cache,
        store,
        chunkSize: 8,
      }),
    ).rejects.toMatchObject({ code: 'size' });
  });

  it('skips the network when the file is already cached', async () => {
    const bytes = makeBytes(5);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    await cache.put(
      specFor(bytes).url,
      new Response(bytes.slice(), { headers: { 'content-length': String(bytes.length) } }),
    );
    let calls = 0;
    const size = await downloadFile(specFor(bytes), {
      fetch: async () => {
        calls += 1;
        throw new Error('must not fetch');
      },
      cache,
      store,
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
    const store = createMemoryStore();
    const failure = downloadFile(specFor(bytes), {
      fetch: remoteFile(bytes),
      cache,
      store,
      chunkSize: 10,
    });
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
    // A host that sends more than the pinned size never shows more than 100%.
    expect(packProgress(10, 8, 5)).toEqual({ loaded: 13, total: 13 });
  });
});

describe('model metadata', () => {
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
    await cache.put(spec.url, new Response(new Uint8Array(spec.bytes ?? 0)));
    expect((await readCachedBytes(spec, cache)).byteLength).toBe(spec.bytes);
    await cache.put(spec.url, new Response(new Uint8Array(10)));
    await expect(readCachedBytes(spec, cache)).rejects.toThrow(DownloadError);
  });
});
