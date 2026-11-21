import { describe, expect, it } from 'vitest';
import { GpuFailure, KokoroEngine, assertVoiceForLang } from '../src/engine/kokoro';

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
});
