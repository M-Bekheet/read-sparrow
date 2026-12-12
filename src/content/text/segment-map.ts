/**
 * SegmentMap — the bridge between normalized sentence text and live DOM ranges.
 *
 * Consumers:
 *   - the highlighter calls `rangeFor(sentenceId, charStart, charEnd)`,
 *   - double-click seek and "start at selection" call `locate(node, offset)`,
 *   - the controller calls `revalidate(sentenceId)` before highlighting/continuing after the page
 *     mutated (EX-7, AC-HL-6).
 */

import type { Block, SegmentMapLike, Sentence, TextSegment } from './types';
import { textSlicesInRange } from './dom';
import type { NormalizedText } from './normalize';

/** Re-reads a block from the live DOM (`LiveDomContext`, or `DomContexts` across shadow roots and frames). */
export interface BlockReader {
  refresh(): void;
  readBlock(element: Element): NormalizedText;
}

export interface LocatedPosition {
  sentenceId: string;
  /** Offset into that sentence's text. */
  charOffset: number;
}

const TEXT_NODE = 3;

function clampOffset(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  const integer = Math.trunc(value);
  if (integer < 0) return 0;
  if (integer > max) return max;
  return integer;
}

function firstTextNode(node: Node): Text | null {
  if (node.nodeType === TEXT_NODE) return node as Text;
  const children = node.childNodes;
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    if (child === undefined) continue;
    const found = firstTextNode(child);
    if (found !== null) return found;
  }
  return null;
}

function lastTextNode(node: Node): Text | null {
  if (node.nodeType === TEXT_NODE) return node as Text;
  const children = node.childNodes;
  for (let index = children.length - 1; index >= 0; index -= 1) {
    const child = children[index];
    if (child === undefined) continue;
    const found = lastTextNode(child);
    if (found !== null) return found;
  }
  return null;
}

interface TextPoint {
  node: Text;
  offset: number;
}

/**
 * Resolves a DOM point (which may use an element container and a child index) to a text node and
 * an offset inside it. Returns null when the subtree has no text at all.
 */
function resolveTextPoint(node: Node, offset: number): TextPoint | null {
  if (node.nodeType === TEXT_NODE) {
    const text = node as Text;
    return { node: text, offset: clampOffset(offset, text.data.length) };
  }
  if (node.nodeType !== 1) return null;

  const children = node.childNodes;
  const requested = clampOffset(offset, children.length);

  if (requested < children.length) {
    const child = children[requested];
    if (child !== undefined) {
      const found = firstTextNode(child);
      if (found !== null) return { node: found, offset: 0 };
    }
    for (let index = requested + 1; index < children.length; index += 1) {
      const next = children[index];
      if (next === undefined) continue;
      const found = firstTextNode(next);
      if (found !== null) return { node: found, offset: 0 };
    }
  }

  for (let index = requested - 1; index >= 0; index -= 1) {
    const previous = children[index];
    if (previous === undefined) continue;
    const found = lastTextNode(previous);
    if (found !== null) return { node: found, offset: found.data.length };
  }

  const fallback = firstTextNode(node);
  return fallback === null ? null : { node: fallback, offset: 0 };
}

export class SegmentMap implements SegmentMapLike {
  private readonly document: Document;
  private readonly dom: BlockReader;
  private readonly blocks: Block[];
  private readonly allSentences: Sentence[];
  private readonly byId = new Map<string, Sentence>();
  private readonly byBlock = new Map<string, Sentence[]>();
  private readonly nodeIndex = new Map<Text, Block>();
  private readonly nodesByBlock = new Map<string, Set<Text>>();
  private readonly nodeSegmentsByBlock = new Map<string, Map<Text, TextSegment[]>>();
  private readonly blockByElement = new Map<Element, Block>();
  private readonly missing = new Set<string>();

  constructor(
    document: Document,
    blocks: Block[],
    sentences: Sentence[],
    dom: BlockReader,
  ) {
    this.document = document;
    this.dom = dom;
    this.blocks = blocks;
    this.allSentences = sentences;

    for (const block of blocks) this.reindexBlock(block);

    for (const sentence of sentences) {
      this.byId.set(sentence.id, sentence);
      const list = this.byBlock.get(sentence.blockId);
      if (list === undefined) this.byBlock.set(sentence.blockId, [sentence]);
      else list.push(sentence);
    }
    for (const list of this.byBlock.values()) list.sort((a, b) => a.start - b.start);
  }

  /**
   * Adds blocks and sentences of newly appended content (PDF pages built after the session began).
   * Existing blocks, sentences and ranges are untouched; ids and `blockIndex` must continue the
   * existing ones (`extractAppendedElements`). The arrays passed to the constructor grow too.
   */
  append(blocks: Block[], sentences: Sentence[]): void {
    for (const block of blocks) {
      this.blocks.push(block);
      this.reindexBlock(block);
    }
    const touched = new Set<string>();
    for (const sentence of sentences) {
      this.allSentences.push(sentence);
      this.byId.set(sentence.id, sentence);
      const list = this.byBlock.get(sentence.blockId);
      if (list === undefined) this.byBlock.set(sentence.blockId, [sentence]);
      else list.push(sentence);
      touched.add(sentence.blockId);
    }
    for (const id of touched) this.byBlock.get(id)?.sort((a, b) => a.start - b.start);
  }

  get sentences(): readonly Sentence[] {
    return this.allSentences;
  }

  getSentence(sentenceId: string): Sentence | undefined {
    return this.byId.get(sentenceId);
  }

  blockOf(sentenceId: string): Block | undefined {
    const sentence = this.byId.get(sentenceId);
    return sentence === undefined ? undefined : this.blocks[sentence.blockIndex];
  }

  /**
   * A live range for a slice of a sentence, or null when the sentence's nodes were removed.
   * `charStart`/`charEnd` are offsets into the sentence text (both optional).
   */
  rangeFor(sentenceId: string, charStart = 0, charEnd?: number): Range | null {
    const sentence = this.byId.get(sentenceId);
    if (sentence === undefined || this.missing.has(sentenceId)) return null;
    const block = this.blocks[sentence.blockIndex];
    if (block === undefined) return null;

    const length = sentence.end - sentence.start;
    const from = clampOffset(charStart, length);
    const to = charEnd === undefined ? length : clampOffset(charEnd, length);
    const lower = Math.min(from, to);
    const upper = Math.max(from, to);

    const absoluteStart = sentence.start + lower;
    const absoluteEnd = sentence.start + upper;
    if (absoluteEnd > absoluteStart) {
      for (const segment of block.segments) {
        if (segment.textStart >= absoluteEnd) break;
        if (segment.textStart + segment.length <= absoluteStart) continue;
        if (!this.isLive(segment.node)) return null;
      }
    }

    const start = this.pointForBlockOffset(block, absoluteStart);
    const end = this.pointForBlockOffset(block, absoluteEnd);
    if (start === null || end === null) return null;
    if (!this.isLive(start.node) || !this.isLive(end.node)) return null;

    try {
      // A sentence inside a same-origin frame gets a range from the frame's own document.
      const range = (start.node.ownerDocument ?? this.document).createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      return range;
    } catch {
      return null;
    }
  }

  /**
   * The first sentence a live selection intersects, plus the selected character inside it.
   *
   * `locate()` resolves a single DOM point, so a point on a boundary node finds no block and
   * returns null: the end of the previous block, an element offset that names a whitespace node,
   * or a node the extractor skipped (chrome inside the article). A selection still has text, so
   * walk the text nodes it covers in document order and take the first one the map knows. Used by
   * "start at selection" (PB-1/US-2) so a leading boundary node never hides the selected words.
   */
  locateRange(range: Range): LocatedPosition | null {
    if (range.collapsed) return this.locate(range.startContainer, range.startOffset);
    for (const slice of textSlicesInRange(range)) {
      const found = this.locate(slice.node, slice.start);
      if (found !== null) return found;
    }
    return null;
  }

  /** Inverse of `rangeFor`: which sentence and character does a live DOM point fall on? */
  locate(node: Node, offset: number): LocatedPosition | null {
    const point = resolveTextPoint(node, offset);
    if (point === null) return null;

    const block = this.nodeIndex.get(point.node);
    if (block === undefined) return null;

    const blockOffset = this.blockOffsetFor(block, point.node, point.offset);
    if (blockOffset === null) return null;

    const list = this.byBlock.get(block.id);
    if (list === undefined || list.length === 0) return null;

    let candidate: Sentence | null = null;
    let charOffset = 0;
    for (const sentence of list) {
      if (this.missing.has(sentence.id)) continue;
      if (blockOffset < sentence.start) {
        candidate = sentence;
        charOffset = 0;
        break;
      }
      if (blockOffset <= sentence.end) {
        candidate = sentence;
        charOffset = blockOffset - sentence.start;
        break;
      }
    }

    if (candidate === null) {
      for (let index = list.length - 1; index >= 0; index -= 1) {
        const sentence = list[index];
        if (sentence === undefined || this.missing.has(sentence.id)) continue;
        candidate = sentence;
        charOffset = sentence.text.length;
        break;
      }
    }

    return candidate === null ? null : { sentenceId: candidate.id, charOffset };
  }

  /**
   * Returns false when the sentence's live text nodes are gone or changed. Before giving up it
   * re-reads the block from the live DOM and tries to find the sentence text again.
   */
  revalidate(sentenceId: string): boolean {
    const sentence = this.byId.get(sentenceId);
    if (sentence === undefined) return false;
    const block = this.blocks[sentence.blockIndex];
    if (block === undefined) return false;
    if (!this.isLive(block.element)) {
      this.missing.add(sentenceId);
      return false;
    }

    if (this.sentenceMappingValid(sentence, block)) {
      this.missing.delete(sentenceId);
      return true;
    }

    this.dom.refresh();
    const rebuilt = this.dom.readBlock(block.element);
    block.text = rebuilt.text;
    block.segments = rebuilt.segments;
    this.reindexBlock(block);
    this.repositionBlockSentences(block);

    const updated = this.byId.get(sentenceId);
    if (updated === undefined || this.missing.has(sentenceId)) return false;
    return this.sentenceMappingValid(updated, block);
  }

  private pointForBlockOffset(block: Block, textOffset: number): TextPoint | null {
    const segments = block.segments;
    if (segments.length === 0) return null;

    const first = segments[0];
    const last = segments[segments.length - 1];
    if (first === undefined || last === undefined) return null;

    if (textOffset <= first.textStart) {
      return { node: first.node, offset: first.nodeStart };
    }
    if (textOffset >= block.text.length) {
      return { node: last.node, offset: last.nodeStart + last.length };
    }

    let low = 0;
    let high = segments.length - 1;
    let found = 0;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const segment = segments[middle];
      if (segment === undefined) break;
      if (segment.textStart <= textOffset) {
        found = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }

    const segment = segments[found];
    if (segment === undefined) return null;
    if (textOffset < segment.textStart + segment.length) {
      return {
        node: segment.node,
        offset: segment.nodeStart + (textOffset - segment.textStart),
      };
    }

    const next = segments[found + 1];
    if (next !== undefined) return { node: next.node, offset: next.nodeStart };
    return { node: segment.node, offset: segment.nodeStart + segment.length };
  }

  private blockOffsetFor(block: Block, node: Text, nodeOffset: number): number | null {
    const nodeSegments = this.nodeSegmentsByBlock.get(block.id)?.get(node);
    if (nodeSegments === undefined || nodeSegments.length === 0) return null;

    let low = 0;
    let high = nodeSegments.length - 1;
    let found = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const segment = nodeSegments[middle];
      if (segment === undefined) break;
      if (segment.nodeStart <= nodeOffset) {
        found = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }

    if (found === -1) {
      const first = nodeSegments[0];
      return first === undefined ? null : first.textStart;
    }

    const segment = nodeSegments[found];
    if (segment === undefined) return null;
    const delta = nodeOffset - segment.nodeStart;
    if (delta < segment.length) return segment.textStart + delta;

    const next = nodeSegments[found + 1];
    if (next !== undefined && nodeOffset < next.nodeStart) return next.textStart;
    return segment.textStart + segment.length;
  }

  /**
   * Whether a mapped node is still on the page. A node removed from its document is disconnected,
   * but text in a same-origin frame is different: when the frame navigates or its <iframe> is
   * removed, the old document still holds the node (so it stays connected) and only loses its
   * window. Ranges into it would paint nothing and measure as an empty box at the top.
   */
  private isLive(node: Node): boolean {
    if (!node.isConnected) return false;
    const owner = node.ownerDocument;
    return owner === null || owner === this.document || owner.defaultView !== null;
  }

  private sentenceMappingValid(sentence: Sentence, block: Block): boolean {
    for (const segment of block.segments) {
      if (segment.textStart >= sentence.end) break;
      if (segment.textStart + segment.length <= sentence.start) continue;
      if (!this.isLive(segment.node)) return false;

      // Validate only the part of the segment covered by this sentence. Whitespace is compared
      // loosely because a collapsed run points at a source newline/tab, not necessarily " ".
      const start = Math.max(segment.textStart, sentence.start);
      const end = Math.min(segment.textStart + segment.length, sentence.end);
      if (end <= start) continue;
      const nodeStart = segment.nodeStart + (start - segment.textStart);
      const current = segment.node.data.slice(nodeStart, nodeStart + (end - start));
      const expected = block.text.slice(start, end);
      for (let index = 0; index < expected.length; index += 1) {
        const expectedChar = expected[index];
        const currentChar = current[index];
        if (currentChar === undefined) return false;
        if (expectedChar === ' ') {
          if (!/\s/u.test(currentChar)) return false;
        } else if (expectedChar !== currentChar) {
          return false;
        }
      }
    }
    return this.rangeFor(sentence.id) !== null;
  }

  private reindexBlock(block: Block): void {
    const previousNodes = this.nodesByBlock.get(block.id);
    if (previousNodes !== undefined) {
      for (const node of previousNodes) {
        if (this.nodeIndex.get(node)?.id === block.id) this.nodeIndex.delete(node);
      }
    }

    const nodeSegments = new Map<Text, TextSegment[]>();
    const nodes = new Set<Text>();
    for (const segment of block.segments) {
      let list = nodeSegments.get(segment.node);
      if (list === undefined) {
        list = [];
        nodeSegments.set(segment.node, list);
      }
      list.push(segment);
      nodes.add(segment.node);
      this.nodeIndex.set(segment.node, block);
    }

    this.nodesByBlock.set(block.id, nodes);
    this.nodeSegmentsByBlock.set(block.id, nodeSegments);
    this.blockByElement.set(block.element, block);
  }

  /** Re-finds each sentence of a block in its freshly read text, in order. */
  private repositionBlockSentences(block: Block): void {
    const list = this.byBlock.get(block.id);
    if (list === undefined) return;

    let cursor = 0;
    for (const sentence of list) {
      this.missing.delete(sentence.id);
      const found = block.text.indexOf(sentence.text, cursor);
      if (found === -1) {
        this.missing.add(sentence.id);
        continue;
      }
      sentence.start = found;
      sentence.end = found + sentence.text.length;
      cursor = sentence.end;
    }
  }
}
