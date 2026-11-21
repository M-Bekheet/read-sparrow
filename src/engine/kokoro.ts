/**
 * Kokoro-82M engine — placeholder.
 *
 * A later task fills this in with `@huggingface/transformers` (StyleTextToSpeech2Model +
 * AutoTokenizer), the English phonemizer pipeline, the rule-based Spanish G2P and duration-based
 * word timings. Until then the worker answers `load` with a clear error so the UI path for
 * "engine failed" is exercised end-to-end in the real (non-fake) build.
 */

import type { EngineErrorCode, LoadOptions, SynthesisResult, SynthesizeRequest, TtsEngine } from './types';

function notImplemented(): Error & { code: EngineErrorCode } {
  return Object.assign(new Error('Kokoro engine not implemented yet'), {
    code: 'not-implemented' as EngineErrorCode,
  });
}

export class KokoroEngine implements TtsEngine {
  readonly kind = 'kokoro';

  async load(_options: LoadOptions): Promise<void> {
    throw notImplemented();
  }

  async synthesize(_request: SynthesizeRequest): Promise<SynthesisResult> {
    throw notImplemented();
  }

  cancel(): void {
    // Nothing in flight.
  }
}
