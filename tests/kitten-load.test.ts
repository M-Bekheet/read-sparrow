import { describe, expect, it, vi } from 'vitest';
import { DownloadError, createMemoryCache, modelBytes, modelFiles } from '../src/engine/download';
import { KittenEngine } from '../src/engine/kitten';

vi.stubGlobal('__TEST_HOOK__', false);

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
    await expect(engine.load({ downloadVariant: 'int8' })).rejects.toMatchObject({ code: 'download-failed' });
  });

  it('maps a full disk to storage-quota with the bytes needed', async () => {
    const engine = new KittenEngine({
      cache: createMemoryCache(),
      downloadPack: async () => {
        throw new DownloadError('quota', 'Not enough storage', 17_364_795);
      },
    });
    await expect(engine.load({ downloadVariant: 'int8' })).rejects.toMatchObject({ code: 'storage-quota', neededBytes: 17_364_795 });
  });

  it('reports a cancelled download as cancelled', async () => {
    const abort = new AbortController();
    const engine = new KittenEngine({
      cache: createMemoryCache(),
      downloadPack: async (signal) => {
        abort.abort();
        throw signal?.reason ?? new DOMException('Aborted', 'AbortError');
      },
    });
    await expect(engine.load({ downloadVariant: 'int8', signal: abort.signal })).rejects.toMatchObject({ code: 'cancelled' });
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
