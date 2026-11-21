/**
 * Text → phonemes with word alignment, shared by the English and Spanish front-ends.
 *
 * The problem this solves: the model needs a phoneme string, the highlighter needs to know which
 * source word each phoneme (and therefore each model token) came from, and the UI needs the
 * character span of every spoken word in the *original* sentence. Text normalization (numbers,
 * currency, abbreviations, URLs) changes words, so every expansion stays attached to the span of
 * the source token that produced it.
 *
 * Pipeline:
 *   1. `scanTokens` splits the original text into word tokens (with source spans) and separators,
 *      using an ordered list of language-specific rules. Each word rule returns the words it is
 *      spoken as ("1995" → ["19", "95"], "$5" → ["5", "dollar"]).
 *   2. `buildNormalizedText` produces the text handed to the phonemizer plus, for every spoken
 *      word, its offset in that text and the index of the source word.
 *   3. `splitPunctuationChunks` cuts the normalized text into punctuation-delimited chunks, the
 *      same way kokoro-js does before calling the phonemizer.
 *   4. `phonemizeNormalized` phonemizes each chunk, aligns phoneme words to spoken words (falling
 *      back to word-by-word phonemization when the counts disagree) and returns the phoneme string
 *      with a per-code-point map back to source words.
 */

export interface WordSpan {
  /** Inclusive offset into the original sentence text. */
  charStart: number;
  /** Exclusive offset into the original sentence text. */
  charEnd: number;
}

export interface Phonemes {
  /** Phoneme string (IPA, punctuation and single spaces between words). */
  phonemes: string;
  /**
   * For each Unicode code point of `phonemes`, the index of the source word it came from, or -1
   * for punctuation and whitespace. Length equals `Array.from(phonemes).length`.
   */
  charToWord: number[];
  /** Character span of each source word index, in the original sentence text. */
  words: WordSpan[];
}

/** A rule either produces a spoken word or drops the match (emoji). */
export type ScanRuleKind = 'word' | 'drop';

export interface ScanRule {
  /** Sticky regex. It is matched at the current position only. */
  re: RegExp;
  kind: ScanRuleKind;
  /** Spoken form of the matched token. Empty array means "say nothing". */
  expand?: (raw: string) => readonly string[];
}

export type ScanTokenKind = 'word' | 'sep' | 'drop';

export interface ScanToken {
  kind: ScanTokenKind;
  text: string;
  /** Offset of the token in the original text. */
  start: number;
  end: number;
  /** Spoken words for `kind: 'word'` tokens. */
  spoken?: readonly string[];
}

function codePointLength(text: string, index: number): number {
  const code = text.codePointAt(index);
  return code !== undefined && code > 0xffff ? 2 : 1;
}

/**
 * Splits `text` into word tokens and separators. Rules are tried in order at each position; the
 * first sticky match wins. Unmatched characters become separator tokens (merged runs).
 */
export function scanTokens(text: string, rules: readonly ScanRule[]): ScanToken[] {
  const tokens: ScanToken[] = [];
  let index = 0;
  let separatorStart = -1;

  const flushSeparator = (end: number): void => {
    if (separatorStart >= 0) {
      tokens.push({ kind: 'sep', text: text.slice(separatorStart, end), start: separatorStart, end });
      separatorStart = -1;
    }
  };

  while (index < text.length) {
    let matched = false;
    for (const rule of rules) {
      rule.re.lastIndex = index;
      const match = rule.re.exec(text);
      if (match === null || match.index !== index || match[0].length === 0) continue;
      flushSeparator(index);
      const raw = match[0];
      const end = index + raw.length;
      if (rule.kind === 'word') {
        const spoken = rule.expand?.(raw) ?? [raw];
        tokens.push({ kind: 'word', text: raw, start: index, end, spoken });
      } else {
        tokens.push({ kind: 'drop', text: raw, start: index, end });
      }
      index = end;
      matched = true;
      break;
    }
    if (matched) continue;
    if (separatorStart < 0) separatorStart = index;
    index += codePointLength(text, index);
  }
  flushSeparator(text.length);
  return tokens;
}

export interface WordRef {
  /** Offset of this spoken word in `NormalizedText.text`. */
  start: number;
  end: number;
  /** Index into `NormalizedText.words`. */
  word: number;
  text: string;
}

export interface NormalizedText {
  text: string;
  words: WordSpan[];
  refs: WordRef[];
}

/**
 * Builds the phonemizer input from scanned tokens. `normalizeSeparator` maps punctuation and
 * whitespace the way kokoro-js does before phonemization; expansions are always separated by a
 * single space, separators keep their (normalized) shape.
 */
export function buildNormalizedText(
  tokens: readonly ScanToken[],
  normalizeSeparator: (separator: string) => string = (separator) => separator,
): NormalizedText {
  let text = '';
  const words: WordSpan[] = [];
  const refs: WordRef[] = [];

  // Appends text, collapsing whitespace runs to one space so offsets stay simple to reason about.
  const append = (part: string): void => {
    if (part.length === 0) return;
    if (/^\s/.test(part) && (text.length === 0 || /\s$/.test(text))) {
      part = part.replace(/^\s+/, '');
    }
    text += part;
  };

  for (const token of tokens) {
    if (token.kind === 'sep') {
      append(normalizeSeparator(token.text));
      continue;
    }
    if (token.kind === 'drop') {
      // A dropped pictograph still separates its neighbours but adds no punctuation.
      append(' ');
      continue;
    }
    const spoken = token.spoken ?? [];
    if (spoken.length === 0) {
      append(' ');
      continue;
    }
    const word = words.length;
    words.push({ charStart: token.start, charEnd: token.end });
    for (const [i, part] of spoken.entries()) {
      if (i > 0) append(' ');
      const start = text.length;
      text += part;
      refs.push({ start, end: text.length, word, text: part });
    }
  }
  return { text, words, refs };
}

/** Punctuation kokoro-js keeps out of the phonemizer and copies into the phoneme string. */
export const PHONEME_PUNCTUATION = ';:,.!?¡¿—…"«»“”(){}[]';

function escapePattern(chars: string): string {
  return chars.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Same shape as kokoro-js: runs of punctuation with any surrounding whitespace. */
export const PUNCTUATION_RUN = new RegExp(`(\\s*[${escapePattern(PHONEME_PUNCTUATION)}]+\\s*)+`, 'g');

export interface TextChunk {
  text: string;
  punctuation: boolean;
  start: number;
  end: number;
  refs: WordRef[];
}

/** Splits normalized text into phonemizable text runs and punctuation runs. */
export function splitPunctuationChunks(normalized: NormalizedText): TextChunk[] {
  const chunks: TextChunk[] = [];
  let cursor = 0;
  const push = (start: number, end: number, punctuation: boolean): void => {
    if (end <= start) return;
    const refs = punctuation
      ? []
      : normalized.refs.filter((ref) => ref.start >= start && ref.end <= end);
    chunks.push({ text: normalized.text.slice(start, end), punctuation, start, end, refs });
  };
  for (const match of normalized.text.matchAll(PUNCTUATION_RUN)) {
    const start = match.index;
    const end = start + match[0].length;
    push(cursor, start, false);
    push(start, end, true);
    cursor = end;
  }
  push(cursor, normalized.text.length, false);
  return chunks;
}

/** Joins phonemizer output lines and collapses whitespace; empty strings are dropped. */
export function joinPhonemeLines(lines: readonly string[]): string {
  return lines
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Mutable phoneme builder that keeps the code-point → word map in sync. */
export class PhonemeBuilder {
  private readonly chars: { ch: string; word: number }[] = [];

  push(text: string, word: number): void {
    for (const ch of Array.from(text)) {
      this.chars.push({ ch, word: /\s/.test(ch) ? -1 : word });
    }
  }

  /** Pushes phonemized text, mapping every non-space character to `word`. */
  pushPhonemes(text: string, word: number): void {
    this.push(text, word);
  }

  build(): Phonemes {
    const chars = collapseWhitespace(this.chars);
    let phonemes = '';
    const charToWord: number[] = [];
    for (const { ch, word } of chars) {
      phonemes += ch;
      charToWord.push(word);
    }
    return { phonemes, charToWord, words: [] };
  }
}

function collapseWhitespace(chars: readonly { ch: string; word: number }[]): { ch: string; word: number }[] {
  const out: { ch: string; word: number }[] = [];
  let pendingSpace = false;
  for (const entry of chars) {
    if (/\s/.test(entry.ch)) {
      pendingSpace = out.length > 0;
      continue;
    }
    if (pendingSpace) {
      out.push({ ch: ' ', word: -1 });
      pendingSpace = false;
    }
    out.push(entry);
  }
  return out;
}

export interface PhonemizeOptions {
  /** Phonemizes one chunk of text; returns one string per clause/sentence. */
  phonemize: (text: string) => Promise<string[]>;
}

function phonemeWordCount(text: string): number {
  let count = 0;
  const pattern = /\S+/g;
  while (pattern.exec(text) !== null) count += 1;
  return count;
}

/**
 * Phonemizes every chunk and aligns phoneme words to spoken words. When the chunk's phoneme word
 * count matches the number of spoken words it is aligned by whitespace; otherwise each spoken word
 * is phonemized on its own (cross-word effects are lost, but the alignment stays correct).
 */
export async function phonemizeNormalized(
  normalized: NormalizedText,
  options: PhonemizeOptions,
): Promise<Phonemes> {
  const builder = new PhonemeBuilder();
  for (const chunk of splitPunctuationChunks(normalized)) {
    if (chunk.punctuation) {
      builder.push(chunk.text, -1);
      continue;
    }
    const spokenWords = chunk.refs;
    if (spokenWords.length === 0) {
      const text = joinPhonemeLines(await options.phonemize(chunk.text));
      builder.push(text, -1);
      continue;
    }

    const whole = joinPhonemeLines(await options.phonemize(chunk.text));
    if (phonemeWordCount(whole) === spokenWords.length) {
      let index = 0;
      let cursor = 0;
      const pattern = /\S+/g;
      let match = pattern.exec(whole);
      while (match !== null) {
        builder.push(whole.slice(cursor, match.index), -1);
        const ref = spokenWords[index];
        builder.pushPhonemes(match[0], ref === undefined ? -1 : ref.word);
        index += 1;
        cursor = match.index + match[0].length;
        match = pattern.exec(whole);
      }
      builder.push(whole.slice(cursor), -1);
      continue;
    }

    for (const [i, ref] of spokenWords.entries()) {
      if (i > 0) builder.push(' ', -1);
      const wordPhonemes = joinPhonemeLines(await options.phonemize(ref.text));
      builder.pushPhonemes(wordPhonemes, ref.word);
    }
  }
  const built = builder.build();
  return { ...built, words: normalized.words };
}

/**
 * Replaces a code-point sequence in a phoneme result, keeping the word map. The replacement takes
 * the word index of the first matched character that is not whitespace.
 */
export function replacePhonemes(result: Phonemes, find: string, replacement: string): Phonemes {
  const findChars = Array.from(find);
  const replacementChars = Array.from(replacement);
  const chars = Array.from(result.phonemes);
  const outChars: string[] = [];
  const outMap: number[] = [];
  let index = 0;
  while (index < chars.length) {
    let matches = true;
    for (let offset = 0; offset < findChars.length; offset += 1) {
      if (chars[index + offset] !== findChars[offset]) {
        matches = false;
        break;
      }
    }
    if (!matches || findChars.length === 0) {
      outChars.push(chars[index] as string);
      outMap.push(result.charToWord[index] ?? -1);
      index += 1;
      continue;
    }
    let word = -1;
    for (let offset = 0; offset < findChars.length; offset += 1) {
      const candidate = result.charToWord[index + offset] ?? -1;
      if (!/\s/.test(findChars[offset] as string) && candidate >= 0) {
        word = candidate;
        break;
      }
    }
    for (const ch of replacementChars) {
      outChars.push(ch);
      outMap.push(/\s/.test(ch) ? -1 : word);
    }
    index += findChars.length;
  }
  return { phonemes: outChars.join(''), charToWord: outMap, words: result.words };
}

/** Replaces every occurrence of one code point (e.g. `ʲ` → `j`). */
export function replacePhonemeChar(result: Phonemes, find: string, replacement: string): Phonemes {
  return replacePhonemes(result, find, replacement);
}

/**
 * Applies a regex replacement that preserves the word map. Replacement characters inherit the word
 * of the first non-space character of the match.
 */
export function replacePhonemesPattern(
  result: Phonemes,
  pattern: RegExp,
  replacement: (match: string) => string,
): Phonemes {
  const chars = Array.from(result.phonemes);
  // Map UTF-16 offsets to code-point indexes.
  const offsets: number[] = [];
  let offset = 0;
  for (const ch of chars) {
    offsets.push(offset);
    offset += ch.length;
  }
  const outChars: string[] = [];
  const outMap: number[] = [];
  let cursor = 0;
  for (const match of result.phonemes.matchAll(pattern)) {
    const start = match.index;
    const end = start + match[0].length;
    const firstCodePoint = offsets.indexOf(start);
    const lastCodePoint = end === result.phonemes.length ? chars.length : offsets.indexOf(end);
    if (firstCodePoint < 0 || lastCodePoint < 0) continue;
    for (let i = cursor; i < firstCodePoint; i += 1) {
      outChars.push(chars[i] as string);
      outMap.push(result.charToWord[i] ?? -1);
    }
    let word = -1;
    for (let i = firstCodePoint; i < lastCodePoint; i += 1) {
      const candidate = result.charToWord[i] ?? -1;
      if (candidate >= 0 && !/\s/.test(chars[i] as string)) {
        word = candidate;
        break;
      }
    }
    for (const ch of Array.from(replacement(match[0]))) {
      outChars.push(ch);
      outMap.push(/\s/.test(ch) ? -1 : word);
    }
    cursor = lastCodePoint;
  }
  for (let i = cursor; i < chars.length; i += 1) {
    outChars.push(chars[i] as string);
    outMap.push(result.charToWord[i] ?? -1);
  }
  return { phonemes: outChars.join(''), charToWord: outMap, words: result.words };
}
