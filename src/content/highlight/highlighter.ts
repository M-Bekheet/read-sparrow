/**
 * CSS Custom Highlight API renderer for the current sentence and word (HL-1, HL-2, HL-5, EX-7).
 *
 * Two `Highlight` objects live for the whole session and are re-filled on every position message;
 * no DOM node, range list or stylesheet is recreated per word. The only style work happens when
 * the sentence changes: the palette is sampled from the block's live background and, if it
 * differs from the current one, the already-adopted stylesheet's rules are replaced.
 */

import type { SegmentMapLike } from '../text/types';
import type { HighlightStyle } from '../../shared/settings';
import {
  LIGHT_BACKGROUND,
  DARK_BACKGROUND,
  backgroundColorBehind,
  chooseHighlightPalette,
  parseCssColor,
  schemeForBackground,
  type HighlightPalette,
  type Rgb,
} from './color';
import { DirtySentences } from './dirty';
import {
  SENTENCE_HIGHLIGHT,
  WORD_ESTIMATED_HIGHLIGHT,
  WORD_HIGHLIGHT,
  adoptDocumentStyles,
  highlightStyles,
  type AdoptedStyles,
} from './styles';

export interface HighlightPosition {
  sentenceId: string;
  charStart: number;
  charEnd: number;
  /** True when word timing is estimated: underline only, no fill (HL-2). */
  estimated: boolean;
}

export type HighlightResult =
  | { status: 'ok'; range: Range }
  | { status: 'skipped'; sentenceId: string };

export interface HighlighterOptions {
  document: Document;
  segmentMap: SegmentMapLike;
  /** Called when the sentence can neither be found nor revalidated (EX-7 / AC-HL-6). */
  onSkip: (sentenceId: string) => void;
  /** Mutation root: the extracted content, or `document.body` when the extraction has no root. */
  root?: Element | null;
  prefersDark?: () => boolean;
  /** Test seam; defaults to `CSS.highlights` + `new Highlight()`. */
  highlightApi?: HighlightApi | null;
  /** Word + sentence (default), sentence only, or nothing painted. */
  style?: HighlightStyle;
  /** Base highlight color (`#rrggbb`, Settings); omitted means the default violet. */
  color?: string;
}

type HighlightCtor = new (...ranges: Range[]) => Highlight;

/**
 * The two browser globals the highlighter needs. Injectable so unit tests (happy-dom has no
 * Custom Highlight API) can supply a registry without touching global state.
 */
export interface HighlightApi {
  registry: HighlightRegistry;
  createHighlight: () => Highlight;
}

function defaultHighlightApi(document: Document): HighlightApi | null {
  const registry = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS?.highlights;
  const fromGlobal = (globalThis as { Highlight?: HighlightCtor }).Highlight;
  const fromWindow = (document.defaultView as { Highlight?: HighlightCtor } | null)?.Highlight;
  const Ctor = typeof fromGlobal === 'function' ? fromGlobal : fromWindow;
  if (registry === undefined || typeof Ctor !== 'function') return null;
  return { registry, createHighlight: () => new Ctor() };
}

function mutationObserverCtor(document: Document): typeof MutationObserver | null {
  const fromWindow = (document.defaultView as { MutationObserver?: typeof MutationObserver } | null)
    ?.MutationObserver;
  const candidate = fromWindow ?? (globalThis as { MutationObserver?: typeof MutationObserver }).MutationObserver;
  return typeof candidate === 'function' ? candidate : null;
}

export class Highlighter {
  private readonly document: Document;
  private readonly segmentMap: SegmentMapLike;
  private readonly onSkip: (sentenceId: string) => void;
  private readonly prefersDark: () => boolean;
  private readonly root: Element | null;
  private readonly api: HighlightApi | null;

  private sheet: AdoptedStyles | null = null;
  private registry: HighlightRegistry | null = null;
  private sentenceHighlight: Highlight | null = null;
  private wordHighlight: Highlight | null = null;
  private wordRegisteredAs: string | null = null;
  private observer: MutationObserver | null = null;
  private dirty: DirtySentences;
  private currentSentenceId: string | null = null;
  private currentCss: string | null = null;
  /** Persistent ranges: their boundaries are updated instead of allocating on every word. */
  private sentenceRange: Range | null = null;
  private wordRange: Range | null = null;
  private cssByElement = new WeakMap<Element, string>();
  private base: Rgb | null = null;
  private fallbackCss: string | null = null;
  private active = false;
  private style: HighlightStyle = 'word';

  constructor(options: HighlighterOptions) {
    this.style = options.style ?? 'word';
    this.base = baseColor(options.color);
    this.document = options.document;
    this.segmentMap = options.segmentMap;
    this.onSkip = options.onSkip;
    this.prefersDark = options.prefersDark ?? (() => false);
    this.root = options.root ?? options.document.body;
    this.api =
      options.highlightApi === undefined ? defaultHighlightApi(this.document) : options.highlightApi;
    this.dirty = new DirtySentences(this.sentencesByBlock(), this.root);
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    const initialCss = this.defaultPaletteCss();
    this.currentCss = initialCss;
    this.sheet = adoptDocumentStyles(this.document, initialCss);

    this.registry = this.api?.registry ?? null;
    if (this.api !== null) {
      this.sentenceHighlight = this.api.createHighlight();
      this.wordHighlight = this.api.createHighlight();
      this.registry?.set(SENTENCE_HIGHLIGHT, this.sentenceHighlight);
      this.registry?.set(WORD_HIGHLIGHT, this.wordHighlight);
      this.wordRegisteredAs = WORD_HIGHLIGHT;
    }

    const Observer = mutationObserverCtor(this.document);
    const target = this.root ?? null;
    if (Observer !== null && target !== null) {
      this.observer = new Observer((records) => {
        if (records.length > 40) {
          this.dirty.markAll();
          return;
        }
        for (const record of records) this.dirty.mark(record.target);
      });
      this.observer.observe(target, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    }
  }

  /**
   * Paints the sentence and (when available) the word. Returns the sentence range so the caller
   * can take the single `getBoundingClientRect()` needed for auto-scroll.
   */
  setPosition(position: HighlightPosition): HighlightResult {
    if (!this.active) return { status: 'skipped', sentenceId: position.sentenceId };

    const sentenceRange = this.resolve(position.sentenceId, 0, undefined);
    if (sentenceRange === null) {
      this.clear();
      this.onSkip(position.sentenceId);
      return { status: 'skipped', sentenceId: position.sentenceId };
    }

    const wordRange =
      position.charEnd > position.charStart
        ? this.resolve(position.sentenceId, position.charStart, position.charEnd)
        : null;

    if (this.currentSentenceId !== position.sentenceId) {
      this.currentSentenceId = position.sentenceId;
      this.applyPalette(position.sentenceId);
    }

    const paintedSentence = this.copyInto('sentence', sentenceRange);
    const paintedWord = wordRange === null ? null : this.copyInto('word', wordRange);
    this.paint(paintedSentence, paintedWord, position.estimated);
    return { status: 'ok', range: paintedSentence };
  }

  /** Current `::highlight()` CSS, for tests and diagnostics. */
  get styles(): string | null {
    return this.currentCss;
  }

  /** Paints a clicked word immediately after a double-click seek (SK-3). */
  showOptimistic(range: Range): void {
    if (!this.active || this.style !== 'word') return;
    this.sentenceHighlight?.clear();
    if (this.wordHighlight !== null) {
      const target = this.copyInto('word', range);
      this.wordHighlight.clear();
      this.wordHighlight.add(target);
      this.registerWord(WORD_HIGHLIGHT);
    }
  }

  /** Applies the Settings highlight color live: drops the cached palettes and repaints now. */
  setColor(color: string): void {
    const next = baseColor(color);
    if (next?.r === this.base?.r && next?.g === this.base?.g && next?.b === this.base?.b) return;
    this.base = next;
    this.cssByElement = new WeakMap();
    this.fallbackCss = null;
    if (!this.active) return;
    if (this.currentSentenceId !== null) {
      this.applyPalette(this.currentSentenceId);
    } else {
      this.currentCss = this.defaultPaletteCss();
      this.sheet?.update(this.currentCss);
    }
  }

  /** Applies the Settings highlight style live; the next position repaints with it. */
  setStyle(style: HighlightStyle): void {
    if (style === this.style) return;
    this.style = style;
    if (style === 'off') {
      this.sentenceHighlight?.clear();
      this.wordHighlight?.clear();
    } else if (style === 'sentence') {
      this.wordHighlight?.clear();
    }
  }

  clear(): void {
    this.sentenceHighlight?.clear();
    this.wordHighlight?.clear();
    this.currentSentenceId = null;
  }

  destroy(): void {
    if (!this.active) return;
    this.active = false;
    this.observer?.disconnect();
    this.observer = null;
    this.sentenceHighlight?.clear();
    this.wordHighlight?.clear();
    this.registry?.delete(SENTENCE_HIGHLIGHT);
    this.registry?.delete(WORD_HIGHLIGHT);
    this.registry?.delete(WORD_ESTIMATED_HIGHLIGHT);
    this.sheet?.remove();
    this.sheet = null;
    this.sentenceHighlight = null;
    this.wordHighlight = null;
    this.wordRegisteredAs = null;
    this.currentSentenceId = null;
    this.sentenceRange = null;
    this.wordRange = null;
    this.dirty.clearAll();
  }

  // --- internals -----------------------------------------------------------------------------

  /** Reuses the persistent range (or creates it once) with the boundaries of `source`. */
  private copyInto(which: 'sentence' | 'word', source: Range): Range {
    let range = which === 'sentence' ? this.sentenceRange : this.wordRange;
    if (range === null) {
      range = this.document.createRange();
      if (which === 'sentence') this.sentenceRange = range;
      else this.wordRange = range;
    }
    range.setStart(source.startContainer, source.startOffset);
    range.setEnd(source.endContainer, source.endOffset);
    return range;
  }

  private sentencesByBlock(): Map<Element, string[]> {
    const map = new Map<Element, string[]>();
    for (const sentence of this.segmentMap.sentences) {
      const block = this.segmentMap.blockOf(sentence.id);
      if (block === undefined) continue;
      const list = map.get(block.element);
      if (list === undefined) map.set(block.element, [sentence.id]);
      else list.push(sentence.id);
    }
    return map;
  }

  private resolve(sentenceId: string, charStart: number, charEnd: number | undefined): Range | null {
    const isDirty = this.dirty.has(sentenceId);
    if (!isDirty) {
      const direct = this.segmentMap.rangeFor(sentenceId, charStart, charEnd);
      if (direct !== null) return direct;
    }
    // Either the page mutated near this sentence or the range is gone: one lazy revalidation,
    // then one more attempt. If that fails too the caller skips the sentence (EX-7).
    this.dirty.clear(sentenceId);
    if (!this.segmentMap.revalidate(sentenceId)) return null;
    return this.segmentMap.rangeFor(sentenceId, charStart, charEnd);
  }

  private paint(sentenceRange: Range, wordRange: Range | null, estimated: boolean): void {
    if (this.sentenceHighlight !== null) {
      this.sentenceHighlight.clear();
      if (this.style !== 'off') this.sentenceHighlight.add(sentenceRange);
    }
    if (this.wordHighlight !== null) {
      this.wordHighlight.clear();
      if (wordRange !== null && this.style === 'word') this.wordHighlight.add(wordRange);
      this.registerWord(estimated ? WORD_ESTIMATED_HIGHLIGHT : WORD_HIGHLIGHT);
    }
  }

  private registerWord(name: string): void {
    if (this.registry === null || this.wordHighlight === null) return;
    if (this.wordRegisteredAs === name) return;
    if (this.wordRegisteredAs !== null) this.registry.delete(this.wordRegisteredAs);
    this.registry.set(name, this.wordHighlight);
    this.wordRegisteredAs = name;
  }

  private applyPalette(sentenceId: string): void {
    const block = this.segmentMap.blockOf(sentenceId);
    const element = block?.element ?? this.root ?? this.document.body;
    let css: string | null = null;
    if (element !== null) {
      css = this.cssByElement.get(element) ?? null;
      if (css === null) {
        const prefersDark = this.prefersDark();
        const background = backgroundColorBehind(
          element,
          this.document,
          prefersDark ? DARK_BACKGROUND : LIGHT_BACKGROUND,
        );
        const scheme = schemeForBackground(background, prefersDark);
        const palette = chooseHighlightPalette(
          background ?? (scheme === 'dark' ? DARK_BACKGROUND : LIGHT_BACKGROUND),
          scheme,
          this.base,
        );
        css = highlightStyles(palette);
        this.cssByElement.set(element, css);
      }
    }
    const resolved = css ?? this.fallbackCss ?? this.defaultPaletteCss();
    if (resolved !== this.currentCss) {
      this.currentCss = resolved;
      this.sheet?.update(resolved);
    }
  }

  private defaultPaletteCss(): string {
    if (this.fallbackCss === null) {
      const scheme = this.prefersDark() ? 'dark' : 'light';
      const palette: HighlightPalette = chooseHighlightPalette(
        scheme === 'dark' ? DARK_BACKGROUND : LIGHT_BACKGROUND,
        scheme,
        this.base,
      );
      this.fallbackCss = highlightStyles(palette);
    }
    return this.fallbackCss;
  }
}

function baseColor(color: string | undefined): Rgb | null {
  const parsed = parseCssColor(color);
  return parsed === null ? null : { r: parsed.r, g: parsed.g, b: parsed.b };
}
