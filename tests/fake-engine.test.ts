import { describe, expect, it, vi } from 'vitest';
import { FakeEngine, fakeAudioLength, fakeWordTimings } from '../src/engine/fake';

const TEXT = 'Hello brave new world.';

describe('fake engine timings', () => {
  it('maps every word to its character range', () => {
    const words = fakeWordTimings(TEXT, { speed: 1 });
    expect(words.map((word) => TEXT.slice(word.charStart, word.charEnd))).toEqual([
      'Hello',
      'brave',
      'new',
      'world.',
    ]);
  });

  it('is deterministic, monotonic and never zero-length', () => {
    const first = fakeWordTimings(TEXT, { speed: 1 });
    const second = fakeWordTimings(TEXT, { speed: 1 });
    expect(first).toEqual(second);
    let previousEnd = 0;
    for (const word of first) {
      expect(word.start).toBeGreaterThanOrEqual(previousEnd);
      expect(word.end).toBeGreaterThan(word.start);
      previousEnd = word.end;
    }
  });

  it('scales durations with speed', () => {
    const slow = fakeWordTimings(TEXT, { speed: 0.5 });
    const normal = fakeWordTimings(TEXT, { speed: 1 });
    const slowEnd = slow[slow.length - 1]?.end ?? 0;
    const normalEnd = normal[normal.length - 1]?.end ?? 0;
    expect(slowEnd).toBeGreaterThan(normalEnd * 1.5);
  });

  it('reserves audio covering the timings', () => {
    const words = fakeWordTimings(TEXT, { speed: 1 });
    const lastEnd = words[words.length - 1]?.end ?? 0;
    expect(fakeAudioLength(words)).toBeGreaterThan(lastEnd * 24000);
  });

  it('produces no words for empty text', () => {
    expect(fakeWordTimings('   ', { speed: 1 })).toEqual([]);
  });
});

describe('FakeEngine', () => {
  it('loads, reports progress and synthesizes deterministic audio', async () => {
    const engine = new FakeEngine();
    const onProgress = vi.fn();
    await engine.load({ device: 'auto', onProgress });
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(engine.kind).toBe('fake');

    const first = await engine.synthesize({ text: 'Hola mundo', lang: 'es', voice: 'ef_dora', speed: 1 });
    expect(first.sampleRate).toBe(24000);
    expect(first.audio.length).toBeGreaterThan(0);
    expect(first.words).toHaveLength(2);

    const second = await engine.synthesize({ text: 'Hola mundo', lang: 'es', voice: 'ef_dora', speed: 1 });
    expect(second.audio).toEqual(first.audio);
    expect(second.words).toEqual(first.words);
  });

  it('drops work when cancelled', async () => {
    const engine = new FakeEngine();
    await engine.load({ device: 'auto' });
    const pending = engine.synthesize({ text: 'one two', lang: 'en', voice: 'af_heart', speed: 1 });
    engine.cancel();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
  });
});
