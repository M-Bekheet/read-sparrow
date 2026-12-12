// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extract } from '../text';
import type {
  ContentCommand,
  OffscreenEvent,
  StartSessionMessage,
  StateMessage,
} from '../../shared/messages';
import {
  DEFAULT_LOCAL_SETTINGS,
  DEFAULT_SYNC_SETTINGS,
  type LocalSettings,
  type SyncSettings,
} from '../../shared/settings';
import { IDLE_STOP_MS, Session, type SessionOptions } from '../session';
import type { HighlightApi } from '../highlight/highlighter';
import type { StartPoint } from '../read-from-here';
import {
  createFakeTransport,
  installHighlightApiMock,
  loadFixture,
  loadHtml,
  type FakeTransport,
  type HighlightApiMock,
  type TestPage,
} from './helpers';

type EventPayload = OffscreenEvent extends infer T
  ? T extends OffscreenEvent
    ? Omit<T, 'sessionId' | 'generationId'>
    : never
  : never;

const SHORT_PAGE = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Short</title></head>
  <body>
    <div><p>A very short page with fallback text to read.</p></div>
    <nav><a href="/">Home</a></nav>
  </body>
</html>`;

interface Harness {
  page: TestPage;
  api: HighlightApiMock;
  transport: FakeTransport;
  session: Session;
  saveSync: ReturnType<typeof vi.fn>;
  saveLocal: ReturnType<typeof vi.fn>;
  scrollTo: ReturnType<typeof vi.fn>;
  setUrl(url: string): void;
  shadow(): ShadowRoot;
  startCommand(): StartSessionMessage;
  emit(event: EventPayload): void;
  lastCommand(): ContentCommand | undefined;
  cleanup(): void;
}

let api: HighlightApiMock;

beforeEach(() => {
  api = installHighlightApiMock();
});

afterEach(() => {
  api.restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createHarness(
  page: TestPage,
  options: Partial<SessionOptions> & {
    sync?: Partial<SyncSettings>;
    local?: Partial<LocalSettings>;
    /** "Read from here": where the first session starts. */
    from?: StartPoint;
  } = {},
): Harness {
  const transport = createFakeTransport();
  const saveSync = vi.fn();
  const saveLocal = vi.fn();
  const scrollTo = vi.fn();
  (page.window as unknown as { scrollTo: unknown }).scrollTo = scrollTo;
  let url = 'https://example.test/article';

  const settings = {
    sync: {
      ...DEFAULT_SYNC_SETTINGS,
      voiceByLang: { ...DEFAULT_SYNC_SETTINGS.voiceByLang },
      ...options.sync,
    },
    local: { ...DEFAULT_LOCAL_SETTINGS, ...options.local },
  };

  const session = new Session({
    document: page.document,
    window: page.window as unknown as Window,
    settings,
    transport,
    saveSync,
    saveLocal,
    getUrl: () => url,
    highlightApi: api.api as HighlightApi,
    extensionVersion: () => '1.0.0',
    ...options,
  });
  session.start(options.from);

  return {
    page,
    api,
    transport,
    session,
    saveSync,
    saveLocal,
    scrollTo,
    setUrl(next: string): void {
      url = next;
    },
    shadow(): ShadowRoot {
      const player = session.playerUi;
      if (player === null) throw new Error('player not mounted');
      return player.shadowRoot;
    },
    startCommand(): StartSessionMessage {
      const command = transport.sent.find((candidate) => candidate.type === 'startSession');
      if (command === undefined || command.type !== 'startSession') {
        throw new Error('no startSession sent');
      }
      return command;
    },
    emit(event: EventPayload): void {
      const start = transport.sent.find((candidate) => candidate.type === 'startSession');
      if (start === undefined) throw new Error('no session');
      transport.emit({ ...event, sessionId: start.sessionId, generationId: start.generationId } as OffscreenEvent);
    },
    lastCommand(): ContentCommand | undefined {
      return transport.sent[transport.sent.length - 1];
    },
    cleanup(): void {
      session.teardown({ notify: false });
    },
  };
}

function stateCommand(state: StateMessage['state'], extra: Partial<StateMessage> = {}): EventPayload {
  return { type: 'state', state, ...extra };
}

function click(page: TestPage, element: Element | null): void {
  if (element === null) throw new Error('element not found');
  const event = new page.window.MouseEvent('click', { bubbles: true, composed: true });
  element.dispatchEvent(event as unknown as Event);
}

function addSelection(page: TestPage, range: Range): void {
  const selection = page.window.getSelection() as unknown as {
    removeAllRanges(): void;
    addRange(value: Range): void;
  } | null;
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function firstTextNode(element: Element | null): Text {
  if (element === null) throw new Error('element not found');
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  const node = walker.nextNode();
  if (node === null) throw new Error('no text node');
  return node as Text;
}

function isVisible(element: Element | null): boolean {
  return element !== null && (element as HTMLElement).hidden === false;
}

describe('Session.appendElements (progressive PDF pages)', () => {
  function appendPage(page: TestPage, id: string, paragraphs: string[]): HTMLElement {
    const section = page.document.createElement('section');
    section.id = id;
    for (const text of paragraphs) {
      const p = page.document.createElement('p');
      p.textContent = text;
      section.append(p);
    }
    page.document.body.append(section);
    return section as HTMLElement;
  }

  it('sends appendSentences with continuing ids and ignores a duplicate offer', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const start = harness.startCommand();
    const before = harness.transport.sent.length;

    const section = appendPage(page, 'late', [
      'Appended page paragraph one is here. And a second sentence follows it.',
      'Another appended paragraph with enough words to read.',
    ]);
    harness.session.appendElements([section]);

    const sent = harness.transport.sent.slice(before);
    expect(sent).toHaveLength(1);
    const append = sent[0];
    if (append?.type !== 'appendSentences') throw new Error('expected appendSentences');
    expect(append.sessionId).toBe(start.sessionId);
    expect(append.generationId).toBe(start.generationId);
    expect(append.sentences.length).toBeGreaterThanOrEqual(3);
    expect(append.sentences[0]?.id).toBe(`s${start.sentences.length}`);
    expect(append.sentences[0]?.text).toContain('Appended page paragraph one');
    const ids = new Set([...start.sentences, ...append.sentences].map((sentence) => sentence.id));
    expect(ids.size).toBe(start.sentences.length + append.sentences.length);

    harness.session.appendElements([section]);
    expect(harness.transport.sent.slice(before)).toHaveLength(1);
    harness.cleanup();
  });

  it('skips an element whose text the session already maps', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const before = harness.transport.sent.length;
    const article = page.document.querySelector('article') as Element;
    harness.session.appendElements([article]);
    expect(harness.transport.sent.length).toBe(before);
    harness.cleanup();
  });

  it('does nothing once the session is torn down', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    harness.session.teardown({ notify: false });
    const section = appendPage(page, 'idle', ['Nothing should be sent for this appended page now.']);
    const before = harness.transport.sent.length;
    harness.session.appendElements([section]);
    expect(harness.transport.sent.length).toBe(before);
  });
});

describe('Session start and toggle', () => {
  it('mounts the player with exactly one host element and sends a scoped startSession', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);

    expect(page.document.querySelectorAll('[data-read-sparrow-player]')).toHaveLength(1);
    const start = harness.startCommand();
    expect(start.sentences.length).toBeGreaterThan(3);
    expect(start.startSentence).toBe(0);
    expect(start.startChar).toBe(0);
    expect(start.sentences[0]?.text).toContain('City council approves');
    expect(harness.transport.sent.every((command) => command.sessionId === start.sessionId)).toBe(true);
    expect(harness.session.playerUi?.hostElement.parentElement).toBe(page.document.documentElement);

    harness.cleanup();
  });

  it('starts at the selection inside the content (PB-1/US-2)', () => {
    const page = loadFixture('news-article.html');
    const extraction = extract(page.document, { mode: 'main' });
    const index = extraction.sentences.findIndex((sentence) => sentence.text.includes('playground'));
    expect(index).toBeGreaterThan(0);
    const sentence = extraction.sentences[index];
    expect(sentence).toBeDefined();
    if (sentence === undefined) return;
    const range = extraction.segmentMap.rangeFor(sentence.id, 4, 12);
    expect(range).not.toBeNull();
    if (range === null) return;
    addSelection(page, range);

    const harness = createHarness(page);
    const start = harness.startCommand();
    expect(start.startSentence).toBe(index);
    expect(start.startChar).toBeGreaterThanOrEqual(4);
    // US-2: reading continues past the selection, so the session carries the whole article.
    expect(start.sentences).toHaveLength(extraction.sentences.length);
    expect(start.sentences[start.sentences.length - 1]?.text).toBe(
      extraction.sentences[extraction.sentences.length - 1]?.text,
    );
    harness.cleanup();
  });

  it('reads the whole page from a selection the article extractor dropped (PB-1/US-2)', () => {
    const page = loadFixture('selection-outside.html');
    const main = extract(page.document, { mode: 'main' });
    expect(main.sentences.map((sentence) => sentence.text).join(' ')).not.toContain(
      'dropped section',
    );

    const wholePage = extract(page.document, { mode: 'wholePage' });
    const index = wholePage.sentences.findIndex((sentence) =>
      sentence.text.startsWith('The dropped section introduction'),
    );
    expect(index).toBeGreaterThan(0);
    const sentence = wholePage.sentences[index];
    expect(sentence).toBeDefined();
    if (sentence === undefined) return;
    const offset = sentence.text.indexOf('background');
    expect(offset).toBeGreaterThan(0);
    const range = wholePage.segmentMap.rangeFor(sentence.id, offset, sentence.text.length);
    expect(range).not.toBeNull();
    if (range === null) return;
    addSelection(page, range);

    const harness = createHarness(page);
    const start = harness.startCommand();
    expect(start.startSentence).toBe(index);
    expect(start.startChar).toBe(offset);
    expect(start.sentences).toHaveLength(wholePage.sentences.length);
    const after = start.sentences
      .slice(start.startSentence + 1)
      .map((item) => item.text)
      .join(' ');
    expect(after).toContain('The dropped section continues with a second sentence');
    expect(after).toContain('playback continues to the end of the page');

    // The old fallback read only the selected slice and stopped there.
    const selected = extract(page.document, { mode: 'selection', selection: range });
    expect(start.sentences.length).toBeGreaterThan(selected.sentences.length);
    harness.cleanup();
  });

  it('resolves a selection that starts on an element boundary (PB-1/US-2)', () => {
    const page = loadFixture('selection.html');
    const extraction = extract(page.document, { mode: 'main' });
    const expected = extraction.sentences.findIndex((sentence) =>
      sentence.text.startsWith('The second paragraph is the one'),
    );
    expect(expected).toBeGreaterThan(0);

    const second = page.document.getElementById('second');
    expect(second).not.toBeNull();
    if (second === null) return;
    const article = second.parentElement;
    expect(article).not.toBeNull();
    if (article === null) return;
    const index = [...article.childNodes].indexOf(second) - 1;
    expect(article.childNodes[index]?.nodeType).toBe(3);

    const range = page.document.createRange();
    range.setStart(article, index);
    range.setEnd(firstTextNode(second), 20);
    addSelection(page, range);

    const harness = createHarness(page);
    const start = harness.startCommand();
    expect(start.startSentence).toBe(expected);
    expect(start.startChar).toBe(0);
    harness.cleanup();
  });

  it('maps the toggle to pause/resume while a session is live (UI-1)', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);

    harness.emit(stateCommand('playing'));
    harness.session.toggle();
    expect(harness.lastCommand()?.type).toBe('pause');

    harness.emit(stateCommand('paused'));
    harness.session.toggle();
    expect(harness.lastCommand()?.type).toBe('resume');

    harness.emit(stateCommand('buffering'));
    harness.session.toggle();
    expect(harness.lastCommand()?.type).toBe('pause');

    harness.cleanup();
  });

  it('restarts from the player Play button after the session was replaced (PB-6)', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    harness.emit(stateCommand('playing'));
    harness.emit(stateCommand('idle'));
    expect(isVisible(harness.shadow().querySelector('[data-area="stopped"]'))).toBe(true);

    const startsBefore = harness.transport.sent.filter((command) => command.type === 'startSession').length;
    click(page, harness.shadow().querySelector('[data-action="play"]'));
    const startsAfter = harness.transport.sent.filter((command) => command.type === 'startSession').length;
    expect(startsAfter).toBe(startsBefore + 1);
    harness.cleanup();
  });

  it('resends the session from the current sentence when the controller lost it (ER-8)', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const first = harness.startCommand();
    const target = first.sentences[4];
    expect(target).toBeDefined();
    if (target === undefined) return;

    harness.emit({
      type: 'position',
      sentenceId: target.id,
      wordIndex: 0,
      charStart: 0,
      charEnd: 5,
      estimated: false,
      audioTime: 0,
    } as EventPayload);
    harness.emit({ type: 'resync' } as EventPayload);

    const starts = harness.transport.sent.filter(
      (command): command is StartSessionMessage => command.type === 'startSession',
    );
    expect(starts).toHaveLength(2);
    expect(starts[1]?.sessionId).not.toBe(first.sessionId);
    expect(starts[1]?.startSentence).toBe(4);
    harness.cleanup();
  });

  it('starts a fresh session after the previous one was stopped', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const firstSession = harness.startCommand().sessionId;
    harness.emit(stateCommand('playing'));
    harness.emit(stateCommand('idle'));
    expect(isVisible(harness.shadow().querySelector('[data-area="stopped"]'))).toBe(true);

    const startsBefore = harness.transport.sent.filter((command) => command.type === 'startSession').length;
    harness.session.toggle();
    const starts = harness.transport.sent.filter(
      (command): command is StartSessionMessage => command.type === 'startSession',
    );
    expect(starts.length).toBe(startsBefore + 1);
    expect(starts[starts.length - 1]?.sessionId).not.toBe(firstSession);
    harness.cleanup();
  });
});

describe('Session highlighting and auto-scroll', () => {
  it('paints sentence and word highlights from position messages, and only one scroll per sentence', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const start = harness.startCommand();
    const first = start.sentences[0];
    const second = start.sentences[1];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first === undefined || second === undefined) return;

    const scopes = { sessionId: start.sessionId, generationId: start.generationId };
    harness.transport.emit({
      ...scopes,
      type: 'position',
      sentenceId: first.id,
      wordIndex: 0,
      charStart: 0,
      charEnd: 5,
      estimated: false,
      audioTime: 0,
    });
    expect(api.registry.get('read-sparrow-sentence')?.size).toBe(1);
    expect(api.registry.get('read-sparrow-word')?.size).toBe(1);
    expect(harness.scrollTo).toHaveBeenCalledTimes(1);

    harness.transport.emit({
      ...scopes,
      type: 'position',
      sentenceId: first.id,
      wordIndex: 1,
      charStart: 5,
      charEnd: 10,
      estimated: true,
      audioTime: 1,
    });
    expect(api.registry.has('read-sparrow-word-estimated')).toBe(true);
    expect(harness.scrollTo).toHaveBeenCalledTimes(1);

    harness.transport.emit({
      ...scopes,
      type: 'position',
      sentenceId: second.id,
      wordIndex: null,
      charStart: 0,
      charEnd: second.text.length,
      estimated: true,
      audioTime: 0,
    });
    expect(harness.scrollTo).toHaveBeenCalledTimes(2);
    harness.cleanup();
  });

  it('suspends auto-scroll on user scrolling and shows the chip until clicked (HL-4)', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const start = harness.startCommand();
    const first = start.sentences[0];
    if (first === undefined) return;

    harness.transport.emit({
      sessionId: start.sessionId,
      generationId: 0,
      type: 'position',
      sentenceId: first.id,
      wordIndex: 0,
      charStart: 0,
      charEnd: 4,
      estimated: false,
      audioTime: 0,
    });
    expect(harness.scrollTo).toHaveBeenCalledTimes(1);

    page.window.dispatchEvent(new page.window.Event('wheel'));
    const back = harness.shadow().querySelector('[data-area="back"]');
    expect(isVisible(back)).toBe(true);

    harness.transport.emit({
      sessionId: start.sessionId,
      generationId: 0,
      type: 'position',
      sentenceId: first.id,
      wordIndex: 1,
      charStart: 4,
      charEnd: 8,
      estimated: false,
      audioTime: 1,
    });
    expect(harness.scrollTo).toHaveBeenCalledTimes(1);

    click(page, harness.shadow().querySelector('[data-action="backToReading"]'));
    expect(harness.scrollTo).toHaveBeenCalledTimes(2);
    expect(isVisible(back)).toBe(false);
    harness.cleanup();
  });

  it('does not scroll when the autoScroll setting is off (HL-6)', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page, { sync: { autoScroll: false } });
    const start = harness.startCommand();
    const first = start.sentences[0];
    if (first === undefined) return;

    harness.transport.emit({
      sessionId: start.sessionId,
      generationId: 0,
      type: 'position',
      sentenceId: first.id,
      wordIndex: 0,
      charStart: 0,
      charEnd: 4,
      estimated: false,
      audioTime: 0,
    });
    page.window.dispatchEvent(new page.window.Event('wheel'));
    expect(harness.scrollTo).not.toHaveBeenCalled();
    expect(isVisible(harness.shadow().querySelector('[data-area="back"]'))).toBe(false);
    harness.cleanup();
  });

  it('asks the controller to skip a sentence whose DOM disappeared, exactly once (EX-7)', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const start = harness.startCommand();
    const first = start.sentences[0];
    if (first === undefined) return;

    page.document.querySelector('main')?.remove();
    const scopes = { sessionId: start.sessionId, generationId: 0 };
    harness.transport.emit({
      ...scopes,
      type: 'position',
      sentenceId: first.id,
      wordIndex: 0,
      charStart: 0,
      charEnd: 4,
      estimated: false,
      audioTime: 0,
    });
    expect(harness.lastCommand()?.type).toBe('skipSentence');
    const sent = harness.transport.sent.length;

    harness.transport.emit({
      ...scopes,
      type: 'position',
      sentenceId: first.id,
      wordIndex: 1,
      charStart: 4,
      charEnd: 8,
      estimated: false,
      audioTime: 1,
    });
    expect(harness.transport.sent.length).toBe(sent);
    harness.cleanup();
  });
});

describe('Session double-click seek', () => {
  it('sends the seek, paints the word immediately, and clears the selection on the next position', () => {
    const page = loadFixture('news-article.html');
    const extraction = extract(page.document, { mode: 'main' });
    const sentence = extraction.sentences.find((candidate) =>
      candidate.text.includes('city council'),
    );
    expect(sentence).toBeDefined();
    if (sentence === undefined) return;
    const wordStart = sentence.text.indexOf('council');
    const wordRange = extraction.segmentMap.rangeFor(
      sentence.id,
      wordStart,
      wordStart + 'council'.length,
    );
    expect(wordRange).not.toBeNull();
    if (wordRange === null) return;

    Object.defineProperty(page.document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: wordRange.startContainer, offset: wordRange.startOffset }),
    });

    const harness = createHarness(page);
    const start = harness.startCommand();
    const block = extraction.segmentMap.blockOf(sentence.id)?.element;
    expect(block).toBeDefined();
    if (block === undefined) return;

    // SK-3: the browser's own selection must survive until the seek is confirmed.
    addSelection(page, wordRange);

    block.dispatchEvent(
      new page.window.MouseEvent('dblclick', { bubbles: true, clientX: 10, clientY: 10 }) as unknown as Event,
    );

    const seek = harness.lastCommand();
    expect(seek?.type).toBe('seek');
    if (seek?.type !== 'seek') return;
    expect(seek.sentenceId).toBe(sentence.id);
    expect(seek.charOffset).toBe(wordStart);
    expect(api.registry.get('read-sparrow-word')?.size).toBe(1);
    expect(page.window.getSelection()?.isCollapsed).toBe(false);

    harness.transport.emit({
      sessionId: start.sessionId,
      generationId: 0,
      type: 'position',
      sentenceId: sentence.id,
      wordIndex: 0,
      charStart: wordStart,
      charEnd: wordStart + 7,
      estimated: false,
      audioTime: 0,
    });
    expect(page.window.getSelection()?.isCollapsed ?? true).toBe(true);
    harness.cleanup();
  });

  it('does nothing on a double-click while no session is mounted (SK-5)', () => {
    const page = loadFixture('news-article.html');
    const extraction = extract(page.document, { mode: 'main' });
    const sentence = extraction.sentences[0];
    if (sentence === undefined) return;
    const block = extraction.segmentMap.blockOf(sentence.id)?.element;
    if (block === undefined) return;
    const range = extraction.segmentMap.rangeFor(sentence.id, 0, 3);
    if (range === null) return;
    Object.defineProperty(page.document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: range.startContainer, offset: range.startOffset }),
    });
    const transport = createFakeTransport();
    // A Session that was never started has no listeners; its transport must stay silent.
    void new Session({
      document: page.document,
      window: page.window as unknown as Window,
      settings: {
        sync: { ...DEFAULT_SYNC_SETTINGS, voiceByLang: { ...DEFAULT_SYNC_SETTINGS.voiceByLang } },
        local: { ...DEFAULT_LOCAL_SETTINGS },
      },
      transport,
      highlightApi: api.api,
    });
    block.dispatchEvent(
      new page.window.MouseEvent('dblclick', { bubbles: true, clientX: 10, clientY: 10 }) as unknown as Event,
    );
    expect(transport.sent).toHaveLength(0);
  });
});

describe('Session "Read from here"', () => {
  function sentenceRange(page: TestPage, needle: string, offset = 0): { index: number; id: string; range: Range } {
    const extraction = extract(page.document, { mode: 'main' });
    const index = extraction.sentences.findIndex((sentence) => sentence.text.includes(needle));
    const sentence = extraction.sentences[index];
    if (sentence === undefined) throw new Error(`no sentence with ${needle}`);
    const range = extraction.segmentMap.rangeFor(sentence.id, offset, offset);
    if (range === null) throw new Error('no range');
    return { index, id: sentence.id, range };
  }

  /** Places sentence boxes 100 px apart, the first `above` of them above the viewport. */
  function layOutSentences(page: TestPage, above: number): void {
    // Keyed by where each sentence's range starts (the session extracts the same live nodes again).
    const extraction = extract(page.document, { mode: 'main' });
    const starts = new Map<Node, Map<number, number>>();
    extraction.sentences.forEach((sentence, index) => {
      const range = extraction.segmentMap.rangeFor(sentence.id, 0, undefined);
      if (range === null) return;
      const offsets = starts.get(range.startContainer) ?? new Map<number, number>();
      offsets.set(range.startOffset, index);
      starts.set(range.startContainer, offsets);
    });
    vi.spyOn(page.window.Range.prototype as unknown as Range, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      const index = starts.get(this.startContainer)?.get(this.startOffset) ?? -1;
      const top = index < 0 ? -10_000 : (index - above) * 100;
      return { top, bottom: top + 20, left: 0, right: 100, width: 100, height: 20, x: 0, y: top } as DOMRect;
    });
  }

  it('starts a new session at a right-clicked caret', () => {
    const page = loadFixture('news-article.html');
    const target = sentenceRange(page, 'playground', 6);
    const harness = createHarness(page, { from: { kind: 'caret', range: target.range } });
    const start = harness.startCommand();
    expect(start.startSentence).toBe(target.index);
    expect(start.startChar).toBe(6);
    harness.cleanup();
  });

  it('starts with the first sentence on screen when the position is unknown', () => {
    const page = loadFixture('news-article.html');
    layOutSentences(page, 3);
    const harness = createHarness(page, { from: { kind: 'viewport' } });
    expect(harness.startCommand().startSentence).toBe(3);
    expect(harness.startCommand().startChar).toBe(0);
    harness.cleanup();
  });

  it('starts at a right-clicked element, or on screen inside it when it starts above', () => {
    const page = loadFixture('news-article.html');
    const extraction = extract(page.document, { mode: 'main' });
    const late = extraction.segmentMap.blockOf(extraction.sentences[4]?.id ?? '')?.element;
    if (late === undefined) throw new Error('no block');
    layOutSentences(page, 2);
    const atElement = page.document.createRange();
    atElement.selectNodeContents(late);
    atElement.collapse(true);
    const first = createHarness(page, { from: { kind: 'element', range: atElement } });
    const expected = extraction.sentences.findIndex((sentence) => extraction.segmentMap.blockOf(sentence.id)?.element === late);
    expect(first.startCommand().startSentence).toBe(expected);
    first.cleanup();

    // The whole article (a container starting above the screen): start on screen.
    const root = page.document.querySelector('article') ?? page.document.body;
    const atRoot = page.document.createRange();
    atRoot.selectNodeContents(root);
    atRoot.collapse(true);
    const second = createHarness(page, { from: { kind: 'element', range: atRoot } });
    expect(second.startCommand().startSentence).toBe(2);
    second.cleanup();
  });

  it('seeks inside a live session (playing or paused), painting the word at once', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const start = harness.startCommand();
    harness.emit(stateCommand('paused'));
    const target = sentenceRange(page, 'city council', 0);

    harness.session.readFrom({ kind: 'caret', range: target.range });
    const seek = harness.lastCommand();
    expect(seek?.type).toBe('seek');
    if (seek?.type !== 'seek') return;
    expect(seek.sentenceId).toBe(target.id);
    expect(seek.charOffset).toBe(0);
    expect(seek.sessionId).toBe(start.sessionId);
    expect(api.registry.get('read-sparrow-word')?.size).toBe(1);
    expect(harness.transport.sent.filter((command) => command.type === 'startSession')).toHaveLength(1);
    harness.cleanup();
  });

  it('starts a new session from there after the end, an error or while the download is unanswered', () => {
    for (const state of ['finished', 'error', 'downloadConsent'] as const) {
      const page = loadFixture('news-article.html');
      const harness = createHarness(page);
      const first = harness.startCommand();
      harness.emit(stateCommand(state, state === 'error' ? { error: { code: 'engine', message: 'x' } } : {}));
      const target = sentenceRange(page, 'playground', 0);
      harness.session.readFrom({ kind: 'caret', range: target.range });
      const starts = harness.transport.sent.filter((command) => command.type === 'startSession');
      expect(starts, state).toHaveLength(2);
      const second = starts[1];
      if (second?.type !== 'startSession') return;
      expect(second.sessionId, state).not.toBe(first.sessionId);
      expect(second.startSentence, state).toBe(target.index);
      harness.cleanup();
    }
  });

  it('reads the whole page from a right-clicked spot the article extractor dropped', () => {
    const page = loadFixture('selection-outside.html');
    const wholePage = extract(page.document, { mode: 'wholePage' });
    const index = wholePage.sentences.findIndex((sentence) => sentence.text.startsWith('The dropped section introduction'));
    const sentence = wholePage.sentences[index];
    if (sentence === undefined) throw new Error('fixture changed');
    const range = wholePage.segmentMap.rangeFor(sentence.id, 0, 0);
    if (range === null) throw new Error('no range');
    const harness = createHarness(page, { from: { kind: 'caret', range } });
    const start = harness.startCommand();
    expect(start.sentences).toHaveLength(wholePage.sentences.length);
    expect(start.startSentence).toBe(index);
    harness.cleanup();
  });

  it('starts on screen in the whole page when the article is entirely above the screen', () => {
    const page = loadFixture('selection-outside.html');
    const extra = page.document.getElementById('x') as HTMLElement;
    // The article is scrolled past; only the section after it (dropped by the extractor) is on screen.
    vi.spyOn(page.window.Range.prototype as unknown as Range, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      const top = extra.contains(this.startContainer) ? 40 : -2_000;
      return { top, bottom: top + 20, left: 0, right: 100, width: 100, height: 20, x: 0, y: top } as DOMRect;
    });
    const harness = createHarness(page, { from: { kind: 'viewport' } });
    const start = harness.startCommand();
    expect(start.sentences[start.startSentence]?.text).toMatch(/^The dropped section introduction/);
    harness.cleanup();
  });

  it('starts on screen when the right-clicked spot is in nothing readable', () => {
    const page = loadFixture('news-article.html');
    layOutSentences(page, 1);
    const nav = page.document.createElement('nav');
    nav.textContent = 'Home News Sport';
    page.document.body.append(nav);
    const range = page.document.createRange();
    range.setStart(nav.firstChild as Text, 2);
    range.collapse(true);
    const harness = createHarness(page, { from: { kind: 'caret', range } });
    expect(harness.startCommand().startSentence).toBe(1);
    harness.cleanup();
  });
});

describe('Session player areas and settings', () => {
  it('shows download consent with its size and sends the answer', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    harness.emit(
      stateCommand('downloadConsent', { downloadSizeBytes: 92 * 1_000_000 }),
    );
    const consent = harness.shadow().querySelector('[data-area="consent"]');
    expect(isVisible(consent)).toBe(true);
    expect(consent?.textContent).toContain('Download the voice (92 MB, one time)? Then it works offline.');

    click(page, harness.shadow().querySelector('[data-action="consent"]'));
    expect(harness.lastCommand()?.type).toBe('consentDownload');
    expect(isVisible(consent)).toBe(false);
    harness.cleanup();
  });

  it('renders download progress and errors with retry', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const start = harness.startCommand();
    harness.emit(stateCommand('loadingModel'));
    harness.transport.emit({
      sessionId: start.sessionId,
      generationId: 0,
      type: 'downloadProgress',
      loaded: 10 * 1_000_000,
      total: 92 * 1_000_000,
    });
    const progress = harness.shadow().querySelector('[data-area="download"]');
    expect(isVisible(progress)).toBe(true);
    expect(progress?.textContent).toContain('Downloading the voice, 10 of 92 MB');

    // The primary failed and the backup took over: one calm line, the count keeps going.
    harness.transport.emit({
      sessionId: start.sessionId,
      generationId: 0,
      type: 'downloadProgress',
      loaded: 11 * 1_000_000,
      total: 92 * 1_000_000,
      backup: true,
    });
    expect(progress?.textContent).toContain('Still downloading from a backup source… 11 of 92 MB');
    expect(isVisible(harness.shadow().querySelector('[data-area="error"]'))).toBe(false);

    harness.emit(
      stateCommand('error', { error: { code: 'network', message: "Couldn't download the voice. Check your internet connection, then try again." } }),
    );
    const error = harness.shadow().querySelector('[data-area="error"]');
    expect(isVisible(error)).toBe(true);
    expect(error?.textContent).toContain("Couldn't download the voice");
    const retry = harness.shadow().querySelector('[data-action="retry"]');
    expect(retry?.textContent).toBe('Try again');
    const report = harness.shadow().querySelector('[data-action="report"]');
    expect(isVisible(report)).toBe(true);

    // Report a problem: a prefilled issue with versions only, never the page's URL or text.
    const opened: string[] = [];
    const open = vi.spyOn(page.window, 'open').mockImplementation((url?: string | URL) => {
      opened.push(String(url));
      return null;
    });
    click(page, report);
    expect(opened).toHaveLength(1);
    const issue = new URL(opened[0] ?? '');
    expect(`${issue.origin}${issue.pathname}`).toBe('https://github.com/M-Bekheet/read-sparrow/issues/new');
    expect([...issue.searchParams.keys()].sort()).toEqual(['backend', 'browser', 'template', 'version']);
    expect(opened[0]).not.toContain(encodeURIComponent(page.window.location.href));
    open.mockRestore();

    click(page, retry);
    expect(harness.lastCommand()?.type).toBe('play');

    // Page limits are not a bug to report.
    harness.emit(stateCommand('error', { error: { code: 'no-content', message: 'Nothing to read here.' } }));
    expect(isVisible(harness.shadow().querySelector('[data-action="report"]'))).toBe(false);
    harness.cleanup();
  });

  it('shows the language notice once (LG-4) and finished/stopped states', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const start = harness.startCommand();
    const notice = {
      sessionId: start.sessionId,
      generationId: 0,
      type: 'notice' as const,
      kind: 'languageUnsupported' as const,
    };
    harness.transport.emit(notice);
    const area = harness.shadow().querySelector('[data-area="notice"]');
    expect(area?.textContent).toBe('Language not supported, reading as English.');

    harness.emit(stateCommand('playing'));
    expect(isVisible(harness.shadow().querySelector('[data-area="notice"]'))).toBe(true);
    harness.emit(stateCommand('paused'));
    harness.transport.emit({ ...notice, kind: 'languageUnsupported' });

    harness.emit(stateCommand('finished'));
    expect(isVisible(harness.shadow().querySelector('[data-area="finished"]'))).toBe(true);
    harness.cleanup();
  });

  it('persists voice, speed and language choices and sends them (VC-2, SP-2, LG-3)', () => {
    vi.useFakeTimers();
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const shadow = harness.shadow();

    click(page, shadow.querySelector('[data-action="voice"]'));
    click(page, shadow.querySelector('[data-voice="martha"]'));
    expect(harness.lastCommand()).toMatchObject({ type: 'setVoice', voice: 'martha' });
    expect(harness.saveSync).toHaveBeenCalledWith({
      voiceByLang: { en: 'martha', es: 'sofia' },
    });
    expect(shadow.querySelector('[data-menu="voice"]')?.hasAttribute('hidden')).toBe(false);
    const notice = shadow.querySelector('[data-area="notice"]');
    expect(notice?.textContent).toBe('Voice changed to Martha');
    vi.advanceTimersByTime(4000);
    expect((notice as HTMLElement).hidden).toBe(true);

    click(page, shadow.querySelector('[data-action="speed"]'));
    const slider = shadow.querySelector<HTMLInputElement>('input[type="range"]');
    expect(slider).not.toBeNull();
    if (slider === null) return;
    slider.value = '1.3';
    slider.dispatchEvent(new page.window.Event('input', { bubbles: true }) as unknown as Event);
    slider.dispatchEvent(new page.window.Event('change', { bubbles: true }) as unknown as Event);
    expect(harness.lastCommand()).toMatchObject({ type: 'setSpeed', speed: 1.3 });
    expect(harness.saveSync).toHaveBeenCalledWith({ speed: 1.3 });
    vi.advanceTimersByTime(250);
    expect(
      harness.transport.sent.filter((command) => command.type === 'setSpeed'),
    ).toHaveLength(1);

    click(page, shadow.querySelector('[data-action="voice"]'));
    click(page, shadow.querySelector('[data-lang="es"]'));
    expect(harness.lastCommand()).toMatchObject({ type: 'setLangOverride', langOverride: 'es' });
    expect(harness.saveSync).toHaveBeenCalledWith({ langOverride: 'es' });
    harness.cleanup();
  });

  it('minimizes to the bubble, keeps commands working, and persists the choice', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const shadow = harness.shadow();
    harness.emit(stateCommand('playing'));

    click(page, shadow.querySelector('[data-action="minimize"]'));
    expect(harness.saveLocal).toHaveBeenCalledWith({ playerMinimized: true });
    expect(shadow.querySelector<HTMLElement>('.panel')?.hidden).toBe(true);
    expect(shadow.querySelector<HTMLElement>('.bubble')?.hidden).toBe(false);
    expect(harness.session.playerUi?.height()).toBe(0);

    // The bubble's play button and the global shortcut still drive playback.
    click(page, shadow.querySelector('.bubble-play'));
    expect(harness.lastCommand()?.type).toBe('pause');
    harness.emit(stateCommand('paused'));
    harness.session.toggle();
    expect(harness.lastCommand()?.type).toBe('resume');
    click(page, shadow.querySelector('.bubble-play'));
    expect(harness.lastCommand()?.type).toBe('resume');

    click(page, shadow.querySelector('[data-action="expand"]'));
    expect(harness.saveLocal).toHaveBeenCalledWith({ playerMinimized: false });
    expect(shadow.querySelector<HTMLElement>('.panel')?.hidden).toBe(false);
    expect(shadow.querySelector<HTMLElement>('.bubble')?.hidden).toBe(true);
    expect(harness.session.playerUi?.height()).toBe(44);
    harness.cleanup();
  });

  it('starts minimized when the previous session was minimized', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page, { local: { playerMinimized: true } });
    const shadow = harness.shadow();
    expect(shadow.querySelector<HTMLElement>('.panel')?.hidden).toBe(true);
    expect(shadow.querySelector<HTMLElement>('.bubble')?.hidden).toBe(false);
    expect(harness.session.playerUi?.height()).toBe(0);
    // Reading still starts normally.
    expect(harness.startCommand().sentences.length).toBeGreaterThan(0);
    harness.cleanup();
  });
});

describe('Session teardown', () => {
  function expectClean(harness: Harness, sheetsBefore: number): void {
    expect(harness.page.document.querySelector('[data-read-sparrow-player]')).toBeNull();
    expect(api.registry.size).toBe(0);
    expect(harness.page.document.adoptedStyleSheets.length).toBe(sheetsBefore);
    expect(harness.transport.closed).toBe(true);
    expect(harness.session.isActive()).toBe(false);
  }

  it('removes the host, highlights, stylesheet and listeners on Close (PB-3)', () => {
    const page = loadFixture('news-article.html');
    const sheetsBefore = page.document.adoptedStyleSheets.length;
    const harness = createHarness(page);
    expect(page.document.adoptedStyleSheets.length).toBe(sheetsBefore + 1);

    click(page, harness.shadow().querySelector('[data-action="close"]'));
    expect(harness.lastCommand()?.type).toBe('stop');
    expectClean(harness, sheetsBefore);

    // The dblclick listener is gone: a later double-click cannot send anything.
    const transport = harness.transport;
    const sentBefore = transport.sent.length;
    page.document.body.dispatchEvent(
      new page.window.MouseEvent('dblclick', { bubbles: true }) as unknown as Event,
    );
    expect(transport.sent.length).toBe(sentBefore);
  });

  it('tears down on pagehide', () => {
    const page = loadFixture('news-article.html');
    const sheetsBefore = page.document.adoptedStyleSheets.length;
    const harness = createHarness(page);
    page.window.dispatchEvent(new page.window.Event('pagehide'));
    expectClean(harness, sheetsBefore);
  });

  it('tears down when the port is permanently gone', () => {
    const page = loadFixture('news-article.html');
    const sheetsBefore = page.document.adoptedStyleSheets.length;
    const harness = createHarness(page);
    harness.transport.fireDisconnect();
    expectClean(harness, sheetsBefore);
    expect(harness.transport.sent.some((command) => command.type === 'stop')).toBe(false);
  });

  it('tears down when the SPA URL changes (ER-7)', () => {
    vi.useFakeTimers();
    const page = loadFixture('news-article.html');
    const sheetsBefore = page.document.adoptedStyleSheets.length;
    const harness = createHarness(page);

    harness.setUrl('https://example.test/other-page');
    vi.advanceTimersByTime(1000);
    expectClean(harness, sheetsBefore);
    expect(harness.lastCommand()?.type).toBe('stop');
  });

  it('tears down after ten minutes paused', () => {
    vi.useFakeTimers();
    const page = loadFixture('news-article.html');
    const sheetsBefore = page.document.adoptedStyleSheets.length;
    const harness = createHarness(page);
    harness.emit(stateCommand('paused'));
    vi.advanceTimersByTime(IDLE_STOP_MS - 1);
    expect(harness.session.isActive()).toBe(true);
    vi.advanceTimersByTime(1);
    expectClean(harness, sheetsBefore);
  });
});

describe('Session no-content fallbacks (EX-5, ER-2)', () => {
  it('offers whole-page and selection reading, and starts from the whole page', () => {
    const page = loadHtml(SHORT_PAGE);
    const extraction = extract(page.document, { mode: 'main' });
    expect(extraction.sentences).toHaveLength(0);

    const harness = createHarness(page);
    expect(harness.transport.sent).toHaveLength(0);
    const area = harness.shadow().querySelector('[data-area="noContent"]');
    expect(isVisible(area)).toBe(true);
    expect(area?.textContent).toContain('Read whole page');
    expect(area?.textContent).toContain('Select text to read');

    click(page, harness.shadow().querySelector('[data-action="readWholePage"]'));
    const start = harness.startCommand();
    expect(start.sentences.map((sentence) => sentence.text).join(' ')).toContain(
      'fallback text to read',
    );
    expect(isVisible(harness.shadow().querySelector('[data-area="noContent"]'))).toBe(false);
    harness.cleanup();
  });

  it('starts on the next non-empty selection after "Select text to read"', () => {
    const page = loadHtml(SHORT_PAGE);
    const harness = createHarness(page);
    click(page, harness.shadow().querySelector('[data-action="selectText"]'));
    expect(harness.shadow().querySelector('[data-area="notice"]')?.textContent).toContain(
      'Select text',
    );

    const paragraph = page.document.querySelector('p');
    const node = paragraph?.firstChild;
    expect(node).not.toBeNull();
    if (node === null || node === undefined) return;
    const range = page.document.createRange();
    range.setStart(node, 9);
    range.setEnd(node, 22);
    addSelection(page, range);
    page.document.dispatchEvent(
      new page.window.MouseEvent('mouseup', { bubbles: true }) as unknown as Event,
    );

    const start = harness.startCommand();
    const expected = range.toString();
    expect(expected.length).toBeGreaterThan(0);
    expect(start.sentences.map((sentence) => sentence.text).join(' ')).toContain(expected);
    harness.cleanup();
  });
});

describe('Session scoping', () => {
  it('drops events from another session or an older generation', () => {
    const page = loadFixture('news-article.html');
    const harness = createHarness(page);
    const start = harness.startCommand();
    const first = start.sentences[0];
    if (first === undefined) return;

    harness.transport.emit({
      sessionId: start.sessionId,
      generationId: 5,
      type: 'state',
      state: 'playing',
    });
    expect(harness.session.playerUi !== null).toBe(true);

    harness.transport.emit({
      sessionId: start.sessionId,
      generationId: 3,
      type: 'state',
      state: 'error',
      error: { code: 'unknown', message: 'stale' },
    });
    expect(isVisible(harness.shadow().querySelector('[data-area="error"]'))).toBe(false);

    harness.transport.emit({
      sessionId: 'ra_other',
      generationId: 99,
      type: 'state',
      state: 'error',
      error: { code: 'unknown', message: 'other session' },
    });
    expect(isVisible(harness.shadow().querySelector('[data-area="error"]'))).toBe(false);
    harness.cleanup();
  });
});

