import { describe, expect, it } from 'vitest';
import { GpuFailure, KokoroEngine, assertVoiceForLang } from '../src/engine/kokoro';
import { createMemoryCache, modelBytes } from '../src/engine/download';

describe('KokoroEngine contract', () => {
  it('rejects voices that do not match the language', () => {
    expect(() => assertVoiceForLang('af_heart', 'es')).toThrowError(/af_heart/);
    expect(() => assertVoiceForLang('ef_dora', 'en')).toThrowError(/ef_dora/);
    expect(() => assertVoiceForLang('nope', 'en')).toThrowError(/Unknown voice/);
    expect(() => assertVoiceForLang('af_heart', 'en')).not.toThrow();
    expect(() => assertVoiceForLang('ef_dora', 'es')).not.toThrow();
  });

  it('fails with a typed error before the model is loaded', async () => {
    const engine = new KokoroEngine();
    await expect(
      engine.synthesize({ text: 'hola', lang: 'es', voice: 'ef_dora', speed: 1 }),
    ).rejects.toMatchObject({ code: 'load-failed' });
    expect(engine.device).toBe('none');
    await engine.dispose();
  });

  it('exposes a typed GPU failure for the controller to retry on WASM', () => {
    const failure = new GpuFailure('device lost');
    expect(failure.code).toBe('gpu-failure');
    expect(failure).toBeInstanceOf(Error);
  });

  it('never downloads a variant the user did not agree to (B2)', async () => {
    const engine = new KokoroEngine({ cache: createMemoryCache() });
    await expect(engine.load({ device: 'wasm' })).rejects.toMatchObject({
      code: 'download-required',
      variant: 'q8',
      neededBytes: modelBytes('q8'),
    });
    expect(engine.device).toBe('none');
  });
});
