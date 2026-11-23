/**
 * Resumable model + voice downloader.
 *
 * The model is downloaded once (the only network access the extension ever makes, together with
 * the voice files) and cached in the Cache API under exactly the URL `@huggingface/transformers`
 * will request, so `from_pretrained` never touches the network again.
 *
 * Why a custom downloader instead of letting Transformers.js fetch the file:
 *   - ER-3 / AC-ER-2 require an interrupted download to *resume*; a plain `fetch()` restarts.
 *   - The fp32 model is 326 MB, so progress must be reported while it streams.
 *   - The pinned revision's files are verified (size + SHA-256) before publishing.
 *
 * Where the SHA-256 comes from: the huggingface.co `resolve` URL answers with a 302 whose
 * `x-linked-etag` is the LFS SHA-256, but `fetch` follows the redirect and exposes only the CDN
 * response. That response carries an Xet `etag` which is *not* the file SHA-256, so header-based
 * verification silently fails on the real host. The hash is therefore read from the repository's
 * tree API (one metadata request per download run, huggingface.co only) whenever the header is
 * not available; a plain `etag` is never treated as a SHA-256.
 *
 * Chunks are written to IndexedDB (8 MB each) and only assembled into a Blob when the file is
 * complete. A partial final chunk is deliberately kept in memory: if it were persisted, a resume
 * would treat it as complete and silently corrupt the file.
 */

import { Sha256 } from './sha256';

export const KOKORO_REPO = 'onnx-community/Kokoro-82M-v1.0-ONNX-timestamped';
export const KOKORO_REVISION = 'dd4401a9add81ac692d20e240d22ec9dda82cc29';
export const HF_BASE = 'https://huggingface.co';
export const TRANSFORMERS_CACHE = 'transformers-cache';
export const VOICE_FILE_BYTES = 522240;
export const DEFAULT_CHUNK_BYTES = 8 * 1024 * 1024;

import type { ModelVariant } from '../shared/model-plan';

export type { ModelVariant };

/** All variants, for cleanup (and diagnostics). */
export const MODEL_VARIANTS: readonly ModelVariant[] = ['fp32', 'q8', 'q4'];

export interface ModelFileSpec {
  /** Repo-relative path, e.g. `onnx/model.onnx`. */
  path: string;
  /** Exact URL Transformers.js uses as its cache key. */
  url: string;
  /** Known size from the pinned revision; a HEAD request may refine it. */
  bytes?: number;
}

export function modelFileUrl(path: string): string {
  return `${HF_BASE}/${KOKORO_REPO}/resolve/${KOKORO_REVISION}/${path}`;
}

export function voiceUrl(voiceId: string): string {
  return modelFileUrl(`voices/${voiceId}.bin`);
}

export function modelVariantForDevice(device: 'webgpu' | 'wasm'): ModelVariant {
  if (device === 'webgpu') return 'fp32';
  // The product default is q8; `WASM_VARIANT=q4` builds exist only to measure the alternative.
  return __WASM_VARIANT__;
}

/** Transformers.js precision token for a variant (`q8` → `_quantized`, `q4` → `_q4`). */
export function dtypeForVariant(variant: ModelVariant): 'fp32' | 'q8' | 'q4' {
  return variant;
}

/** The ONNX file of a variant, with the pinned revision's size. */
function modelFileOfVariant(variant: ModelVariant): ModelFileSpec {
  switch (variant) {
    case 'fp32':
      return { path: 'onnx/model.onnx', url: modelFileUrl('onnx/model.onnx'), bytes: 325532171 };
    case 'q4':
      return { path: 'onnx/model_q4.onnx', url: modelFileUrl('onnx/model_q4.onnx'), bytes: 305215905 };
    case 'q8':
    default:
      return {
        path: 'onnx/model_quantized.onnx',
        url: modelFileUrl('onnx/model_quantized.onnx'),
        bytes: 92361055,
      };
  }
}

/** Total bytes the variant needs (for the consent dialog / ER-4). */
export function modelBytes(variant: ModelVariant): number {
  return modelFiles(variant).reduce((sum, file) => sum + (file.bytes ?? 0), 0);
}

/** Transformer.js file names for a variant, in download order. */
export function modelFiles(variant: ModelVariant): ModelFileSpec[] {
  return [
    { path: 'config.json', url: modelFileUrl('config.json') },
    { path: 'tokenizer.json', url: modelFileUrl('tokenizer.json') },
    { path: 'tokenizer_config.json', url: modelFileUrl('tokenizer_config.json') },
    modelFileOfVariant(variant),
  ];
}

export interface DownloadProgress {
  loaded: number;
  total: number;
  file?: string;
}

// ---------------------------------------------------------------------------------------------
// Storage abstractions (swappable so the resume logic is testable without IndexedDB)
// ---------------------------------------------------------------------------------------------

export interface PartialMeta {
  path: string;
  url: string;
  chunkSize: number;
  /** Full file size when known. */
  total: number | null;
  /** Expected SHA-256 (hex) when the host provides one. */
  sha256: string | null;
  contentType: string | null;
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

const DB_NAME = 'kokoro-downloads';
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
    cachePromise ??= caches.open(TRANSFORMERS_CACHE);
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
  /** Test seam for the repository metadata lookup (default: HF tree API, memoized). */
  fileInfo?: (path: string) => Promise<RepoFileInfo | undefined>;
}

/** What the pinned revision says about one file (HF tree API). */
export interface RepoFileInfo {
  /** LFS SHA-256, absent for small non-LFS files (config.json, tokenizer files). */
  sha256: string | null;
  size: number | null;
}

interface Probe {
  total: number | null;
  sha256: string | null;
  contentType: string | null;
}

/**
 * The only trusted header source. The `resolve` URL's 302 carries `x-linked-etag`; after the
 * redirect the CDN's `etag` is the Xet object hash, not the file's SHA-256.
 */
function linkedSha256(headers: Headers): string | null {
  const value = headers.get('x-linked-etag');
  const match = value?.match(/^"?([0-9a-f]{64})"?$/i);
  return match?.[1]?.toLowerCase() ?? null;
}

async function probeFile(fetchImpl: FetchLike, url: string): Promise<Probe> {
  const fromResponse = (response: Response): Probe => {
    const contentRange = response.headers.get('content-range');
    const rangeTotal = contentRange?.match(/\/(\d+)\s*$/)?.[1];
    const length = response.headers.get('content-length');
    const total = rangeTotal !== undefined ? Number(rangeTotal) : length !== null ? Number(length) : null;
    return {
      total: total !== null && Number.isFinite(total) && total > 0 ? total : null,
      sha256: linkedSha256(response.headers),
      contentType: response.headers.get('content-type'),
    };
  };
  try {
    const head = await fetchImpl(url, { method: 'HEAD' });
    if (head.ok) return fromResponse(head);
  } catch {
    // Some mirrors reject HEAD; fall through to a one-byte range request.
  }
  try {
    const response = await fetchImpl(url, { headers: { Range: 'bytes=0-0' } });
    if (response.ok) return fromResponse(response);
  } catch {
    // Report "unknown" rather than failing the probe: the download itself will surface the error.
  }
  return { total: null, sha256: null, contentType: null };
}

/**
 * One metadata request per download run: the pinned revision's tree lists every file's LFS
 * SHA-256 and size. Never fatal — without it the downloader falls back to size verification.
 */
let repoTree: Promise<Map<string, RepoFileInfo>> | null = null;

function repoTreeUrl(): string {
  return `${HF_BASE}/api/models/${KOKORO_REPO}/tree/${KOKORO_REVISION}?recursive=true`;
}

async function loadRepoTree(): Promise<Map<string, RepoFileInfo>> {
  const files = new Map<string, RepoFileInfo>();
  try {
    const response = await (fetch as FetchLike)(repoTreeUrl());
    if (!response.ok) return files;
    const entries: unknown = await response.json();
    if (!Array.isArray(entries)) return files;
    for (const entry of entries as Array<Record<string, unknown>>) {
      const path = entry['path'];
      if (typeof path !== 'string') continue;
      const size = entry['size'];
      const lfs = entry['lfs'] as { oid?: unknown } | undefined;
      const oid = lfs?.oid;
      files.set(path, {
        size: typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : null,
        sha256: typeof oid === 'string' && /^[0-9a-f]{64}$/i.test(oid) ? oid.toLowerCase() : null,
      });
    }
  } catch {
    // Offline or a changed API shape: the caller verifies size only.
  }
  return files;
}

/** SHA-256 and size of a pinned-revision file (memoized; huggingface.co metadata only). */
export function repoFileInfo(path: string): Promise<RepoFileInfo | undefined> {
  repoTree ??= loadRepoTree();
  return repoTree.then((files) => files.get(path));
}

/** Headers first (mock/mirror tests), then the repository metadata (the real host). */
async function resolveProbe(
  fetchImpl: FetchLike,
  spec: ModelFileSpec,
  deps: DownloadDeps,
): Promise<Probe> {
  const probe = await probeFile(fetchImpl, spec.url);
  if (probe.sha256 !== null) return probe;
  // A custom fetch is a test seam: never reach the real metadata API behind its back.
  const lookup = deps.fileInfo ?? (deps.fetch === undefined ? repoFileInfo : undefined);
  if (lookup === undefined) return probe;
  let info: RepoFileInfo | undefined;
  try {
    info = await lookup(spec.path);
  } catch {
    info = undefined;
  }
  if (info === undefined) return probe;
  return {
    total: probe.total ?? info.size,
    sha256: info.sha256,
    contentType: probe.contentType,
  };
}

interface PreparedDownload {
  meta: PartialMeta;
  /** Complete chunks on disk, in order. */
  chunks: Blob[];
  received: number;
}

async function prepareDownload(
  store: DownloadStore,
  spec: ModelFileSpec,
  chunkSize: number,
  probe: Probe,
): Promise<PreparedDownload> {
  const existing = await store.getMeta(spec.path);
  const total = probe.total ?? spec.bytes ?? null;
  const incompatible =
    existing === undefined ||
    existing.url !== spec.url ||
    existing.chunkSize !== chunkSize ||
    (existing.total !== null && total !== null && existing.total !== total);

  let meta: PartialMeta;
  if (incompatible || existing === undefined) {
    await store.deleteChunks(spec.path);
    await store.deleteMeta(spec.path);
    meta = {
      path: spec.path,
      url: spec.url,
      chunkSize,
      total,
      sha256: probe.sha256,
      contentType: probe.contentType,
    };
    await store.putMeta(meta);
  } else {
    meta = existing;
    meta.total = meta.total ?? total;
    meta.sha256 = meta.sha256 ?? probe.sha256;
    meta.contentType = meta.contentType ?? probe.contentType;
    await store.putMeta(meta);
  }

  const indexes = await store.listChunkIndexes(spec.path);
  const chunks: Blob[] = [];
  let received = 0;
  for (const [expected, index] of indexes.entries()) {
    if (index !== expected) break;
    const chunk = await store.getChunk(spec.path, index);
    if (chunk === undefined) break;
    if (chunk.size > chunkSize) {
      await store.deleteChunks(spec.path);
      chunks.length = 0;
      received = 0;
      break;
    }
    chunks.push(chunk);
    received += chunk.size;
  }
  return { meta, chunks, received };
}

/** Reads the contiguous chunk prefix (a gap means the staging data is unusable). */
async function readAllChunks(store: DownloadStore, spec: ModelFileSpec): Promise<Blob[]> {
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
 * Verifies the staged chunks, publishes them to the Cache API and clears the staging data. A failed
 * verification also clears the staging data so the next retry starts from scratch instead of
 * repeatedly re-verifying the same corrupt bytes.
 */
async function publishAndCleanup(
  spec: ModelFileSpec,
  store: DownloadStore,
  cache: CacheLike,
  meta: PartialMeta,
  loaded: number,
): Promise<number> {
  try {
    const chunks = await readAllChunks(store, spec);
    const size = await verifyAndPublish(spec, chunks, meta, cache);
    await store.deleteChunks(spec.path);
    await store.deleteMeta(spec.path);
    return size;
  } catch (error) {
    await store.deleteChunks(spec.path);
    await store.deleteMeta(spec.path);
    if (isQuotaError(error)) {
      throw new DownloadError(
        'quota',
        'Not enough storage for the model download',
        meta.total ?? loaded,
      );
    }
    throw error;
  }
}

async function verifyAndPublish(
  spec: ModelFileSpec,
  chunks: Blob[],
  meta: PartialMeta,
  cache: CacheLike,
): Promise<number> {
  const blob = new Blob(chunks);
  if (meta.total !== null && blob.size !== meta.total) {
    throw new DownloadError(
      'size',
      `Downloaded ${blob.size} bytes for ${spec.path}, expected ${meta.total}`,
    );
  }
  if (meta.sha256 !== null) {
    const hasher = new Sha256();
    for (const chunk of chunks) {
      hasher.update(await chunk.arrayBuffer());
    }
    const actual = hasher.digestHex();
    if (actual !== meta.sha256) {
      throw new DownloadError('integrity', `SHA-256 mismatch for ${spec.path}`);
    }
  }
  const headers = new Headers({
    'content-type': meta.contentType ?? 'application/octet-stream',
    'content-length': String(blob.size),
  });
  await cache.put(spec.url, new Response(blob, { headers }));
  return blob.size;
}

/**
 * Downloads one file into the Cache API, resuming from the chunks already in IndexedDB.
 * Returns the number of bytes published.
 */
export async function downloadFile(spec: ModelFileSpec, deps: DownloadDeps = {}): Promise<number> {
  const fetchImpl = deps.fetch ?? (fetch as FetchLike);
  const store = deps.store ?? createIndexedDbStore();
  const cache = deps.cache ?? createCacheApi();
  const chunkSize = deps.chunkSize ?? DEFAULT_CHUNK_BYTES;

  const cached = await cache.match(spec.url);
  if (cached !== undefined) {
    const length = Number(cached.headers.get('content-length') ?? 0);
    deps.onProgress?.({ loaded: length, total: length, file: spec.path });
    return length;
  }

  const probe = await resolveProbe(fetchImpl, spec, deps);
  const { meta, chunks, received } = await prepareDownload(store, spec, chunkSize, probe);
  const total = meta.total;
  deps.onProgress?.({ loaded: received, total: total ?? received, file: spec.path });

  let chunkIndex = chunks.length;
  if (total !== null && received >= total) {
    const size = await publishAndCleanup(spec, store, cache, meta, received);
    deps.onProgress?.({ loaded: size, total: size, file: spec.path });
    return size;
  }

  const headers: Record<string, string> = {};
  if (received > 0) headers.Range = `bytes=${received}-`;
  let response: Response;
  try {
    response = await fetchImpl(spec.url, {
      headers,
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    });
  } catch (error) {
    if (deps.signal?.aborted === true) throw error;
    throw new DownloadError('network', `Could not reach the model host: ${String(error)}`);
  }
  if (!response.ok) {
    throw new DownloadError('http', `Download failed with HTTP ${response.status} for ${spec.path}`);
  }
  let startOffset = received;
  if (received > 0 && response.status !== 206) {
    // The server ignored the Range header; restart cleanly instead of appending duplicates.
    await store.deleteChunks(spec.path);
    chunks.length = 0;
    startOffset = 0;
    chunkIndex = 0;
  } else if (response.status === 206) {
    const contentRange = response.headers.get('content-range');
    const rangeStart = contentRange?.match(/^bytes\s+(\d+)-/)?.[1];
    if (rangeStart !== undefined && Number(rangeStart) !== received) {
      await store.deleteChunks(spec.path);
      chunks.length = 0;
      startOffset = 0;
      chunkIndex = 0;
    }
  }

  if (meta.total === null) {
    const contentRange = response.headers.get('content-range');
    const rangeTotal = contentRange?.match(/\/(\d+)\s*$/)?.[1];
    const length = response.headers.get('content-length');
    const inferred =
      rangeTotal !== undefined ? Number(rangeTotal) : length !== null ? Number(length) + startOffset : null;
    if (inferred !== null && Number.isFinite(inferred) && inferred > 0) {
      meta.total = inferred;
      await store.putMeta(meta);
    }
  }

  let loaded = startOffset;
  const reader = response.body?.getReader();
  if (reader === undefined) throw new DownloadError('network', 'Download response has no body');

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
      if (value === undefined) continue;
      loaded += value.length;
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
      deps.onProgress?.({ loaded, total: total ?? loaded, file: spec.path });
    }
    // Only persist the final (possibly short) chunk once the stream ended successfully.
    await flushChunk(filled);
  } catch (error) {
    if (isQuotaError(error)) {
      throw new DownloadError(
        'quota',
        'Not enough storage for the model download',
        meta.total ?? loaded,
      );
    }
    if (deps.signal?.aborted === true) throw error;
    throw new DownloadError('network', `Model download interrupted: ${String(error)}`);
  } finally {
    reader.releaseLock();
  }

  const published = await publishAndCleanup(spec, store, cache, meta, loaded);
  deps.onProgress?.({ loaded: published, total: published, file: spec.path });
  return published;
}

// ---------------------------------------------------------------------------------------------
// Public API used by the engine
// ---------------------------------------------------------------------------------------------

/** True when every file of the variant is in the Cache API. Never touches the network. */
export async function isModelCached(
  variant: ModelVariant,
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

export async function isVoiceCached(
  voiceId: string,
  cache: CacheLike = createCacheApi(),
): Promise<boolean> {
  try {
    return (await cache.match(voiceUrl(voiceId))) !== undefined;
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

/** Downloads every file of `variant` (resuming partial files). */
export async function downloadModel(
  variant: ModelVariant,
  deps: DownloadDeps = {},
): Promise<void> {
  const files = modelFiles(variant);
  const knownTotal = files.reduce((sum, file) => sum + (file.bytes ?? 0), 0);
  await checkStorageBudget(knownTotal);
  let completed = 0;
  for (const file of files) {
    const size = await downloadFile(file, {
      ...deps,
      onProgress: (progress) => {
        const total = progress.total > 0 ? progress.total : knownTotal;
        deps.onProgress?.({
          loaded: completed + progress.loaded,
          total: Math.max(total, completed + progress.loaded),
          file: progress.file ?? file.path,
        });
      },
    });
    completed += size;
    deps.onProgress?.({ loaded: completed, total: Math.max(knownTotal, completed), file: file.path });
  }
}

/** Cached text file (tokenizer.json, config.json); throws when the model is not downloaded. */
export async function readCachedText(
  path: string,
  cache: CacheLike = createCacheApi(),
): Promise<string> {
  const response = await cache.match(modelFileUrl(path));
  if (response === undefined) {
    throw new DownloadError('http', `Model file ${path} is not cached`);
  }
  return await response.text();
}

/** Downloads and caches one voice file, if not already present. */
export async function ensureVoice(voiceId: string, deps: DownloadDeps = {}): Promise<void> {
  await downloadFile(
    { path: `voices/${voiceId}.bin`, url: voiceUrl(voiceId), bytes: VOICE_FILE_BYTES },
    deps,
  );
}

/** Reads a cached voice file as Float32Array (510 × 256). */
export async function readVoice(
  voiceId: string,
  cache: CacheLike = createCacheApi(),
): Promise<Float32Array | undefined> {
  const response = await cache.match(voiceUrl(voiceId));
  if (response === undefined) return undefined;
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength !== VOICE_FILE_BYTES) {
    throw new DownloadError('size', `Voice ${voiceId} has an unexpected size (${buffer.byteLength})`);
  }
  return new Float32Array(buffer);
}

/** Bytes stored in the cache for a variant's files (0 for missing files). Never touches the network. */
export async function cachedBytes(
  variant: ModelVariant,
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

/** The subset of `voiceIds` present in the cache, and their total size. */
export async function cachedVoices(
  voiceIds: readonly string[],
  cache: CacheLike = createCacheApi(),
): Promise<{ voices: string[]; bytes: number }> {
  const voices: string[] = [];
  let bytes = 0;
  for (const voiceId of voiceIds) {
    try {
      const response = await cache.match(voiceUrl(voiceId));
      if (response === undefined) continue;
      voices.push(voiceId);
      bytes += Number(response.headers.get('content-length') ?? VOICE_FILE_BYTES) || VOICE_FILE_BYTES;
    } catch {
      // Ignore broken entries.
    }
  }
  return { voices, bytes };
}

/**
 * Deletes one variant's ONNX file (cached and staged). The small shared files (config, tokenizer)
 * go too once no other variant is cached, so "delete everything" really frees everything.
 */
export async function deleteVariant(
  variant: ModelVariant,
  deps: Pick<DownloadDeps, 'store' | 'cache'> = {},
): Promise<void> {
  const cache = deps.cache ?? createCacheApi();
  const store = deps.store ?? createIndexedDbStore();
  const onnx = modelFileOfVariant(variant);
  await cache.delete(onnx.url).catch(() => false);
  await store.deleteChunks(onnx.path);
  await store.deleteMeta(onnx.path);
  const others = MODEL_VARIANTS.filter((other) => other !== variant);
  const anyLeft = (
    await Promise.all(others.map(async (other) => (await cache.match(modelFileOfVariant(other).url)) !== undefined))
  ).some(Boolean);
  if (anyLeft) return;
  for (const file of modelFiles(variant)) {
    if (file.path === onnx.path) continue;
    await cache.delete(file.url).catch(() => false);
  }
}

/** Removes the model files, cached voices and any partial downloads. */
export async function clearModel(
  deps: Pick<DownloadDeps, 'store' | 'cache'> = {},
  voiceIds: readonly string[] = [],
): Promise<void> {
  const cache = deps.cache ?? createCacheApi();
  const store = deps.store ?? createIndexedDbStore();
  const urls = new Set<string>();
  for (const variant of MODEL_VARIANTS) {
    for (const file of modelFiles(variant)) urls.add(file.url);
  }
  for (const voiceId of voiceIds) urls.add(voiceUrl(voiceId));
  for (const url of urls) {
    try {
      await cache.delete(url);
    } catch {
      // A missing entry is fine.
    }
  }
  await store.clear();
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
