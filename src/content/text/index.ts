/**
 * Public surface of the content-script text pipeline.
 *
 * The modules under this directory are pure (no chrome APIs, no audio, no player) so they are
 * unit-testable; `src/content/index.ts` owns the messaging glue.
 */

export { extract, extractAppendedElements } from './extract';
export { detectMainContent, MIN_MAIN_CONTENT_CHARS } from './readability';
export {
  detectPageLanguage,
  detectTextLanguage,
  resolveBlockLanguage,
  type BlockLanguageInfo,
  type BlockLanguageSource,
} from './language';
export { LiveDomContext, commonAncestorOfTextNodes, textSlicesInRange } from './dom';
export {
  collectWordSet,
  countWords,
  normalizePlainText,
  normalizeSlices,
  type NormalizeOptions,
} from './normalize';
export {
  segmentSentences,
  MIN_SENTENCE_CHARS,
  SOFT_MAX_SENTENCE_CHARS,
  HARD_MAX_SENTENCE_CHARS,
  type SentenceSlice,
} from './segment';
export { SegmentMap } from './segment-map';
export type {
  Block,
  BlockKind,
  DetectedLang,
  ExtractMode,
  ExtractOptions,
  Extraction,
  LanguageSource,
  PageLanguageInfo,
  Sentence,
  SegmentMapLike,
  TextLanguageResult,
  TextSegment,
} from './types';
