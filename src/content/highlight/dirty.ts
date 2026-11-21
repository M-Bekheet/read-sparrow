/**
 * Lazy dirty tracking for page mutations (EX-7, AC-HL-6).
 *
 * A MutationObserver on the content root marks the sentences of the block that changed. Nothing
 * is re-read here: the highlighter only calls `SegmentMap.revalidate` when it is about to paint a
 * sentence marked dirty, so a chatty page never turns into continuous main-thread work.
 */

export class DirtySentences {
  private readonly dirty = new Set<string>();
  private readonly byElement: Map<Element, string[]>;
  private readonly allIds: string[];
  private readonly root: Element | null;

  constructor(byElement: Map<Element, string[]>, root: Element | null) {
    this.byElement = byElement;
    this.root = root;
    this.allIds = [...byElement.values()].flat();
  }

  get isEmpty(): boolean {
    return this.dirty.size === 0;
  }

  has(sentenceId: string): boolean {
    return this.dirty.has(sentenceId);
  }

  /** Marks the sentences of every extracted ancestor block of `node`. */
  mark(node: Node | null): void {
    if (node === null) return;
    let element: Element | null =
      node.nodeType === 1 ? (node as Element) : (node.parentElement ?? null);
    let found = false;
    while (element !== null) {
      const ids = this.byElement.get(element);
      if (ids !== undefined) {
        found = true;
        for (const id of ids) this.dirty.add(id);
      }
      if (element === this.root || element === element.ownerDocument.documentElement) break;
      element = element.parentElement;
    }
    // A mutation outside every known block (e.g. the content root itself) can move any sentence,
    // so every sentence is revalidated lazily instead of trusting stale ranges.
    if (!found) this.markAll();
  }

  markAll(): void {
    for (const id of this.allIds) this.dirty.add(id);
  }

  clear(sentenceId: string): void {
    this.dirty.delete(sentenceId);
  }

  clearAll(): void {
    this.dirty.clear();
  }
}
