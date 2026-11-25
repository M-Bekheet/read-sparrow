import { describe, expect, it } from 'vitest';
import { phonemizeText } from '../src/engine/g2p';
import { kittenVocab, unknownPhonemes } from '../src/engine/tokenize';

const vocab = kittenVocab();

describe('phonemizeText', () => {
  it('dispatches Spanish and English', async () => {
    const spanish = await phonemizeText('El niño come manzanas.', 'es');
    expect(spanish.phonemes).toContain('nˈiɲo');
    expect(spanish.words).toHaveLength(4);
    const english = await phonemizeText('The child eats apples.', 'en');
    // misaki alphabet: the affricate is one symbol, the diphthong "aɪ" is "I".
    expect(english.phonemes).toContain('ʧˈIld');
    expect(english.words).toHaveLength(4);
  });

  it('only emits symbols the Kitten vocabulary knows (except inverted punctuation)', async () => {
    const spanish = await phonemizeText(
      '¡Hola! El pingüino comió 25 piñas. ¿Qué tal? El zorro corrió hacia la ciudad.',
      'es',
    );
    const english = await phonemizeText(
      'Hello! The quick brown fox jumped over a lazy dog, and Dr. Smith paid $5.99. ' +
        'The bird heard thirty-three girls; their journey through the theatre was rhythmic, ' +
        'isn’t it? Kevin, Diego and Margaret visited 1995’s exhibition in Zürich.',
      'en',
    );
    for (const result of [spanish, english]) {
      // A symbol outside the vocabulary would be dropped silently by the tokenizer ("bird" → "bd").
      expect(unknownPhonemes(result.phonemes, vocab).filter((char) => !/[¡¿]/.test(char))).toEqual([]);
    }
  });
});
