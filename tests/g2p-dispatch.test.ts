import { describe, expect, it } from 'vitest';
import { phonemizeText } from '../src/engine/g2p';
import { vocabFromTokenizerJson } from '../src/engine/tokenize';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const vocab = vocabFromTokenizerJson(
  JSON.parse(readFileSync(resolve(__dirname, '../src/engine/__fixtures__/kokoro-tokenizer.json'), 'utf8')),
);

describe('phonemizeText', () => {
  it('dispatches Spanish and English', async () => {
    const spanish = await phonemizeText('El niño come manzanas.', 'es', 'ef_dora');
    expect(spanish.phonemes).toContain('nˈiɲo');
    expect(spanish.words).toHaveLength(4);
    const english = await phonemizeText('The child eats apples.', 'en', 'af_heart');
    expect(english.phonemes).toContain('tʃ');
    expect(english.words).toHaveLength(4);
  });

  it('only emits symbols the Kokoro vocabulary knows (except unsupported punctuation)', async () => {
    const spanish = await phonemizeText(
      '¡Hola! El pingüino comió 25 piñas. ¿Qué tal? El zorro corrió hacia la ciudad.',
      'es',
      'ef_dora',
    );
    const english = await phonemizeText(
      'Hello! The quick brown fox jumped over a lazy dog, and Dr. Smith paid $5.99.',
      'en',
      'af_heart',
    );
    for (const result of [spanish, english]) {
      const unknown = [...new Set(Array.from(result.phonemes).filter((char) => !vocab.byChar.has(char)))];
      expect(unknown.filter((char) => !/[\s¡¿]/.test(char))).toEqual([]);
    }
  });
});
