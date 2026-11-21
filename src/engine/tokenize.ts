/**
 * Phoneme text → model `input_ids`.
 *
 * Kokoro's tokenizer is a character-level vocabulary (115 entries, ids are not contiguous) with a
 * pad token (id 0) prepended and appended. We build the ids ourselves instead of calling the
 * tokenizer on the string so that every token keeps its word index:
 *
 *   input_ids  = [PAD, ...phoneme ids, PAD]
 *   tokenWords = [-1,  ...word index, -1]
 *
 * The model accepts at most 510 phoneme tokens per call (plus the two pads, matching the
 * tokenizer's 512-token limit), so longer inputs are split at word boundaries — preferring a
 * boundary after punctuation — and the model is called once per part.
 */

export const PAD_ID = 0;
export const MAX_PHONEME_TOKENS = 510;

export interface Vocab {
  /** Phoneme character → token id. */
  byChar: Map<string, number>;
}

export interface TokenChunk {
  /** `[PAD, ...ids, PAD]` — ready for the model. */
  inputIds: number[];
  /** Word index per input id, -1 for pads, spaces and punctuation. */
  tokenWords: number[];
}

/** Punctuation ids in the Kokoro vocabulary (used to prefer punctuation-aware splits). */
const PUNCTUATION = new Set(Array.from(';:,.!?¡¿—…"«»“”(){}[]'));

/**
 * Reads `model.vocab` out of a Hugging Face `tokenizer.json`. Returns an empty vocab for malformed
 * input so a corrupted cache entry fails later with a clear "no tokens" error instead of throwing
 * somewhere unrelated.
 */
export function vocabFromTokenizerJson(json: unknown): Vocab {
  const byChar = new Map<string, number>();
  const model = (json as { model?: { vocab?: unknown } } | null)?.model;
  const vocab = model?.vocab;
  if (typeof vocab === 'object' && vocab !== null) {
    for (const [char, id] of Object.entries(vocab)) {
      if (typeof id === 'number' && Number.isInteger(id) && id >= 0) {
        byChar.set(char, id);
      }
    }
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
      inputIds: [PAD_ID, ...ids.slice(start, end), PAD_ID],
      tokenWords: [-1, ...words.slice(start, end), -1],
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
