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
