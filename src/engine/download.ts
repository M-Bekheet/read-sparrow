/**
 * Resumable downloader for the voice model pack.
 *
 * The pack (Kitten TTS 2 nano: one ONNX model and one voice archive per language) is downloaded
 * once and kept in the Cache API. It is the only network access the extension makes on its own.
 *
 * Integrity: every file's size and SHA-256 are pinned below (`MODEL_FILES`, taken from the pinned
 * revision and checked against the files themselves). A file is published to the Cache API only
 * when the downloaded bytes have exactly the pinned size AND the pinned SHA-256; anything else is
 * discarded. Nothing about the expected content comes from the network, so a host (or anything in
 * between) can make a download fail, never make a wrong file load.
 *
 * Why a custom downloader instead of a plain `fetch()`:
 *   - ER-3 / AC-ER-2 require an interrupted download to *resume*; a plain `fetch()` restarts.
 *   - Progress must be reported while the files stream.
 *
 * Chunks are written to IndexedDB (8 MB each) and only assembled into a Blob when the file is
 * complete. A partial final chunk is kept in memory until the response ends with exactly the
 * pinned size; staged chunks are tied to the file's pinned identity (size + SHA-256), not to a URL.
 */

import type { Lang } from '../shared/languages';
import { Sha256 } from './sha256';

export const KITTEN_REPO = 'KittenML/kitten-tts-2-nano';
export const KITTEN_REVISION = '0843ae614780b04e4260c91b601e374c4b81250d';
export const HF_BASE = 'https://huggingface.co';
/**
 * Cache API store of verified model files. Renamed from `read-sparrow-models`: builds before the
 * pinned hashes could publish a file after a size check alone, so that store is deleted on update
 * (`UNVERIFIED_MODEL_CACHE`) instead of being trusted.
 */
export const MODEL_CACHE = 'read-sparrow-models-v2';
export const UNVERIFIED_MODEL_CACHE = 'read-sparrow-models';
export const DEFAULT_CHUNK_BYTES = 8 * 1024 * 1024;

/** Where earlier versions (Kokoro-82M through transformers.js) kept their files. */
export const LEGACY_CACHE = 'transformers-cache';
export const LEGACY_DOWNLOAD_DB = 'kokoro-downloads';

/** The one model pack: int8 weights (the vendor's default; its int4 export does not load in ORT). */
export type ModelVariant = 'int8';
export const MODEL_VARIANT: ModelVariant = 'int8';
export const MODEL_VARIANTS: readonly ModelVariant[] = [MODEL_VARIANT];

export interface ModelFileSpec {
  /** File name in the pinned revision, e.g. `kitten_tts_2_nano_en.onnx`; also the staging key. */
  path: string;
  /** Pinned-revision URL; also the Cache API key. */
  url: string;
  /** Exact size in bytes. */
  bytes: number;
  /** SHA-256 of the file, lowercase hex. */
  sha256: string;
}

/**
 * The pack, in download order: size and SHA-256 of each file at `KITTEN_REVISION` (the LFS object
 * ids of that revision, re-checked with `shasum -a 256` against the downloaded files).
 */
export const MODEL_FILES: ReadonlyArray<{ path: string; bytes: number; sha256: string }> = [
  {
    path: 'kitten_tts_2_nano_en.onnx',
    bytes: 17364795,
    sha256: '3a63a18b3f5cb1dbd99d7f53cb60fdb995e23a21e98d21f9f32d378668dab98e',
  },
  {
    path: 'voices_en.npz',
    bytes: 5224846,
    sha256: '8dd673489b0130f23dd32d8c8b7cd49cf454cad029eaa6f0cd8c0f386c374e3e',
  },
  {
    path: 'kitten_tts_2_nano_es.onnx',
    bytes: 17364795,
    sha256: '7efddfea453df71990aa8f89ba2cebb9d2e5cdba87175055cbb6af5e1079e9fa',
  },
  {
    path: 'voices_es.npz',
    bytes: 2089950,
    sha256: 'e88542f65387a9b00700ba0b65361ac6329cfc35a97386a6cd232267f8e50052',
  },
];

export function modelFileUrl(path: string): string {
  return `${HF_BASE}/${KITTEN_REPO}/resolve/${KITTEN_REVISION}/${path}`;
}

function pinned(path: string): ModelFileSpec {
  const file = MODEL_FILES.find((entry) => entry.path === path);
  if (file === undefined) throw new Error(`Unknown model file ${path}`);
  return { ...file, url: modelFileUrl(path) };
}

/** The ONNX model of a language. */
export function onnxFile(lang: Lang): ModelFileSpec {
  return pinned(`kitten_tts_2_nano_${lang}.onnx`);
}

/** The voice archive of a language: one float32 [510, 256] style table per voice. */
export function voicesFile(lang: Lang): ModelFileSpec {
  return pinned(`voices_${lang}.npz`);
}

/** Every file of the pack, in download order. */
export function modelFiles(_variant: ModelVariant = MODEL_VARIANT): ModelFileSpec[] {
  return MODEL_FILES.map((file) => pinned(file.path));
}

/** Total bytes of the pack. */
export function modelBytes(variant: ModelVariant = MODEL_VARIANT): number {
  return modelFiles(variant).reduce((sum, file) => sum + file.bytes, 0);
}

export interface DownloadProgress {
  loaded: number;
  total: number;
  file?: string;
}

// ---------------------------------------------------------------------------------------------
// Storage abstractions (swappable so the resume logic is testable without IndexedDB)
// ---------------------------------------------------------------------------------------------

/**
 * What a file's staged chunks belong to. Chunks are reused only when all four fields match the
 * pinned file, so a pin change (or a chunk-size change) can never resume into stale bytes.
 */
export interface PartialMeta {
  path: string;
  bytes: number;
  sha256: string;
  chunkSize: number;
}

export interface DownloadStore {
  getMeta(path: string): Promise<PartialMeta | undefined>;
  putMeta(meta: PartialMeta): Promise<void>;
  deleteMeta(path: string): Promise<void>;
  listChunkIndexes(path: string): Promise<number[]>;
  getChunk(path: string, index: number): Promise<Blob | undefined>;
  putChunk(path: string, index: number, blob: Blob): Promise<void>;
  deleteChunks(path: string): Promise<void>;
  clear(): Promise<void>;
}

export interface CacheLike {
  match(url: string): Promise<Response | undefined>;
  put(url: string, response: Response): Promise<void>;
  delete(url: string): Promise<boolean>;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

export type DownloadErrorCode = 'network' | 'http' | 'size' | 'integrity' | 'quota';

export class DownloadError extends Error {
  readonly code: DownloadErrorCode;
  /** For quota errors: the number of bytes the caller still needs (ER-4). */
  readonly neededBytes?: number;

  constructor(code: DownloadErrorCode, message: string, neededBytes?: number) {
    super(message);
    this.name = 'DownloadError';
    this.code = code;
    this.neededBytes = neededBytes;
  }
}

function isQuotaError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED';
  }
  return error instanceof Error && /quota/i.test(error.name) && /exceed/i.test(error.message);
}

// ---------------------------------------------------------------------------------------------
// IndexedDB store (default implementation)
// ---------------------------------------------------------------------------------------------

const DB_NAME = 'model-downloads';
const DB_VERSION = 1;
const META_STORE = 'meta';
const CHUNK_STORE = 'chunks';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(META_STORE)) {
        database.createObjectStore(META_STORE, { keyPath: 'path' });
      }
      if (!database.objectStoreNames.contains(CHUNK_STORE)) {
        database.createObjectStore(CHUNK_STORE, { keyPath: ['path', 'index'] });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'));
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

/**
 * One staged chunk. The store's key is `['path', 'index']`, so the key lives in the value: an
 * IndexedDB store created with a `keyPath` rejects the `put(value, key)` form.
 */
interface ChunkRecord {
  path: string;
  index: number;
  blob: Blob;
}

function isChunkRecord(value: unknown): value is ChunkRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as ChunkRecord).blob instanceof Blob
  );
}

function createIndexedDbStore(): DownloadStore {
  let databasePromise: Promise<IDBDatabase> | null = null;
  const database = (): Promise<IDBDatabase> => {
    databasePromise ??= openDatabase();
    return databasePromise;
  };

  return {
    async getMeta(path) {
      const db = await database();
      const tx = db.transaction(META_STORE, 'readonly');
      const value = await requestResult(tx.objectStore(META_STORE).get(path));
      return value as PartialMeta | undefined;
    },
    async putMeta(meta) {
      const db = await database();
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put(meta);
      await transactionDone(tx);
    },
    async deleteMeta(path) {
      const db = await database();
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).delete(path);
      await transactionDone(tx);
    },
    async listChunkIndexes(path) {
      const db = await database();
      const tx = db.transaction(CHUNK_STORE, 'readonly');
      const range = IDBKeyRange.bound([path, 0], [path, Number.MAX_SAFE_INTEGER]);
      const keys = await requestResult(tx.objectStore(CHUNK_STORE).getAllKeys(range));
      return keys
        .map((key) => (Array.isArray(key) ? Number(key[1]) : Number.NaN))
        .filter((index) => Number.isInteger(index))
        .sort((a, b) => a - b);
    },
    async getChunk(path, index) {
      const db = await database();
      const tx = db.transaction(CHUNK_STORE, 'readonly');
      const value: unknown = await requestResult(tx.objectStore(CHUNK_STORE).get([path, index]));
      return isChunkRecord(value) ? value.blob : undefined;
    },
    async putChunk(path, index, blob) {
      const db = await database();
      const tx = db.transaction(CHUNK_STORE, 'readwrite');
      const record: ChunkRecord = { path, index, blob };
      tx.objectStore(CHUNK_STORE).put(record);
      await transactionDone(tx);
    },
    async deleteChunks(path) {
      const db = await database();
      const tx = db.transaction(CHUNK_STORE, 'readwrite');
      const range = IDBKeyRange.bound([path, 0], [path, Number.MAX_SAFE_INTEGER]);
      tx.objectStore(CHUNK_STORE).delete(range);
      await transactionDone(tx);
    },
    async clear() {
      const db = await database();
      const tx = db.transaction([META_STORE, CHUNK_STORE], 'readwrite');
      tx.objectStore(META_STORE).clear();
      tx.objectStore(CHUNK_STORE).clear();
      await transactionDone(tx);
    },
  };
}

function createCacheApi(): CacheLike {
  let cachePromise: Promise<Cache> | null = null;
  const cache = (): Promise<Cache> => {
    cachePromise ??= caches.open(MODEL_CACHE);
    return cachePromise;
  };
  return {
    async match(url) {
      return (await (await cache()).match(url)) ?? undefined;
    },
    async put(url, response) {
      await (await cache()).put(url, response);
    },
    async delete(url) {
      return (await cache()).delete(url);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Downloader
// ---------------------------------------------------------------------------------------------

export interface DownloadDeps {
  fetch?: FetchLike;
  store?: DownloadStore;
  cache?: CacheLike;
  chunkSize?: number;
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
}

function sameIdentity(meta: PartialMeta | undefined, spec: ModelFileSpec, chunkSize: number): boolean {
  return (
    meta !== undefined &&
    meta.path === spec.path &&
    meta.bytes === spec.bytes &&
    meta.sha256 === spec.sha256 &&
    meta.chunkSize === chunkSize
  );
}

/** Drops a file's staged chunks and meta. */
async function discardStaged(store: DownloadStore, path: string): Promise<void> {
  await store.deleteChunks(path);
  await store.deleteMeta(path);
}

/**
 * The staged chunks a download can continue from: the contiguous prefix of chunks of the expected
 * size whose meta matches the pinned file. Anything else (another pin, a gap, an oversized chunk,
 * more bytes than the file has) is discarded so the file starts from zero.
 */
async function prepareStaged(
  store: DownloadStore,
  spec: ModelFileSpec,
  chunkSize: number,
): Promise<{ chunks: number; received: number }> {
  const meta = await store.getMeta(spec.path);
  if (!sameIdentity(meta, spec, chunkSize)) {
    await discardStaged(store, spec.path);
    await store.putMeta({ path: spec.path, bytes: spec.bytes, sha256: spec.sha256, chunkSize });
    return { chunks: 0, received: 0 };
  }
  const indexes = await store.listChunkIndexes(spec.path);
  let chunks = 0;
  let received = 0;
  for (const [expected, index] of indexes.entries()) {
    if (index !== expected) break;
    const chunk = await store.getChunk(spec.path, index);
    if (chunk === undefined) break;
    // Every staged chunk but the file's last is exactly one chunk long.
    const last = received + chunk.size === spec.bytes;
    if (chunk.size === 0 || chunk.size > chunkSize || (!last && chunk.size !== chunkSize)) break;
    chunks += 1;
    received += chunk.size;
    if (last) break;
  }
  if (chunks < indexes.length) {
    // Unusable staging data (a gap, an odd-sized chunk, extra chunks): start the file over.
    await discardStaged(store, spec.path);
    await store.putMeta({ path: spec.path, bytes: spec.bytes, sha256: spec.sha256, chunkSize });
    return { chunks: 0, received: 0 };
  }
  return { chunks, received };
}

/** Reads the staged chunks in order. */
async function readStaged(store: DownloadStore, spec: ModelFileSpec): Promise<Blob[]> {
  const indexes = await store.listChunkIndexes(spec.path);
  const chunks: Blob[] = [];
  for (const [expected, index] of indexes.entries()) {
    if (index !== expected) break;
    const chunk = await store.getChunk(spec.path, index);
    if (chunk === undefined) break;
    chunks.push(chunk);
  }
  return chunks;
}

/**
 * Checks the staged file against its pinned size and SHA-256, then publishes it to the Cache API.
 * Any mismatch throws (`size` / `integrity`) and nothing is published. The staging data is removed
 * either way: verified bytes now live in the cache, rejected bytes must never be resumed from.
 */
async function verifyAndPublish(spec: ModelFileSpec, store: DownloadStore, cache: CacheLike): Promise<number> {
  try {
    const chunks = await readStaged(store, spec);
    const blob = new Blob(chunks);
    if (blob.size !== spec.bytes) {
      throw new DownloadError('size', `Downloaded ${blob.size} bytes for ${spec.path}, expected ${spec.bytes}`);
    }
    const hasher = new Sha256();
    for (const chunk of chunks) hasher.update(await chunk.arrayBuffer());
    if (hasher.digestHex() !== spec.sha256) {
      throw new DownloadError('integrity', `SHA-256 mismatch for ${spec.path}`);
    }
    const headers = new Headers({
      'content-type': 'application/octet-stream',
      'content-length': String(blob.size),
    });
    await cache.put(spec.url, new Response(blob, { headers }));
    return blob.size;
  } catch (error) {
    if (isQuotaError(error)) {
      throw new DownloadError('quota', 'Not enough storage for the model download', spec.bytes);
    }
    throw error;
  } finally {
    await discardStaged(store, spec.path);
  }
}

/**
 * Downloads one file into the Cache API from `url`, resuming from the chunks already staged in
 * IndexedDB. Returns the number of bytes published. Throws `DownloadError` (`network`, `http`,
 * `size`, `integrity`, `quota`) or the abort reason.
 */
export async function downloadFile(
  spec: ModelFileSpec,
  deps: DownloadDeps = {},
  url: string = spec.url,
): Promise<number> {
  const fetchImpl = deps.fetch ?? (fetch as FetchLike);
  const store = deps.store ?? createIndexedDbStore();
  const cache = deps.cache ?? createCacheApi();
  const chunkSize = deps.chunkSize ?? DEFAULT_CHUNK_BYTES;
  const report = (loaded: number): void => deps.onProgress?.({ loaded, total: spec.bytes, file: spec.path });

  if ((await cache.match(spec.url)) !== undefined) {
    report(spec.bytes);
    return spec.bytes;
  }

  let { chunks: chunkIndex, received } = await prepareStaged(store, spec, chunkSize);
  report(received);
  if (received === spec.bytes) {
    const size = await verifyAndPublish(spec, store, cache);
    report(size);
    return size;
  }

  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...(received > 0 ? { headers: { Range: `bytes=${received}-` } } : {}),
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    });
  } catch (error) {
    if (deps.signal?.aborted === true) throw error;
    throw new DownloadError('network', `Could not reach the model host: ${String(error)}`);
  }
  if (!response.ok) {
    throw new DownloadError('http', `Download failed with HTTP ${response.status} for ${spec.path}`);
  }
  // Content-Range is not readable cross-origin on every host (raw.githubusercontent.com does not
  // expose it); when it is, it must start where the staged bytes end.
  const rangeStart = response.headers.get('content-range')?.match(/^bytes\s+(\d+)-/)?.[1];
  if (response.status === 206 && (received === 0 || (rangeStart !== undefined && Number(rangeStart) !== received))) {
    // A range nobody asked for: the staged bytes stay, this response is not used.
    await response.body?.cancel().catch(() => {});
    throw new DownloadError('http', `Unexpected byte range for ${spec.path}`);
  }
  if (received > 0 && response.status !== 206) {
    // The host ignored the Range header and sent the whole file: start over from this response.
    await discardStaged(store, spec.path);
    await store.putMeta({ path: spec.path, bytes: spec.bytes, sha256: spec.sha256, chunkSize });
    chunkIndex = 0;
    received = 0;
  }

  const reader = response.body?.getReader();
  if (reader === undefined) throw new DownloadError('network', 'Download response has no body');

  let loaded = received;
  let buffer = new Uint8Array(chunkSize);
  let filled = 0;
  const flushChunk = async (length: number): Promise<void> => {
    if (length <= 0) return;
    const slice = length === buffer.length ? buffer : buffer.slice(0, length);
    await store.putChunk(spec.path, chunkIndex, new Blob([slice]));
    chunkIndex += 1;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined || value.length === 0) continue;
      loaded += value.length;
      if (loaded > spec.bytes) {
        // More bytes than the pinned file has: not our file. Stop reading at once.
        throw new DownloadError('size', `${spec.path} is larger than ${spec.bytes} bytes`);
      }
      let offset = 0;
      while (offset < value.length) {
        const take = Math.min(buffer.length - filled, value.length - offset);
        buffer.set(value.subarray(offset, offset + take), filled);
        filled += take;
        offset += take;
        if (filled === buffer.length) {
          await flushChunk(filled);
          buffer = new Uint8Array(chunkSize);
          filled = 0;
        }
      }
      report(loaded);
    }
    if (loaded !== spec.bytes) {
      // The body ended early. The full chunks stay staged for a resume; the short tail is dropped.
      throw new DownloadError('network', `Model download ended early (${loaded} of ${spec.bytes} bytes)`);
    }
    await flushChunk(filled);
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (isQuotaError(error)) {
      throw new DownloadError('quota', 'Not enough storage for the model download', spec.bytes);
    }
    if (error instanceof DownloadError) {
      if (error.code === 'size') await discardStaged(store, spec.path);
      throw error;
    }
    if (deps.signal?.aborted === true) throw error;
    throw new DownloadError('network', `Model download interrupted: ${String(error)}`);
  } finally {
    reader.releaseLock();
  }

  const published = await verifyAndPublish(spec, store, cache);
  report(published);
  return published;
}

// ---------------------------------------------------------------------------------------------
// Public API used by the engine
// ---------------------------------------------------------------------------------------------

/** True when every file of the pack is in the Cache API. Never touches the network. */
export async function isModelCached(
  variant: ModelVariant = MODEL_VARIANT,
  cache: CacheLike = createCacheApi(),
): Promise<boolean> {
  try {
    for (const file of modelFiles(variant)) {
      const response = await cache.match(file.url);
      if (response === undefined) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function checkStorageBudget(total: number): Promise<void> {
  if (typeof navigator === 'undefined' || navigator.storage?.estimate === undefined) return;
  try {
    const { quota, usage } = await navigator.storage.estimate();
    if (quota === undefined || usage === undefined) return;
    const available = quota - usage;
    if (available < total) {
      throw new DownloadError(
        'quota',
        `Not enough storage: ${Math.ceil(total / 1e6)} MB needed, ${Math.max(0, Math.floor(available / 1e6))} MB available`,
        total,
      );
    }
  } catch (error) {
    if (error instanceof DownloadError) throw error;
    // An estimate failure must not block the download.
  }
}

/**
 * Progress of the whole pack while one file downloads. The total is the pack's pinned size, never
 * the current file's: reporting the file's size made the bar fill on the first file and then sit at
 * "X of X MB" for the rest of the pack. A download can never exceed its pinned size (the
 * downloader stops an overlong response), so `loaded` is clamped only as a guard.
 */
export function packProgress(total: number, completed: number, fileLoaded: number): { loaded: number; total: number } {
  return { loaded: Math.min(total, Math.max(0, completed + fileLoaded)), total };
}

/** Downloads every file of the pack (resuming partial files). */
export async function downloadModel(
  variant: ModelVariant = MODEL_VARIANT,
  deps: DownloadDeps = {},
): Promise<void> {
  const files = modelFiles(variant);
  const knownTotal = files.reduce((sum, file) => sum + file.bytes, 0);
  await checkStorageBudget(knownTotal);
  let completed = 0;
  for (const file of files) {
    const size = await downloadFile(file, {
      ...deps,
      onProgress: (progress) => {
        deps.onProgress?.({ ...packProgress(knownTotal, completed, progress.loaded), file: progress.file ?? file.path });
      },
    });
    completed += size;
    deps.onProgress?.({ ...packProgress(knownTotal, completed, 0), file: file.path });
  }
}

/** A cached pack file's bytes; throws when the pack is not downloaded. */
export async function readCachedBytes(
  file: ModelFileSpec,
  cache: CacheLike = createCacheApi(),
): Promise<ArrayBuffer> {
  const response = await cache.match(file.url);
  if (response === undefined) {
    throw new DownloadError('http', `Model file ${file.path} is not cached`);
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength !== file.bytes) {
    throw new DownloadError('size', `Model file ${file.path} has an unexpected size (${buffer.byteLength})`);
  }
  return buffer;
}

/** Bytes stored in the cache for the pack's files (0 for missing files). Never touches the network. */
export async function cachedBytes(
  variant: ModelVariant = MODEL_VARIANT,
  cache: CacheLike = createCacheApi(),
): Promise<number> {
  let total = 0;
  for (const file of modelFiles(variant)) {
    try {
      const response = await cache.match(file.url);
      if (response === undefined) continue;
      total += Number(response.headers.get('content-length') ?? 0) || 0;
    } catch {
      // A broken entry counts as absent.
    }
  }
  return total;
}

/** Removes the pack's files (cached and staged). */
export async function clearModel(deps: Pick<DownloadDeps, 'store' | 'cache'> = {}): Promise<void> {
  const cache = deps.cache ?? createCacheApi();
  const store = deps.store ?? createIndexedDbStore();
  for (const file of modelFiles()) {
    try {
      await cache.delete(file.url);
    } catch {
      // A missing entry is fine.
    }
  }
  await store.clear();
}

/**
 * Deletes what earlier versions downloaded (the Kokoro model, 92–326 MB, and its voices; the Kitten
 * files of builds that published without a pinned SHA-256) and their staged partial downloads.
 * Idempotent; failures are ignored (nothing depends on the old files).
 */
export async function removeLegacyModelFiles(): Promise<void> {
  for (const name of [LEGACY_CACHE, UNVERIFIED_MODEL_CACHE]) {
    try {
      if (typeof caches !== 'undefined') await caches.delete(name);
    } catch {
      // Ignore: an inaccessible cache cannot be cleaned and is not used.
    }
  }
  try {
    if (typeof indexedDB !== 'undefined') indexedDB.deleteDatabase(LEGACY_DOWNLOAD_DB);
  } catch {
    // Ignore for the same reason.
  }
}

/** Creates an in-memory store; used by tests and by the Node smoke script. */
export function createMemoryStore(): DownloadStore {
  const metas = new Map<string, PartialMeta>();
  const chunks = new Map<string, Blob>();
  const key = (path: string, index: number): string => `${path}#${index}`;
  return {
    async getMeta(path) {
      const meta = metas.get(path);
      return meta === undefined ? undefined : { ...meta };
    },
    async putMeta(meta) {
      metas.set(meta.path, { ...meta });
    },
    async deleteMeta(path) {
      metas.delete(path);
    },
    async listChunkIndexes(path) {
      const indexes: number[] = [];
      for (const entry of chunks.keys()) {
        const separator = entry.lastIndexOf('#');
        if (separator < 0) continue;
        if (entry.slice(0, separator) !== path) continue;
        const index = Number(entry.slice(separator + 1));
        if (Number.isInteger(index)) indexes.push(index);
      }
      return indexes.sort((a, b) => a - b);
    },
    async getChunk(path, index) {
      return chunks.get(key(path, index));
    },
    async putChunk(path, index, blob) {
      chunks.set(key(path, index), blob);
    },
    async deleteChunks(path) {
      for (const entry of [...chunks.keys()]) {
        if (entry.startsWith(`${path}#`)) chunks.delete(entry);
      }
    },
    async clear() {
      metas.clear();
      chunks.clear();
    },
  };
}

/** Creates an in-memory Cache-API lookalike; used by tests. */
export function createMemoryCache(): CacheLike & { entries: Map<string, Response> } {
  const entries = new Map<string, Response>();
  return {
    entries,
    async match(url) {
      const response = entries.get(url);
      return response === undefined ? undefined : response.clone();
    },
    async put(url, response) {
      entries.set(url, response.clone());
    },
    async delete(url) {
      return entries.delete(url);
    },
  };
}
