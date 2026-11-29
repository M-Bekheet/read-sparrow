/**
 * "Read from here" (the context menu item, background/context-menu.ts): where to start.
 *
 * The service worker knows only whether the menu was opened on a selection, in which frame, and
 * (Firefox) the right-clicked element's `targetElementId`. Chrome never says where the click was,
 * so the content script remembers the caret under the last `contextmenu` event itself, which works
 * once it is in the page (after the first activation), in the page and its same-origin frames. In
 * order:
 *   1. the selection, when the menu was opened on one (the page's, or the focused frame's, as the
 *      menu's frame says);
 *   2. the caret recorded at the right-click (in the page or a frame, as the menu says; recent;
 *      inside the target element when Firefox names one);
 *   3. the right-clicked element (Firefox `menus.getTargetElement`);
 *   4. otherwise the first sentence on screen.
 * Nothing recorded here leaves the page; it is one Range kept in memory.
 */

import type { ReadFromHereRequest } from '../shared/control';
import type { Extraction } from './text/types';
import { caretPointAt } from './seek/dblclick';
import { inTopViewport } from './scroll/frames';
import { focusChain } from './text/embedded';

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
  /** The selection in a frame (`inFrame`) or in the page, as the menu says. */
  selection(inFrame: boolean): Range | null;
  /** Firefox: `menus.getTargetElement`; null elsewhere or when the id expired. */
  targetElement(id: number): Element | null;
  /** The caret recorded at the last right-click, if recent and in a frame (or not) as asked. */
  contextPoint(inFrame: boolean): Range | null;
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
    const range = sources.selection(request.frameId !== 0);
    if (range !== null) return { kind: 'selection', range };
  }
  const target = request.targetElementId === undefined ? null : sources.targetElement(request.targetElementId);
  const caret = sources.contextPoint(request.frameId !== 0);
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

/**
 * Remembers the caret under the most recent `contextmenu` event of a document and of its
 * same-origin frames (whose events never reach the page; `frames` is asked again on every take, so
 * frames added later are listened to from then on).
 */
export class ContextMenuPoint {
  private readonly document: Document;
  private readonly ignore: () => Element | null;
  private readonly frames: () => Document[];
  private readonly now: () => number;
  private last: { range: Range; at: number; inFrame: boolean } | null = null;
  private listening: Document[] = [];

  constructor(options: { document: Document; ignore: () => Element | null; frames?: () => Document[]; now?: () => number }) {
    this.document = options.document;
    this.ignore = options.ignore;
    this.frames = options.frames ?? (() => []);
    this.now = options.now ?? (() => Date.now());
  }

  attach(): void {
    for (const document of [this.document, ...this.frames()]) {
      if (this.listening.includes(document)) continue;
      document.addEventListener('contextmenu', this.record, true);
      this.listening.push(document);
    }
  }

  detach(): void {
    for (const document of this.listening) document.removeEventListener('contextmenu', this.record, true);
    this.listening = [];
    this.last = null;
  }

  /**
   * The recorded caret, once: a later request without a new right-click gets null. `inFrame`: the
   * menu was opened in a frame, so only a caret recorded in a frame counts (and vice versa), and
   * only while focus is still in that frame: a right-click focuses the frame it lands in, also a
   * cross-origin one whose events never reach us, which would otherwise leave an older caret here.
   */
  take(inFrame: boolean): Range | null {
    const last = this.last;
    this.last = null;
    if (this.listening.length > 0) this.attach();
    if (last === null || last.inFrame !== inFrame || this.now() - last.at > CONTEXT_POINT_MAX_AGE_MS) return null;
    if (last.inFrame && !this.focusedIn(last.range.startContainer.ownerDocument)) return null;
    return last.range;
  }

  private focusedIn(document: Document | null): boolean {
    const { documents, inaccessible } = focusChain(this.document);
    return !inaccessible && documents[documents.length - 1] === document;
  }

  private readonly record = (event: Event): void => {
    this.last = null;
    const mouse = event as MouseEvent;
    const ignored = this.ignore();
    // By nodeType: a frame's nodes come from another window.
    const target = event.target as Node | null;
    // Our own player (its host is all the page sees of it) is not a place to read from.
    if (ignored !== null && typeof target?.nodeType === 'number' && ignored.contains(target)) return;
    const current = event.currentTarget as Node | null;
    const document = current?.nodeType === 9 ? (current as Document) : this.document;
    // Open shadow roots on the way to the target, so the caret can be reported inside them.
    const shadowRoots = event.composedPath().filter((entry): entry is ShadowRoot => (entry as Node).nodeType === 11 && 'host' in entry);
    const point = caretPointAt(document, mouse.clientX, mouse.clientY, shadowRoots);
    if (point === null) return;
    if (ignored !== null && ignored.contains(point.node)) return;
    try {
      const range = document.createRange();
      range.setStart(point.node, point.offset);
      range.collapse(true);
      this.last = { range, at: this.now(), inFrame: document !== this.document };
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
    // Text in a same-origin frame: its rect is in the frame's viewport.
    if (inTopViewport(rect, range.startContainer.ownerDocument).bottom > 0) return index;
  }
  return null;
}
