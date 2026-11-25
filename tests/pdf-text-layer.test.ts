// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { extract } from '../src/content/text/extract';
import { HYPHEN_BREAK, type PageLayout } from '../src/pdf/layout';
import { arrangeTextLayer } from '../src/pdf/text-layer';

/** A text layer as pdf.js builds it: one span per run, <br> after EOL runs, a marked-content wrapper. */
function pdfjsLayer(runs: string[]): { container: HTMLElement; divs: HTMLElement[] } {
  const container = document.createElement('div');
  container.className = 'textLayer';
  const marked = document.createElement('span');
  marked.className = 'markedContent';
  container.append(marked);
  const divs = runs.map((text) => {
    const span = document.createElement('span');
    span.textContent = text;
    if (text !== '') marked.append(span, document.createElement('br'));
    return span;
  });
  return { container, divs };
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('arrangeTextLayer', () => {
  it('wraps runs into paragraphs in layout order and hides unread runs', () => {
    const { container, divs } = pdfjsLayer(['Title', 'Body', 'text.', '7', '']);
    const layout: PageLayout = {
      paragraphs: [
        { text: 'Title', heading: true, parts: [0] },
        { text: 'Body text.', heading: false, parts: [1, ' ', 2] },
      ],
      dropped: [3],
      edgeSignatures: [],
    };
    arrangeTextLayer(container, divs, layout);
    const children = [...container.children];
    expect(children.map((child) => child.tagName)).toEqual(['H2', 'P', 'DIV']);
    expect(children[1]?.textContent).toBe('Body text.');
    expect(children[2]?.getAttribute('aria-hidden')).toBe('true');
    expect(children[2]?.textContent).toBe('7');
    expect(container.querySelectorAll('br')).toHaveLength(0);
    // Every span stays in the layer exactly once (the empty run was never attached).
    expect(container.querySelectorAll('span')).toHaveLength(4);
  });

  it('gives the extractor joined sentences whose ranges map back to the spans', () => {
    const { container, divs } = pdfjsLayer(['the', ' ', 'ex', '-', 'traordinary case.', '12']);
    const layout: PageLayout = {
      paragraphs: [{ text: 'the extraordinary case.', heading: false, parts: [0, 1, 2, 3, HYPHEN_BREAK, 4] }],
      dropped: [5],
      edgeSignatures: [],
    };
    arrangeTextLayer(container, divs, layout);
    document.body.append(container);
    const extraction = extract(document, { mode: 'wholePage' });
    expect(extraction.sentences.map((sentence) => sentence.text)).toEqual(['the extraordinary case.']);
    const sentence = extraction.sentences[0];
    if (sentence === undefined) throw new Error('no sentence');
    // "extraordinary" starts in the "ex" span and ends in the next line's span.
    const start = sentence.text.indexOf('extraordinary');
    const range = extraction.segmentMap.rangeFor(sentence.id, start, start + 'extraordinary'.length);
    expect(range?.startContainer.parentElement).toBe(divs[2]);
    expect(range?.endContainer.parentElement).toBe(divs[4]);
  });
});

describe('paragraphs in another script', () => {
  it('stay on the page but out of reading', () => {
    const { container, divs } = pdfjsLayer(['English text.', 'نص عربي هنا']);
    arrangeTextLayer(container, divs, {
      paragraphs: [
        { text: 'English text.', heading: false, parts: [0] },
        { text: 'نص عربي هنا', heading: false, parts: [1], foreign: true },
      ],
      dropped: [],
    });
    document.body.append(container);
    expect(extract(document, { mode: 'wholePage' }).sentences.map((sentence) => sentence.text)).toEqual(['English text.']);
    expect(container.querySelector('[aria-hidden="true"]')?.textContent).toBe('نص عربي هنا');
  });
});
