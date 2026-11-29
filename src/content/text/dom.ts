/**
 * Live-DOM walking, block detection and skip rules (EX-2, EX-3).
 *
 * Nothing here mutates the page. The context is built once per extraction; skip verdicts and
 * computed-style lookups are cached per element so a large page does not pay for per-character
 * style checks.
 */

import type { BlockKind } from './types';
import { normalizePlainText, normalizeSlices, type NodeSlice, type NormalizedText } from './normalize';

const SHOW_TEXT = 4;
const TEXT_NODE = 3;

const HEADING_LEVELS: Readonly<Record<string, number>> = {
  H1: 1,
  H2: 2,
  H3: 3,
  H4: 4,
  H5: 5,
  H6: 6,
};

/** Elements that delimit a paragraph-like unit on their own. `div` acts as a block. */
const BLOCK_TAGS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'BLOCKQUOTE',
  'FIGCAPTION',
  'CAPTION',
  'TD',
  'TH',
  'DD',
  'DT',
  'PRE',
  'DIV',
  'SECTION',
  'ARTICLE',
  'MAIN',
  'FIGURE',
  'ADDRESS',
]);

/** Always skipped in main/whole-page extraction. */
const STRICT_SKIP_TAGS = new Set([
  'NAV',
  'ASIDE',
  'FORM',
  'BUTTON',
  'SELECT',
  'TEXTAREA',
  'INPUT',
  'OPTION',
  'OPTGROUP',
  'DATALIST',
  'OUTPUT',
  'PROGRESS',
  'METER',
  'LABEL',
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'CANVAS',
  'IFRAME',
  'FRAME',
  'OBJECT',
  'EMBED',
  'PRE',
  'VIDEO',
  'AUDIO',
  'TRACK',
  'MAP',
  'AREA',
]);

/**
 * Selection mode is explicit user intent: allow text in navigation, forms (not controls) and code,
 * but still refuse invisible and non-text content.
 */
const LENIENT_SKIP_TAGS = new Set([
  'BUTTON',
  'SELECT',
  'TEXTAREA',
  'INPUT',
  'OPTION',
  'OPTGROUP',
  'DATALIST',
  'OUTPUT',
  'PROGRESS',
  'METER',
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'CANVAS',
  'IFRAME',
  'FRAME',
  'OBJECT',
  'EMBED',
  'VIDEO',
  'AUDIO',
  'TRACK',
  'MAP',
  'AREA',
]);

const STRICT_SKIP_ROLES = new Set([
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'search',
  'menu',
  'menubar',
  'toolbar',
  'dialog',
  'alertdialog',
]);

/** CSS display values that make a <code> element a block-level listing. */
const BLOCK_CODE_DISPLAYS = new Set([
  'block',
  'flow-root',
  'flex',
  'grid',
  'list-item',
  'table',
  'table-row',
  'table-cell',
]);

const CODE_LISTING_PARENT_TAGS = new Set(['BODY', 'ARTICLE', 'MAIN', 'SECTION', 'DIV']);

const CHROME_TOKENS = new Set([
  'ad',
  'ads',
  'adslot',
  'adunit',
  'advert',
  'adverts',
  'advertisement',
  'advertisements',
  'advertising',
  'advertorial',
  'sponsor',
  'sponsors',
  'sponsored',
  'sponsorship',
  'promo',
  'promos',
  'promotion',
  'promotions',
  'promoted',
  'newsletter',
  'newsletters',
  'share',
  'shares',
  'sharing',
  'sharebar',
  'social',
  'socials',
  'related',
  'recommend',
  'recommended',
  'recommendations',
  'comment',
  'comments',
  'disqus',
  'cookie',
  'cookies',
  'consent',
  'gdpr',
  'subscribe',
  'subscription',
  'signup',
  'signin',
  'login',
  'sidebar',
  'widget',
  'popup',
  'modal',
  'overlay',
  'breadcrumb',
  'breadcrumbs',
  'pagination',
  'pager',
  'paywall',
  'toolbar',
  'taboola',
  'outbrain',
]);

const TOKEN_SPLIT_RE = /[^\p{L}\p{N}]+/u;

/**
 * Class names glue words together without separators (`shareButtons`, `ShareButtons`, `ADSlot`),
 * so a camel-case hump counts as a word boundary too.
 */
const WORD_BOUNDARY_RE = /(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/gu;

export interface BlockInfo {
  element: Element;
  kind: BlockKind;
  headingLevel?: number;
}

export interface LiveDomOptions {
  /** Live main-content root, or null for whole-page/selection extraction. */
  root: Element | null;
  /** Selection extraction keeps navigation/form/code text the user explicitly selected. */
  lenient?: boolean;
  /** Page word set used to decide whether a hard hyphen at a line break is dehyphenation. */
  wordSet?: ReadonlySet<string>;
}

export function isBlockTag(element: Element): boolean {
  return BLOCK_TAGS.has(element.tagName.toUpperCase());
}

export function blockInfoForElement(element: Element): BlockInfo {
  const tag = element.tagName.toUpperCase();
  const headingLevel = HEADING_LEVELS[tag];
  let kind: BlockKind = 'paragraph';
  if (headingLevel !== undefined) kind = 'heading';
  else if (tag === 'LI' || tag === 'DD' || tag === 'DT') kind = 'listItem';
  else if (tag === 'BLOCKQUOTE') kind = 'quote';
  else if (tag === 'FIGCAPTION' || tag === 'CAPTION') kind = 'caption';
  else if (tag === 'TD' || tag === 'TH') kind = 'cell';

  const info: BlockInfo = { element, kind };
  if (headingLevel !== undefined) info.headingLevel = headingLevel;
  return info;
}

/** Visits text nodes under `scope` in document order. */
export function forEachTextNode(scope: Node, visit: (node: Text) => void): void {
  if (scope.nodeType === TEXT_NODE) {
    visit(scope as Text);
    return;
  }
  const document = scope.ownerDocument ?? (scope as Document);
  const walker = document.createTreeWalker(scope, SHOW_TEXT);
  let current = walker.nextNode();
  while (current !== null) {
    visit(current as Text);
    current = walker.nextNode();
  }
}

/** Deepest element containing every given text node (the live article root), or null. */
export function commonAncestorOfTextNodes(nodes: readonly Text[]): Element | null {
  if (nodes.length === 0) return null;
  const counts = new Map<Element, number>();
  for (const node of nodes) {
    let element = node.parentElement;
    while (element !== null) {
      counts.set(element, (counts.get(element) ?? 0) + 1);
      element = element.parentElement;
    }
  }
  let element = nodes[0]?.parentElement ?? null;
  while (element !== null) {
    if (counts.get(element) === nodes.length) return element;
    element = element.parentElement;
  }
  return null;
}

function semanticKindFor(
  block: Element,
  root: Element | null,
  body: Element | null,
): BlockKind | null {
  let element = block.parentElement;
  while (element !== null) {
    const tag = element.tagName.toUpperCase();
    if (tag === 'BLOCKQUOTE') return 'quote';
    if (tag === 'LI' || tag === 'DD' || tag === 'DT') return 'listItem';
    if (tag === 'TD' || tag === 'TH') return 'cell';
    if (tag === 'FIGCAPTION' || tag === 'CAPTION') return 'caption';
    if (element === root || element === body) break;
    element = element.parentElement;
  }
  return null;
}

export class LiveDomContext {
  readonly document: Document;
  readonly root: Element | null;
  readonly lenient: boolean;
  private skipCache = new WeakMap<Element, boolean>();
  private hiddenCache = new WeakMap<Element, boolean>();
  private displayCache = new WeakMap<Element, string | null>();
  private blockInfoCache = new WeakMap<Element, BlockInfo>();
  private readonly view: Window | null;
  private readonly wordSet: ReadonlySet<string> | undefined;

  constructor(document: Document, options: LiveDomOptions) {
    this.document = document;
    this.root = options.root;
    this.lenient = options.lenient === true;
    this.wordSet = options.wordSet;
    this.view = document.defaultView;
  }

  /** Drops cached skip/style verdicts after the page changed (used by `revalidate`). */
  refresh(): void {
    this.skipCache = new WeakMap();
    this.hiddenCache = new WeakMap();
    this.displayCache = new WeakMap();
    this.blockInfoCache = new WeakMap();
  }

  /**
   * Maps a text node to its nearest live block ancestor, or null when the node is chrome, hidden
   * or code. Walks to the article root (or body) and applies the skip rules on the way.
   */
  blockInfo(node: Text): BlockInfo | null {
    return this.blockInfoFrom(node.parentElement);
  }

  /** `blockInfo` for content whose parent is `parent` (e.g. text a shadow tree shows at a `<slot>`). */
  blockInfoFrom(parent: Element | null): BlockInfo | null {
    if (parent === null) return null;

    let block: Element | null = null;
    let element: Element | null = parent;
    while (element !== null) {
      if (this.shouldSkip(element)) return null;
      if (block === null && isBlockTag(element)) block = element;
      if (element === this.root) break;
      if (element === this.document.body || element === this.document.documentElement) break;
      element = element.parentElement;
    }

    const blockElement = block ?? parent;
    const cached = this.blockInfoCache.get(blockElement);
    if (cached !== undefined) return cached;

    const info = blockInfoForElement(blockElement);
    if (info.kind === 'paragraph') {
      const contextKind = semanticKindFor(blockElement, this.root, this.document.body);
      if (contextKind !== null) info.kind = contextKind;
    }
    this.blockInfoCache.set(blockElement, info);
    return info;
  }

  /** True when the text node lives in skipped chrome, is hidden, or is inside a block we omit. */
  isSkipped(node: Text): boolean {
    return this.blockInfo(node) === null;
  }

  /**
   * Whether the content inside `host` (an open shadow root, or a same-origin frame's document) can
   * be read: no skipped ancestor up to the article root/body, and the host itself not skipped. A
   * frame is judged by its visibility only (its tag is on the skip list for its fallback text).
   */
  isHostSkipped(host: Element, frame: boolean): boolean {
    const hidden =
      host.hasAttribute('hidden') ||
      host.getAttribute('aria-hidden')?.trim().toLowerCase() === 'true' ||
      host.hasAttribute('inert') ||
      this.isHidden(host);
    if (frame ? hidden : this.shouldSkip(host)) return true;
    if (host === this.root) return false;
    let element = host.parentElement;
    while (element !== null) {
      if (this.shouldSkip(element)) return true;
      if (element === this.root) break;
      if (element === this.document.body || element === this.document.documentElement) break;
      element = element.parentElement;
    }
    return false;
  }

  /** Nearest `lang` attribute that applies to a block, stopping at the article root/body. */
  langTagFor(element: Element): string | null {
    let current: Element | null = element;
    while (current !== null) {
      const value = current.getAttribute('lang') ?? current.getAttribute('xml:lang');
      if (value !== null && value.trim().length > 0) return value.trim();
      if (current === this.root || current === this.document.body) break;
      current = current.parentElement;
    }
    return null;
  }

  /**
   * Re-reads one block element from the current live DOM. Used by `SegmentMap.revalidate` after a
   * page mutation; returns normalized text plus a fresh DOM mapping.
   */
  readBlock(element: Element): NormalizedText {
    const slices: NodeSlice[] = [];
    forEachTextNode(element, (node) => {
      if (node.data.length === 0) return;
      const info = this.blockInfo(node);
      if (info !== null && info.element === element) {
        slices.push({ node, start: 0, end: node.data.length });
      }
    });
    return this.normalize(slices);
  }

  /** Normalizes slices collected elsewhere (a block re-read through shadow roots) like a block. */
  normalize(slices: NodeSlice[]): NormalizedText {
    return normalizeSlices(slices, { wordSet: this.wordSet });
  }

  private shouldSkip(element: Element): boolean {
    const cached = this.skipCache.get(element);
    if (cached !== undefined) return cached;
    const verdict = this.computeSkip(element);
    this.skipCache.set(element, verdict);
    return verdict;
  }

  private computeSkip(element: Element): boolean {
    const tag = element.tagName.toUpperCase();

    const explicitlyHidden =
      element.hasAttribute('hidden') ||
      element.getAttribute('aria-hidden')?.trim().toLowerCase() === 'true' ||
      element.hasAttribute('inert');

    // The article root is content by definition; only visibility can exclude it.
    if (this.root !== null && element === this.root) {
      return explicitlyHidden || this.isHidden(element);
    }

    if (tag === 'BODY' || tag === 'HTML') return explicitlyHidden || this.isHidden(element);

    if (this.lenient) {
      if (LENIENT_SKIP_TAGS.has(tag)) return true;
    } else {
      if (STRICT_SKIP_TAGS.has(tag)) return true;
      // Block code listings are skipped; inline <code>/<kbd>/<samp>/<var> are read.
      if (tag === 'CODE' && this.isBlockCode(element)) return true;
      const role = element.getAttribute('role')?.trim().toLowerCase();
      if (role !== undefined && STRICT_SKIP_ROLES.has(role)) return true;
      if (tag === 'HEADER' || tag === 'FOOTER') {
        if (this.root === null || !this.root.contains(element)) return true;
      }
    }

    if (explicitlyHidden) return true;

    if (this.isHidden(element)) return true;

    if (!this.lenient && matchesChromeHeuristic(element) && !containsMainLandmark(element)) {
      return true;
    }

    return false;
  }

  private isBlockCode(element: Element): boolean {
    const parent = element.parentElement;
    const parentTag = parent?.tagName.toUpperCase();
    if (parentTag !== undefined && CODE_LISTING_PARENT_TAGS.has(parentTag)) {
      if (parentTag === 'DIV' || parentTag === 'SECTION') {
        // A wrapper whose only text is the code element is a listing, not prose with inline code.
        const parentText = normalizePlainText(parent?.textContent ?? '');
        const codeText = normalizePlainText(element.textContent ?? '');
        if (parentText.length > 0 && parentText === codeText) return true;
      } else {
        return true;
      }
    }

    const display = this.computedDisplay(element);
    return display !== null && BLOCK_CODE_DISPLAYS.has(display);
  }

  private computedDisplay(element: Element): string | null {
    const cached = this.displayCache.get(element);
    if (cached !== undefined) return cached;
    if (this.view === null) {
      this.displayCache.set(element, null);
      return null;
    }
    let display: string | null = null;
    try {
      display = this.view.getComputedStyle(element).display || null;
    } catch {
      // No computed style (detached document): treat as inline/non-block.
    }
    this.displayCache.set(element, display);
    return display;
  }

  private isHidden(element: Element): boolean {
    const cached = this.hiddenCache.get(element);
    if (cached !== undefined) return cached;

    if (element.hasAttribute('hidden')) {
      this.hiddenCache.set(element, true);
      return true;
    }

    const inline = element.getAttribute('style');
    if (inline !== null && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)/iu.test(inline)) {
      this.hiddenCache.set(element, true);
      return true;
    }

    if (this.view === null) {
      this.hiddenCache.set(element, false);
      return false;
    }

    let hidden = false;
    try {
      const style = this.view.getComputedStyle(element);
      hidden =
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse';
    } catch {
      // No computed style available (detached document): treat as visible.
    }
    this.hiddenCache.set(element, hidden);
    return hidden;
  }
}

/**
 * Id/class heuristics for cookie banners, ads, share bars, related links and comments.
 *
 * A chrome word only counts as a whole word: `shared-item-description` (AnkiWeb's shared-deck
 * description) is prose, while `share-buttons` and `shareButtons` are widgets. Matching a chrome
 * word as a prefix of a longer word also swallowed ordinary words (`shared`, `socialist`,
 * `relatedness`), so words are split at separators and camel-case humps first.
 *
 * `widget` only counts as the first word of a class name or id (WordPress sidebar widgets:
 * `widget`, `widget_text`, `widget-area`). After another word it is a page builder's name for any
 * content block: Elementor wraps every paragraph in `elementor-widget-container`, and skipping it
 * dropped every word of the page.
 */
export function matchesChromeHeuristic(element: Element): boolean {
  const id = element.getAttribute('id') ?? '';
  const className = element.getAttribute('class') ?? '';
  if (id.length === 0 && className.length === 0) return false;

  const raw = `${id} ${className}`.replace(WORD_BOUNDARY_RE, ' ').toLowerCase();
  // Layout modifiers such as "has-sidebar" or "ad-free" describe the page, not chrome content.
  const layoutSidebar = /(?:has|with|without|no)[-_ ]sidebar/iu.test(raw);
  const adFree = /(?:^|[^\p{L}\p{N}])(?:ad|ads|advert\p{L}*)[-_ ]free(?:[^\p{L}\p{N}]|$)/iu.test(raw);

  for (const name of `${id} ${className}`.split(/\s+/u)) {
    const tokens = name.replace(WORD_BOUNDARY_RE, ' ').toLowerCase().split(TOKEN_SPLIT_RE);
    let first = true;
    for (const token of tokens) {
      if (token.length === 0) continue;
      const head = first;
      first = false;
      if (token === 'sidebar' && layoutSidebar) continue;
      if (adFree && (token === 'ad' || token === 'ads' || token.startsWith('advert'))) continue;
      if (token === 'widget' && !head) continue;
      if (CHROME_TOKENS.has(token)) return true;
    }
  }
  return false;
}

/**
 * A wrapper around the page's main landmark is page layout, not chrome, whatever its classes say:
 * Reddit's page grid is `main-container … fixed-sidebar` (a modifier saying the layout has a
 * sidebar column) and skipping it dropped every word of the page.
 */
function containsMainLandmark(element: Element): boolean {
  try {
    return element.querySelector('main, [role="main"]') !== null;
  } catch {
    return false;
  }
}

function rangeIntersectsText(range: Range, node: Text): boolean {
  if (node.data.length === 0) return false;
  try {
    // comparePoint: -1 before the range, 0 inside, 1 after.
    if (range.comparePoint(node, 0) > 0) return false;
    if (range.comparePoint(node, node.data.length) < 0) return false;
    return true;
  } catch {
    return false;
  }
}

/** Clipped text-node slices covered by a live range, in document order. */
export function textSlicesInRange(range: Range): NodeSlice[] {
  if (range.collapsed) return [];
  const common = range.commonAncestorContainer;
  const slices: NodeSlice[] = [];

  if (common.nodeType === TEXT_NODE) {
    const node = common as Text;
    const start = range.startContainer === node ? range.startOffset : 0;
    const end = range.endContainer === node ? range.endOffset : node.data.length;
    return end > start ? [{ node, start, end }] : [];
  }

  forEachTextNode(common, (node) => {
    let start = 0;
    let end = node.data.length;
    if (node === range.startContainer) start = range.startOffset;
    if (node === range.endContainer) end = range.endOffset;
    if (end <= start) return;
    if (!rangeIntersectsText(range, node)) return;
    slices.push({ node, start: Math.max(0, start), end: Math.min(node.data.length, end) });
  });

  return slices;
}

/** Accepts an explicit Range/Selection or falls back to the document's current selection. */
export function resolveSelectionRange(
  document: Document,
  selection: Range | Selection | null | undefined,
): Range | null {
  let target: Range | Selection | null = selection ?? null;
  if (target === null) {
    const getSelection = document.getSelection;
    target = typeof getSelection === 'function' ? document.getSelection() : null;
  }
  if (target === null) return null;
  if ('startContainer' in target) return target as Range;
  if (target.rangeCount > 0) return target.getRangeAt(0);
  return null;
}
