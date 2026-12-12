/**
 * Data types for the content-script text pipeline.
 *
 * A `Block` is the smallest navigable unit (paragraph, heading, list item, ...). A `Sentence` is a
 * slice of one block's normalized text. Both offsets (`Sentence.start` / `Sentence.end`) refer to
 * the block's normalized text, never to raw DOM offsets. `SegmentMap` translates those offsets
 * back to live DOM `Range`s.
 */

import type { Lang } from '../../shared/languages';
import type { SentenceKind } from '../../shared/messages';

export type ExtractMode = 'main' | 'wholePage' | 'selection';

/** Visually distinct block kinds; the controller pauses after headings and paragraphs (PB-5). */
export type BlockKind = SentenceKind;

/** The three outcomes of the language scorer. `other` means "not English or Spanish". */
export type DetectedLang = Lang | 'other';

export type LanguageSource = 'attribute' | 'text' | 'fallback';

export interface TextLanguageResult {
  lang: DetectedLang;
  /** 0 (no signal) .. 1 (very confident). */
  confidence: number;
  /** Weighted stopword / signal scores, exposed for diagnostics and tests. */
  scores: { en: number; es: number };
  words: number;
}

export interface PageLanguageInfo {
  /** Language used for reading. Always supported; unsupported pages read as English (LG-4). */
  lang: Lang;
  /** Best guess before the supported-language fallback. */
  detected: DetectedLang;
  confidence: number;
  source: LanguageSource;
  /** Raw `<html lang>` value, when present. */
  tag: string | null;
  /** True when the page appears to be in a language other than English or Spanish (LG-4). */
  unsupported: boolean;
}

/**
 * A run of characters where normalized block text maps 1:1 to a live text node substring:
 * `blockText[textStart + k] === node.data[nodeStart + k]` for `0 <= k < length`.
 *
 * Soft hyphens, zero-width characters and hyphenated line breaks leave gaps between segments;
 * collapsed whitespace runs are represented by the single space segment at the start of the run.
 */
export interface TextSegment {
  /** Offset of the first character in the block's normalized text. */
  textStart: number;
  /** Offset of the first source character in the live text node. */
  nodeStart: number;
  length: number;
  node: Text;
}

export interface Block {
  /** Stable within one extraction: `b0`, `b1`, ... */
  id: string;
  kind: BlockKind;
  /** 1..6 for headings, undefined otherwise. */
  headingLevel?: number;
  /** Live block-level element the block was built from. */
  element: Element;
  /** Normalized text: whitespace collapsed, soft hyphens removed, line-break hyphenation joined. */
  text: string;
  /** Mapping from `text` back to live text nodes. */
  segments: TextSegment[];
  /** Language of the block (may differ from the page, LG-2). */
  lang: Lang;
  /** Nearest `lang` attribute that applied to the block, if any. */
  langTag: string | null;
  /** True when the block's own `lang` tag is unsupported, so the page language was used. */
  langUnsupported: boolean;
}

export interface Sentence {
  /** Stable within one extraction: `s0`, `s1`, ... */
  id: string;
  blockId: string;
  /** Index into `Extraction.blocks`. */
  blockIndex: number;
  kind: BlockKind;
  text: string;
  lang: Lang;
  /** True for the first sentence of its block. */
  blockStart: boolean;
  /** Offsets into `blocks[blockIndex].text`. */
  start: number;
  end: number;
}

export interface Extraction {
  mode: ExtractMode;
  /**
   * True when main-content detection found nothing usable (or every candidate block was filtered
   * out). The UI should offer "Read whole page" and "Select text to read" (EX-5).
   */
  noMainContent: boolean;
  /** Live root of the main content (lowest common ancestor of its text nodes), or null. */
  root: Element | null;
  title: string | null;
  /** Page language chosen for reading (after fallbacks). */
  lang: Lang;
  language: PageLanguageInfo;
  blocks: Block[];
  sentences: Sentence[];
  /** DOM translation layer for highlighting, seek and selection start. */
  segmentMap: SegmentMapLike;
  /** Total normalized characters across all blocks. */
  textLength: number;
  /** Whitespace-delimited word count across all blocks. */
  wordCount: number;
}

/** Structural API of `SegmentMap`, declared here to keep the data types dependency-free. */
export interface SegmentMapLike {
  readonly sentences: readonly Sentence[];
  rangeFor(sentenceId: string, charStart?: number, charEnd?: number): Range | null;
  locate(node: Node, offset: number): { sentenceId: string; charOffset: number } | null;
  /** First sentence a live selection intersects, so a boundary start node cannot hide it. */
  locateRange(range: Range): { sentenceId: string; charOffset: number } | null;
  revalidate(sentenceId: string): boolean;
  getSentence(sentenceId: string): Sentence | undefined;
  blockOf(sentenceId: string): Block | undefined;
  /** Adds blocks/sentences of newly appended content without touching existing ones. */
  append?(blocks: Block[], sentences: Sentence[]): void;
}

export interface ExtractOptions {
  /** Defaults to `main`. */
  mode?: ExtractMode;
  /**
   * Selection used by `mode: 'selection'` (and ignored otherwise). Defaults to the document's
   * current selection. Accepts a live `Range` or `Selection` for tests and future callers.
   */
  selection?: Range | Selection | null;
}
