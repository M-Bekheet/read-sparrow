/**
 * `extract(document, { mode })` — the text-pipeline entry point.
 *
 * Modes:
 *   - `main`: Readability on a clone, mapped back to live DOM text nodes (EX-1).
 *   - `wholePage`: the whole body with the same skip rules, for the EX-5 fallback.
 *   - `selection`: only the blocks touched by the current/explicit selection.
 *
 * `main` and `wholePage` also read open shadow roots and same-origin iframes in rendered order
 * (`embedded.ts`): in `main` mode only those inside the article. A selection stays in the page.
 */

import type {
  Block,
  ExtractMode,
  ExtractOptions,
  Extraction,
  PageLanguageInfo,
  Sentence,
} from './types';
import type { Lang } from '../../shared/languages';
import {
  commonAncestorOfTextNodes,
  forEachTextNode,
  LiveDomContext,
  resolveSelectionRange,
  textSlicesInRange,
  type BlockInfo,
} from './dom';
import { detectPageLanguage, resolveBlockLanguage } from './language';
import {
  collectWordSet,
  countWords,
  normalizePlainText,
  normalizeSlices,
  type NodeSlice,
} from './normalize';
import { DomContexts, walkComposed } from './embedded';
import { detectMainContent } from './readability';
import { segmentSentences } from './segment';
import { SegmentMap } from './segment-map';

interface BlockGroup extends BlockInfo {
  slices: NodeSlice[];
}

/** Visible enough to be read: no hidden ancestors, aria-hidden, inert or display:none. */
function isVisibleElement(document: Document, element: Element): boolean {
  const view = document.defaultView;
  let current: Element | null = element;
  while (current !== null) {
    if (
      current.hasAttribute('hidden') ||
      current.getAttribute('aria-hidden')?.trim().toLowerCase() === 'true' ||
      current.hasAttribute('inert')
    ) {
      return false;
    }
    if (view !== null) {
      try {
        const style = view.getComputedStyle(current);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          style.visibility === 'collapse'
        ) {
          return false;
        }
      } catch {
        // A detached/impossible computed style should not hide a heading.
      }
    }
    if (current === document.body || current === document.documentElement) break;
    current = current.parentElement;
  }
  return true;
}

/**
 * Readability often strips the live `<h1>` into `article.title`. Find the visible heading with the
 * same normalized text and return its live text nodes, even when the heading sits outside the
 * Readability content root (for example a sibling in `<article>` or `<main>`). Exact normalized
 * matching is deliberately strict so site chrome never masquerades as the article title.
 */
function findTitleTextNodes(document: Document, title: string | null): Text[] {
  if (title === null || title.trim().length === 0) return [];
  const wanted = normalizePlainText(title);
  if (wanted.length === 0) return [];

  // First visible h1, plus any h1/h2 anywhere in the body whose text exactly matches the title.
  for (const heading of document.querySelectorAll('h1, h2')) {
    if (normalizePlainText(heading.textContent ?? '') !== wanted) continue;
    if (!isVisibleElement(document, heading)) continue;
    const nodes: Text[] = [];
    forEachTextNode(heading, (node) => nodes.push(node));
    if (nodes.length > 0) return nodes;
  }
  return [];
}

function sampleBodyText(document: Document): string {
  const text = document.body?.textContent ?? '';
  return text.length > 20_000 ? text.slice(0, 20_000) : text;
}

function emptyExtraction(
  document: Document,
  mode: ExtractMode,
  noMainContent: boolean,
  title: string | null,
  sampleText: string,
): Extraction {
  const language = detectPageLanguage(document, sampleText);
  const dom = new LiveDomContext(document, { root: null, lenient: mode === 'selection' });
  return {
    mode,
    noMainContent,
    root: null,
    title,
    lang: language.lang,
    language,
    blocks: [],
    sentences: [],
    segmentMap: new SegmentMap(document, [], [], dom),
    textLength: 0,
    wordCount: 0,
  };
}

/**
 * Extracts readable blocks and sentences from the live document. Never mutates the page and never
 * touches audio, the engine or extension storage.
 */
export function extract(document: Document, options: ExtractOptions = {}): Extraction {
  const mode = options.mode ?? 'main';
  const main = mode === 'main' ? detectMainContent(document) : null;

  if (mode === 'main' && main === null) {
    return emptyExtraction(document, mode, true, document.title || null, sampleBodyText(document));
  }

  let root = main === null ? null : commonAncestorOfTextNodes([...main.liveTextNodes]);
  if (mode === 'main' && root === null) {
    return emptyExtraction(document, mode, true, document.title || null, sampleBodyText(document));
  }

  const wordSet = collectWordSet(document.body?.textContent ?? '');
  let titleTextNodes: Text[] = [];
  if (main !== null && root !== null) {
    titleTextNodes = findTitleTextNodes(document, main.title);
    if (titleTextNodes.length > 0) {
      root =
        commonAncestorOfTextNodes([...main.liveTextNodes, ...titleTextNodes]) ?? root;
    }
  }

  const dom = new LiveDomContext(document, {
    root,
    lenient: mode === 'selection',
    wordSet,
  });
  // Shadow roots and frame documents get their own context (no article root inside them).
  const contexts = new DomContexts(
    dom,
    (tree) => new LiveDomContext(tree.nodeType === 9 ? (tree as Document) : (tree.ownerDocument ?? document), { root: null, wordSet }),
  );
  /** May the content behind this shadow host or frame be read (`main`: only inside the article)? */
  const enter = (host: Element, frame: boolean): boolean => {
    if (contexts.isEmbedded(host)) return !contexts.forNode(host).isHostSkipped(host, frame);
    if (mode === 'main' && (root === null || !root.contains(host))) return false;
    return !dom.isHostSkipped(host, frame);
  };
  contexts.enter = enter;
  const groups: BlockGroup[] = [];
  const groupsByElement = new Map<Element, BlockGroup>();

  const addSlice = (node: Text, start: number, end: number, slot: HTMLSlotElement | null = null): void => {
    if (end <= start) return;
    // Slotted text may belong to the shadow block around its slot, in reading order there.
    const info = contexts.blockInfoFor(node, slot);
    if (info === null) return;
    let group = groupsByElement.get(info.element);
    if (group === undefined) {
      group = { element: info.element, kind: info.kind, slices: [] };
      if (info.headingLevel !== undefined) group.headingLevel = info.headingLevel;
      groupsByElement.set(info.element, group);
      groups.push(group);
    }
    group.slices.push({ node, start, end });
  };

  if (main !== null) {
    // The article title is read first, even when Readability removed the live heading from its
    // content (common: the h1 is a sibling of the extracted body container).
    const titleNodes = new Set<Text>(titleTextNodes);
    for (const node of titleTextNodes) addSlice(node, 0, node.data.length);

    // Walk the live body in document order and keep only nodes Readability selected. This keeps
    // visual order even though Readability reparents its clone.
    // Text behind shadow hosts and frames inside the article is read where it is rendered;
    // Readability never sees it (it works on a clone without shadow roots or frame documents).
    const scope = document.body ?? document.documentElement;
    if (scope !== null) {
      walkComposed(
        scope,
        (node, slot) => {
          if (titleNodes.has(node)) return;
          if (main.liveTextNodes.has(node) || contexts.isEmbedded(node)) addSlice(node, 0, node.data.length, slot);
        },
        enter,
      );
    }
  } else if (mode === 'wholePage') {
    const scope = document.body ?? document.documentElement;
    if (scope !== null) {
      walkComposed(scope, (node, slot) => addSlice(node, 0, node.data.length, slot), enter);
    }
  } else {
    const range = resolveSelectionRange(document, options.selection);
    if (range !== null) {
      for (const slice of textSlicesInRange(range)) {
        addSlice(slice.node, slice.start, slice.end);
      }
    }
  }

  const blocks: Block[] = [];
  for (const group of groups) {
    const normalized = normalizeSlices(group.slices, { wordSet });
    if (normalized.text.length === 0) continue;
    const block: Block = {
      id: `b${blocks.length}`,
      kind: group.kind,
      element: group.element,
      text: normalized.text,
      segments: normalized.segments,
      lang: 'en',
      langTag: contexts.forNode(group.element).langTagFor(group.element),
      langUnsupported: false,
    };
    if (group.headingLevel !== undefined) block.headingLevel = group.headingLevel;
    blocks.push(block);
  }

  if (blocks.length === 0) {
    return emptyExtraction(
      document,
      mode,
      mode === 'main',
      (main?.title ?? document.title) || null,
      sampleBodyText(document),
    );
  }

  const pageSample = blocks.map((block) => block.text).join(' ');
  const language = detectPageLanguage(document, pageSample);
  for (const block of blocks) {
    const info = resolveBlockLanguage(block.text, block.langTag, language);
    block.lang = info.lang;
    block.langUnsupported = info.unsupported;
  }

  const sentences: Sentence[] = [];
  let textLength = 0;
  let wordCount = 0;
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const block = blocks[blockIndex];
    if (block === undefined) continue;
    textLength += block.text.length;
    wordCount += countWords(block.text);
    let firstInBlock = true;
    for (const piece of segmentSentences(block.text, block.lang)) {
      sentences.push({
        id: `s${sentences.length}`,
        blockId: block.id,
        blockIndex,
        kind: block.kind,
        text: piece.text,
        lang: block.lang,
        blockStart: firstInBlock,
        start: piece.start,
        end: piece.end,
      });
      firstInBlock = false;
    }
  }

  const segmentMap = new SegmentMap(document, blocks, sentences, contexts);

  return {
    mode,
    noMainContent: mode === 'main' && sentences.length === 0,
    root,
    title: main?.title ?? (document.title || null),
    lang: language.lang,
    language,
    blocks,
    sentences,
    segmentMap,
    textLength,
    wordCount,
  };
}

/**
 * Extracts only the given, newly appended elements (the PDF reader's later `<section class="page">`
 * batches) with the whole-page rules. Ids continue after `blockOffset` / `sentenceOffset` and
 * `blockIndex` is global, so the result can go straight into `SegmentMap.append`. Never mutates
 * the page or any earlier block.
 */
export function extractAppendedElements(
  document: Document,
  elements: readonly Element[],
  options: { blockOffset: number; sentenceOffset: number; pageLang: Lang },
): { blocks: Block[]; sentences: Sentence[] } {
  const wordSet = collectWordSet(elements.map((element) => element.textContent ?? '').join(' '));
  const dom = new LiveDomContext(document, { root: null, wordSet });
  const contexts = new DomContexts(
    dom,
    (tree) => new LiveDomContext(tree.nodeType === 9 ? (tree as Document) : (tree.ownerDocument ?? document), { root: null, wordSet }),
  );
  const enter = (host: Element, frame: boolean): boolean => {
    if (contexts.isEmbedded(host)) return !contexts.forNode(host).isHostSkipped(host, frame);
    return !dom.isHostSkipped(host, frame);
  };
  contexts.enter = enter;

  const groups: BlockGroup[] = [];
  const groupsByElement = new Map<Element, BlockGroup>();
  for (const element of elements) {
    walkComposed(
      element,
      (node, slot) => {
        if (node.data.length === 0) return;
        const info = contexts.blockInfoFor(node, slot);
        if (info === null) return;
        let group = groupsByElement.get(info.element);
        if (group === undefined) {
          group = { element: info.element, kind: info.kind, slices: [] };
          if (info.headingLevel !== undefined) group.headingLevel = info.headingLevel;
          groupsByElement.set(info.element, group);
          groups.push(group);
        }
        group.slices.push({ node, start: 0, end: node.data.length });
      },
      enter,
    );
  }

  const page: PageLanguageInfo = {
    lang: options.pageLang,
    detected: options.pageLang,
    confidence: 1,
    source: 'fallback',
    tag: null,
    unsupported: false,
  };
  const blocks: Block[] = [];
  for (const group of groups) {
    const normalized = normalizeSlices(group.slices, { wordSet });
    if (normalized.text.length === 0) continue;
    const langTag = contexts.forNode(group.element).langTagFor(group.element);
    const info = resolveBlockLanguage(normalized.text, langTag, page);
    const block: Block = {
      id: `b${options.blockOffset + blocks.length}`,
      kind: group.kind,
      element: group.element,
      text: normalized.text,
      segments: normalized.segments,
      lang: info.lang,
      langTag,
      langUnsupported: info.unsupported,
    };
    if (group.headingLevel !== undefined) block.headingLevel = group.headingLevel;
    blocks.push(block);
  }

  const sentences: Sentence[] = [];
  blocks.forEach((block, index) => {
    let firstInBlock = true;
    for (const piece of segmentSentences(block.text, block.lang)) {
      sentences.push({
        id: `s${options.sentenceOffset + sentences.length}`,
        blockId: block.id,
        blockIndex: options.blockOffset + index,
        kind: block.kind,
        text: piece.text,
        lang: block.lang,
        blockStart: firstInBlock,
        start: piece.start,
        end: piece.end,
      });
      firstInBlock = false;
    }
  });
  return { blocks, sentences };
}
