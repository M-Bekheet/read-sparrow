import { describe, expect, it } from 'vitest';
import { extract } from '../extract';
import { loadFixture, textNodeOf } from './helpers';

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
