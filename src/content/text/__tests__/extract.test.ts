import { describe, expect, it } from 'vitest';
import { extract } from '../extract';
import { detectMainContent } from '../readability';
import {
  allSentenceText,
  loadFixture,
  sentenceContaining,
  textNodeOf,
} from './helpers';

const CHROME_TEXT = [
  'World',
  'Politics',
  'cookies',
  'Accept all',
  'Advertisement',
  'Subscribe to our morning newsletter',
  'Related coverage',
  'Another story about the river',
  'Great news for the east side',
  'Most read',
  'Sidebar story',
  'All rights reserved',
  'Privacy policy',
  'must never be read aloud',
  'CSS-hidden',
  'fixture script',
];

describe('main-content extraction on a news article', () => {
  it('extracts the article and excludes navigation, ads, cookie banner and footer', () => {
    const document = loadFixture('news-article.html');
    const extraction = extract(document, { mode: 'main' });
    expect(extraction.noMainContent).toBe(false);
    expect(extraction.sentences.length).toBeGreaterThan(4);

    const text = allSentenceText(extraction);
    for (const chrome of CHROME_TEXT) {
      expect(text, `unexpected chrome text: ${chrome}`).not.toContain(chrome);
    }
    expect(text).toContain('city council voted on Tuesday');
    expect(text).toContain('Construction is expected to begin next spring');
    expect(sentenceContaining(extraction, 'Residents gather')).not.toBeNull();
  });

  it('keeps visual order: heading, paragraphs, figure caption', () => {
    const extraction = extract(loadFixture('news-article.html'), { mode: 'main' });
    const indexOf = (needle: string): number =>
      extraction.sentences.findIndex((sentence) => sentence.text.includes(needle));

    expect(indexOf('City council approves')).toBe(0);
    expect(indexOf('city council voted')).toBeGreaterThan(indexOf('City council approves'));
    expect(indexOf('Supporters said')).toBeGreaterThan(indexOf('city council voted'));
    expect(indexOf('Residents gather')).toBeGreaterThan(indexOf('Supporters said'));
    expect(indexOf('Construction is expected')).toBeGreaterThan(indexOf('Residents gather'));
    expect(indexOf('Park advocates plan')).toBeGreaterThan(indexOf('Construction is expected'));

    expect(extraction.sentences[0]?.kind).toBe('heading');
    expect(extraction.sentences[0]?.text).toBe('City council approves riverside park plan');
    const captionSentence = extraction.sentences.find((sentence) =>
      sentence.text.includes('Residents gather'),
    );
    expect(captionSentence?.kind).toBe('caption');
  });

  it('whole-page mode also drops site chrome and hidden blocks', () => {
    const extraction = extract(loadFixture('news-article.html'), { mode: 'wholePage' });
    expect(extraction.noMainContent).toBe(false);
    expect(extraction.sentences.length).toBeGreaterThan(4);

    const text = allSentenceText(extraction);
    for (const chrome of CHROME_TEXT) {
      expect(text, `unexpected chrome text: ${chrome}`).not.toContain(chrome);
    }
    expect(text).toContain('city council voted on Tuesday');
  });
});

describe('block structure', () => {
  it('reads headings, list items, quotes, captions and table cells in order', () => {
    const extraction = extract(loadFixture('rich-structure.html'), { mode: 'main' });
    expect(extraction.noMainContent).toBe(false);

    const text = allSentenceText(extraction);
    expect(text).not.toContain('shouldNotBeRead');
    expect(text).not.toContain('preformatted block text');
    expect(text).not.toContain('blockListingFunction');
    expect(text).not.toContain('block code must not be read');
    // Inline code, kbd and samp are part of the sentence (MDN/GitHub README style).
    expect(text).toContain('harbor.line');
    expect(text).toContain('Ctrl');
    expect(text).toContain('monospace');
    expect(text).toContain('code is part of the sentence');

    const kinds = new Set(extraction.sentences.map((sentence) => sentence.kind));
    expect(kinds.has('heading')).toBe(true);
    expect(kinds.has('listItem')).toBe(true);
    expect(kinds.has('quote')).toBe(true);
    expect(kinds.has('caption')).toBe(true);
    expect(kinds.has('cell')).toBe(true);

    const listItem = extraction.sentences.find((sentence) =>
      sentence.text.includes('restored lighthouse'),
    );
    expect(listItem?.kind).toBe('listItem');
    expect(listItem?.text.startsWith('The restored')).toBe(true);

    const heading = extraction.blocks.find((block) => block.text === 'A short history');
    expect(heading?.kind).toBe('heading');
    expect(heading?.headingLevel).toBe(2);

    const order = [
      'How the harbor changed',
      'For most of the last century',
      'A short history',
      'The first piers',
      'What to see',
      'The restored lighthouse',
      'The Saturday fish market',
      'A small museum',
      'Getting there',
      'Take the number seven tram',
      'Walk past the fountain',
      'Follow the promenade',
      'The harbor belongs to everyone',
      'The harbor promenade shortly after sunrise',
      'Recorded visitors to the harbor promenade',
      'Year',
      'Visitors',
      '2021',
      '1,200',
      '2022',
      '4,800',
      '2023',
      '6,300',
    ].map((needle) => {
      const exact = needle === 'Year' || needle === 'Visitors';
      const index = extraction.sentences.findIndex((sentence) =>
        exact ? sentence.text === needle : sentence.text.includes(needle),
      );
      expect(index, `missing sentence containing ${needle}`).toBeGreaterThanOrEqual(0);
      return index;
    });
    for (let index = 1; index < order.length; index += 1) {
      expect(order[index], `out of order at ${index}`).toBeGreaterThan(order[index - 1] ?? 0);
    }
  });
});

describe('fallbacks', () => {
  it('reports noMainContent on a search-results page', () => {
    const extraction = extract(loadFixture('search-results.html'), { mode: 'main' });
    expect(extraction.noMainContent).toBe(true);
    expect(extraction.sentences).toHaveLength(0);
    expect(extraction.root).toBeNull();
  });

  it('reads the whole page when explicitly asked', () => {
    const extraction = extract(loadFixture('search-results.html'), { mode: 'wholePage' });
    expect(extraction.noMainContent).toBe(false);
    const text = allSentenceText(extraction);
    expect(text).toContain('Showing 1–3');
    expect(text).toContain('Park opening hours');
    expect(text).not.toContain('Example Search');
    expect(text).not.toContain('type="submit"');
  });
});

describe('title heading', () => {
  it('reads a title heading that sits outside the Readability content root', () => {
    const document = loadFixture('title-outside.html');
    const main = detectMainContent(document);
    expect(main).not.toBeNull();
    const heading = document.querySelector('h1');
    expect(heading).not.toBeNull();
    if (main === null || heading === null) return;
    expect(main.liveTextNodes.has(textNodeOf(heading))).toBe(false);

    const extraction = extract(document, { mode: 'main' });
    expect(extraction.noMainContent).toBe(false);
    expect(extraction.sentences[0]?.text).toBe('Shared article title');
    expect(extraction.sentences[0]?.kind).toBe('heading');
    expect(extraction.sentences[0]?.blockStart).toBe(true);
    expect(extraction.blocks[0]?.element.tagName).toBe('H1');
    expect(
      extraction.sentences.filter((sentence) => sentence.text === 'Shared article title'),
    ).toHaveLength(1);
  });
});

describe('block boundaries', () => {
  it('marks exactly the first sentence of every block', () => {
    const extraction = extract(loadFixture('news-article.html'), { mode: 'main' });
    const blockIds = [...new Set(extraction.sentences.map((sentence) => sentence.blockId))];
    const starts = extraction.sentences.filter((sentence) => sentence.blockStart);

    expect(starts.map((sentence) => sentence.blockId)).toEqual(blockIds);
    for (const start of starts) {
      expect(start.start).toBe(0);
      const blockSentences = extraction.sentences.filter(
        (sentence) => sentence.blockId === start.blockId,
      );
      expect(blockSentences[0]?.id).toBe(start.id);
    }
  });
});
