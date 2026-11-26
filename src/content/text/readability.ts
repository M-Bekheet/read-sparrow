/**
 * Main-content detection (EX-1) without mutating the page.
 *
 * The document is cloned once, live and clone trees are walked in lockstep to remember which clone
 * text node came from which live text node, and Readability runs on the clone with a serializer
 * that returns the content element itself. Readability reparents nodes but keeps text-node
 * identity, so the article's text nodes still map back to live ones.
 */

import { Readability } from '@mozilla/readability';
import { forEachTextNode } from './dom';
import { normalizePlainText } from './normalize';

/** Below this much normalized text we treat the page as having no main content (EX-5). */
export const MIN_MAIN_CONTENT_CHARS = 250;

const ELEMENT_NODE = 1;

/** The Readability internals we adjust; not part of its public typings. */
interface ReadabilityInternals {
  REGEXPS: Record<string, RegExp>;
  _cleanConditionally?: (element: Element, tag: string) => void;
}

/**
 * Readability weights every element by class/id: its `negative` regex subtracts 25 and
 * `_cleanConditionally` then removes any <div>/<ul> that ends up below zero, however much prose it
 * holds. 0.6.0's `negative` matches `share` as a bare substring, so AnkiWeb's
 * `shared-item-description` (the description of a shared deck) scores -25 and the whole block is
 * deleted before we ever see its text nodes. `share` is an English word stem (`shared`, `shares`),
 * so require it to be a word of its own. The real share widgets (`share`, `sharing`, `sharebar`)
 * are still skipped by `matchesChromeHeuristic`.
 */
function withBoundedShare(regexps: Record<string, RegExp>): Record<string, RegExp> {
  const upstream = regexps.negative;
  if (upstream === undefined) return regexps;
  const source = upstream.source.replace(/(^|\|)share(?=\|)/, '$1\\bshare\\b');
  if (source === upstream.source) return regexps;
  return { ...regexps, negative: new RegExp(source, upstream.flags) };
}

/**
 * The same class weight also decides which element is the article: removing the -25 would make a
 * long description block the top candidate and Readability would then drop its headings and
 * siblings (AnkiWeb's "Sample" table and reviews). The penalty is therefore kept for scoring and
 * bounded only while `_cleanConditionally` decides what to delete, so the block survives without
 * changing the article Readability picked.
 */
function keepProseThroughClassCleaning(internals: ReadabilityInternals): void {
  const clean = internals._cleanConditionally;
  if (clean === undefined) return;
  const scored = internals.REGEXPS;
  const cleaned = withBoundedShare(scored);
  if (cleaned === scored) return;

  internals._cleanConditionally = function (
    this: ReadabilityInternals,
    element: Element,
    tag: string,
  ): void {
    const saved = this.REGEXPS;
    this.REGEXPS = cleaned;
    try {
      clean.call(this, element, tag);
    } finally {
      this.REGEXPS = saved;
    }
  };
}

export interface MainContent {
  /** Live text nodes that belong to the Readability result, in no particular order. */
  liveTextNodes: Set<Text>;
  /** Plain text of the article, for logging and the length threshold. */
  text: string;
  title: string | null;
}

function mapCloneToLive(live: Node, clone: Node, mapping: Map<Node, Node>): void {
  mapping.set(clone, live);
  const liveChildren = live.childNodes;
  const cloneChildren = clone.childNodes;
  if (liveChildren.length !== cloneChildren.length) return;
  for (let index = 0; index < liveChildren.length; index += 1) {
    const liveChild = liveChildren[index];
    const cloneChild = cloneChildren[index];
    if (liveChild === undefined || cloneChild === undefined) continue;
    mapCloneToLive(liveChild, cloneChild, mapping);
  }
}

/**
 * Runs Readability on a clone and maps its surviving text nodes to the live document.
 * Returns null when parsing fails, yields nothing, or the result is shorter than the threshold.
 */
export function detectMainContent(document: Document): MainContent | null {
  const liveRoot = document.documentElement;
  if (liveRoot === null) return null;

  let clone: Document;
  try {
    clone = document.cloneNode(true) as Document;
  } catch {
    return null;
  }
  const cloneRoot = clone.documentElement;
  if (cloneRoot === null) return null;

  const cloneToLive = new Map<Node, Node>();
  mapCloneToLive(liveRoot, cloneRoot, cloneToLive);

  let content: Element | null = null;
  let title: string | null = null;
  try {
    const reader = new Readability<Node>(clone, {
      charThreshold: MIN_MAIN_CONTENT_CHARS,
      // Return the element so its text nodes remain addressable (instead of an HTML string).
      serializer: (node) => node,
    });
    keepProseThroughClassCleaning(reader as unknown as ReadabilityInternals);
    const article = reader.parse();
    const result = article?.content ?? null;
    if (result !== null && result.nodeType === ELEMENT_NODE) {
      content = result as Element;
      title = article?.title ?? null;
    }
  } catch {
    return null;
  }

  if (content === null) return null;

  const text = content.textContent ?? '';
  if (normalizePlainText(text).length < MIN_MAIN_CONTENT_CHARS) return null;

  const liveTextNodes = new Set<Text>();
  forEachTextNode(content, (node) => {
    const live = cloneToLive.get(node);
    if (live !== undefined && live.nodeType === 3) liveTextNodes.add(live as Text);
  });
  if (liveTextNodes.size === 0) return null;

  return { liveTextNodes, text, title };
}
