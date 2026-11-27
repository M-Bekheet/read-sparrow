import { describe, expect, it } from 'vitest';
import { extract } from '../extract';
import { detectMainContent } from '../readability';
import { allSentenceText, loadFixture, textNodeOf } from './helpers';

function paragraphRange(document: Document, id: string): { range: Range; node: Text } {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`missing #${id}`);
  const node = textNodeOf(element);
  const range = document.createRange();
  range.selectNodeContents(node);
  return { range, node };
}

describe('selection mode', () => {
  it('reads only the selected block', () => {
    const document = loadFixture('selection.html');
    const { range } = paragraphRange(document, 'second');
    const extraction = extract(document, { mode: 'selection', selection: range });

    expect(extraction.mode).toBe('selection');
    expect(extraction.noMainContent).toBe(false);
    expect(extraction.blocks.length).toBe(1);
    expect(extraction.blocks[0]?.element.id).toBe('second');
    expect(extraction.sentences.length).toBeGreaterThan(0);
    for (const sentence of extraction.sentences) {
      expect(sentence.text).not.toContain('first paragraph');
      expect(sentence.text).not.toContain('third paragraph');
    }
  });

  it('clips a selection that starts mid-paragraph', () => {
    const document = loadFixture('selection.html');
    const { node } = paragraphRange(document, 'second');
    const start = node.data.indexOf('It starts with a clear marker sentence');
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, node.data.length);

    const extraction = extract(document, { mode: 'selection', selection: range });
    expect(extraction.sentences.length).toBeGreaterThan(0);
    expect(extraction.sentences[0]?.text.startsWith('It starts with a clear marker')).toBe(true);
    const text = extraction.sentences.map((sentence) => sentence.text).join(' ');
    expect(text).not.toContain('The second paragraph is the one');
  });

  it('locates a selection start inside the main content (PB-1)', () => {
    const document = loadFixture('selection.html');
    const { range, node } = paragraphRange(document, 'second');
    const extraction = extract(document, { mode: 'main' });
    expect(extraction.noMainContent).toBe(false);

    const marker = node.data.indexOf('marker sentence');
    const located = extraction.segmentMap.locate(range.startContainer, range.startOffset);
    expect(located).not.toBeNull();
    if (located === null) return;
    const sentence = extraction.segmentMap.getSentence(located.sentenceId);
    expect(sentence?.text).toContain('The second paragraph');

    const markerPoint = extraction.segmentMap.locate(node, marker);
    expect(markerPoint).not.toBeNull();
    if (markerPoint === null) return;
    expect(extraction.segmentMap.getSentence(markerPoint.sentenceId)?.text).toContain(
      'marker sentence',
    );
    const char = extraction.segmentMap.rangeFor(
      markerPoint.sentenceId,
      markerPoint.charOffset,
      markerPoint.charOffset + 1,
    );
    expect(char?.toString()).toBe(node.data[marker]);
  });

  it('falls back to selection mode when the selection is outside the article', () => {
    const document = loadFixture('selection.html');
    const { range } = paragraphRange(document, 'sidebar');
    const main = extract(document, { mode: 'main' });
    expect(main.segmentMap.locate(range.startContainer, range.startOffset)).toBeNull();

    const selected = extract(document, { mode: 'selection', selection: range });
    expect(selected.sentences.length).toBeGreaterThan(0);
    expect(selected.sentences.map((sentence) => sentence.text).join(' ')).toContain(
      'Sidebar text that is outside the article',
    );
  });

  it('returns an empty extraction for a collapsed selection', () => {
    const document = loadFixture('selection.html');
    const { node } = paragraphRange(document, 'second');
    const range = document.createRange();
    range.setStart(node, 5);
    range.setEnd(node, 5);

    const extraction = extract(document, { mode: 'selection', selection: range });
    expect(extraction.sentences).toHaveLength(0);
    expect(extraction.blocks).toHaveLength(0);
  });
});

describe('selection start resolution (PB-1/US-2)', () => {
  /** The whitespace-only text node directly before `element`, as an element container point. */
  function whitespaceBefore(element: Element): { parent: Element; index: number } {
    const parent = element.parentElement;
    if (parent === null) throw new Error('no parent element');
    const index = [...parent.childNodes].indexOf(element) - 1;
    const sibling = parent.childNodes[index];
    if (sibling === undefined || sibling.nodeType !== 3) {
      throw new Error('no whitespace node before the element');
    }
    return { parent, index };
  }

  it('resolves a selection that starts on a whitespace node between blocks', () => {
    const document = loadFixture('selection.html');
    const extraction = extract(document, { mode: 'main' });
    const second = document.getElementById('second');
    expect(second).not.toBeNull();
    if (second === null) return;
    const { parent, index } = whitespaceBefore(second);

    // The raw point is a boundary node: there is no sentence there.
    expect(extraction.segmentMap.locate(parent, index)).toBeNull();

    const range = document.createRange();
    range.setStart(parent, index);
    range.setEnd(textNodeOf(second), 12);
    const located = extraction.segmentMap.locateRange(range);
    expect(located).not.toBeNull();
    if (located === null) return;
    expect(extraction.segmentMap.getSentence(located.sentenceId)?.text).toContain(
      'The second paragraph is the one',
    );
    expect(located.charOffset).toBe(0);
  });

  it('resolves a selection that starts at the end of the previous block to the next block', () => {
    const document = loadFixture('selection.html');
    const extraction = extract(document, { mode: 'main' });
    const first = textNodeOf(document.getElementById('first'));
    const second = textNodeOf(document.getElementById('second'));

    const endOfFirst = extraction.segmentMap.locate(first, first.data.length);
    expect(endOfFirst).not.toBeNull();
    if (endOfFirst === null) return;
    expect(extraction.segmentMap.blockOf(endOfFirst.sentenceId)?.element.id).toBe('first');

    const range = document.createRange();
    range.setStart(first, first.data.length);
    range.setEnd(second, 12);
    const located = extraction.segmentMap.locateRange(range);
    expect(located).not.toBeNull();
    if (located === null) return;
    expect(extraction.segmentMap.getSentence(located.sentenceId)?.text).toContain(
      'The second paragraph is the one',
    );
    expect(located.charOffset).toBe(0);
  });

  it('resolves a selection that starts on an element boundary before skipped content', () => {
    const document = loadFixture('news-article.html');
    const extraction = extract(document, { mode: 'main' });
    const article = document.querySelector('article');
    expect(article).not.toBeNull();
    if (article === null) return;

    const skipped = article.querySelector('.ad-slot');
    expect(skipped).not.toBeNull();
    if (skipped === null) return;
    const index = [...article.childNodes].indexOf(skipped);
    expect(index).toBeGreaterThan(0);
    expect(extraction.segmentMap.locate(article, index)).toBeNull();

    const nextParagraph = [...article.querySelectorAll(':scope > p')].find((element) =>
      (element.textContent ?? '').includes('Park advocates plan to plant'),
    );
    expect(nextParagraph).toBeDefined();
    if (nextParagraph === undefined) return;
    const nextText = textNodeOf(nextParagraph);

    const range = document.createRange();
    range.setStart(article, index);
    range.setEnd(nextText, 20);
    const located = extraction.segmentMap.locateRange(range);
    expect(located).not.toBeNull();
    if (located === null) return;
    expect(extraction.segmentMap.getSentence(located.sentenceId)?.text).toContain(
      'Park advocates plan to plant',
    );
  });

  it('returns null when no part of the selection is in the extraction', () => {
    const document = loadFixture('selection.html');
    const extraction = extract(document, { mode: 'main' });
    const { range } = paragraphRange(document, 'sidebar');
    expect(extraction.segmentMap.locateRange(range)).toBeNull();
  });
});

describe('selection on a Reddit post (US-2: reading continues past the selection)', () => {
  function greetingRange(document: Document): Range {
    const node = textNodeOf(document.getElementById('greeting'));
    const start = node.data.indexOf('Hi everybody,');
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + 'Hi everybody,'.length);
    return range;
  }

  it('maps the article back to the live page after Readability retries on a reparse', () => {
    const document = loadFixture('reddit-post.html');
    const main = detectMainContent(document);
    expect(main).not.toBeNull();
    const greeting = textNodeOf(document.getElementById('greeting'));
    expect(main?.liveTextNodes.has(greeting)).toBe(true);
    // Inline elements keep the space between them.
    expect(allSentenceText(extract(document, { mode: 'main' }))).toContain(
      'It was amazingly satisfying to hear',
    );
  });

  it('starts at the selected words in the main content and reads on to the end of the post', () => {
    const document = loadFixture('reddit-post.html');
    const extraction = extract(document, { mode: 'main' });
    const at = extraction.segmentMap.locateRange(greetingRange(document));
    expect(at).not.toBeNull();
    const index = extraction.sentences.findIndex((sentence) => sentence.id === at?.sentenceId);
    expect(extraction.sentences[index]?.text).toBe('Hi everybody,');
    const rest = extraction.sentences.slice(index + 1).map((sentence) => sentence.text).join(' ');
    expect(rest).toContain('Happy to answer any question');
    expect(rest).not.toContain('Community rules');
  });

  it('keeps the page in whole-page mode when a layout wrapper holding <main> says "sidebar"', () => {
    const document = loadFixture('reddit-post.html');
    const extraction = extract(document, { mode: 'wholePage' });
    expect(extraction.segmentMap.locateRange(greetingRange(document))).not.toBeNull();
    const text = allSentenceText(extraction);
    expect(text).toContain('Happy to answer any question');
    // The real sidebar column (no <main> inside) is still chrome.
    expect(text).not.toContain('Community rules');
  });
});
