/**
 * "Read from here" (the context menu item, background/context-menu.ts): where to start.
 *
 * The service worker knows only whether the menu was opened on a selection, in which frame, and
 * (Firefox) the right-clicked element's `targetElementId`. Chrome never says where the click was,
 * so the content script remembers the caret under the last `contextmenu` event itself, which works
 * once it is in the page (after the first activation). In order:
 *   1. the selection, when the menu was opened on one;
 *   2. the caret recorded at the right-click (top document, recent, inside the target element when
 *      Firefox names one);
 *   3. the right-clicked element (Firefox `menus.getTargetElement`);
 *   4. otherwise the first sentence on screen.
 * Nothing recorded here leaves the page; it is one Range kept in memory.
 */

import type { ReadFromHereRequest } from '../shared/control';
import type { Extraction } from './text/types';
import { caretPointAt } from './seek/dblclick';

export type StartPoint =
  /** Start at the selection (falls back to the selected text alone, EX-5). */
  | { kind: 'selection'; range: Range }
  /** Start at an exact caret position. */
  | { kind: 'caret'; range: Range }
  /** Start at an element: its first sentence, or the first one on screen when it starts above. */
  | { kind: 'element'; range: Range }
  /** No position known: the first sentence on screen. */
  | { kind: 'viewport' };

/** A right-click older than this is not the one that opened the menu. */
export const CONTEXT_POINT_MAX_AGE_MS = 60_000;

export interface StartSources {
  selection(): Range | null;
  /** Firefox: `menus.getTargetElement`; null elsewhere or when the id expired. */
  targetElement(id: number): Element | null;
  /** The caret recorded at the last right-click in the top document, if recent. */
  contextPoint(): Range | null;
}

function rangeAtStart(element: Element): Range | null {
  try {
    const range = element.ownerDocument.createRange();
    range.selectNodeContents(element);
    range.collapse(true);
    return range;
  } catch {
    return null;
  }
}

export function resolveStart(request: ReadFromHereRequest, sources: StartSources): StartPoint {
  if (request.selection) {
    const range = sources.selection();
    if (range !== null) return { kind: 'selection', range };
  }
  const target = request.targetElementId === undefined ? null : sources.targetElement(request.targetElementId);
  // The page's listener only sees right-clicks in the top document.
  const caret = request.frameId === 0 ? sources.contextPoint() : null;
  if (caret !== null && (target === null || target.contains(caret.startContainer))) {
    return { kind: 'caret', range: caret };
  }
  if (target !== null) {
    const range = rangeAtStart(target);
    if (range !== null) return { kind: 'element', range };
  }
  return { kind: 'viewport' };
}

/** Firefox only: the element the menu was opened on, in this document (needs `menus`). */
export function firefoxTargetElement(id: number): Element | null {
  if (__BROWSER__ !== 'firefox') return null;
  const menus = (chrome as unknown as { menus?: { getTargetElement?: (id: number) => Element | null } }).menus;
  try {
    return menus?.getTargetElement?.(id) ?? null;
  } catch {
    return null;
  }
}

/** Remembers the caret under the most recent `contextmenu` event of a document. */
export class ContextMenuPoint {
  private readonly document: Document;
  private readonly ignore: () => Element | null;
  private readonly now: () => number;
  private last: { range: Range; at: number } | null = null;
  private attached = false;

  constructor(options: { document: Document; ignore: () => Element | null; now?: () => number }) {
    this.document = options.document;
    this.ignore = options.ignore;
    this.now = options.now ?? (() => Date.now());
  }

  attach(): void {
    if (this.attached) return;
    this.attached = true;
    this.document.addEventListener('contextmenu', this.record, true);
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.document.removeEventListener('contextmenu', this.record, true);
    this.last = null;
  }

  /** The recorded caret, once: a later request without a new right-click gets null. */
  take(): Range | null {
    const last = this.last;
    this.last = null;
    if (last === null || this.now() - last.at > CONTEXT_POINT_MAX_AGE_MS) return null;
    return last.range;
  }

  private readonly record = (event: Event): void => {
    this.last = null;
    const mouse = event as MouseEvent;
    const ignored = this.ignore();
    const target = event.target;
    // Our own player (its host is all the page sees of it) is not a place to read from.
    if (ignored !== null && target instanceof Node && ignored.contains(target)) return;
    const point = caretPointAt(this.document, mouse.clientX, mouse.clientY);
    if (point === null) return;
    if (ignored !== null && ignored.contains(point.node)) return;
    try {
      const range = this.document.createRange();
      range.setStart(point.node, point.offset);
      range.collapse(true);
      this.last = { range, at: this.now() };
    } catch {
      // An offset the DOM refuses: no position, the viewport rule applies.
    }
  };
}

/**
 * Index of the first sentence (reading order) that is not above the top of the viewport, or null
 * when every sentence is above it. Sentences without a box (hidden, gone) are passed over.
 */
export function firstSentenceOnScreen(extraction: Extraction): number | null {
  for (let index = 0; index < extraction.sentences.length; index += 1) {
    const sentence = extraction.sentences[index];
    if (sentence === undefined) continue;
    const range = extraction.segmentMap.rangeFor(sentence.id, 0, undefined);
    if (range === null) continue;
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    if (rect.bottom > 0) return index;
  }
  return null;
}
