// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { extract } from '../text';
import { Highlighter } from '../highlight/highlighter';
import { backgroundColorBehind } from '../highlight/color';
import { SENTENCE_HIGHLIGHT } from '../highlight/styles';
import { DoubleClickSeek } from '../seek/dblclick';
import { ContextMenuPoint } from '../read-from-here';
import { frameOffset } from '../scroll/frames';
import { readingRect, selectionRange } from '../session';
import { installHighlightApiMock, loadHtml, type TestPage } from './helpers';

const PARAGRAPH =
  'The river crossing took most of the morning, and the ferry captain explained every landmark along the way. ' +
  'By noon the passengers had heard the history of each village on the eastern bank and its old stone mills.';

afterEach(() => {
  vi.restoreAllMocks();
});

interface Embedded {
  page: TestPage;
  shadow: ShadowRoot;
  frame: HTMLIFrameElement;
  frameWindow: Window;
  frameDocument: Document;
}

/** A page with an open shadow root and a same-origin frame inside the article. */
function embeddedPage(): Embedded {
  const page = loadHtml(`<!doctype html><html lang="en"><head><title>Embedded</title></head><body>
    <article>
      <h1>Embedded content</h1>
      <p>${PARAGRAPH} Light paragraph.</p>
      <rs-card id="card"></rs-card>
      <iframe id="frame" style="padding: 5px; border: 0"></iframe>
      <p>${PARAGRAPH} Closing paragraph.</p>
    </article></body></html>`);
  const host = page.document.getElementById('card') as HTMLElement;
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<p id="inside">Shadow sentence for the highlight.</p>';
  const frame = page.document.getElementById('frame') as HTMLIFrameElement;
  const frameWindow = new Window({ url: 'https://example.test/frame' });
  frameWindow.document.write('<!doctype html><html lang="en"><body><p id="framed">Frame sentence for the highlight.</p></body></html>');
  const frameDocument = frameWindow.document as unknown as Document;
  Object.defineProperty(frame, 'contentDocument', { configurable: true, get: () => frameDocument });
  Object.defineProperty(frameWindow, 'frameElement', { configurable: true, get: () => frame });
  return { page, shadow, frame, frameWindow, frameDocument };
}

function sentenceWith(extraction: ReturnType<typeof extract>, needle: string): string {
  const sentence = extraction.sentences.find((candidate) => candidate.text.includes(needle));
  if (sentence === undefined) throw new Error(`no sentence with ${needle}`);
  return sentence.id;
}

describe('highlighting embedded text', () => {
  it("paints frame text in the frame's own registry with ranges from the frame's document, one surface at a time", () => {
    const { page, frameDocument } = embeddedPage();
    const extraction = extract(page.document, { mode: 'wholePage' });
    const top = installHighlightApiMock();
    const inFrame = installHighlightApiMock();
    const frameApi = vi.fn(() => inFrame.api);
    const createRange = vi.spyOn(frameDocument, 'createRange');
    const highlighter = new Highlighter({
      document: page.document,
      segmentMap: extraction.segmentMap,
      onSkip: () => {},
      root: extraction.root,
      highlightApi: top.api,
      frameHighlightApi: frameApi,
    });
    highlighter.start();

    const lightId = sentenceWith(extraction, 'Light paragraph');
    const frameId = sentenceWith(extraction, 'Frame sentence');
    highlighter.setPosition({ sentenceId: lightId, charStart: 0, charEnd: 3, estimated: false });
    expect(top.registry.get(SENTENCE_HIGHLIGHT)?.size).toBe(1);
    expect(frameApi).not.toHaveBeenCalled();

    const result = highlighter.setPosition({ sentenceId: frameId, charStart: 0, charEnd: 5, estimated: false });
    expect(frameApi).toHaveBeenCalledWith(frameDocument);
    expect(inFrame.registry.get(SENTENCE_HIGHLIGHT)?.size).toBe(1);
    // The page's highlight is cleared: only one place shows the reading position.
    expect(top.registry.get(SENTENCE_HIGHLIGHT)?.size).toBe(0);
    expect(result.status).toBe('ok');
    if (result.status === 'ok') expect(result.range.toString()).toBe('Frame sentence for the highlight.');
    // The persistent ranges for frame text come from the frame's document, never the page's.
    expect(createRange).toHaveBeenCalled();

    highlighter.setPosition({ sentenceId: lightId, charStart: 0, charEnd: 3, estimated: false });
    expect(inFrame.registry.get(SENTENCE_HIGHLIGHT)?.size).toBe(0);
    expect(top.registry.get(SENTENCE_HIGHLIGHT)?.size).toBe(1);

    highlighter.destroy();
    expect(inFrame.registry.has(SENTENCE_HIGHLIGHT)).toBe(false);
    expect(top.registry.has(SENTENCE_HIGHLIGHT)).toBe(false);
  });

  it('adopts the ::highlight sheet into a shadow root that holds highlighted text, and removes it', () => {
    const { page, shadow } = embeddedPage();
    const extraction = extract(page.document, { mode: 'wholePage' });
    const top = installHighlightApiMock();
    const highlighter = new Highlighter({
      document: page.document,
      segmentMap: extraction.segmentMap,
      onSkip: () => {},
      root: extraction.root,
      highlightApi: top.api,
    });
    highlighter.start();
    const before = shadow.adoptedStyleSheets.length;
    highlighter.setPosition({ sentenceId: sentenceWith(extraction, 'Light paragraph'), charStart: 0, charEnd: 3, estimated: false });
    expect(shadow.adoptedStyleSheets.length).toBe(before);

    highlighter.setPosition({ sentenceId: sentenceWith(extraction, 'Shadow sentence'), charStart: 0, charEnd: 6, estimated: false });
    expect(shadow.adoptedStyleSheets.length).toBe(before + 1);
    expect(top.registry.get(SENTENCE_HIGHLIGHT)?.size).toBe(1);
    // Adopted once, not per position.
    highlighter.setPosition({ sentenceId: sentenceWith(extraction, 'Shadow sentence'), charStart: 7, charEnd: 15, estimated: false });
    expect(shadow.adoptedStyleSheets.length).toBe(before + 1);

    // The component replaces its sheets (ours dropped): the next paint adopts it again, once.
    const ours = shadow.adoptedStyleSheets[shadow.adoptedStyleSheets.length - 1];
    shadow.adoptedStyleSheets = [];
    highlighter.setPosition({ sentenceId: sentenceWith(extraction, 'Shadow sentence'), charStart: 16, charEnd: 20, estimated: false });
    expect(shadow.adoptedStyleSheets).toEqual([ours]);
    // The same for the page's own sheet.
    const pageSheets = page.document.adoptedStyleSheets.length;
    page.document.adoptedStyleSheets = [];
    highlighter.setPosition({ sentenceId: sentenceWith(extraction, 'Light paragraph'), charStart: 4, charEnd: 9, estimated: false });
    expect(page.document.adoptedStyleSheets.length).toBe(pageSheets);

    highlighter.destroy();
    expect(shadow.adoptedStyleSheets.length).toBe(0);
  });

  it('treats frame text as gone once the frame navigates away (its old document keeps the nodes but loses its window)', () => {
    const { page, frameDocument } = embeddedPage();
    const extraction = extract(page.document, { mode: 'wholePage' });
    const frameId = sentenceWith(extraction, 'Frame sentence');
    const lightId = sentenceWith(extraction, 'Light paragraph');
    expect(extraction.segmentMap.rangeFor(frameId)).not.toBeNull();

    Object.defineProperty(frameDocument, 'defaultView', { configurable: true, get: () => null });
    expect(frameDocument.getElementById('framed')?.isConnected).toBe(true);
    expect(extraction.segmentMap.rangeFor(frameId)).toBeNull();
    expect(extraction.segmentMap.revalidate(frameId)).toBe(false);
    // Text in the page itself is unaffected.
    expect(extraction.segmentMap.rangeFor(lightId)).not.toBeNull();
    expect(extraction.segmentMap.revalidate(lightId)).toBe(true);
  });

  it('samples the background behind shadow text through its host', () => {
    const { page, shadow } = embeddedPage();
    (page.document.getElementById('card') as HTMLElement).style.backgroundColor = 'rgb(10, 20, 30)';
    const inside = shadow.getElementById('inside') as Element;
    expect(backgroundColorBehind(inside, page.document)).toMatchObject({ r: 10, g: 20, b: 30 });
  });
});

describe('seek, selection and right-click in embedded text', () => {
  it('double-click seeks inside a same-origin frame (its own listener and coordinates)', () => {
    const { page, frameWindow, frameDocument } = embeddedPage();
    const extraction = extract(page.document, { mode: 'wholePage' });
    const framed = frameDocument.getElementById('framed') as Element;
    const caret = vi.fn(() => ({ offsetNode: framed.firstChild as Node, offset: 6 }));
    Object.defineProperty(frameDocument, 'caretPositionFromPoint', { configurable: true, value: caret });
    const onSeek = vi.fn();
    const seek = new DoubleClickSeek({
      document: page.document,
      segmentMap: () => extraction.segmentMap,
      playerHost: () => null,
      frames: () => [frameDocument],
      onSeek,
    });
    seek.attach();
    const event = () => new frameWindow.MouseEvent('dblclick', { bubbles: true, clientX: 12, clientY: 34 }) as unknown as Event;
    framed.dispatchEvent(event());
    expect(caret).toHaveBeenCalledWith(12, 34);
    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek.mock.calls[0]?.[0]).toMatchObject({ sentenceId: sentenceWith(extraction, 'Frame sentence'), charOffset: 6 });

    seek.detach();
    framed.dispatchEvent(event());
    expect(onSeek).toHaveBeenCalledTimes(1);
  });

  it('double-click seeks inside an open shadow root when the caret API takes shadowRoots', () => {
    const { page, shadow } = embeddedPage();
    const extraction = extract(page.document, { mode: 'wholePage' });
    const inside = shadow.getElementById('inside') as Element;
    Object.defineProperty(page.document, 'caretPositionFromPoint', {
      configurable: true,
      // Like the browser: without the root in shadowRoots the caret is retargeted to the host.
      value: (_x: number, _y: number, options?: { shadowRoots?: ShadowRoot[] }) =>
        options?.shadowRoots?.includes(shadow)
          ? { offsetNode: inside.firstChild as Node, offset: 7 }
          : { offsetNode: shadow.host, offset: 0 },
    });
    const onSeek = vi.fn();
    const seek = new DoubleClickSeek({ document: page.document, segmentMap: () => extraction.segmentMap, playerHost: () => null, onSeek });
    seek.attach();
    inside.dispatchEvent(new page.window.MouseEvent('dblclick', { bubbles: true, composed: true, clientX: 1, clientY: 2 }) as unknown as Event);
    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek.mock.calls[0]?.[0]).toMatchObject({ sentenceId: sentenceWith(extraction, 'Shadow sentence'), charOffset: 7 });
    seek.detach();
  });

  it("finds the selection in the focused same-origin frame when the page's is empty", () => {
    const { page, frame, frameWindow, frameDocument } = embeddedPage();
    const text = (frameDocument.getElementById('framed') as Element).firstChild as Text;
    const range = frameDocument.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 5);
    const selection = frameWindow.getSelection() as unknown as { removeAllRanges(): void; addRange(value: Range): void };
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selectionRange(page.document)).toBeNull();
    Object.defineProperty(page.document, 'activeElement', { configurable: true, get: () => frame });
    expect(selectionRange(page.document)?.toString()).toBe('Frame');
  });

  it("prefers the focused frame's selection over the page's older one, and keeps the menu's frame", () => {
    const { page, frame, frameWindow, frameDocument } = embeddedPage();
    // The page keeps its selection when the user goes on to select text in the frame.
    const light = page.document.querySelector('article p') as Element;
    const pageRange = page.document.createRange();
    pageRange.selectNodeContents(light);
    page.window.getSelection()?.addRange(pageRange as never);
    const text = (frameDocument.getElementById('framed') as Element).firstChild as Text;
    const frameRange = frameDocument.createRange();
    frameRange.setStart(text, 0);
    frameRange.setEnd(text, 5);
    (frameWindow.getSelection() as unknown as { addRange(value: Range): void }).addRange(frameRange);

    // Focus in the page: its selection.
    expect(selectionRange(page.document)?.toString()).toContain('Light paragraph');
    // Focus in the frame (selecting there focused it): the frame's, also when the menu says so.
    Object.defineProperty(page.document, 'activeElement', { configurable: true, get: () => frame });
    expect(selectionRange(page.document)?.toString()).toBe('Frame');
    expect(selectionRange(page.document, 'frame')?.toString()).toBe('Frame');
    // The menu was opened on the page's selection: never the frame's.
    expect(selectionRange(page.document, 'page')?.toString()).toContain('Light paragraph');
  });

  it('records a right-click caret in a frame as a frame caret', () => {
    const { page, frame, frameWindow, frameDocument } = embeddedPage();
    // A right-click in a frame focuses it.
    Object.defineProperty(page.document, 'activeElement', { configurable: true, get: () => frame });
    const framed = frameDocument.getElementById('framed') as Element;
    Object.defineProperty(frameDocument, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: framed.firstChild as Node, offset: 3 }),
    });
    const point = new ContextMenuPoint({ document: page.document, ignore: () => null, frames: () => [frameDocument] });
    point.attach();
    const rightClick = () => new frameWindow.MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 6 }) as unknown as Event;
    framed.dispatchEvent(rightClick());
    // The menu was opened in the page: a frame caret is not that right-click.
    expect(point.take(false)).toBeNull();
    framed.dispatchEvent(rightClick());
    const range = point.take(true);
    expect(range?.startContainer).toBe(framed.firstChild);
    expect(range?.startOffset).toBe(3);
    point.detach();
  });

  it("drops a frame caret once focus has left that frame (a right-click in a cross-origin frame records nothing)", () => {
    const { page, frame, frameWindow, frameDocument } = embeddedPage();
    const framed = frameDocument.getElementById('framed') as Element;
    Object.defineProperty(frameDocument, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: framed.firstChild as Node, offset: 3 }),
    });
    const other = page.document.createElement('iframe');
    page.document.body.append(other);
    Object.defineProperty(other, 'contentDocument', { configurable: true, get: () => null });
    let focused: Element = frame;
    Object.defineProperty(page.document, 'activeElement', { configurable: true, get: () => focused });
    const point = new ContextMenuPoint({ document: page.document, ignore: () => null, frames: () => [frameDocument] });
    point.attach();
    const rightClick = () => new frameWindow.MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 6 }) as unknown as Event;

    framed.dispatchEvent(rightClick());
    focused = other; // then a right-click in a cross-origin frame: focus moves there, no event reaches us
    expect(point.take(true)).toBeNull();

    framed.dispatchEvent(rightClick());
    focused = page.document.body; // or back in the page
    expect(point.take(true)).toBeNull();
    point.detach();
  });
});

describe('frame geometry', () => {
  it("offsets frame text by the frame's box, border and padding", () => {
    const { frame, frameDocument } = embeddedPage();
    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({ left: 30, top: 400, right: 330, bottom: 700, width: 300, height: 300, x: 30, y: 400 } as DOMRect);
    Object.defineProperty(frame, 'clientTop', { configurable: true, get: () => 2 });
    Object.defineProperty(frame, 'clientLeft', { configurable: true, get: () => 2 });
    expect(frameOffset(frameDocument)).toEqual({ left: 37, top: 407 });
    expect(frameOffset(null)).toEqual({ left: 0, top: 0 });

    const text = (frameDocument.getElementById('framed') as Element).firstChild as Text;
    const range = frameDocument.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 5);
    vi.spyOn(range, 'getBoundingClientRect').mockReturnValue({ top: 10, bottom: 30, height: 20 } as DOMRect);
    expect(readingRect(range, 800)).toEqual({ top: 417, bottom: 437 });
  });
});
