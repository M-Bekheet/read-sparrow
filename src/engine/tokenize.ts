/**
 * Phoneme text → model `input_ids`.
 *
 * Kitten's vocabulary is character-level (`kitten-vocab.ts`). We build the ids ourselves instead of
 * running a tokenizer on the string so that every token keeps its word index. Following the vendor
 * recipe (kittenml `kittentts2_tiny`), each model call gets:
 *
 *   input_ids  = [PAD, ...phoneme ids, END, PAD]
 *   tokenWords = [-1,  ...word index,  -1,  -1]
 *
 * Long inputs are split at word boundaries — preferring a boundary after punctuation — into parts of
 * at most 350 phoneme tokens (the vendor's limit, the 90th percentile of the training utterances),
 * and the model is called once per part.
 */

import { KITTEN_VOCAB } from './kitten-vocab';

export const PAD_ID = 0;
/** `…`: the token the vendor appends before the final pad. */
export const END_ID = 10;
export const MAX_PHONEME_TOKENS = 350;

export interface Vocab {
  /** Phoneme character → token id. */
  byChar: Map<string, number>;
}

export interface TokenChunk {
  /** `[PAD, ...ids, END, PAD]` — ready for the model. */
  inputIds: number[];
  /** Word index per input id, -1 for pads, the end token, spaces and punctuation. */
  tokenWords: number[];
}

/** Punctuation characters (used to prefer punctuation-aware splits). */
const PUNCTUATION = new Set(Array.from(';:,.!?¡¿—…"«»“”(){}[]'));

/**
 * Kitten's vocabulary. Parentheses are read as commas, as the vendor does: the training data had
 * them only as pauses.
 */
export function kittenVocab(): Vocab {
  const byChar = new Map<string, number>(KITTEN_VOCAB);
  const comma = byChar.get(',');
  if (comma !== undefined) {
    byChar.set('(', comma);
    byChar.set(')', comma);
  }
  return { byChar };
}

/**
 * Maps phonemes to ids, dropping characters the vocabulary does not know (combining marks and
 * stray symbols from the phonemizer) while keeping the word map consistent.
 */
export function tokenizePhonemes(
  phonemes: string,
  charToWord: readonly number[],
  vocab: Vocab,
): { ids: number[]; words: number[] } {
  const ids: number[] = [];
  const words: number[] = [];
  const chars = Array.from(phonemes);
  for (const [index, char] of chars.entries()) {
    const id = vocab.byChar.get(char);
    if (id === undefined) continue;
    ids.push(id);
    words.push(charToWord[index] ?? -1);
  }
  return { ids, words };
}

/** Characters of `phonemes` the vocabulary cannot represent (they would be dropped silently). */
export function unknownPhonemes(phonemes: string, vocab: Vocab): string[] {
  return [...new Set(Array.from(phonemes).filter((char) => !vocab.byChar.has(char)))];
}

function isWordBoundary(words: readonly number[], index: number): boolean {
  if (index <= 0 || index >= words.length) return false;
  const previous = words[index - 1] ?? -1;
  const next = words[index] ?? -1;
  // A new word starts here (spaces and punctuation between words map to -1, so any change works).
  return next !== previous;
}

function punctuationIds(vocab: Vocab): Set<number> {
  const ids = new Set<number>();
  for (const [char, id] of vocab.byChar) {
    if (PUNCTUATION.has(char)) ids.add(id);
  }
  return ids;
}

/**
 * Splits a token sequence into model-sized parts at word boundaries. A part never exceeds
 * `maxTokens` phoneme tokens; a single word longer than that is split hard.
 */
export function splitTokens(
  ids: readonly number[],
  words: readonly number[],
  vocab: Vocab,
  maxTokens: number = MAX_PHONEME_TOKENS,
): TokenChunk[] {
  const chunks: TokenChunk[] = [];
  const punctuation = punctuationIds(vocab);
  let start = 0;
  while (start < ids.length) {
    let end = Math.min(start + maxTokens, ids.length);
    if (end < ids.length) {
      let punctuationCut = -1;
      let wordCut = -1;
      for (let index = end; index > start + 1; index -= 1) {
        if (!isWordBoundary(words, index)) continue;
        const previousId = ids[index - 1];
        if (previousId !== undefined && punctuation.has(previousId)) {
          punctuationCut = index;
          break;
        }
        if (wordCut < 0) wordCut = index;
      }
      const cut = punctuationCut >= 0 ? punctuationCut : wordCut;
      if (cut > start) end = cut;
    }
    chunks.push({
      inputIds: [PAD_ID, ...ids.slice(start, end), END_ID, PAD_ID],
      tokenWords: [-1, ...words.slice(start, end), -1, -1],
    });
    start = end;
  }
  return chunks;
}

/** Convenience composition used by the engine and tests. */
export function buildTokenChunks(
  phonemes: string,
  charToWord: readonly number[],
  vocab: Vocab,
  maxTokens: number = MAX_PHONEME_TOKENS,
): TokenChunk[] {
  const { ids, words } = tokenizePhonemes(phonemes, charToWord, vocab);
  return splitTokens(ids, words, vocab, maxTokens);
}
