import { describe, expect, it } from 'vitest';
import { extract } from '../extract';
import { normalizePlainText } from '../normalize';
import { loadFixture, textNodeOf } from './helpers';

describe('SegmentMap ranges', () => {
  it('round-trips every sentence back to the DOM text', () => {
    const extraction = extract(loadFixture('news-article.html'), { mode: 'main' });
    expect(extraction.sentences.length).toBeGreaterThan(4);

    for (const sentence of extraction.sentences) {
      const range = extraction.segmentMap.rangeFor(sentence.id);
      expect(range, `missing range for ${sentence.id}`).not.toBeNull();
      expect(normalizePlainText(range?.toString() ?? '')).toBe(
        normalizePlainText(sentence.text),
      );
    }
  });

  it('maps sub-sentence word ranges', () => {
    const extraction = extract(loadFixture('news-article.html'), { mode: 'main' });
    const sentence = extraction.sentences.find((candidate) =>
      candidate.text.includes('city council voted'),
    );
    expect(sentence).toBeDefined();
    if (sentence === undefined) return;

    const start = sentence.text.indexOf('city council');
    const range = extraction.segmentMap.rangeFor(
      sentence.id,
      start,
      start + 'city council'.length,
    );
    expect(range?.toString()).toBe('city council');
  });

  it('locate() is the inverse of rangeFor() for character positions', () => {
    const extraction = extract(loadFixture('news-article.html'), { mode: 'main' });

    for (const sentence of extraction.sentences) {
      for (let offset = 0; offset < sentence.text.length; offset += 1) {
        if (sentence.text[offset] === ' ') continue;
        const range = extraction.segmentMap.rangeFor(sentence.id, offset, offset + 1);
        expect(range, `range at ${sentence.id}:${offset}`).not.toBeNull();
        if (range === null) continue;
        const located = extraction.segmentMap.locate(range.startContainer, range.startOffset);
        expect(located, `locate at ${sentence.id}:${offset}`).not.toBeNull();
        expect(located?.sentenceId).toBe(sentence.id);
        expect(located?.charOffset).toBe(offset);
      }
    }
  });

  it('locate() resolves a range start point (selection start, PB-1)', () => {
    const extraction = extract(loadFixture('selection.html'), { mode: 'main' });
    const second = extraction.blocks.find((block) => block.text.startsWith('The second paragraph'));
    expect(second).toBeDefined();
    if (second === undefined) return;

    const node = textNodeOf(second.element);
    const marker = node.data.indexOf('marker sentence');
    expect(marker).toBeGreaterThan(0);

    const located = extraction.segmentMap.locate(node, marker);
    expect(located).not.toBeNull();
    const sentence =
      located === null ? undefined : extraction.segmentMap.getSentence(located.sentenceId);
    expect(sentence?.text).toContain('marker sentence');
    expect(located).not.toBeNull();
    if (located === null) return;
    const char = extraction.segmentMap.rangeFor(
      located.sentenceId,
      located.charOffset,
      located.charOffset + 1,
    );
    expect(char?.toString()).toBe(node.data[marker]);
  });

  it('returns null for a DOM point outside the extracted content', () => {
    const document = loadFixture('selection.html');
    const extraction = extract(document, { mode: 'main' });
    const sidebar = document.getElementById('sidebar');
    expect(sidebar).not.toBeNull();
    if (sidebar === null) return;
    const node = textNodeOf(sidebar);
    expect(extraction.segmentMap.locate(node, 0)).toBeNull();
  });
});

describe('SegmentMap revalidation', () => {
  it('returns true when unrelated page content changes', () => {
    const document = loadFixture('news-article.html');
    const extraction = extract(document, { mode: 'main' });
    const target = extraction.sentences.find((sentence) =>
      sentence.text.includes('Construction is expected'),
    );
    expect(target).toBeDefined();
    if (target === undefined) return;

    const other = extraction.sentences[1];
    if (other !== undefined && other.id !== target.id) {
      const otherBlock = extraction.segmentMap.blockOf(other.id);
      if (otherBlock !== undefined) {
        otherBlock.element.textContent = 'Unrelated replacement text that appears nowhere else.';
      }
    }

    expect(extraction.segmentMap.revalidate(target.id)).toBe(true);
    expect(extraction.segmentMap.rangeFor(target.id)).not.toBeNull();
  });

  it('returns false when the sentence text itself changed', () => {
    const extraction = extract(loadFixture('news-article.html'), { mode: 'main' });
    const target = extraction.sentences.find((sentence) =>
      sentence.text.includes('city council voted'),
    );
    expect(target).toBeDefined();
    if (target === undefined) return;

    const block = extraction.segmentMap.blockOf(target.id);
    expect(block).toBeDefined();
    if (block === undefined) return;
    const node = textNodeOf(block.element);
    node.data = node.data.replace('city council', 'town council');

    expect(extraction.segmentMap.revalidate(target.id)).toBe(false);
  });

  it('re-finds the sentence after the block is re-rendered with the same text', () => {
    const extraction = extract(loadFixture('news-article.html'), { mode: 'main' });
    const target = extraction.sentences.find((sentence) =>
      sentence.text.includes('Construction is expected'),
    );
    expect(target).toBeDefined();
    if (target === undefined) return;

    const block = extraction.segmentMap.blockOf(target.id);
    expect(block).toBeDefined();
    if (block === undefined) return;
    const original = block.text;
    block.element.textContent = original;
    expect(extraction.segmentMap.rangeFor(target.id)).toBeNull();

    expect(extraction.segmentMap.revalidate(target.id)).toBe(true);
    const range = extraction.segmentMap.rangeFor(target.id);
    expect(range).not.toBeNull();
    expect(normalizePlainText(range?.toString() ?? '')).toBe(target.text);
  });

  it('returns false when the sentence was removed from a mutated block', () => {
    const extraction = extract(loadFixture('news-article.html'), { mode: 'main' });
    const target = extraction.sentences.find((sentence) =>
      sentence.text.includes('The project will turn'),
    );
    expect(target).toBeDefined();
    if (target === undefined) return;

    const block = extraction.segmentMap.blockOf(target.id);
    expect(block).toBeDefined();
    if (block === undefined) return;

    const first = extraction.sentences.find(
      (sentence) => sentence.blockId === block.id && sentence.start < target.start,
    );
    const cutoff = first?.end ?? 0;
    block.element.textContent = block.text.slice(0, cutoff);

    expect(extraction.segmentMap.revalidate(target.id)).toBe(false);
  });

  it('returns false and no range when the block element is removed', () => {
    const extraction = extract(loadFixture('news-article.html'), { mode: 'main' });
    const target = extraction.sentences[0];
    expect(target).toBeDefined();
    if (target === undefined) return;
    const block = extraction.segmentMap.blockOf(target.id);
    expect(block).toBeDefined();
    if (block === undefined) return;

    block.element.remove();
    expect(extraction.segmentMap.revalidate(target.id)).toBe(false);
    expect(extraction.segmentMap.rangeFor(target.id)).toBeNull();
  });
});
