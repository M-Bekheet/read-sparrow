/**
 * Hands PDF bytes from the background to the PDF reader page (Chrome).
 *
 * In Chrome the background reads the PDF out of the tab with the activeTab grant (see
 * background/pdf.ts), then navigates that tab to pdf.html. The bytes cannot ride in the URL and
 * runtime messages are JSON-sized, so they wait in the extension's own IndexedDB under a random,
 * single-use token: the reader takes them (deleting the record) as soon as it loads. Records are
 * extension-origin storage only, never leave the device, and anything not picked up within a few
 * minutes is pruned.
 */

const DB_NAME = 'read-sparrow-pdf';
const STORE = 'handoff';
/** A handoff older than this was never picked up (tab closed mid-navigation): drop it. */
export const HANDOFF_MAX_AGE_MS = 5 * 60_000;

interface HandoffRecord {
  token: string;
  url: string;
  bytes: Uint8Array;
  at: number;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'token' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
  });
}

function run<T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return open().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = body(tx.objectStore(STORE));
        tx.oncomplete = () => {
          db.close();
          resolve(request === undefined ? undefined : request.result);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error('IndexedDB transaction failed'));
        };
      }),
  );
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function stashPdf(url: string, bytes: Uint8Array, now = Date.now()): Promise<string> {
  await prunePdfHandoffs(now).catch(() => {});
  const token = newToken();
  const record: HandoffRecord = { token, url, bytes, at: now };
  await run('readwrite', (store) => store.put(record));
  return token;
}

/** Returns and deletes the record; null when the token is unknown, already used, or stale. */
export async function takePdf(token: string, now = Date.now()): Promise<{ url: string; bytes: Uint8Array } | null> {
  if (!/^[0-9a-f]{32}$/.test(token)) return null;
  const record = (await run<HandoffRecord>('readonly', (store) => store.get(token))) ?? null;
  await run('readwrite', (store) => store.delete(token));
  if (record === null || now - record.at > HANDOFF_MAX_AGE_MS) return null;
  return { url: record.url, bytes: record.bytes };
}

export async function prunePdfHandoffs(now = Date.now()): Promise<void> {
  const records = (await run<HandoffRecord[]>('readonly', (store) => store.getAll())) ?? [];
  const stale = records.filter((record) => now - record.at > HANDOFF_MAX_AGE_MS);
  if (stale.length === 0) return;
  await run('readwrite', (store) => {
    for (const record of stale) store.delete(record.token);
  });
}
