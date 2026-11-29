// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extract } from '../text';
import {
  CONTEXT_POINT_MAX_AGE_MS,
  ContextMenuPoint,
  firstSentenceOnScreen,
  resolveStart,
  type StartSources,
} from '../read-from-here';
import { loadHtml } from './helpers';

const ARTICLE = `<!doctype html><html lang="en"><head><title>Here</title></head><body>
  <article>
    <h1>Reading from a chosen spot</h1>
    <p id="one">The first paragraph opens the article with a calm and steady sentence. It has a second sentence too.</p>
    <p id="two">The second paragraph continues the story along the river bank. It mentions the old mill.</p>
    <p id="three">The third paragraph closes the article with a short summary. Then it says goodbye.</p>
  </article>
</body></html>`;

afterEach(() => {
  vi.restoreAllMocks();
});

function collapsedAt(node: Node, offset: number): Range {
  const range = (node.ownerDocument ?? (node as Document)).createRange();
  range.setStart(node, offset);
  range.collapse(true);
  return range;
}

function sources(overrides: Partial<StartSources>): StartSources {
  return { selection: () => null, targetElement: () => null, contextPoint: () => null, ...overrides };
}

describe('resolveStart', () => {
  it('prefers the selection when the menu was opened on one', () => {
    const page = loadHtml(ARTICLE);
    const text = page.document.getElementById('two')?.firstChild as Text;
    const selection = page.document.createRange();
    selection.setStart(text, 4);
    selection.setEnd(text, 10);
    const caret = collapsedAt(text, 20);
    expect(resolveStart({ selection: true, frameId: 0 }, sources({ selection: () => selection, contextPoint: () => caret }))).toEqual({
      kind: 'selection',
      range: selection,
    });
    // Without the selection context the selection is ignored (the right-click spot wins).
    expect(resolveStart({ selection: false, frameId: 0 }, sources({ selection: () => selection, contextPoint: () => caret }))).toEqual({
      kind: 'caret',
      range: caret,
    });
  });

  it('falls back from a vanished selection to the right-click caret, then the viewport', () => {
    const page = loadHtml(ARTICLE);
    const caret = collapsedAt(page.document.getElementById('three')?.firstChild as Text, 3);
    expect(resolveStart({ selection: true, frameId: 0 }, sources({ contextPoint: () => caret }))).toEqual({ kind: 'caret', range: caret });
    expect(resolveStart({ selection: true, frameId: 0 }, sources({}))).toEqual({ kind: 'viewport' });
  });

  it("asks for the selection of the menu's own frame (a frame's, or the page's)", () => {
    const page = loadHtml(ARTICLE);
    const text = page.document.getElementById('two')?.firstChild as Text;
    const selection = page.document.createRange();
    selection.setStart(text, 4);
    selection.setEnd(text, 10);
    const pick = vi.fn((inFrame: boolean) => (inFrame ? null : selection));
    expect(resolveStart({ selection: true, frameId: 2 }, sources({ selection: pick }))).toEqual({ kind: 'viewport' });
    expect(pick).toHaveBeenLastCalledWith(true);
    expect(resolveStart({ selection: true, frameId: 0 }, sources({ selection: pick }))).toEqual({ kind: 'selection', range: selection });
    expect(pick).toHaveBeenLastCalledWith(false);
  });

  it('asks for a caret recorded in a frame when the menu was opened in one', () => {
    const page = loadHtml(ARTICLE);
    const caret = collapsedAt(page.document.getElementById('three')?.firstChild as Text, 3);
    const contextPoint = vi.fn((inFrame: boolean) => (inFrame ? null : caret));
    expect(resolveStart({ selection: false, frameId: 3 }, sources({ contextPoint }))).toEqual({ kind: 'viewport' });
    expect(contextPoint).toHaveBeenLastCalledWith(true);
    expect(resolveStart({ selection: false, frameId: 0 }, sources({ contextPoint }))).toEqual({ kind: 'caret', range: caret });
    expect(contextPoint).toHaveBeenLastCalledWith(false);
  });

  it('uses the right-clicked element (Firefox), or the caret when it lies inside that element', () => {
    const page = loadHtml(ARTICLE);
    const two = page.document.getElementById('two') as HTMLElement;
    const three = page.document.getElementById('three') as HTMLElement;
    const inside = collapsedAt(two.firstChild as Text, 12);
    const elsewhere = collapsedAt(three.firstChild as Text, 5);
    const targetElement = (id: number) => (id === 7 ? two : null);

    expect(resolveStart({ selection: false, frameId: 0, targetElementId: 7 }, sources({ targetElement, contextPoint: () => inside }))).toEqual({
      kind: 'caret',
      range: inside,
    });
    // A caret from another (earlier) right-click is not this one: the element decides.
    const fromElement = resolveStart({ selection: false, frameId: 0, targetElementId: 7 }, sources({ targetElement, contextPoint: () => elsewhere }));
    expect(fromElement.kind).toBe('element');
    if (fromElement.kind !== 'element') return;
    expect(fromElement.range.collapsed).toBe(true);
    expect(fromElement.range.startContainer).toBe(two);
    expect(fromElement.range.startOffset).toBe(0);
    // An expired id gives no element.
    expect(resolveStart({ selection: false, frameId: 0, targetElementId: 8 }, sources({ targetElement }))).toEqual({ kind: 'viewport' });
  });
});

describe('ContextMenuPoint', () => {
  function rightClick(page: ReturnType<typeof loadHtml>, target: Element): void {
    target.dispatchEvent(
      new page.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 }) as unknown as Event,
    );
  }

  it('records the caret under the last right-click once, and forgets it after a minute', () => {
    const page = loadHtml(ARTICLE);
    const text = page.document.getElementById('two')?.firstChild as Text;
    const caretPositionFromPoint = vi.fn(() => ({ offsetNode: text, offset: 9 }));
    Object.defineProperty(page.document, 'caretPositionFromPoint', { configurable: true, value: caretPositionFromPoint });
    let now = 1_000;
    const point = new ContextMenuPoint({ document: page.document, ignore: () => null, now: () => now });
    point.attach();

    rightClick(page, page.document.getElementById('two') as Element);
    expect(caretPositionFromPoint).toHaveBeenCalledWith(30, 40);
    const range = point.take(false);
    expect(range?.startContainer).toBe(text);
    expect(range?.startOffset).toBe(9);
    expect(point.take(false)).toBeNull();

    rightClick(page, page.document.getElementById('two') as Element);
    now += CONTEXT_POINT_MAX_AGE_MS + 1;
    expect(point.take(false)).toBeNull();

    point.detach();
    rightClick(page, page.document.getElementById('two') as Element);
    expect(point.take(false)).toBeNull();
  });

  it('ignores right-clicks on the player', () => {
    const page = loadHtml(ARTICLE);
    const host = page.document.createElement('div');
    page.document.documentElement.append(host);
    Object.defineProperty(page.document, 'caretPositionFromPoint', { configurable: true, value: () => ({ offsetNode: host, offset: 0 }) });
    const point = new ContextMenuPoint({ document: page.document, ignore: () => host });
    point.attach();
    rightClick(page, host);
    expect(point.take(false)).toBeNull();
  });

  it('drops the previous caret when a later right-click has none', () => {
    const page = loadHtml(ARTICLE);
    const text = page.document.getElementById('one')?.firstChild as Text;
    let answer: { offsetNode: Node; offset: number } | null = { offsetNode: text, offset: 2 };
    Object.defineProperty(page.document, 'caretPositionFromPoint', { configurable: true, value: () => answer });
    const point = new ContextMenuPoint({ document: page.document, ignore: () => null });
    point.attach();
    rightClick(page, page.document.getElementById('one') as Element);
    answer = null;
    rightClick(page, page.document.body);
    expect(point.take(false)).toBeNull();
  });
});

describe('firstSentenceOnScreen', () => {
  it('returns the first sentence not above the viewport, skipping boxless ones', () => {
    const page = loadHtml(ARTICLE);
    const extraction = extract(page.document, { mode: 'main' });
    const tops = new Map<string, number>();
    extraction.sentences.forEach((sentence, index) => tops.set(sentence.text, index * 100 - 250));
    const hidden = extraction.sentences[3]?.text;
    vi.spyOn(page.window.Range.prototype as unknown as Range, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      const text = this.toString();
      const top = tops.get(text) ?? -1000;
      if (text === hidden) return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 } as DOMRect;
      return { top, bottom: top + 20, left: 0, right: 100, width: 100, height: 20, x: 0, y: top } as DOMRect;
    });
    // Sentence 0 at -250, 1 at -150, 2 at -50 (bottom -30), 3 boxless, 4 at 150.
    expect(firstSentenceOnScreen(extraction)).toBe(4);
    tops.forEach((_, key) => tops.set(key, -5000));
    expect(firstSentenceOnScreen(extraction)).toBeNull();
  });
});
