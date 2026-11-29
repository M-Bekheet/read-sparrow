/**
 * Double-click to seek (SK-1..SK-5).
 *
 * The listener only exists while a session owns the page, ignores links, controls, editable text
 * and our own player, resolves the caret with `caretPositionFromPoint` (falling back to the older
 * `caretRangeFromPoint`) and reports the start of the clicked word through the segment map.
 *
 * Same-origin frames get their own listener (their events never reach the page). In an open shadow
 * root the real target comes from `composedPath()`, and the caret from `caretPositionFromPoint`
 * with the root passed in `shadowRoots`, where the browser supports that option; elsewhere such a
 * double-click resolves to the host and seeks nothing.
 */

import type { SegmentMapLike } from '../text/types';

const BLOCKED_SELECTOR = [
  'a',
  'button',
  'input',
  'select',
  'textarea',
  'label',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="slider"]',
  '[role="tab"]',
].join(', ');

/** Whitespace boundaries define words for seek purposes (matches the text pipeline's offsets). */
const SPACE = /[\s\u00a0\u200b]/;

/** Punctuation trimmed from both ends so the highlight and the seek land on the word itself. */
const EDGE_PUNCTUATION = /["'“”‘’«»()[\]{}<>.,;:!?¡¿—–-]/;

export interface WordBounds {
  start: number;
  end: number;
}

export interface CaretPoint {
  node: Node;
  offset: number;
}

export interface SeekRequest {
  sentenceId: string;
  charOffset: number;
  range: Range;
}

/** By `nodeType`, not `instanceof`: nodes of a same-origin frame come from another window. */
function toElement(target: EventTarget | null): Element | null {
  const node = target as Node | null;
  if (node === null || typeof node.nodeType !== 'number') return null;
  if (node.nodeType === 1) return node as Element;
  return node.parentElement;
}

/** True when an ancestor is contenteditable (including plaintext-only, excluding ="false"). */
export function isContentEditableElement(element: Element | null): boolean {
  let current: Element | null = element;
  while (current !== null) {
    const attribute = current.getAttribute('contenteditable');
    if (attribute !== null) return attribute.trim().toLowerCase() !== 'false';
    current = current.parentElement;
  }
  return false;
}

/**
 * SK-4: links, buttons, form fields, editable text, labels/summaries and the player itself never
 * start a seek. The page's normal double-click behavior is left untouched.
 */
export function isBlockedSeekTarget(target: EventTarget | null, playerHost: Element | null): boolean {
  const element = toElement(target);
  if (element === null) return true;
  if (playerHost !== null && (element === playerHost || playerHost.contains(element))) return true;
  if (element.closest(BLOCKED_SELECTOR) !== null) return true;
  if (isContentEditableElement(element)) return true;
  return false;
}

/**
 * Resolves the caret under a viewport point; tolerant of both caret APIs and of missing support.
 * `shadowRoots`: open roots the caret may be reported in (otherwise it is retargeted to the host).
 */
export function caretPointAt(document: Document, x: number, y: number, shadowRoots: ShadowRoot[] = []): CaretPoint | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
      options?: { shadowRoots: ShadowRoot[] },
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof doc.caretPositionFromPoint === 'function') {
    const position = shadowRoots.length > 0 ? doc.caretPositionFromPoint(x, y, { shadowRoots }) : doc.caretPositionFromPoint(x, y);
    if (position !== null && position !== undefined && position.offsetNode !== null) {
      return { node: position.offsetNode, offset: position.offset };
    }
  }
  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y);
    if (range !== null) return { node: range.startContainer, offset: range.startOffset };
  }
  return null;
}

/**
 * Expands a caret offset to the word around it. Whitespace is skipped forward (a caret in the gap
 * after a word belongs to the next word), punctuation is trimmed at both ends.
 */
export function wordBoundsAt(text: string, offset: number): WordBounds | null {
  if (text.length === 0) return null;
  let at = Math.min(Math.max(0, Math.trunc(offset)), text.length - 1);

  if (SPACE.test(text[at] ?? '')) {
    while (at < text.length && SPACE.test(text[at] ?? '')) at += 1;
    if (at >= text.length) return null;
  }

  let start = at;
  let end = at + 1;
  while (start > 0 && !SPACE.test(text[start - 1] ?? '')) start -= 1;
  while (end < text.length && !SPACE.test(text[end] ?? '')) end += 1;

  while (start < end && EDGE_PUNCTUATION.test(text[start] ?? '')) start += 1;
  while (end > start && EDGE_PUNCTUATION.test(text[end - 1] ?? '')) end -= 1;

  return end > start ? { start, end } : null;
}

export interface DoubleClickSeekOptions {
  document: Document;
  /** Null while no session exists (SK-5). */
  segmentMap: () => SegmentMapLike | null;
  playerHost: () => Element | null;
  /** Same-origin frame documents to listen in as well (looked up on every attach). */
  frames?: () => Document[];
  /** Called after the caret resolved to a word inside the extracted content. */
  onSeek: (request: SeekRequest) => void;
}

export class DoubleClickSeek {
  private readonly options: DoubleClickSeekOptions;
  /** The page and the same-origin frame documents a listener is on. */
  private listening: Document[] = [];

  constructor(options: DoubleClickSeekOptions) {
    this.options = options;
  }

  /** Listens in the page and in its current same-origin frames (again on every call). */
  attach(): void {
    const documents = [this.options.document, ...(this.options.frames?.() ?? [])];
    for (const document of this.listening) {
      if (!documents.includes(document)) document.removeEventListener('dblclick', this.handleDoubleClick);
    }
    for (const document of documents) {
      if (!this.listening.includes(document)) document.addEventListener('dblclick', this.handleDoubleClick);
    }
    this.listening = documents;
  }

  detach(): void {
    for (const document of this.listening) document.removeEventListener('dblclick', this.handleDoubleClick);
    this.listening = [];
  }

  private readonly handleDoubleClick = (event: MouseEvent): void => {
    const map = this.options.segmentMap();
    if (map === null) return;
    // The innermost target, inside open shadow roots too (event.target is retargeted to the host).
    const path = event.composedPath();
    const target = path[0] ?? event.target;
    if (isBlockedSeekTarget(target, this.options.playerHost())) return;

    // A frame's listener gets coordinates in that frame's viewport.
    const current = event.currentTarget as Node | null;
    const document = current?.nodeType === 9 ? (current as Document) : this.options.document;
    const shadowRoots = path.filter((entry): entry is ShadowRoot => (entry as Node).nodeType === 11 && 'host' in entry);
    const point = caretPointAt(document, event.clientX, event.clientY, shadowRoots);
    if (point === null) return;

    const located = map.locate(point.node, point.offset);
    if (located === null) return;

    const sentence = map.getSentence(located.sentenceId);
    if (sentence === undefined) return;

    const bounds = wordBoundsAt(sentence.text, located.charOffset);
    if (bounds === null) return;

    const range = map.rangeFor(located.sentenceId, bounds.start, bounds.end);
    if (range === null) return;

    this.options.onSeek({ sentenceId: located.sentenceId, charOffset: bounds.start, range });
  };
}
