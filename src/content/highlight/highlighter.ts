/**
 * CSS Custom Highlight API renderer for the current sentence and word (HL-1, HL-2, HL-5, EX-7).
 *
 * Two `Highlight` objects live for the whole session and are re-filled on every position message;
 * no DOM node, range list or stylesheet is recreated per word. The only style work happens when
 * the sentence changes: the palette is sampled from the block's live background and, if it
 * differs from the current one, the already-adopted stylesheet's rules are replaced.
 *
 * Text in a same-origin frame or an open shadow root (text/embedded.ts) needs more than the page's
 * registry and sheet: highlights are painted from the registry of the range's own document, so each
 * frame document gets its own "surface" (its window's `CSS.highlights` and `Highlight`, persistent
 * ranges from that document, the sheet adopted there), and `::highlight()` rules do not reach into
 * shadow trees, so the sheet is also adopted by each shadow root that holds highlighted text. Only
 * one surface shows highlights at a time. A page or component may replace its `adoptedStyleSheets`
 * array, so each paint checks that the sheet is still adopted there (and adopts it again).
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
  /** Test seam for same-origin frame documents; defaults to the frame window's API. */
  frameHighlightApi?: (document: Document) => HighlightApi | null;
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

/** A same-origin frame's own registry and `Highlight` (painting uses the range's document's registry). */
function windowHighlightApi(document: Document): HighlightApi | null {
  const view = document.defaultView as { CSS?: { highlights?: HighlightRegistry }; Highlight?: HighlightCtor } | null;
  const registry = view?.CSS?.highlights;
  const Ctor = view?.Highlight;
  if (registry === undefined || typeof Ctor !== 'function') return null;
  return { registry, createHighlight: () => new Ctor() };
}

/** Where highlights of one document are painted. */
interface Surface {
  document: Document;
  sheet: AdoptedStyles;
  registry: HighlightRegistry | null;
  sentence: Highlight | null;
  word: Highlight | null;
  wordRegisteredAs: string | null;
  /** Persistent ranges: their boundaries are updated instead of allocating on every word. */
  sentenceRange: Range | null;
  wordRange: Range | null;
}

function isShadowRoot(node: Node): node is ShadowRoot {
  return node.nodeType === 11 && (node as ShadowRoot).host !== undefined;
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
  private readonly frameApi: (document: Document) => HighlightApi | null;

  /** The page's surface first, then one per same-origin frame document that was painted. */
  private readonly surfaces = new Map<Document, Surface>();
  /** The surface showing the current highlights. */
  private shown: Surface | null = null;
  private readonly shadowSheets = new Map<ShadowRoot, AdoptedStyles>();
  private observer: MutationObserver | null = null;
  private dirty: DirtySentences;
  private currentSentenceId: string | null = null;
  private currentCss: string | null = null;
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
    this.frameApi = options.frameHighlightApi ?? windowHighlightApi;
    this.dirty = new DirtySentences(this.sentencesByBlock(), this.root);
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.currentCss = this.defaultPaletteCss();
    this.shown = this.createSurface(this.document, this.api);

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
      const options: MutationObserverInit = { subtree: true, childList: true, characterData: true };
      this.observer.observe(target, options);
      // Mutations inside shadow roots and frame documents are not part of the root's subtree.
      for (const tree of this.embeddedTrees()) this.observer.observe(tree, options);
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

    const surface = this.surfaceFor(sentenceRange);
    if (this.currentSentenceId !== position.sentenceId) {
      this.currentSentenceId = position.sentenceId;
      this.applyPalette(position.sentenceId);
    }

    const paintedSentence = this.copyInto(surface, 'sentence', sentenceRange);
    const paintedWord = wordRange === null ? null : this.copyInto(surface, 'word', wordRange);
    this.paint(surface, paintedSentence, paintedWord, position.estimated);
    return { status: 'ok', range: paintedSentence };
  }

  /** Current `::highlight()` CSS, for tests and diagnostics. */
  get styles(): string | null {
    return this.currentCss;
  }

  /** Paints a clicked word immediately after a double-click seek (SK-3). */
  showOptimistic(range: Range): void {
    if (!this.active || this.style !== 'word') return;
    const surface = this.surfaceFor(range);
    surface.sentence?.clear();
    if (surface.word !== null) {
      const target = this.copyInto(surface, 'word', range);
      surface.word.clear();
      surface.word.add(target);
      this.registerWord(surface, WORD_HIGHLIGHT);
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
      this.updateSheets(this.currentCss);
    }
  }

  /** Applies the Settings highlight style live; the next position repaints with it. */
  setStyle(style: HighlightStyle): void {
    if (style === this.style) return;
    this.style = style;
    if (style === 'off') {
      this.shown?.sentence?.clear();
      this.shown?.word?.clear();
    } else if (style === 'sentence') {
      this.shown?.word?.clear();
    }
  }

  clear(): void {
    this.shown?.sentence?.clear();
    this.shown?.word?.clear();
    this.currentSentenceId = null;
  }

  destroy(): void {
    if (!this.active) return;
    this.active = false;
    this.observer?.disconnect();
    this.observer = null;
    for (const surface of this.surfaces.values()) {
      surface.sentence?.clear();
      surface.word?.clear();
      surface.registry?.delete(SENTENCE_HIGHLIGHT);
      surface.registry?.delete(WORD_HIGHLIGHT);
      surface.registry?.delete(WORD_ESTIMATED_HIGHLIGHT);
      surface.sheet.remove();
    }
    this.surfaces.clear();
    this.shown = null;
    for (const sheet of this.shadowSheets.values()) sheet.remove();
    this.shadowSheets.clear();
    this.currentSentenceId = null;
    this.dirty.clearAll();
  }

  // --- internals -----------------------------------------------------------------------------

  private createSurface(document: Document, api: HighlightApi | null): Surface {
    const surface: Surface = {
      document,
      sheet: adoptDocumentStyles(document, this.currentCss ?? this.defaultPaletteCss()),
      registry: api?.registry ?? null,
      sentence: null,
      word: null,
      wordRegisteredAs: null,
      sentenceRange: null,
      wordRange: null,
    };
    if (api !== null) {
      try {
        surface.sentence = api.createHighlight();
        surface.word = api.createHighlight();
        surface.registry?.set(SENTENCE_HIGHLIGHT, surface.sentence);
        surface.registry?.set(WORD_HIGHLIGHT, surface.word);
        surface.wordRegisteredAs = WORD_HIGHLIGHT;
      } catch {
        // A frame whose window refuses the API (or went away): its text is read, not painted.
        surface.sentence = null;
        surface.word = null;
      }
    }
    this.surfaces.set(document, surface);
    return surface;
  }

  /**
   * The surface for `range`'s document (created on first use for a frame), now the one showing
   * highlights; and the sheet in the shadow roots that hold the range's ends.
   */
  private surfaceFor(range: Range): Surface {
    const document = range.startContainer.ownerDocument ?? this.document;
    const surface =
      this.surfaces.get(document) ??
      this.createSurface(document, document === this.document ? this.api : this.frameApi(document));
    if (this.shown !== surface) {
      this.shown?.sentence?.clear();
      this.shown?.word?.clear();
      this.shown = surface;
    }
    surface.sheet.ensure();
    this.adoptInShadowRoot(range.startContainer);
    this.adoptInShadowRoot(range.endContainer);
    return surface;
  }

  private adoptInShadowRoot(node: Node): void {
    const root = node.getRootNode();
    if (!isShadowRoot(root)) return;
    const adopted = this.shadowSheets.get(root);
    if (adopted !== undefined) adopted.ensure();
    else this.shadowSheets.set(root, adoptDocumentStyles(root, this.currentCss ?? this.defaultPaletteCss()));
  }

  private updateSheets(css: string): void {
    for (const surface of this.surfaces.values()) surface.sheet.update(css);
    for (const sheet of this.shadowSheets.values()) sheet.update(css);
  }

  /** Shadow roots and frame documents that hold extracted blocks. */
  private embeddedTrees(): Node[] {
    const trees = new Set<Node>();
    for (const sentence of this.segmentMap.sentences) {
      const element = this.segmentMap.blockOf(sentence.id)?.element;
      const tree = element?.getRootNode();
      if (tree !== undefined && tree !== this.document) trees.add(tree);
    }
    return [...trees];
  }

  /** Reuses the surface's persistent range (or creates it once) with the boundaries of `source`. */
  private copyInto(surface: Surface, which: 'sentence' | 'word', source: Range): Range {
    let range = which === 'sentence' ? surface.sentenceRange : surface.wordRange;
    if (range === null) {
      // From the surface's document: a frame's text never goes into a range of the page.
      range = surface.document.createRange();
      if (which === 'sentence') surface.sentenceRange = range;
      else surface.wordRange = range;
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

  private paint(surface: Surface, sentenceRange: Range, wordRange: Range | null, estimated: boolean): void {
    if (surface.sentence !== null) {
      surface.sentence.clear();
      if (this.style !== 'off') surface.sentence.add(sentenceRange);
    }
    if (surface.word !== null) {
      surface.word.clear();
      if (wordRange !== null && this.style === 'word') surface.word.add(wordRange);
      this.registerWord(surface, estimated ? WORD_ESTIMATED_HIGHLIGHT : WORD_HIGHLIGHT);
    }
  }

  private registerWord(surface: Surface, name: string): void {
    if (surface.registry === null || surface.word === null) return;
    if (surface.wordRegisteredAs === name) return;
    if (surface.wordRegisteredAs !== null) surface.registry.delete(surface.wordRegisteredAs);
    surface.registry.set(name, surface.word);
    surface.wordRegisteredAs = name;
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
          element.ownerDocument,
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
      this.updateSheets(resolved);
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
