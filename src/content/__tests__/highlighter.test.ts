// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extract } from '../text';
import type { Block, Sentence, SegmentMapLike } from '../text';
import { Highlighter } from '../highlight/highlighter';
import { WORD_ESTIMATED_HIGHLIGHT, WORD_HIGHLIGHT } from '../highlight/styles';
import { installHighlightApiMock, loadFixture, type HighlightApiMock } from './helpers';

let api: HighlightApiMock;

beforeEach(() => {
  api = installHighlightApiMock();
});

afterEach(() => {
  api.restore();
});

function fakeMap(options: {
  sentences: Sentence[];
  blocks?: Map<string, Block>;
  rangeFor?: (sentenceId: string, start: number, end?: number) => Range | null;
  revalidate?: (sentenceId: string) => boolean;
}): SegmentMapLike {
  return {
    sentences: options.sentences,
    rangeFor: options.rangeFor ?? (() => null),
    locate: () => null,
    locateRange: () => null,
    revalidate: options.revalidate ?? (() => false),
    getSentence: (id) => options.sentences.find((sentence) => sentence.id === id),
    blockOf: (id) => options.blocks?.get(id),
  };
}

describe('Highlighter', () => {
  it('registers sentence and word highlights and paints ranges from the segment map', () => {
    const { document } = loadFixture('news-article.html');
    const extraction = extract(document, { mode: 'main' });
    const sentence = extraction.sentences[0];
    expect(sentence).toBeDefined();
    if (sentence === undefined) return;

    const highlighter = new Highlighter({
      document,
      segmentMap: extraction.segmentMap,
      onSkip: () => {},
      root: extraction.root,
      highlightApi: api.api,
    });
    highlighter.start();

    expect(api.registry.has('read-sparrow-sentence')).toBe(true);
    expect(api.registry.has(WORD_HIGHLIGHT)).toBe(true);

    const sentenceHighlight = api.registry.get('read-sparrow-sentence');
    const wordHighlight = api.registry.get(WORD_HIGHLIGHT);
    const result = highlighter.setPosition({
      sentenceId: sentence.id,
      charStart: 0,
      charEnd: sentence.text.length,
      estimated: false,
    });

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.range.toString()).toContain(sentence.text.slice(0, 10));
    expect(sentenceHighlight?.size).toBe(1);
    expect(wordHighlight?.size).toBe(1);

    highlighter.setPosition({
      sentenceId: sentence.id,
      charStart: 0,
      charEnd: 5,
      estimated: false,
    });
    // The same Highlight objects are reused on every word update.
    expect(api.registry.get('read-sparrow-sentence')).toBe(sentenceHighlight);
    expect(api.registry.get(WORD_HIGHLIGHT)).toBe(wordHighlight);
    expect(wordHighlight?.size).toBe(1);

    highlighter.destroy();
    expect(api.registry.size).toBe(0);
  });

  it('honours the sentence-only and off styles, live (Settings)', () => {
    const { document } = loadFixture('news-article.html');
    const extraction = extract(document, { mode: 'main' });
    const sentence = extraction.sentences[0];
    if (sentence === undefined) throw new Error('no sentence');
    const highlighter = new Highlighter({
      document,
      segmentMap: extraction.segmentMap,
      onSkip: () => {},
      root: extraction.root,
      highlightApi: api.api,
      style: 'sentence',
    });
    highlighter.start();
    const position = { sentenceId: sentence.id, charStart: 0, charEnd: 5, estimated: false };
    const result = highlighter.setPosition(position);
    expect(api.registry.get('read-sparrow-sentence')?.size).toBe(1);
    expect(api.registry.get(WORD_HIGHLIGHT)?.size).toBe(0);

    highlighter.setStyle('off');
    expect(api.registry.get('read-sparrow-sentence')?.size).toBe(0);
    const offResult = highlighter.setPosition(position);
    // Nothing painted, but the range still comes back for auto-scroll.
    expect(offResult.status).toBe('ok');
    expect(result.status).toBe('ok');
    expect(api.registry.get('read-sparrow-sentence')?.size).toBe(0);
    expect(api.registry.get(WORD_HIGHLIGHT)?.size).toBe(0);

    highlighter.setStyle('word');
    highlighter.setPosition(position);
    expect(api.registry.get(WORD_HIGHLIGHT)?.size).toBe(1);
    highlighter.destroy();
  });

  it('repaints with a new highlight color right away (Settings)', () => {
    const { document } = loadFixture('news-article.html');
    const extraction = extract(document, { mode: 'main' });
    const sentence = extraction.sentences[1];
    if (sentence === undefined) throw new Error('fixture has no second sentence');
    const highlighter = new Highlighter({
      document,
      segmentMap: extraction.segmentMap,
      onSkip: () => {},
      root: extraction.root,
      highlightApi: api.api,
    });
    highlighter.start();
    highlighter.setPosition({ sentenceId: sentence.id, charStart: 0, charEnd: 4, estimated: false });
    const before = highlighter.styles;
    // The default is the marker yellow.
    expect(before).toContain('rgba(234, 179, 8');

    highlighter.setColor('#4338ca');
    expect(highlighter.styles).not.toBe(before);
    expect(highlighter.styles).toContain('rgba(99, 102, 241');
    highlighter.destroy();
  });

  it('switches to the underline-only highlight name in estimated mode (HL-2)', () => {
    const { document } = loadFixture('news-article.html');
    const extraction = extract(document, { mode: 'main' });
    const sentence = extraction.sentences[1];
    expect(sentence).toBeDefined();
    if (sentence === undefined) return;

    const highlighter = new Highlighter({
      document,
      segmentMap: extraction.segmentMap,
      onSkip: () => {},
      root: extraction.root,
      highlightApi: api.api,
    });
    highlighter.start();

    highlighter.setPosition({
      sentenceId: sentence.id,
      charStart: 0,
      charEnd: 4,
      estimated: false,
    });
    const word = api.registry.get(WORD_HIGHLIGHT);
    expect(api.registry.has(WORD_ESTIMATED_HIGHLIGHT)).toBe(false);

    highlighter.setPosition({
      sentenceId: sentence.id,
      charStart: 0,
      charEnd: 4,
      estimated: true,
    });
    expect(api.registry.has(WORD_HIGHLIGHT)).toBe(false);
    expect(api.registry.get(WORD_ESTIMATED_HIGHLIGHT)).toBe(word);

    highlighter.setPosition({
      sentenceId: sentence.id,
      charStart: 4,
      charEnd: 9,
      estimated: false,
    });
    expect(api.registry.has(WORD_HIGHLIGHT)).toBe(true);
    expect(api.registry.has(WORD_ESTIMATED_HIGHLIGHT)).toBe(false);
    highlighter.destroy();
  });

  it('revalidates once, then reports a skipped sentence when the range is gone (EX-7)', () => {
    const sentence: Sentence = {
      id: 's0',
      blockId: 'b0',
      blockIndex: 0,
      kind: 'paragraph',
      text: 'Hello world.',
      lang: 'en',
      blockStart: true,
      start: 0,
      end: 12,
    };
    const revalidate = vi.fn(() => false);
    const onSkip = vi.fn();
    const { document } = loadFixture('news-article.html');

    const highlighter = new Highlighter({
      document,
      segmentMap: fakeMap({ sentences: [sentence], revalidate }),
      onSkip,
      root: document.body,
      highlightApi: api.api,
    });
    highlighter.start();
    const result = highlighter.setPosition({
      sentenceId: 's0',
      charStart: 0,
      charEnd: 5,
      estimated: false,
    });

    expect(result).toEqual({ status: 'skipped', sentenceId: 's0' });
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(onSkip).toHaveBeenCalledWith('s0');
    highlighter.destroy();
  });

  it('uses the revalidated range after a mutation', () => {
    const { document } = loadFixture('news-article.html');
    const paragraph = document.querySelector('main p');
    expect(paragraph).not.toBeNull();
    if (paragraph === null) return;
    const node = paragraph.firstChild;
    expect(node).not.toBeNull();
    if (node === null) return;

    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 4);

    const sentence: Sentence = {
      id: 's0',
      blockId: 'b0',
      blockIndex: 0,
      kind: 'paragraph',
      text: 'The city',
      lang: 'en',
      blockStart: true,
      start: 0,
      end: 8,
    };
    let valid = false;
    const revalidate = vi.fn(() => {
      valid = true;
      return true;
    });

    const highlighter = new Highlighter({
      document,
      segmentMap: fakeMap({
        sentences: [sentence],
        rangeFor: () => (valid ? range : null),
        revalidate,
      }),
      onSkip: () => {},
      root: document.body,
      highlightApi: api.api,
    });
    highlighter.start();

    const result = highlighter.setPosition({
      sentenceId: 's0',
      charStart: 0,
      charEnd: 4,
      estimated: false,
    });
    expect(result.status).toBe('ok');
    expect(revalidate).toHaveBeenCalledTimes(1);
    highlighter.destroy();
  });

  it('marks sentences dirty on mutation and revalidates lazily', async () => {
    const { document } = loadFixture('news-article.html');
    const extraction = extract(document, { mode: 'main' });
    const sentence = extraction.sentences[0];
    expect(sentence).toBeDefined();
    if (sentence === undefined) return;
    const revalidate = vi.spyOn(extraction.segmentMap, 'revalidate');

    const highlighter = new Highlighter({
      document,
      segmentMap: extraction.segmentMap,
      onSkip: () => {},
      root: extraction.root,
      highlightApi: api.api,
    });
    highlighter.start();

    highlighter.setPosition({
      sentenceId: sentence.id,
      charStart: 0,
      charEnd: 3,
      estimated: false,
    });
    expect(revalidate).not.toHaveBeenCalled();

    const block = extraction.segmentMap.blockOf(sentence.id);
    expect(block).toBeDefined();
    if (block === undefined) return;
    const node = document.createTextNode(' extra words');
    block.element.appendChild(node);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    highlighter.setPosition({
      sentenceId: sentence.id,
      charStart: 0,
      charEnd: 3,
      estimated: false,
    });
    expect(revalidate).toHaveBeenCalledTimes(1);
    highlighter.destroy();
  });

  it('revalidates once after a mutation outside any block, then trusts the range again', async () => {
    const { document } = loadFixture('news-article.html');
    const blockElement = document.createElement('p');
    blockElement.textContent = 'Hello world.';
    const root = document.createElement('div');
    root.appendChild(blockElement);
    document.body.appendChild(root);

    const range = document.createRange();
    const textNode = blockElement.firstChild;
    expect(textNode).not.toBeNull();
    if (textNode === null) return;
    range.setStart(textNode, 0);
    range.setEnd(textNode, 5);

    const sentence: Sentence = {
      id: 's0',
      blockId: 'b0',
      blockIndex: 0,
      kind: 'paragraph',
      text: 'Hello world.',
      lang: 'en',
      blockStart: true,
      start: 0,
      end: 12,
    };
    const block: Block = {
      id: 'b0',
      kind: 'paragraph',
      element: blockElement,
      text: 'Hello world.',
      segments: [],
      lang: 'en',
      langTag: null,
      langUnsupported: false,
    };
    const revalidate = vi.fn(() => true);
    const highlighter = new Highlighter({
      document,
      segmentMap: fakeMap({
        sentences: [sentence],
        blocks: new Map([['s0', block]]),
        rangeFor: () => range,
        revalidate,
      }),
      onSkip: () => {},
      root,
      highlightApi: api.api,
    });
    highlighter.start();

    // A child added to the content root does not belong to any block: every sentence is dirty.
    const noise = document.createElement('span');
    noise.textContent = 'noise';
    root.appendChild(noise);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    highlighter.setPosition({ sentenceId: 's0', charStart: 0, charEnd: 5, estimated: false });
    expect(revalidate).toHaveBeenCalledTimes(1);
    highlighter.setPosition({ sentenceId: 's0', charStart: 0, charEnd: 5, estimated: false });
    expect(revalidate).toHaveBeenCalledTimes(1);
    highlighter.destroy();
  });

  it('clears the sentence highlight and paints the clicked word optimistically (SK-3)', () => {
    const { document } = loadFixture('news-article.html');
    const extraction = extract(document, { mode: 'main' });
    const sentence = extraction.sentences[0];
    expect(sentence).toBeDefined();
    if (sentence === undefined) return;

    const highlighter = new Highlighter({
      document,
      segmentMap: extraction.segmentMap,
      onSkip: () => {},
      root: extraction.root,
      highlightApi: api.api,
    });
    highlighter.start();
    highlighter.setPosition({
      sentenceId: sentence.id,
      charStart: 0,
      charEnd: 4,
      estimated: false,
    });

    const range = extraction.segmentMap.rangeFor(sentence.id, 2, 6);
    expect(range).not.toBeNull();
    if (range === null) return;
    highlighter.showOptimistic(range);

    expect(api.registry.get('read-sparrow-sentence')?.size).toBe(0);
    expect(api.registry.get(WORD_HIGHLIGHT)?.size).toBe(1);
    expect(api.registry.get(WORD_HIGHLIGHT)?.ranges[0]?.toString()).toBe(range.toString());
    highlighter.destroy();
  });

  it('adopts and removes its stylesheet and picks a dark palette on dark blocks', () => {
    const { document } = loadFixture('news-article.html');
    const extraction = extract(document, { mode: 'main' });
    const sentence = extraction.sentences[0];
    expect(sentence).toBeDefined();
    if (sentence === undefined) return;
    const block = extraction.segmentMap.blockOf(sentence.id);
    expect(block).toBeDefined();
    if (block === undefined) return;

    block.element.setAttribute(
      'style',
      'background-color: rgb(18, 18, 22); color: rgb(240, 240, 240)',
    );

    const before = document.adoptedStyleSheets.length;

    const highlighter = new Highlighter({
      document,
      segmentMap: extraction.segmentMap,
      onSkip: () => {},
      root: extraction.root,
      highlightApi: api.api,
    });
    highlighter.start();
    expect(document.adoptedStyleSheets.length).toBe(before + 1);
    expect(highlighter.styles).toContain('rgba(234, 179, 8');

    highlighter.setPosition({
      sentenceId: sentence.id,
      charStart: 0,
      charEnd: 3,
      estimated: false,
    });
    // Yellow lightened for the dark block.
    expect(highlighter.styles).toContain('rgba(239, 198, 70');
    expect(highlighter.styles).toContain('::highlight(read-sparrow-word-estimated)');
    highlighter.destroy();
    expect(document.adoptedStyleSheets.length).toBe(before);
  });
});
