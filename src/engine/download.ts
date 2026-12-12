/**
 * Resumable downloader for the voice model pack.
 *
 * A pack (Kitten TTS 2 nano: one ONNX model and one voice archive per language; mini: one ONNX
 * model and one voice archive per language) is downloaded once and kept in the Cache API. It is
 * the only network access the extension makes on its own.
 *
 * Integrity: every file's size and SHA-256 are pinned below (`MODEL_PACKS`, taken from the pinned
 * revisions and checked against the files themselves). A file is published to the Cache API only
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

export const HF_BASE = 'https://huggingface.co';
/** Cache API store of verified model files (only files matching a pack's pinned specs are put here). */
export const MODEL_CACHE = 'read-sparrow-models-v2';
export const DEFAULT_CHUNK_BYTES = 8 * 1024 * 1024;

/** The two model packs: Kitten TTS 2 nano (default, one 17 MB model per language) and mini (one 83 MB model). */
export type ModelVariant = 'nano' | 'mini';
export const MODEL_VARIANTS: readonly ModelVariant[] = ['nano', 'mini'];
export const DEFAULT_MODEL_VARIANT: ModelVariant = 'nano';
/** The default pack; kept for callers that predate the second model. */
export const MODEL_VARIANT: ModelVariant = DEFAULT_MODEL_VARIANT;

/** `'mini'` stays `'mini'`; `'nano'`, the legacy `'int8'` and anything unknown mean nano. */
export function normalizeModelVariant(value: unknown): ModelVariant {
  return value === 'mini' ? 'mini' : 'nano';
}

export interface ModelFileSpec {
  /** File name in the pinned revision, e.g. `kitten_tts_2_nano_en.onnx`. */
  path: string;
  /**
   * Key of the file's staged chunks and meta in the download store: `<variant>/<path>`. Both packs
   * have a `voices_en.npz`, so the bare file name would let their partial downloads collide.
   */
  stagingKey: string;
  /** Pinned-revision URL; also the Cache API key (it contains the repo, so packs never share one). */
  url: string;
  /** Exact size in bytes. */
  bytes: number;
  /** SHA-256 of the file, lowercase hex. */
  sha256: string;
}

interface PinnedFile {
  path: string;
  bytes: number;
  sha256: string;
}

interface ModelPack {
  repo: string;
  revision: string;
  /** This project's copy of the same files on the orphan `models` branch (see `modelSources`). */
  githubBase: string;
  /** In download order: size and SHA-256 at `revision`, re-checked with `shasum -a 256`. */
  files: readonly PinnedFile[];
}

const GITHUB_RAW_MODELS = 'https://raw.githubusercontent.com/M-Bekheet/read-sparrow/models';

const MODEL_PACKS: Record<ModelVariant, ModelPack> = {
  nano: {
    repo: 'KittenML/kitten-tts-2-nano',
    revision: '0843ae614780b04e4260c91b601e374c4b81250d',
    githubBase: `${GITHUB_RAW_MODELS}/kitten-2-nano-0843ae6`,
    files: [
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
    ],
  },
  mini: {
    repo: 'KittenML/kitten-tts-2-mini',
    revision: '8e89ae2a718ee4bb893c67d67657e520e6112faf',
    githubBase: `${GITHUB_RAW_MODELS}/kitten-2-mini-8e89ae2`,
    files: [
      {
        path: 'kitten_tts_2_mini.onnx',
        bytes: 82711386,
        sha256: 'fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2',
      },
      {
        path: 'voices_en.npz',
        bytes: 5747328,
        sha256: '5c18573d075f53f6f218c2056dfc84ad10e976e81e23d55e5a7a6adc6e9135a4',
      },
      {
        path: 'voices_es.npz',
        bytes: 6792300,
        sha256: '3de943ddab5eeced04a42c732d39152802df01fd94f194181a7bc5bd60d52c3b',
      },
    ],
  },
};

/** The nano pack's pinned identity (kept for callers that predate the second model). */
export const KITTEN_REPO = MODEL_PACKS.nano.repo;
export const KITTEN_REVISION = MODEL_PACKS.nano.revision;
export const MODEL_FILES: ReadonlyArray<PinnedFile> = MODEL_PACKS.nano.files;
export const GITHUB_MODEL_BASE = MODEL_PACKS.nano.githubBase;

/** The pinned revision of a pack. */
export function modelRevision(variant: ModelVariant = DEFAULT_MODEL_VARIANT): string {
  return MODEL_PACKS[variant].revision;
}

export function modelFileUrl(path: string, variant: ModelVariant = DEFAULT_MODEL_VARIANT): string {
  const pack = MODEL_PACKS[variant];
  return `${HF_BASE}/${pack.repo}/resolve/${pack.revision}/${path}`;
}

export interface ModelSource {
  id: 'huggingface' | 'github';
  fileUrl(path: string): string;
}

/**
 * Download order: Hugging Face at the pinned revision first, then this project's own copy of the
 * same files, committed under `kitten-2-<variant>-<rev>/` on the orphan `models` branch (not on
 * `main`, so the binaries stay out of `main`'s history and checkouts). The backup is addressed by
 * branch, not by commit: the branch history may be rewritten, and the pinned SHA-256 values (not
 * the URL) are what make a file acceptable. raw.githubusercontent.com sends
 * `Access-Control-Allow-Origin: *` and honours Range requests without a CORS preflight (checked in
 * Chrome and Firefox); GitHub Release downloads send no CORS header, so they cannot be used from an
 * extension page without host permissions.
 */
export function modelSources(variant: ModelVariant = DEFAULT_MODEL_VARIANT): readonly ModelSource[] {
  const base = MODEL_PACKS[variant].githubBase;
  return [
    { id: 'huggingface', fileUrl: (path) => modelFileUrl(path, variant) },
    { id: 'github', fileUrl: (path) => `${base}/${path}` },
  ];
}

/** The nano pack's sources. */
export const MODEL_SOURCES: readonly ModelSource[] = modelSources('nano');

function pinned(path: string, variant: ModelVariant): ModelFileSpec {
  const file = MODEL_PACKS[variant].files.find((entry) => entry.path === path);
  if (file === undefined) throw new Error(`Unknown ${variant} model file ${path}`);
  return { ...file, stagingKey: `${variant}/${path}`, url: modelFileUrl(path, variant) };
}

/** The ONNX model of a language (nano: one per language; mini: the one model both languages share). */
export function onnxFile(lang: Lang, variant: ModelVariant = DEFAULT_MODEL_VARIANT): ModelFileSpec {
  return pinned(variant === 'mini' ? 'kitten_tts_2_mini.onnx' : `kitten_tts_2_nano_${lang}.onnx`, variant);
}

/** The voice archive of a language: one float32 [510, 256] style table per voice. */
export function voicesFile(lang: Lang, variant: ModelVariant = DEFAULT_MODEL_VARIANT): ModelFileSpec {
  return pinned(`voices_${lang}.npz`, variant);
}

/** Every file of the pack, in download order. */
export function modelFiles(variant: ModelVariant = DEFAULT_MODEL_VARIANT): ModelFileSpec[] {
  return MODEL_PACKS[variant].files.map((file) => pinned(file.path, variant));
}

/** Total bytes of the pack. */
export function modelBytes(variant: ModelVariant = DEFAULT_MODEL_VARIANT): number {
  return modelFiles(variant).reduce((sum, file) => sum + file.bytes, 0);
}

export interface DownloadProgress {
  loaded: number;
  total: number;
  file?: string;
  /** True once the pack download has moved on to a backup source. */
  backup?: boolean;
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

/**
 * `network`, `http`, `timeout`: the host could not deliver (staged bytes are kept).
 * `size`, `integrity`: the bytes are not the pinned file (staged bytes are discarded).
 * `quota`: local storage is full. `unavailable`: every source failed for one file.
 * `missing`: a file expected in the Cache API is not there (evicted or deleted meanwhile).
 */
export type DownloadErrorCode =
  | 'network'
  | 'http'
  | 'timeout'
  | 'size'
  | 'integrity'
  | 'quota'
  | 'unavailable'
  | 'missing';

/** Failures that move the download to the next source; anything else ends the attempt. */
const SOURCE_FAILURES: ReadonlySet<DownloadErrorCode> = new Set(['network', 'http', 'timeout', 'size', 'integrity']);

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

/** A source that sends no byte (no headers, or no body data) for this long has failed. */
export const STALL_TIMEOUT_MS = 30_000;

export interface DownloadDeps {
  fetch?: FetchLike;
  store?: DownloadStore;
  cache?: CacheLike;
  chunkSize?: number;
  /** The caller's cancel. Never treated as a source failure. */
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
  /** Test seam (default `STALL_TIMEOUT_MS`). */
  stallTimeoutMs?: number;
}

function sameIdentity(meta: PartialMeta | undefined, spec: ModelFileSpec, chunkSize: number): boolean {
  return (
    meta !== undefined &&
    meta.path === spec.stagingKey &&
    meta.bytes === spec.bytes &&
    meta.sha256 === spec.sha256 &&
    meta.chunkSize === chunkSize
  );
}

/** Drops a file's staged chunks and meta. */
async function discardStaged(store: DownloadStore, stagingKey: string): Promise<void> {
  await store.deleteChunks(stagingKey);
  await store.deleteMeta(stagingKey);
}

async function restartStaged(store: DownloadStore, spec: ModelFileSpec, chunkSize: number): Promise<void> {
  await discardStaged(store, spec.stagingKey);
  await store.putMeta({ path: spec.stagingKey, bytes: spec.bytes, sha256: spec.sha256, chunkSize });
}

interface Staged {
  /** Number of complete chunks (each exactly `chunkSize`). */
  full: number;
  /** A shorter last chunk saved when a download was interrupted mid-chunk; resumed into. */
  tail: Blob | null;
  received: number;
}

/**
 * What a download can continue from: chunks 0..n-1 of exactly `chunkSize` plus at most one
 * shorter tail, no more bytes than the file has, under a meta that matches the pinned file.
 * Anything else (another pin, a gap, an odd size) is discarded and the file starts from zero.
 */
async function prepareStaged(store: DownloadStore, spec: ModelFileSpec, chunkSize: number): Promise<Staged> {
  const empty: Staged = { full: 0, tail: null, received: 0 };
  if (!sameIdentity(await store.getMeta(spec.stagingKey), spec, chunkSize)) {
    await restartStaged(store, spec, chunkSize);
    return empty;
  }
  const indexes = await store.listChunkIndexes(spec.stagingKey);
  const blobs: Blob[] = [];
  for (const [expected, index] of indexes.entries()) {
    const chunk = index === expected ? await store.getChunk(spec.stagingKey, index) : undefined;
    if (chunk === undefined) break;
    blobs.push(chunk);
  }
  const received = blobs.reduce((sum, blob) => sum + blob.size, 0);
  const shapeOk =
    blobs.length === indexes.length &&
    received <= spec.bytes &&
    blobs.every((blob, index) => (index < blobs.length - 1 ? blob.size === chunkSize : blob.size > 0 && blob.size <= chunkSize));
  if (!shapeOk) {
    await restartStaged(store, spec, chunkSize);
    return empty;
  }
  const last = blobs.at(-1);
  const tail = last !== undefined && last.size < chunkSize && received < spec.bytes ? last : null;
  return { full: tail === null ? blobs.length : blobs.length - 1, tail, received };
}

/** Bytes staged for `spec` that a resume would keep (0 when they belong to another identity). */
async function stagedBytes(store: DownloadStore, spec: ModelFileSpec, chunkSize: number): Promise<number> {
  if (!sameIdentity(await store.getMeta(spec.stagingKey), spec, chunkSize)) return 0;
  const chunks = await readStaged(store, spec);
  return Math.min(spec.bytes, chunks.reduce((sum, blob) => sum + blob.size, 0));
}

/** Reads the staged chunks in order. */
async function readStaged(store: DownloadStore, spec: ModelFileSpec): Promise<Blob[]> {
  const indexes = await store.listChunkIndexes(spec.stagingKey);
  const chunks: Blob[] = [];
  for (const [expected, index] of indexes.entries()) {
    if (index !== expected) break;
    const chunk = await store.getChunk(spec.stagingKey, index);
    if (chunk === undefined) break;
    chunks.push(chunk);
  }
  return chunks;
}

/**
 * Checks the staged file against its pinned size and SHA-256, then publishes it to the Cache API.
 * A mismatch throws (`size` / `integrity`), publishes nothing and discards the staged bytes so they
 * can never be resumed from. Any other failure (a full disk) keeps them for the next attempt.
 */
async function verifyAndPublish(spec: ModelFileSpec, store: DownloadStore, cache: CacheLike): Promise<number> {
  const chunks = await readStaged(store, spec);
  const blob = new Blob(chunks);
  const hasher = new Sha256();
  for (const chunk of chunks) hasher.update(await chunk.arrayBuffer());
  if (blob.size !== spec.bytes || hasher.digestHex() !== spec.sha256) {
    await discardStaged(store, spec.stagingKey);
    throw blob.size !== spec.bytes
      ? new DownloadError('size', `Downloaded ${blob.size} bytes for ${spec.path}, expected ${spec.bytes}`)
      : new DownloadError('integrity', `SHA-256 mismatch for ${spec.path}`);
  }
  try {
    const headers = new Headers({ 'content-type': 'application/octet-stream', 'content-length': String(blob.size) });
    await cache.put(spec.url, new Response(blob, { headers }));
  } catch (error) {
    if (isQuotaError(error)) throw new DownloadError('quota', 'Not enough storage for the model download', spec.bytes);
    throw error;
  }
  await discardStaged(store, spec.stagingKey);
  return blob.size;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Aborted', 'AbortError');
}

/**
 * Downloads one file from `url` into the Cache API, continuing from the bytes already staged in
 * IndexedDB (from any source: both serve the same pinned bytes, and the final check decides).
 * Returns the number of bytes published. Throws a `DownloadError` or, when the caller cancelled,
 * the abort reason. An interrupted download keeps its bytes (the partial last chunk included); a
 * file that turns out not to be the pinned one keeps nothing.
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
  const stallMs = deps.stallTimeoutMs ?? STALL_TIMEOUT_MS;
  const report = (loaded: number): void => deps.onProgress?.({ loaded, total: spec.bytes, file: spec.path });

  // Same rule as everywhere else (`hasCachedFile`): only an entry of the pinned length counts. Any
  // other entry under the pinned URL is dropped and the file downloaded, never reported as done.
  if (await hasCachedFile(cache, spec)) {
    report(spec.bytes);
    return spec.bytes;
  }
  await cache.delete(spec.url).catch(() => false);

  const staged = await prepareStaged(store, spec, chunkSize);
  let received = staged.received;
  report(received);
  if (received === spec.bytes) {
    const size = await verifyAndPublish(spec, store, cache);
    report(size);
    return size;
  }

  // The stall timer has its own signal, so a slow host is a source failure, never a cancel.
  const stall = new AbortController();
  const signal = deps.signal === undefined ? stall.signal : AbortSignal.any([deps.signal, stall.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => stall.abort(new DownloadError('timeout', `No data from the model host for ${stallMs / 1000} s`)), stallMs);
  };
  const failure = (error: unknown, fallback: string): unknown => {
    if (deps.signal?.aborted === true) return abortReason(deps.signal);
    if (stall.signal.aborted) return stall.signal.reason;
    if (isQuotaError(error)) return new DownloadError('quota', 'Not enough storage for the model download', spec.bytes);
    if (error instanceof DownloadError) return error;
    return new DownloadError('network', `${fallback}: ${String(error)}`);
  };

  let chunkIndex = staged.full;
  let buffer = new Uint8Array(chunkSize);
  let filled = 0;
  if (staged.tail !== null) {
    buffer.set(new Uint8Array(await staged.tail.arrayBuffer()));
    filled = staged.tail.size;
  }

  arm();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    let response: Response;
    try {
      response = await fetchImpl(url, { ...(received > 0 ? { headers: { Range: `bytes=${received}-` } } : {}), signal });
    } catch (error) {
      throw failure(error, 'Could not reach the model host');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new DownloadError('http', `Download failed with HTTP ${response.status} for ${spec.path}`);
    }
    // Some hosts do not expose Content-Range to an extension page (raw.githubusercontent.com); when
    // a range header or length is readable it must match what was asked for.
    const rangeStart = response.headers.get('content-range')?.match(/^bytes\s+(\d+)-/)?.[1];
    const length = response.headers.get('content-length');
    if (
      response.status === 206 &&
      (received === 0 ||
        (rangeStart !== undefined && Number(rangeStart) !== received) ||
        (length !== null && Number(length) !== spec.bytes - received))
    ) {
      await response.body?.cancel().catch(() => {});
      throw new DownloadError('http', `Unexpected byte range for ${spec.path}`);
    }
    // A 200 to a Range request is the whole file: skip the bytes already staged instead of
    // throwing them away, so an interruption of this response still leaves them.
    let skip = response.status === 206 ? 0 : received;
    reader = response.body?.getReader();
    if (reader === undefined) throw new DownloadError('network', 'Download response has no body');
    arm();

    for (;;) {
      let next: ReadableStreamReadResult<Uint8Array>;
      try {
        next = await reader.read();
      } catch (error) {
        throw failure(error, 'Model download interrupted');
      }
      if (next.done) break;
      arm();
      let data = next.value;
      if (skip > 0) {
        const drop = Math.min(skip, data.length);
        skip -= drop;
        data = data.subarray(drop);
      }
      if (data.length === 0) continue;
      if (received + data.length > spec.bytes) {
        // More bytes than the pinned file has: not our file. Stop reading at once.
        throw new DownloadError('size', `${spec.path} is larger than ${spec.bytes} bytes`);
      }
      received += data.length;
      let offset = 0;
      while (offset < data.length) {
        const take = Math.min(buffer.length - filled, data.length - offset);
        buffer.set(data.subarray(offset, offset + take), filled);
        filled += take;
        offset += take;
        if (filled === buffer.length) {
          await store.putChunk(spec.stagingKey, chunkIndex, new Blob([buffer]));
          chunkIndex += 1;
          buffer = new Uint8Array(chunkSize);
          filled = 0;
        }
      }
      report(received);
    }
    if (received !== spec.bytes) {
      throw new DownloadError('network', `Model download ended early (${received} of ${spec.bytes} bytes)`);
    }
    if (filled > 0) await store.putChunk(spec.stagingKey, chunkIndex, new Blob([buffer.slice(0, filled)]));
  } catch (error) {
    await reader?.cancel().catch(() => {});
    const reason = failure(error, 'Model download interrupted');
    if (reason instanceof DownloadError && (reason.code === 'size' || reason.code === 'integrity')) {
      await discardStaged(store, spec.stagingKey);
    } else if (filled > 0) {
      // Keep the partial chunk too, so the next source (or attempt) continues at this exact byte.
      // It is resumed into, never treated as complete: `received` stays below the pinned size.
      await store.putChunk(spec.stagingKey, chunkIndex, new Blob([buffer.slice(0, filled)])).catch(() => {});
    }
    throw reason;
  } finally {
    clearTimeout(timer);
  }

  const published = await verifyAndPublish(spec, store, cache);
  report(published);
  return published;
}

// ---------------------------------------------------------------------------------------------
// Public API used by the engine
// ---------------------------------------------------------------------------------------------

/** A cache entry counts only when it has the pinned length; entries are written after verification. */
async function hasCachedFile(cache: CacheLike, file: ModelFileSpec): Promise<boolean> {
  const response = await cache.match(file.url);
  return response !== undefined && Number(response.headers.get('content-length')) === file.bytes;
}

/** True when every file of the pack is in the Cache API. Never touches the network. */
export async function isModelCached(
  variant: ModelVariant = DEFAULT_MODEL_VARIANT,
  cache: CacheLike = createCacheApi(),
): Promise<boolean> {
  try {
    for (const file of modelFiles(variant)) {
      if (!(await hasCachedFile(cache, file))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Bytes a download would fetch now: the pinned sizes of the files not in the Cache API. */
export async function missingBytes(
  variant: ModelVariant = DEFAULT_MODEL_VARIANT,
  cache: CacheLike = createCacheApi(),
): Promise<number> {
  let missing = 0;
  for (const file of modelFiles(variant)) {
    try {
      if (await hasCachedFile(cache, file)) continue;
    } catch {
      // An unreadable entry has to be downloaded again.
    }
    missing += file.bytes;
  }
  return missing;
}

async function checkStorageBudget(needed: number): Promise<void> {
  if (typeof navigator === 'undefined' || navigator.storage?.estimate === undefined) return;
  try {
    const { quota, usage } = await navigator.storage.estimate();
    if (quota === undefined || usage === undefined) return;
    const available = quota - usage;
    if (available < needed) {
      throw new DownloadError(
        'quota',
        `Not enough storage: ${Math.ceil(needed / 1e6)} MB needed, ${Math.max(0, Math.floor(available / 1e6))} MB available`,
        needed,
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

export interface PackDownloadDeps extends DownloadDeps {
  /** Test seam (default `modelSources(variant)`). */
  sources?: readonly ModelSource[];
  /** Test seam: a small synthetic pack instead of `modelFiles(variant)`. */
  files?: readonly ModelFileSpec[];
}

/**
 * Downloads every missing file of the pack: one attempt, each source tried at most once.
 *
 * Files are fetched from the current source. When it fails (network error, HTTP error, no data for
 * `STALL_TIMEOUT_MS`, or bytes that are not the pinned file) the attempt moves on to the next source
 * and never goes back, so a dead primary costs one failure, not one per file, and nothing loops.
 * The next source continues from the staged bytes after a delivery failure, and from zero after a
 * content failure (those bytes were discarded). When the last source fails the attempt ends with
 * `unavailable`; the user's Try again starts a new attempt at the first source.
 *
 * Progress covers the whole pack: cached files plus the bytes of the current file actually staged.
 * It continues across a switch, except that a file rejected by its size or SHA-256 drops out of the
 * count again, because those bytes were deleted.
 */
export async function downloadModel(
  variant: ModelVariant = DEFAULT_MODEL_VARIANT,
  deps: PackDownloadDeps = {},
): Promise<void> {
  const store = deps.store ?? createIndexedDbStore();
  const cache = deps.cache ?? createCacheApi();
  const sources = deps.sources ?? modelSources(variant);
  const files = deps.files ?? modelFiles(variant);
  const total = files.reduce((sum, file) => sum + file.bytes, 0);
  const missing: ModelFileSpec[] = [];
  for (const file of files) {
    if (!(await hasCachedFile(cache, file).catch(() => false))) missing.push(file);
  }
  const missingTotal = missing.reduce((sum, file) => sum + file.bytes, 0);
  // Staging plus the cached copy of the largest file coexist until that file is published. Bytes
  // already staged are counted in the browser's usage, so they are not needed a second time.
  let staged = 0;
  for (const file of missing) staged += await stagedBytes(store, file, deps.chunkSize ?? DEFAULT_CHUNK_BYTES).catch(() => 0);
  await checkStorageBudget(missingTotal - staged + Math.max(0, ...missing.map((file) => file.bytes)));

  let completed = total - missingTotal;
  let current = 0;
  let fileLoaded = 0;
  const emit = (file: string): void =>
    deps.onProgress?.({ ...packProgress(total, completed, fileLoaded), file, backup: current > 0 });

  for (const file of missing) {
    fileLoaded = 0;
    for (;;) {
      const source = sources[current];
      if (source === undefined) {
        throw new DownloadError('unavailable', `${file.path} could not be downloaded from any source`);
      }
      try {
        const size = await downloadFile(
          file,
          {
            ...deps,
            store,
            cache,
            onProgress: (progress) => {
              fileLoaded = progress.loaded;
              emit(file.path);
            },
          },
          source.fileUrl(file.path),
        );
        completed += size;
        fileLoaded = 0;
        emit(file.path);
        break;
      } catch (error) {
        if (deps.signal?.aborted === true) throw error;
        if (!(error instanceof DownloadError) || !SOURCE_FAILURES.has(error.code)) throw error;
        if (error.code === 'size' || error.code === 'integrity') fileLoaded = 0;
        current += 1;
        if (current < sources.length) emit(file.path);
      }
    }
  }
}

/**
 * A cached pack file's bytes, checked against the pinned size and SHA-256 every time they are
 * loaded (one native digest of a buffer that is read anyway). A file that no longer matches (a
 * damaged profile) is deleted, so the next load downloads it again instead of failing forever.
 */
export async function readCachedBytes(
  file: ModelFileSpec,
  cache: CacheLike = createCacheApi(),
): Promise<ArrayBuffer> {
  const response = await cache.match(file.url);
  if (response === undefined) {
    throw new DownloadError('missing', `Model file ${file.path} is not cached`);
  }
  let buffer: ArrayBuffer;
  try {
    buffer = await response.arrayBuffer();
  } catch {
    // The stored body cannot be read (damaged profile): same as a wrong file, so the next load
    // downloads it again instead of failing the same way forever.
    await cache.delete(file.url).catch(() => false);
    throw new DownloadError('integrity', `Cached model file ${file.path} could not be read`);
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (buffer.byteLength !== file.bytes || hex !== file.sha256) {
    await cache.delete(file.url).catch(() => false);
    throw new DownloadError('integrity', `Cached model file ${file.path} does not match its pinned SHA-256`);
  }
  return buffer;
}

/** Bytes stored in the cache for the pack's files (0 for missing files). Never touches the network. */
export async function cachedBytes(
  variant: ModelVariant = DEFAULT_MODEL_VARIANT,
  cache: CacheLike = createCacheApi(),
): Promise<number> {
  return modelBytes(variant) - (await missingBytes(variant, cache));
}

/**
 * Removes one pack's files, cached and staged, and nothing of the other pack: the Cache API keys
 * and the staging keys both carry the pack's identity.
 */
export async function deleteModelVariant(
  variant: ModelVariant,
  cache: CacheLike = createCacheApi(),
  store: DownloadStore = createIndexedDbStore(),
): Promise<void> {
  for (const file of modelFiles(variant)) {
    try {
      await cache.delete(file.url);
    } catch {
      // A missing entry is fine.
    }
    await discardStaged(store, file.stagingKey);
  }
}

/** Removes every pack's files (cached and staged). */
export async function clearModel(deps: Pick<DownloadDeps, 'store' | 'cache'> = {}): Promise<void> {
  const cache = deps.cache ?? createCacheApi();
  const store = deps.store ?? createIndexedDbStore();
  for (const variant of MODEL_VARIANTS) {
    for (const file of modelFiles(variant)) {
      try {
        await cache.delete(file.url);
      } catch {
        // A missing entry is fine.
      }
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
