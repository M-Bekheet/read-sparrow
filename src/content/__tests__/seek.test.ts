// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extract } from '../text';
import {
  DoubleClickSeek,
  caretPointAt,
  isBlockedSeekTarget,
  wordBoundsAt,
  type SeekRequest,
} from '../seek/dblclick';
import { loadFixture, type TestPage } from './helpers';

function dispatchDoubleClick(page: TestPage, target: Element | null): void {
  const event = new page.window.MouseEvent('dblclick', {
    bubbles: true,
    clientX: 10,
    clientY: 20,
  });
  target?.dispatchEvent(event as unknown as Event);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('wordBoundsAt', () => {
  it('expands to the word around the caret and trims punctuation', () => {
    expect(wordBoundsAt('Hello, world!', 2)).toEqual({ start: 0, end: 5 });
    expect(wordBoundsAt('Hello, world!', 8)).toEqual({ start: 7, end: 12 });
    expect(wordBoundsAt('Hello, world!', 6)).toEqual({ start: 7, end: 12 });
    expect(wordBoundsAt('Hello, world!', 5)).toEqual({ start: 0, end: 5 });
    expect(wordBoundsAt('"quoted" word', 3)).toEqual({ start: 1, end: 7 });
    expect(wordBoundsAt('one\ntwo', 5)).toEqual({ start: 4, end: 7 });
  });

  it('returns null for empty text or whitespace-only input', () => {
    expect(wordBoundsAt('', 0)).toBeNull();
    expect(wordBoundsAt('   ', 1)).toBeNull();
  });
});

describe('isBlockedSeekTarget', () => {
  it('ignores links, buttons, fields, labels and editable text (SK-4)', () => {
    const document = loadFixture('news-article.html').document;
    const paragraph = document.querySelector('main p');
    expect(paragraph).not.toBeNull();
    if (paragraph === null) return;

    const link = document.createElement('a');
    link.href = '#';
    const linkText = document.createTextNode('link');
    link.appendChild(linkText);
    paragraph.appendChild(link);

    const button = document.createElement('button');
    const buttonText = document.createTextNode('button');
    button.appendChild(buttonText);
    paragraph.appendChild(button);

    const input = document.createElement('input');
    const label = document.createElement('label');
    label.textContent = 'label';
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    editable.textContent = 'editable';
    const plain = document.createElement('span');
    plain.textContent = 'plain';

    expect(isBlockedSeekTarget(linkText, null)).toBe(true);
    expect(isBlockedSeekTarget(link, null)).toBe(true);
    expect(isBlockedSeekTarget(buttonText, null)).toBe(true);
    expect(isBlockedSeekTarget(input, null)).toBe(true);
    expect(isBlockedSeekTarget(label, null)).toBe(true);
    expect(isBlockedSeekTarget(editable, null)).toBe(true);
    expect(isBlockedSeekTarget(plain, null)).toBe(false);
    expect(isBlockedSeekTarget(paragraph, null)).toBe(false);
  });

  it('ignores the player host (SK-4)', () => {
    const document = loadFixture('news-article.html').document;
    const host = document.createElement('div');
    const button = document.createElement('button');
    host.appendChild(button);
    expect(isBlockedSeekTarget(button, host)).toBe(true);
    expect(isBlockedSeekTarget(host, host)).toBe(true);
  });
});

describe('caretPointAt', () => {
  it('prefers caretPositionFromPoint and falls back to caretRangeFromPoint', () => {
    const { document } = loadFixture('news-article.html');
    const node = document.createTextNode('abc');
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };

    Object.defineProperty(doc, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: node, offset: 2 }),
    });
    expect(caretPointAt(document, 10, 20)).toEqual({ node, offset: 2 });

    Object.defineProperty(doc, 'caretPositionFromPoint', {
      configurable: true,
      value: () => null,
    });
    const range = document.createRange();
    range.setStart(node, 1);
    range.setEnd(node, 1);
    Object.defineProperty(doc, 'caretRangeFromPoint', {
      configurable: true,
      value: () => range,
    });
    expect(caretPointAt(document, 10, 20)).toEqual({ node, offset: 1 });

    Reflect.deleteProperty(doc, 'caretPositionFromPoint');
    Reflect.deleteProperty(doc, 'caretRangeFromPoint');
    expect(caretPointAt(document, 0, 0)).toBeNull();
  });
});

describe('DoubleClickSeek', () => {
  function setup(options: {
    active?: boolean;
    resolvePoint?: (page: TestPage) => { node: Node; offset: number } | null;
  } = {}): {
    page: TestPage;
    extraction: ReturnType<typeof extract>;
    requests: SeekRequest[];
    seek: DoubleClickSeek;
  } {
    const page = loadFixture('news-article.html');
    const extraction = extract(page.document, { mode: 'main' });
    const requests: SeekRequest[] = [];
    const doc = page.document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    };
    const defaultPoint = () => {
      const sentence = extraction.sentences.find((candidate) => candidate.text.includes('city council'));
      if (sentence === undefined) return null;
      const range = extraction.segmentMap.rangeFor(sentence.id, 4, 5);
      if (range === null) return null;
      return { node: range.startContainer, offset: range.startOffset };
    };
    const resolvePoint = options.resolvePoint ?? defaultPoint;
    Object.defineProperty(doc, 'caretPositionFromPoint', {
      configurable: true,
      value: () => {
        const point = resolvePoint(page);
        return point === null ? null : { offsetNode: point.node, offset: point.offset };
      },
    });

    const seek = new DoubleClickSeek({
      document: page.document,
      segmentMap: () => (options.active === false ? null : extraction.segmentMap),
      playerHost: () => null,
      onSeek: (request) => requests.push(request),
    });
    seek.attach();
    return { page, extraction, requests, seek };
  }

  it('resolves the clicked word and reports its start offset', () => {
    const { page, extraction, requests, seek } = setup();
    const paragraph = page.document.querySelector('main p');
    expect(paragraph).not.toBeNull();
    if (paragraph === null) return;

    dispatchDoubleClick(page, paragraph);

    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request).toBeDefined();
    if (request === undefined) return;
    const sentence = extraction.segmentMap.getSentence(request.sentenceId);
    expect(sentence?.text.includes('city council')).toBe(true);
    expect(request.charOffset).toBeGreaterThanOrEqual(0);
    expect(request.range.toString().length).toBeGreaterThan(0);
    seek.detach();
  });

  it('does nothing without a session (SK-5)', () => {
    const { page, requests } = setup({ active: false });
    const paragraph = page.document.querySelector('main p');
    dispatchDoubleClick(page, paragraph ?? null);
    expect(requests).toHaveLength(0);
  });

  it('does nothing when the caret is outside the extracted content', () => {
    const { page, requests } = setup({
      resolvePoint: () => ({ node: page.document.body, offset: 0 }),
    });
    dispatchDoubleClick(page, page.document.body);
    expect(requests).toHaveLength(0);
  });

  it('does nothing when the caret API is unavailable', () => {
    const { page, requests } = setup();
    Reflect.deleteProperty(page.document, 'caretPositionFromPoint');
    dispatchDoubleClick(page, page.document.body);
    expect(requests).toHaveLength(0);
  });

  it('stops listening after detach', () => {
    const { page, requests, seek } = setup();
    seek.detach();
    dispatchDoubleClick(page, page.document.body);
    expect(requests).toHaveLength(0);
  });
});
