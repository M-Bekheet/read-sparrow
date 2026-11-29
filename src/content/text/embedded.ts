/**
 * Text inside open shadow roots and same-origin iframes.
 *
 * No extra permission and no `all_frames`: the content script runs in the top frame only and reads
 * a same-origin frame's document directly (`contentDocument`). Closed shadow roots and
 * cross-origin frames give no access and are skipped silently.
 *
 * Order is the rendered (flat-tree) order: a shadow host contributes its shadow tree, where each
 * `<slot>` stands for the light-DOM nodes assigned to it (or its fallback content), so every text
 * node is visited at most once and light children that are not slotted (not rendered) are not
 * visited at all. A frame contributes its document's body at the frame's position.
 */

import type { NodeSlice, NormalizedText } from './normalize';
import type { BlockInfo, LiveDomContext } from './dom';

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const DOCUMENT_NODE = 9;
const DOCUMENT_FRAGMENT_NODE = 11;

/** The root of one DOM tree that holds readable text: the page, a frame's document or a shadow root. */
export type TreeRoot = Document | ShadowRoot;

/** A same-origin frame's document with a body, or null (cross-origin, not loaded, not a frame). */
export function frameDocument(element: Element): Document | null {
  const tag = element.tagName.toUpperCase();
  if (tag !== 'IFRAME' && tag !== 'FRAME') return null;
  try {
    const document = (element as HTMLIFrameElement).contentDocument;
    return document?.body ? document : null;
  } catch {
    // Some engines throw instead of returning null for a cross-origin frame.
    return null;
  }
}

/** Nesting deeper than this is not followed (a guard, not a real-world limit). */
const MAX_FRAME_DEPTH = 16;

/**
 * Every same-origin frame document under `document`, nested ones included (for listeners that must
 * be added per document: events inside a frame never reach the page). Frames inside shadow roots
 * are not looked for.
 */
export function sameOriginFrameDocuments(document: Document): Document[] {
  const found: Document[] = [];
  const visit = (current: Document, depth: number): void => {
    if (depth >= MAX_FRAME_DEPTH) return;
    for (const element of current.querySelectorAll('iframe, frame')) {
      const inner = frameDocument(element);
      if (inner === null || found.includes(inner)) continue;
      found.push(inner);
      visit(inner, depth + 1);
    }
  };
  visit(document, 0);
  return found;
}

/**
 * The documents focus passes through, from `document` to the innermost focused same-origin frame.
 * Clicking, right-clicking or selecting text in a frame focuses it (and clicking the page moves
 * focus back), while each document keeps its own older selection. `inaccessible`: focus went on
 * into a frame that cannot be read (cross-origin), so it does not end in the last document listed.
 */
export function focusChain(document: Document): { documents: Document[]; inaccessible: boolean } {
  const documents = [document];
  let current = document;
  for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
    const active = current.activeElement;
    if (active === null) break;
    const inner = frameDocument(active);
    if (inner === null) {
      const tag = active.tagName.toUpperCase();
      return { documents, inaccessible: tag === 'IFRAME' || tag === 'FRAME' };
    }
    documents.push(inner);
    current = inner;
  }
  return { documents, inaccessible: false };
}

function isSlot(element: Element): element is HTMLSlotElement {
  return element.tagName.toUpperCase() === 'SLOT' && typeof (element as HTMLSlotElement).assignedNodes === 'function';
}

/**
 * Visits text nodes under `scope` in rendered order, descending into open shadow roots and
 * same-origin frames when `enter(host, frame)` allows it. A host that is not entered is skipped
 * entirely (shadow content and light children alike).
 */
export function walkComposed(
  scope: Node,
  visit: (node: Text, slot: HTMLSlotElement | null) => void,
  enter: (host: Element, frame: boolean) => boolean,
): void {
  // `slot`: the shadow-tree slot that shows this light-DOM node, if any (for its block).
  const walk = (node: Node, slot: HTMLSlotElement | null): void => {
    if (node.nodeType === TEXT_NODE) {
      visit(node as Text, slot);
      return;
    }
    if (node.nodeType === ELEMENT_NODE) {
      const element = node as Element;
      const shadow = element.shadowRoot;
      if (shadow !== null && shadow !== undefined) {
        if (enter(element, false)) walkChildren(shadow, null);
        return;
      }
      const frame = frameDocument(element);
      if (frame !== null) {
        if (frame.body !== null && enter(element, true)) walk(frame.body, null);
        return;
      }
      if (isSlot(element) && element.getRootNode() !== element.ownerDocument) {
        const assigned = element.assignedNodes();
        if (assigned.length > 0) {
          for (const child of assigned) walk(child, element);
          return;
        }
      }
      walkChildren(element, slot);
      return;
    }
    if (node.nodeType === DOCUMENT_NODE || node.nodeType === DOCUMENT_FRAGMENT_NODE) walkChildren(node, slot);
  };
  const walkChildren = (parent: Node, slot: HTMLSlotElement | null): void => {
    for (let child = parent.firstChild; child !== null; child = child.nextSibling) walk(child, slot);
  };
  walk(scope, null);
}

/**
 * One `LiveDomContext` per tree (the page, each shadow root, each frame document), so skip rules,
 * computed styles and `lang` lookups run against the right document and stop at the right root.
 */
export class DomContexts {
  private readonly byRoot = new Map<TreeRoot, LiveDomContext>();

  constructor(
    readonly main: LiveDomContext,
    private readonly create: (root: TreeRoot) => LiveDomContext,
  ) {
    this.byRoot.set(main.document, main);
  }

  forNode(node: Node): LiveDomContext {
    const root = node.getRootNode() as Node;
    if (root.nodeType !== DOCUMENT_NODE && root.nodeType !== DOCUMENT_FRAGMENT_NODE) return this.main;
    const tree = root as TreeRoot;
    let context = this.byRoot.get(tree);
    if (context === undefined) {
      context = this.create(tree);
      this.byRoot.set(tree, context);
    }
    return context;
  }

  /** True for nodes outside the page's own document tree (a shadow root or a frame). */
  isEmbedded(node: Node): boolean {
    return node.getRootNode() !== this.main.document;
  }

  refresh(): void {
    for (const context of this.byRoot.values()) context.refresh();
  }

  /** The extractor's rule for which shadow hosts and frames it read into; re-reads follow it. */
  enter: (host: Element, frame: boolean) => boolean = () => false;

  /**
   * The block a text node is read in: its own, except slotted inline text whose own block is
   * outside its shadow host (the article, say), which is shown inside the host's block around the
   * slot and belongs there.
   */
  blockInfoFor(node: Text, slot: HTMLSlotElement | null): BlockInfo | null {
    const info = this.forNode(node).blockInfo(node);
    if (info !== null && slot !== null) {
      const host = (slot.getRootNode() as ShadowRoot).host as Element | undefined;
      if (host !== undefined && info.element.contains(host)) return this.forNode(slot).blockInfoFrom(slot);
    }
    return info;
  }

  readBlock(element: Element): NormalizedText {
    const context = this.forNode(element);
    if (!this.isEmbedded(element)) return context.readBlock(element);
    // A block inside a shadow root or a frame is re-read the way the extractor walked it: slotted
    // light-DOM text shown in it is not among its descendants, and nested hosts follow `enter`.
    const slices: NodeSlice[] = [];
    walkComposed(
      element,
      (node, slot) => {
        if (node.data.length > 0 && this.blockInfoFor(node, slot)?.element === element) {
          slices.push({ node, start: 0, end: node.data.length });
        }
      },
      this.enter,
    );
    return context.normalize(slices);
  }
}
