// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { extract, extractAppendedElements } from '../src/content/text';
import {
  BACKGROUND_BATCH_PAGES,
  INITIAL_BATCH_PAGES,
  PROGRESSIVE_THRESHOLD,
  isProgressive,
} from '../src/pdf/progressive';

function pageHtml(number: number, paragraphs: string[]): string {
  return `<section class="page" data-page="${number}">${paragraphs.map((text) => `<p>${text}</p>`).join('')}</section>`;
}

function build(): Document {
  document.documentElement.lang = 'en';
  document.body.innerHTML = `<div id="document">${pageHtml(1, [
    'The first page opens with a sentence. It then adds a second sentence here.',
    'A second paragraph on the first page has more words to read.',
  ])}</div>`;
  return document;
}

function appendPageElement(number: number, paragraphs: string[]): Element {
  const host = document.getElementById('document') as HTMLElement;
  host.insertAdjacentHTML('beforeend', pageHtml(number, paragraphs));
  return host.lastElementChild as Element;
}

describe('progressive PDF constants', () => {
  it('keeps short PDFs on the build-everything path', () => {
    expect([PROGRESSIVE_THRESHOLD, INITIAL_BATCH_PAGES, BACKGROUND_BATCH_PAGES]).toEqual([12, 8, 4]);
    expect(isProgressive(12)).toBe(false);
    expect(isProgressive(13)).toBe(true);
  });
});

describe('extractAppendedElements + SegmentMap.append', () => {
  it('continues ids, keeps earlier ranges intact and maps appended text both ways', () => {
    const doc = build();
    const initial = extract(doc, { mode: 'wholePage' });
    const firstCount = initial.sentences.length;
    const blockCount = initial.blocks.length;
    const firstRange = initial.segmentMap.rangeFor('s0');
    expect(firstRange?.toString()).toBe(initial.sentences[0]?.text);

    const page = appendPageElement(2, [
      'The second page continues the story. It also has another sentence.',
      'A closing paragraph finishes the second page nicely.',
    ]);
    const added = extractAppendedElements(doc, [page], {
      blockOffset: blockCount,
      sentenceOffset: firstCount,
      pageLang: 'en',
    });

    expect(added.blocks.map((block) => block.id)).toEqual([`b${blockCount}`, `b${blockCount + 1}`]);
    expect(added.sentences[0]?.id).toBe(`s${firstCount}`);
    expect(added.sentences[0]?.blockIndex).toBe(blockCount);
    expect(added.sentences).toHaveLength(3);
    const existing = new Set(initial.sentences.map((sentence) => sentence.id));
    expect(added.sentences.some((sentence) => existing.has(sentence.id))).toBe(false);

    initial.segmentMap.append?.(added.blocks, added.sentences);

    expect(firstRange?.toString()).toBe(initial.sentences[0]?.text);
    expect(initial.segmentMap.rangeFor('s0')?.toString()).toBe(initial.sentences[0]?.text);
    const appended = added.sentences[1] as { id: string; text: string };
    expect(initial.segmentMap.rangeFor(appended.id)?.toString()).toBe(appended.text);
    expect(initial.segmentMap.sentences).toHaveLength(firstCount + 3);
    expect(initial.segmentMap.blockOf(appended.id)?.id).toBe(`b${blockCount}`);

    const node = page.querySelector('p')?.firstChild as Text;
    expect(initial.segmentMap.locate(node, 5)?.sentenceId).toBe(`s${firstCount}`);
    const firstNode = document.querySelector('p')?.firstChild as Text;
    expect(initial.segmentMap.locate(firstNode, 2)?.sentenceId).toBe('s0');
  });
});
