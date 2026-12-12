import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CHUNK_BYTES,
  DownloadError,
  GITHUB_MODEL_BASE,
  MODEL_FILES,
  MODEL_SOURCES,
  MODEL_VARIANTS,
  cachedBytes,
  clearModel,
  createMemoryCache,
  deleteModelVariant,
  modelRevision,
  modelSources,
  normalizeModelVariant,
  onnxFile,
  voicesFile,
  type ModelVariant,
  createMemoryStore,
  downloadFile,
  downloadModel,
  isModelCached,
  missingBytes,
  modelBytes,
  modelFileUrl,
  modelFiles,
  packProgress,
  readCachedBytes,
  type DownloadProgress,
  type FetchLike,
  type ModelFileSpec,
  type ModelSource,
} from '../src/engine/download';
import { sha256Hex } from '../src/engine/sha256';
import { REPO_URL } from '../src/shared/brand';

function makeBytes(length: number, seed = 7): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) bytes[index] = (index * seed + 13) % 256;
  return bytes;
}

interface Request {
  url: string;
  range: string | null;
}

interface ServeOptions {
  ignoreRange?: boolean;
  /** Deliver this many bytes of the body, then reset the connection. */
  failAfter?: number;
  status?: number;
  /** Throw from fetch (connection refused). */
  refuse?: boolean;
  /** Never send headers / never send body data (until the request is aborted). */
  stallHeaders?: boolean;
  stallBody?: boolean;
  /** Body delivered in 4-byte pulls; flags whether the downloader cancelled it. */
  cancelled?: { value: boolean };
}

/** A host serving one file (or wrong bytes), recording every request. */
function serve(bytes: Uint8Array, requests: Request[], options: ServeOptions = {}): FetchLike {
  return async (input, init) => {
    const range = new Headers(init?.headers).get('range');
    requests.push({ url: input, range });
    const signal = init?.signal ?? undefined;
    if (options.refuse === true) throw new TypeError('Failed to fetch');
    if (options.stallHeaders === true) {
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')));
      });
    }
    if (options.status !== undefined) return new Response('nope', { status: options.status });
    let start = 0;
    const match = range?.match(/^bytes=(\d+)-$/);
    if (match?.[1] !== undefined && options.ignoreRange !== true) start = Number(match[1]);
    const body = bytes.subarray(start);
    const headers = new Headers({ 'content-type': 'application/octet-stream', 'content-length': String(body.length) });
    if (start > 0) headers.set('content-range', `bytes ${start}-${bytes.length - 1}/${bytes.length}`);
    const status = start > 0 ? 206 : 200;
    const onAbort = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
      signal?.addEventListener('abort', () => controller.error(signal.reason ?? new DOMException('Aborted', 'AbortError')));
    };
    if (options.stallBody === true) {
      return new Response(new ReadableStream<Uint8Array>({ start: onAbort }), { status, headers });
    }
    if (options.failAfter !== undefined) {
      const limit = Math.max(0, Math.min(options.failAfter, body.length));
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          if (limit > 0) controller.enqueue(body.slice(0, limit));
          // Error asynchronously: Streams discards queued chunks when `error()` runs in `start`.
          setTimeout(() => controller.error(new TypeError('connection reset')), 0);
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
  return { path, stagingKey: `nano/${path}`, url: modelFileUrl(path), bytes: bytes.length, sha256: sha256Hex(bytes) };
}

async function readCached(cache: ReturnType<typeof createMemoryCache>, url: string): Promise<Uint8Array> {
  const response = await cache.match(url);
  expect(response).toBeDefined();
  return new Uint8Array(await (response as Response).arrayBuffer());
}

describe('downloadFile', () => {
  it('resumes an interrupted download at the exact byte it stopped, partial chunk included', async () => {
    const bytes = makeBytes(25);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const requests: Request[] = [];
    const spec = specFor(bytes);

    await expect(
      downloadFile(spec, { fetch: serve(bytes, requests, { failAfter: 15 }), cache, store, chunkSize: 10 }),
    ).rejects.toMatchObject({ code: 'network' });
    // Chunk 0 is complete; the 5 bytes of chunk 1 are kept as a tail to resume into.
    expect(await store.listChunkIndexes(spec.stagingKey)).toEqual([0, 1]);
    expect((await store.getChunk(spec.stagingKey, 1))?.size).toBe(5);
    expect(await cache.match(spec.url)).toBeUndefined();

    await expect(downloadFile(spec, { fetch: serve(bytes, requests), cache, store, chunkSize: 10 })).resolves.toBe(25);
    expect(await readCached(cache, spec.url)).toEqual(bytes);
    expect(requests.map((request) => request.range)).toEqual([null, 'bytes=15-']);
    // Staging data is cleaned up after publishing.
    expect(await store.listChunkIndexes(spec.stagingKey)).toEqual([]);
    expect(await store.getMeta(spec.stagingKey)).toBeUndefined();
  });

  it('keeps what arrived when the caller cancels, then resumes', async () => {
    const bytes = makeBytes(25);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    const abort = new AbortController();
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
    // A cancel is not a download failure: the caller gets its own abort back.
    await expect(first).rejects.not.toBeInstanceOf(DownloadError);
    expect(await store.listChunkIndexes(spec.stagingKey)).toEqual([0, 1]);

    const requests: Request[] = [];
    await expect(downloadFile(spec, { fetch: serve(bytes, requests), cache, store, chunkSize: 10 })).resolves.toBe(25);
    expect(requests.map((request) => request.range)).toEqual(['bytes=15-']);
    expect(await readCached(cache, spec.url)).toEqual(bytes);
  });

  it('skips the staged bytes when a host ignores Range, and keeps them if that response breaks', async () => {
    const bytes = makeBytes(30);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    const requests: Request[] = [];
    await expect(downloadFile(spec, { fetch: serve(bytes, requests, { failAfter: 12 }), cache, store, chunkSize: 10 })).rejects.toBeInstanceOf(DownloadError);

    // A 200 to the Range request that breaks before reaching the staged offset loses nothing.
    await expect(
      downloadFile(spec, { fetch: serve(bytes, requests, { ignoreRange: true, failAfter: 8 }), cache, store, chunkSize: 10 }),
    ).rejects.toMatchObject({ code: 'network' });
    expect((await store.getChunk(spec.stagingKey, 0))?.size).toBe(10);
    expect((await store.getChunk(spec.stagingKey, 1))?.size).toBe(2);

    await expect(downloadFile(spec, { fetch: serve(bytes, requests, { ignoreRange: true }), cache, store, chunkSize: 10 })).resolves.toBe(30);
    expect(requests.map((request) => request.range)).toEqual([null, 'bytes=12-', 'bytes=12-']);
    expect(await readCached(cache, spec.url)).toEqual(bytes);
  });

  it('rejects a file of the right size whose SHA-256 differs from the pinned one', async () => {
    const bytes = makeBytes(40);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await expect(
      downloadFile(spec, { fetch: serve(makeBytes(40, 11), []), cache, store, chunkSize: 16 }),
    ).rejects.toMatchObject({ code: 'integrity' });
    expect(await cache.match(spec.url)).toBeUndefined();
    // Rejected bytes are dropped so nothing can ever resume from them.
    expect(await store.listChunkIndexes(spec.stagingKey)).toEqual([]);
    expect(await store.getMeta(spec.stagingKey)).toBeUndefined();
  });

  it('stops reading a body longer than the pinned size and discards it', async () => {
    const bytes = makeBytes(20);
    const longer = new Uint8Array(400);
    longer.set(bytes);
    const cancelled = { value: false };
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await expect(
      downloadFile(spec, { fetch: serve(longer, [], { cancelled }), cache, store, chunkSize: 8 }),
    ).rejects.toMatchObject({ code: 'size' });
    expect(cancelled.value).toBe(true);
    expect(await cache.match(spec.url)).toBeUndefined();
    expect(await store.listChunkIndexes(spec.stagingKey)).toEqual([]);
  });

  it('treats a body that ends early as an interrupted download, never as a complete file', async () => {
    const bytes = makeBytes(20);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await expect(
      downloadFile(spec, { fetch: serve(bytes.slice(0, 13), []), cache, store, chunkSize: 8 }),
    ).rejects.toMatchObject({ code: 'network' });
    expect(await cache.match(spec.url)).toBeUndefined();
    expect(await store.listChunkIndexes(spec.stagingKey)).toEqual([0, 1]);
  });

  it('never makes a metadata request: one GET per file, to the file itself', async () => {
    const bytes = makeBytes(12);
    const requests: Request[] = [];
    const spec = specFor(bytes);
    await downloadFile(spec, { fetch: serve(bytes, requests), cache: createMemoryCache(), store: createMemoryStore() });
    expect(requests).toEqual([{ url: spec.url, range: null }]);
  });

  it('does not resume chunks staged for a different pinned file', async () => {
    const bytes = makeBytes(30);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await store.putMeta({ path: spec.stagingKey, bytes: 30, sha256: 'a'.repeat(64), chunkSize: 10 });
    await store.putChunk(spec.stagingKey, 0, new Blob([new Uint8Array(10)]));
    const requests: Request[] = [];
    await expect(downloadFile(spec, { fetch: serve(bytes, requests), cache, store, chunkSize: 10 })).resolves.toBe(30);
    expect(requests.map((request) => request.range)).toEqual([null]);
    expect(await readCached(cache, spec.url)).toEqual(bytes);
  });

  it('refuses a byte range that does not start, or end, where it should, and keeps the staged bytes', async () => {
    const bytes = makeBytes(30);
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await expect(downloadFile(spec, { fetch: serve(bytes, [], { failAfter: 10 }), cache, store, chunkSize: 10 })).rejects.toBeInstanceOf(DownloadError);
    const wrongStart: FetchLike = async () =>
      new Response(bytes.slice(5), { status: 206, headers: { 'content-range': 'bytes 5-29/30' } });
    await expect(downloadFile(spec, { fetch: wrongStart, cache, store, chunkSize: 10 })).rejects.toMatchObject({ code: 'http' });
    // raw.githubusercontent.com hides Content-Range; a readable length still has to match.
    const wrongLength: FetchLike = async () =>
      new Response(bytes.slice(5), { status: 206, headers: { 'content-length': '25' } });
    await expect(downloadFile(spec, { fetch: wrongLength, cache, store, chunkSize: 10 })).rejects.toMatchObject({ code: 'http' });
    expect(await store.listChunkIndexes(spec.stagingKey)).toEqual([0]);
  });

  it('times out a host that sends nothing, as a source failure rather than a cancel', async () => {
    const bytes = makeBytes(20);
    const store = createMemoryStore();
    const spec = specFor(bytes);
    const caller = new AbortController();
    for (const stall of [{ stallHeaders: true }, { stallBody: true }]) {
      await expect(
        downloadFile(spec, { fetch: serve(bytes, [], stall), cache: createMemoryCache(), store, stallTimeoutMs: 20, signal: caller.signal }),
      ).rejects.toMatchObject({ code: 'timeout' });
    }
    expect(caller.signal.aborted).toBe(false);
  });

  it('keeps a complete download staged when the disk is full, so freeing space is enough', async () => {
    const bytes = makeBytes(30);
    const cache = createMemoryCache();
    const put = cache.put;
    cache.put = async () => {
      throw new DOMException('quota', 'QuotaExceededError');
    };
    const store = createMemoryStore();
    const spec = specFor(bytes);
    await expect(downloadFile(spec, { fetch: serve(bytes, []), cache, store, chunkSize: 10 })).rejects.toMatchObject({
      code: 'quota',
      neededBytes: 30,
    });
    expect(await store.listChunkIndexes(spec.stagingKey)).toEqual([0, 1, 2]);
    cache.put = put;
    const requests: Request[] = [];
    await expect(downloadFile(spec, { fetch: serve(bytes, requests), cache, store, chunkSize: 10 })).resolves.toBe(30);
    expect(requests).toEqual([]);
  });

  it('skips the network when the file is already cached', async () => {
    const bytes = makeBytes(5);
    const cache = createMemoryCache();
    const spec = specFor(bytes);
    await cache.put(spec.url, new Response(bytes.slice(), { headers: { 'content-length': '5' } }));
    const requests: Request[] = [];
    await expect(downloadFile(spec, { fetch: serve(bytes, requests), cache, store: createMemoryStore() })).resolves.toBe(5);
    expect(requests).toEqual([]);
  });

  it('never counts a cache entry of the wrong length as done: it is replaced by a real download', async () => {
    const bytes = makeBytes(30);
    const cache = createMemoryCache();
    const spec = specFor(bytes);
    await cache.put(spec.url, new Response('stale', { headers: { 'content-length': '5' } }));
    const requests: Request[] = [];
    await expect(downloadFile(spec, { fetch: serve(bytes, requests), cache, store: createMemoryStore(), chunkSize: 10 })).resolves.toBe(30);
    expect(requests).toHaveLength(1);
    expect(await readCached(cache, spec.url)).toEqual(bytes);
  });

  it('reports HTTP failures', async () => {
    const bytes = makeBytes(10);
    await expect(
      downloadFile(specFor(bytes), { fetch: serve(bytes, [], { status: 503 }), cache: createMemoryCache(), store: createMemoryStore() }),
    ).rejects.toMatchObject({ code: 'http' });
  });

  it('reports progress from zero to the full size', async () => {
    const bytes = makeBytes(25);
    const progress: number[] = [];
    await downloadFile(specFor(bytes), {
      fetch: serve(bytes, []),
      cache: createMemoryCache(),
      store: createMemoryStore(),
      chunkSize: 10,
      onProgress: (event) => progress.push(event.loaded),
    });
    expect(progress[0]).toBe(0);
    expect(progress.at(-1)).toBe(25);
  });

  it('uses an 8 MB chunk by default', () => {
    expect(DEFAULT_CHUNK_BYTES).toBe(8 * 1024 * 1024);
  });
});

// --- the pack: sources and fallback ---------------------------------------------------------------

const PRIMARY = 'https://primary.test';
const BACKUP = 'https://backup.test';
const SOURCES: readonly ModelSource[] = [
  { id: 'huggingface', fileUrl: (path) => `${PRIMARY}/${path}` },
  { id: 'github', fileUrl: (path) => `${BACKUP}/${path}` },
];

interface Pack {
  files: ModelFileSpec[];
  content: Map<string, Uint8Array>;
}

function smallPack(): Pack {
  const a = makeBytes(30, 3);
  const b = makeBytes(14, 5);
  const content = new Map([
    ['a.onnx', a],
    ['b.npz', b],
  ]);
  return { files: [specFor(a, 'a.onnx'), specFor(b, 'b.npz')], content };
}

type HostBehaviour = (path: string, attempt: number) => ServeOptions & { bytes?: Uint8Array };

/** Two hosts; each gets a behaviour per file and request number. */
function hosts(pack: Pack, primary: HostBehaviour, backup: HostBehaviour, requests: Request[]): FetchLike {
  const counts = new Map<string, number>();
  return async (input, init) => {
    const isPrimary = input.startsWith(PRIMARY);
    const path = input.slice(input.lastIndexOf('/') + 1);
    const key = `${isPrimary ? 'p' : 'b'}:${path}`;
    const attempt = (counts.get(key) ?? 0) + 1;
    counts.set(key, attempt);
    const { bytes, ...options } = (isPrimary ? primary : backup)(path, attempt);
    return serve(bytes ?? (pack.content.get(path) as Uint8Array), requests, options)(input, init);
  };
}

describe('downloadModel: fallback between sources', () => {
  it('moves to the backup when the primary fails, without an error', async () => {
    const pack = smallPack();
    const cache = createMemoryCache();
    const requests: Request[] = [];
    const progress: DownloadProgress[] = [];
    await downloadModel('nano', {
      files: pack.files,
      sources: SOURCES,
      fetch: hosts(pack, () => ({ status: 503 }), () => ({}), requests),
      cache,
      store: createMemoryStore(),
      onProgress: (event) => progress.push(event),
    });
    for (const file of pack.files) expect(await readCached(cache, file.url)).toEqual(pack.content.get(file.path));
    // One try at the primary; after that the attempt stays on the backup (no going back).
    expect(requests.map((request) => request.url)).toEqual([`${PRIMARY}/a.onnx`, `${BACKUP}/a.onnx`, `${BACKUP}/b.npz`]);
    expect(progress.at(-1)).toMatchObject({ loaded: 44, total: 44, backup: true });
    expect(progress.some((event) => event.backup === true && event.loaded === 0)).toBe(true);
  });

  it('continues an interrupted file on the backup from the staged bytes, and the bar never goes back', async () => {
    const pack = smallPack();
    const cache = createMemoryCache();
    const requests: Request[] = [];
    const loaded: number[] = [];
    await downloadModel('nano', {
      files: pack.files,
      sources: SOURCES,
      chunkSize: 8,
      fetch: hosts(pack, () => ({ failAfter: 19 }), () => ({}), requests),
      cache,
      store: createMemoryStore(),
      onProgress: (event) => loaded.push(event.loaded),
    });
    expect(requests).toEqual([
      { url: `${PRIMARY}/a.onnx`, range: null },
      { url: `${BACKUP}/a.onnx`, range: 'bytes=19-' },
      { url: `${BACKUP}/b.npz`, range: null },
    ]);
    expect(loaded.every((value, index) => index === 0 || value >= (loaded[index - 1] ?? 0))).toBe(true);
    expect(await readCached(cache, pack.files[0]?.url ?? '')).toEqual(pack.content.get('a.onnx'));
  });

  it('re-downloads a file from zero on the backup after a SHA-256 mismatch on the primary', async () => {
    const pack = smallPack();
    const cache = createMemoryCache();
    const requests: Request[] = [];
    const progress: DownloadProgress[] = [];
    await downloadModel('nano', {
      files: pack.files,
      sources: SOURCES,
      chunkSize: 8,
      fetch: hosts(pack, (path) => (path === 'a.onnx' ? { bytes: makeBytes(30, 9) } : {}), () => ({}), requests),
      cache,
      store: createMemoryStore(),
      onProgress: (event) => progress.push(event),
    });
    expect(requests).toEqual([
      { url: `${PRIMARY}/a.onnx`, range: null },
      { url: `${BACKUP}/a.onnx`, range: null },
      { url: `${BACKUP}/b.npz`, range: null },
    ]);
    // The rejected bytes leave the count (they were deleted), then the backup's bytes fill it.
    const switchIndex = progress.findIndex((event) => event.backup === true);
    expect(progress[switchIndex - 1]?.loaded).toBe(30);
    expect(progress[switchIndex]?.loaded).toBe(0);
    expect(progress.at(-1)?.loaded).toBe(44);
    expect(await readCached(cache, pack.files[0]?.url ?? '')).toEqual(pack.content.get('a.onnx'));
  });

  it('fails with `unavailable` after one try per source, then a retry resumes and succeeds', async () => {
    const pack = smallPack();
    const cache = createMemoryCache();
    const store = createMemoryStore();
    const requests: Request[] = [];
    await expect(
      downloadModel('nano', {
        files: pack.files,
        sources: SOURCES,
        chunkSize: 8,
        fetch: hosts(pack, () => ({ failAfter: 9 }), () => ({ refuse: true }), requests),
        cache,
        store,
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(requests.map((request) => request.url)).toEqual([`${PRIMARY}/a.onnx`, `${BACKUP}/a.onnx`]);

    // Try again: a new attempt starts at the primary and continues from the 9 staged bytes.
    requests.length = 0;
    await downloadModel('nano', { files: pack.files, sources: SOURCES, chunkSize: 8, fetch: hosts(pack, () => ({}), () => ({}), requests), cache, store });
    expect(requests).toEqual([
      { url: `${PRIMARY}/a.onnx`, range: 'bytes=9-' },
      { url: `${PRIMARY}/b.npz`, range: null },
    ]);
    expect(await isModelCached('nano', cache)).toBe(false); // the synthetic pack is not the real one
    for (const file of pack.files) expect(await readCached(cache, file.url)).toEqual(pack.content.get(file.path));
  });

  it('switches after a stalled primary', async () => {
    const pack = smallPack();
    const requests: Request[] = [];
    await downloadModel('nano', {
      files: pack.files,
      sources: SOURCES,
      stallTimeoutMs: 20,
      fetch: hosts(pack, () => ({ stallBody: true }), () => ({}), requests),
      cache: createMemoryCache(),
      store: createMemoryStore(),
    });
    expect(requests.map((request) => request.url)).toEqual([`${PRIMARY}/a.onnx`, `${BACKUP}/a.onnx`, `${BACKUP}/b.npz`]);
  });

  it('a cancel ends the attempt without trying the backup, and the next attempt resumes', async () => {
    const pack = smallPack();
    const store = createMemoryStore();
    const cache = createMemoryCache();
    const requests: Request[] = [];
    const abort = new AbortController();
    const attempt = downloadModel('nano', {
      files: pack.files,
      sources: SOURCES,
      chunkSize: 8,
      fetch: hosts(pack, () => ({ stallBody: true }), () => ({}), requests),
      cache,
      store,
      signal: abort.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    abort.abort();
    await expect(attempt).rejects.not.toBeInstanceOf(DownloadError);
    expect(requests.map((request) => request.url)).toEqual([`${PRIMARY}/a.onnx`]);
    await downloadModel('nano', { files: pack.files, sources: SOURCES, chunkSize: 8, fetch: hosts(pack, () => ({}), () => ({}), requests), cache, store });
    for (const file of pack.files) expect(await readCached(cache, file.url)).toEqual(pack.content.get(file.path));
  });

  it('a full disk is not a source failure', async () => {
    const pack = smallPack();
    const cache = createMemoryCache();
    cache.put = async () => {
      throw new DOMException('quota', 'QuotaExceededError');
    };
    const requests: Request[] = [];
    await expect(
      downloadModel('nano', { files: pack.files, sources: SOURCES, fetch: hosts(pack, () => ({}), () => ({}), requests), cache, store: createMemoryStore() }),
    ).rejects.toMatchObject({ code: 'quota' });
    expect(requests.map((request) => request.url)).toEqual([`${PRIMARY}/a.onnx`]);
  });

  it('skips files already cached and counts them as done', async () => {
    const pack = smallPack();
    const cache = createMemoryCache();
    const [first] = pack.files;
    await cache.put(first?.url ?? '', new Response(pack.content.get('a.onnx')?.slice(), { headers: { 'content-length': '30' } }));
    const requests: Request[] = [];
    const progress: number[] = [];
    await downloadModel('nano', {
      files: pack.files,
      sources: SOURCES,
      fetch: hosts(pack, () => ({}), () => ({}), requests),
      cache,
      store: createMemoryStore(),
      onProgress: (event) => progress.push(event.loaded),
    });
    expect(requests.map((request) => request.url)).toEqual([`${PRIMARY}/b.npz`]);
    expect(progress[0]).toBeGreaterThanOrEqual(30);
  });
});

describe('packProgress', () => {
  it('reports against the whole pack on every file', () => {
    const total = modelBytes();
    const [first] = modelFiles();
    expect(packProgress(total, 0, 1_000)).toEqual({ loaded: 1_000, total });
    const mid = packProgress(total, first?.bytes ?? 0, 2_000);
    expect(mid).toEqual({ loaded: (first?.bytes ?? 0) + 2_000, total });
    // The total never moves; a guard keeps the bar at or below 100%.
    expect(packProgress(10, 8, 5)).toEqual({ loaded: 10, total: 10 });
  });
});

// --- the real pack ---------------------------------------------------------------------------------

// The backup copy lives on the orphan `models` branch, not in main's working tree. A shallow
// single-branch checkout has neither ref; the two tests that need the bytes are skipped then.
function gitRef(): string | undefined {
  for (const ref of ['models', 'origin/models']) {
    try {
      execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { stdio: 'ignore' });
      return ref;
    } catch {
      // try the next ref
    }
  }
  return undefined;
}

const MODELS_REF = gitRef();
const itWithBackup = it.skipIf(MODELS_REF === undefined);

const BACKUP_DIRS: Record<ModelVariant, string> = {
  nano: 'kitten-2-nano-0843ae6',
  mini: 'kitten-2-mini-8e89ae2',
};

function backupBytes(file: string, variant: ModelVariant = 'nano'): Buffer {
  return execFileSync('git', ['show', `${MODELS_REF}:${BACKUP_DIRS[variant]}/${file}`], { maxBuffer: 128 * 1024 * 1024 });
}

describe('model metadata', () => {
  it('pins the size and SHA-256 of every file', () => {
    expect(modelFiles().map((file) => [file.path, file.bytes, file.sha256])).toEqual([
      ['kitten_tts_2_nano_en.onnx', 17364795, '3a63a18b3f5cb1dbd99d7f53cb60fdb995e23a21e98d21f9f32d378668dab98e'],
      ['voices_en.npz', 5224846, '8dd673489b0130f23dd32d8c8b7cd49cf454cad029eaa6f0cd8c0f386c374e3e'],
      ['kitten_tts_2_nano_es.onnx', 17364795, '7efddfea453df71990aa8f89ba2cebb9d2e5cdba87175055cbb6af5e1079e9fa'],
      ['voices_es.npz', 2089950, 'e88542f65387a9b00700ba0b65361ac6329cfc35a97386a6cd232267f8e50052'],
    ]);
    expect(modelBytes()).toBe(17364795 * 2 + 5224846 + 2089950);
  });

  for (const variant of MODEL_VARIANTS) {
    itWithBackup(`the ${variant} files committed as the backup copy are exactly the pinned files`, () => {
      // A typo in a pinned hash would make every install fail; this catches it before release.
      for (const file of modelFiles(variant)) {
        const bytes = backupBytes(file.path, variant);
        expect(bytes.length, file.path).toBe(file.bytes);
        expect(createHash('sha256').update(bytes).digest('hex'), file.path).toBe(file.sha256);
      }
    });
  }

  it('keeps the nano constants for older callers', () => {
    expect(MODEL_FILES.map((file) => file.path)).toEqual(modelFiles('nano').map((file) => file.path));
  });

  it('pins the size and SHA-256 of every mini file', () => {
    expect(modelFiles('mini').map((file) => [file.path, file.bytes, file.sha256])).toEqual([
      ['kitten_tts_2_mini.onnx', 82711386, 'fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2'],
      ['voices_en.npz', 5747328, '5c18573d075f53f6f218c2056dfc84ad10e976e81e23d55e5a7a6adc6e9135a4'],
      ['voices_es.npz', 6792300, '3de943ddab5eeced04a42c732d39152802df01fd94f194181a7bc5bd60d52c3b'],
    ]);
    expect(modelBytes('mini')).toBe(82711386 + 5747328 + 6792300);
    expect(modelRevision('mini')).toBe('8e89ae2a718ee4bb893c67d67657e520e6112faf');
    expect(modelRevision('nano')).toBe('0843ae614780b04e4260c91b601e374c4b81250d');
  });

  it('mini uses one ONNX file for both languages, nano one per language', () => {
    expect(onnxFile('en', 'mini').path).toBe('kitten_tts_2_mini.onnx');
    expect(onnxFile('es', 'mini').path).toBe('kitten_tts_2_mini.onnx');
    expect(onnxFile('en').path).toBe('kitten_tts_2_nano_en.onnx');
    expect(onnxFile('es').path).toBe('kitten_tts_2_nano_es.onnx');
    expect(voicesFile('es', 'mini').bytes).toBe(6792300);
    expect(voicesFile('es').bytes).toBe(2089950);
  });

  it('downloads mini from its own Hugging Face repo, then its folder on the models branch', () => {
    expect(modelSources('mini').map((source) => source.fileUrl('voices_es.npz'))).toEqual([
      'https://huggingface.co/KittenML/kitten-tts-2-mini/resolve/8e89ae2a718ee4bb893c67d67657e520e6112faf/voices_es.npz',
      'https://raw.githubusercontent.com/M-Bekheet/read-sparrow/models/kitten-2-mini-8e89ae2/voices_es.npz',
    ]);
  });

  it('normalizes the model variant, mapping the legacy int8 to nano', () => {
    expect(normalizeModelVariant('mini')).toBe('mini');
    expect(normalizeModelVariant('nano')).toBe('nano');
    expect(normalizeModelVariant('int8')).toBe('nano');
    expect(normalizeModelVariant(undefined)).toBe('nano');
    expect(normalizeModelVariant(7)).toBe('nano');
  });

  it('gives the same-named voice files of the two packs different Cache keys and staging keys', () => {
    for (const lang of ['en', 'es'] as const) {
      const nano = voicesFile(lang, 'nano');
      const mini = voicesFile(lang, 'mini');
      expect(nano.path).toBe(mini.path);
      expect(nano.url).not.toBe(mini.url);
      expect(nano.stagingKey).toBe(`nano/voices_${lang}.npz`);
      expect(mini.stagingKey).toBe(`mini/voices_${lang}.npz`);
    }
    const keys = MODEL_VARIANTS.flatMap((variant) => modelFiles(variant).map((file) => file.stagingKey));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('downloads from Hugging Face at the pinned revision first, then from this repository on the models branch', () => {
    expect(MODEL_SOURCES.map((source) => source.fileUrl('voices_es.npz'))).toEqual([
      'https://huggingface.co/KittenML/kitten-tts-2-nano/resolve/0843ae614780b04e4260c91b601e374c4b81250d/voices_es.npz',
      'https://raw.githubusercontent.com/M-Bekheet/read-sparrow/models/kitten-2-nano-0843ae6/voices_es.npz',
    ]);
    expect(GITHUB_MODEL_BASE).toBe(`${REPO_URL.replace('https://github.com/', 'https://raw.githubusercontent.com/')}/models/kitten-2-nano-0843ae6`);
  });

  for (const variant of MODEL_VARIANTS) {
    itWithBackup(`installs the real ${variant} pack from the backup when Hugging Face is down`, async () => {
      const cache = createMemoryCache();
      const requests: Request[] = [];
      const fetchImpl: FetchLike = async (input, init) => {
        if (input.startsWith('https://huggingface.co/')) return serve(new Uint8Array(0), requests, { status: 503 })(input, init);
        expect(input.startsWith(`https://raw.githubusercontent.com/M-Bekheet/read-sparrow/models/${BACKUP_DIRS[variant]}/`)).toBe(true);
        const path = input.slice(input.lastIndexOf('/') + 1);
        return serve(new Uint8Array(backupBytes(path, variant)), requests)(input, init);
      };
      await downloadModel(variant, { fetch: fetchImpl, cache, store: createMemoryStore() });
      expect(await isModelCached(variant, cache)).toBe(true);
      expect(await missingBytes(variant, cache)).toBe(0);
      expect(await cachedBytes(variant, cache)).toBe(modelBytes(variant));
      for (const file of modelFiles(variant)) expect((await readCachedBytes(file, cache)).byteLength).toBe(file.bytes);
      expect(requests.filter((request) => request.url.startsWith('https://huggingface.co/'))).toHaveLength(1);
      // The other pack is untouched.
      const other: ModelVariant = variant === 'nano' ? 'mini' : 'nano';
      expect(await isModelCached(other, cache)).toBe(false);
    }, 60_000);
  }

  it('counts a cache entry only with the pinned length, and reports what is missing', async () => {
    const cache = createMemoryCache();
    expect(await isModelCached('nano', cache)).toBe(false);
    expect(await missingBytes('nano', cache)).toBe(modelBytes());
    const [first] = modelFiles();
    await cache.put(first?.url ?? '', new Response('x', { headers: { 'content-length': '1' } }));
    expect(await missingBytes('nano', cache)).toBe(modelBytes());
    await cache.put(first?.url ?? '', new Response('x', { headers: { 'content-length': String(first?.bytes) } }));
    expect(await missingBytes('nano', cache)).toBe(modelBytes() - (first?.bytes ?? 0));
  });

  it('checks the SHA-256 of a cached file on every load and deletes one that no longer matches', async () => {
    const bytes = makeBytes(64);
    const spec = specFor(bytes, 'voices_es.npz');
    const cache = createMemoryCache();
    await cache.put(spec.url, new Response(bytes.slice()));
    expect(new Uint8Array(await readCachedBytes(spec, cache))).toEqual(bytes);
    const damaged = bytes.slice();
    damaged[10] = (damaged[10] ?? 0) ^ 0xff;
    await cache.put(spec.url, new Response(damaged));
    await expect(readCachedBytes(spec, cache)).rejects.toMatchObject({ code: 'integrity' });
    expect(await cache.match(spec.url)).toBeUndefined();
    await expect(readCachedBytes(spec, cache)).rejects.toMatchObject({ code: 'missing' });
  });

  it('deletes a cached file whose body cannot be read, so the next load downloads it again', async () => {
    const bytes = makeBytes(64);
    const spec = specFor(bytes, 'voices_es.npz');
    const cache = createMemoryCache();
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        setTimeout(() => controller.error(new TypeError('disk read failed')), 0);
      },
    });
    await cache.put(spec.url, new Response(broken, { headers: { 'content-length': '64' } }));
    await expect(readCachedBytes(spec, cache)).rejects.toMatchObject({ code: 'integrity' });
    expect(await cache.match(spec.url)).toBeUndefined();
  });
});

describe('downloadModel: storage budget', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('does not ask for room a second time for bytes that are already staged', async () => {
    const pack = smallPack();
    const store = createMemoryStore();
    const cache = createMemoryCache();
    const [first] = pack.files;
    if (first === undefined) throw new Error('pack');
    // 20 of a.onnx's 30 bytes arrive, then the connection drops on both hosts.
    await expect(
      downloadModel('nano', { files: [first], sources: SOURCES, fetch: hosts(pack, () => ({ failAfter: 20 }), () => ({ refuse: true }), []), cache, store, chunkSize: 10 }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    // Room for exactly what is left: a.onnx's last 10 bytes, all of b.npz, plus the largest file's
    // cached copy. Counting the staged 20 bytes again would refuse this.
    const left = pack.files.reduce((sum, file) => sum + file.bytes, 0) - 20 + Math.max(...pack.files.map((file) => file.bytes));
    vi.stubGlobal('navigator', { storage: { estimate: async () => ({ quota: 1_000 + left, usage: 1_000 }) } });
    await expect(
      downloadModel('nano', { files: pack.files, sources: SOURCES, fetch: hosts(pack, () => ({}), () => ({}), []), cache, store, chunkSize: 10 }),
    ).resolves.toBeUndefined();
    vi.stubGlobal('navigator', { storage: { estimate: async () => ({ quota: 1_000 + left - 1, usage: 1_000 }) } });
    await cache.delete(first.url);
    await expect(
      downloadModel('nano', { files: pack.files, sources: SOURCES, fetch: hosts(pack, () => ({}), () => ({}), []), cache, store: createMemoryStore(), chunkSize: 10 }),
    ).rejects.toMatchObject({ code: 'quota' });
  });
});

describe('per-variant staging and deletion', () => {
  async function stage(store: ReturnType<typeof createMemoryStore>, variant: ModelVariant): Promise<void> {
    for (const file of modelFiles(variant)) {
      await store.putMeta({ path: file.stagingKey, bytes: file.bytes, sha256: file.sha256, chunkSize: 10 });
      await store.putChunk(file.stagingKey, 0, new Blob([new Uint8Array(10)]));
    }
  }

  async function fill(cache: ReturnType<typeof createMemoryCache>, variant: ModelVariant): Promise<void> {
    for (const file of modelFiles(variant)) {
      await cache.put(file.url, new Response('x', { headers: { 'content-length': String(file.bytes) } }));
    }
  }

  it('partial downloads of nano and mini voices_en.npz never collide', async () => {
    const store = createMemoryStore();
    await stage(store, 'nano');
    await stage(store, 'mini');
    expect(await store.listChunkIndexes('nano/voices_en.npz')).toEqual([0]);
    expect(await store.listChunkIndexes('mini/voices_en.npz')).toEqual([0]);
    expect((await store.getMeta('nano/voices_en.npz'))?.bytes).toBe(5224846);
    expect((await store.getMeta('mini/voices_en.npz'))?.bytes).toBe(5747328);
  });

  it('a download of mini ignores chunks staged for the nano file of the same name', async () => {
    const mini = voicesFile('en', 'mini');
    const bytes = makeBytes(30);
    const spec: ModelFileSpec = { ...mini, bytes: bytes.length, sha256: sha256Hex(bytes) };
    const store = createMemoryStore();
    const nano = voicesFile('en', 'nano');
    await store.putMeta({ path: nano.stagingKey, bytes: nano.bytes, sha256: nano.sha256, chunkSize: 10 });
    await store.putChunk(nano.stagingKey, 0, new Blob([new Uint8Array(10)]));
    const requests: Request[] = [];
    await downloadFile(spec, { fetch: serve(bytes, requests), cache: createMemoryCache(), store, chunkSize: 10 });
    expect(requests.map((request) => request.range)).toEqual([null]);
    // The nano staging is still there.
    expect(await store.listChunkIndexes(nano.stagingKey)).toEqual([0]);
  });

  it('deleteModelVariant removes one pack from the cache and staging and leaves the other intact', async () => {
    const cache = createMemoryCache();
    const store = createMemoryStore();
    await fill(cache, 'nano');
    await fill(cache, 'mini');
    await stage(store, 'nano');
    await stage(store, 'mini');

    await deleteModelVariant('mini', cache, store);
    expect(await isModelCached('mini', cache)).toBe(false);
    expect(await isModelCached('nano', cache)).toBe(true);
    for (const file of modelFiles('mini')) {
      expect(await store.listChunkIndexes(file.stagingKey)).toEqual([]);
      expect(await store.getMeta(file.stagingKey)).toBeUndefined();
    }
    for (const file of modelFiles('nano')) {
      expect(await store.listChunkIndexes(file.stagingKey)).toEqual([0]);
      expect(await store.getMeta(file.stagingKey)).toBeDefined();
    }

    await deleteModelVariant('nano', cache, store);
    expect(await isModelCached('nano', cache)).toBe(false);
  });

  it('clearModel removes every pack', async () => {
    const cache = createMemoryCache();
    const store = createMemoryStore();
    await fill(cache, 'nano');
    await fill(cache, 'mini');
    await stage(store, 'mini');
    await clearModel({ cache, store });
    expect(await isModelCached('nano', cache)).toBe(false);
    expect(await isModelCached('mini', cache)).toBe(false);
    expect(await store.listChunkIndexes('mini/voices_en.npz')).toEqual([]);
  });
});
