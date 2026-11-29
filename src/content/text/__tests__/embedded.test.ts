import { describe, expect, it } from 'vitest';
import { Window } from 'happy-dom';
import { extract } from '../extract';
import { walkComposed } from '../embedded';

const PARAGRAPH =
  'The river crossing took most of the morning, and the ferry captain explained every landmark along the way. ' +
  'By noon the passengers had heard the history of each village on the eastern bank and its old stone mills.';

function page(body: string): { window: Window; document: Document } {
  const window = new Window({ url: 'https://example.test/article' });
  window.document.write(`<!doctype html><html lang="en"><head><title>Embedded</title></head><body>${body}</body></html>`);
  return { window, document: window.document as unknown as Document };
}

/** A same-origin frame: contentDocument is another document of the same origin. */
function sameOriginFrame(frame: Element, body: string): Document {
  const inner = new Window({ url: 'https://example.test/frame' });
  inner.document.write(`<!doctype html><html lang="en"><body>${body}</body></html>`);
  Object.defineProperty(frame, 'contentDocument', { configurable: true, get: () => inner.document });
  return inner.document as unknown as Document;
}

/** A cross-origin frame: the browser gives no document (or throws). */
function crossOriginFrame(frame: Element, mode: 'null' | 'throw'): void {
  Object.defineProperty(frame, 'contentDocument', {
    configurable: true,
    get: () => {
      if (mode === 'throw') throw new DOMException('Blocked a frame', 'SecurityError');
      return null;
    },
  });
}

function sentences(document: Document, mode: 'main' | 'wholePage'): string[] {
  return extract(document, { mode }).sentences.map((sentence) => sentence.text);
}

describe('open shadow roots and same-origin frames', () => {
  it('reads them in rendered order, slotted text once, and skips closed roots and cross-origin frames', () => {
    const { document } = page(`
      <article>
        <h1>Embedded content</h1>
        <p>${PARAGRAPH} First light paragraph ends here.</p>
        <rs-card id="open"><span>Slotted light text is read once.</span></rs-card>
        <rs-secret id="closed"><p>Light text of a closed host stays as before.</p></rs-secret>
        <p>${PARAGRAPH} Second light paragraph ends here.</p>
        <iframe id="same"></iframe>
        <iframe id="cross"></iframe>
        <iframe id="blocked"></iframe>
        <p>${PARAGRAPH} Last light paragraph ends here.</p>
      </article>`);
    const open = document.getElementById('open') as HTMLElement;
    const shadow = open.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<p>Shadow text comes before the slot.</p><p><slot></slot></p><p>Shadow text after the slot.</p>';
    const closed = document.getElementById('closed') as HTMLElement;
    closed.attachShadow({ mode: 'closed' }).innerHTML = '<p>Closed shadow text must not be read.</p>';
    sameOriginFrame(document.getElementById('same') as Element, '<p>Text inside the same-origin frame.</p>');
    crossOriginFrame(document.getElementById('cross') as Element, 'null');
    crossOriginFrame(document.getElementById('blocked') as Element, 'throw');

    for (const mode of ['main', 'wholePage'] as const) {
      const text = sentences(document, mode);
      const order = [
        'First light paragraph ends here.',
        'Shadow text comes before the slot.',
        'Slotted light text is read once.',
        'Shadow text after the slot.',
        'Second light paragraph ends here.',
        'Text inside the same-origin frame.',
        'Last light paragraph ends here.',
      ].map((needle) => text.findIndex((sentence) => sentence.includes(needle)));
      expect(order.every((index) => index >= 0), `${mode}: ${JSON.stringify(text)}`).toBe(true);
      expect([...order].sort((a, b) => a - b), mode).toEqual(order);
      expect(text.filter((sentence) => sentence.includes('Slotted light text')), mode).toHaveLength(1);
      // A closed root gives no access: its shadow content is never read (its light DOM is read as before).
      expect(text.join(' '), mode).not.toContain('Closed shadow text');
    }
  });

  it('in main mode reads embedded content only inside the article', () => {
    const { document } = page(`
      <rs-banner id="outside"></rs-banner>
      <article>
        <h1>Embedded content</h1>
        <p>${PARAGRAPH}</p>
        <rs-quote id="inside"></rs-quote>
        <p>${PARAGRAPH}</p>
      </article>`);
    (document.getElementById('outside') as HTMLElement).attachShadow({ mode: 'open' }).innerHTML = '<p>Banner outside the article.</p>';
    (document.getElementById('inside') as HTMLElement).attachShadow({ mode: 'open' }).innerHTML = '<p>Quote inside the article.</p>';
    const text = sentences(document, 'main').join(' ');
    expect(text).toContain('Quote inside the article.');
    expect(text).not.toContain('Banner outside the article.');
    expect(sentences(document, 'wholePage').join(' ')).toContain('Banner outside the article.');
  });

  it('applies the skip rules inside embedded trees and to hidden hosts', () => {
    const { document } = page(`
      <article>
        <h1>Embedded content</h1>
        <p>${PARAGRAPH}</p>
        <rs-box id="box"></rs-box>
        <rs-hidden id="hidden" hidden></rs-hidden>
        <iframe id="frame" style="display: none"></iframe>
      </article>`);
    (document.getElementById('box') as HTMLElement).attachShadow({ mode: 'open' }).innerHTML =
      '<nav><p>Shadow navigation is chrome.</p></nav><p>Shadow prose is read.</p>';
    (document.getElementById('hidden') as HTMLElement).attachShadow({ mode: 'open' }).innerHTML = '<p>Hidden host text.</p>';
    sameOriginFrame(document.getElementById('frame') as Element, '<p>Hidden frame text.</p>');
    const text = sentences(document, 'wholePage').join(' ');
    expect(text).toContain('Shadow prose is read.');
    expect(text).not.toContain('Shadow navigation');
    expect(text).not.toContain('Hidden host text');
    expect(text).not.toContain('Hidden frame text');
  });

  it('maps embedded sentences to live ranges in their own tree and document', () => {
    const { document } = page(`
      <article>
        <h1>Embedded content</h1>
        <p>${PARAGRAPH}</p>
        <rs-card id="card"></rs-card>
        <iframe id="frame"></iframe>
      </article>`);
    const shadow = (document.getElementById('card') as HTMLElement).attachShadow({ mode: 'open' });
    shadow.innerHTML = '<p>Shadow sentence for the range.</p>';
    const frameDocument = sameOriginFrame(document.getElementById('frame') as Element, '<p>Frame sentence for the range.</p>');
    const extraction = extract(document, { mode: 'wholePage' });
    const inShadow = extraction.sentences.find((sentence) => sentence.text.includes('Shadow sentence'));
    const inFrame = extraction.sentences.find((sentence) => sentence.text.includes('Frame sentence'));
    const shadowRange = extraction.segmentMap.rangeFor(inShadow?.id ?? '', 0, undefined);
    const frameRange = extraction.segmentMap.rangeFor(inFrame?.id ?? '', 0, undefined);
    expect(shadowRange?.toString()).toBe('Shadow sentence for the range.');
    expect(shadowRange?.startContainer.getRootNode()).toBe(shadow);
    expect(frameRange?.toString()).toBe('Frame sentence for the range.');
    expect(frameRange?.startContainer.ownerDocument).toBe(frameDocument);
  });

  it('re-reads slotted text in a shadow block after the page re-creates it (same text, new nodes)', () => {
    const { document } = page(`
      <article>
        <h1>Embedded content</h1>
        <p>${PARAGRAPH}</p>
        <rs-card id="card"><span id="slotted">Slotted words keep their place.</span></rs-card>
        <p>${PARAGRAPH}</p>
      </article>`);
    const card = document.getElementById('card') as HTMLElement;
    card.attachShadow({ mode: 'open' }).innerHTML = '<p class="frame"><slot></slot></p>';
    const extraction = extract(document, { mode: 'wholePage' });
    const slotted = extraction.sentences.find((sentence) => sentence.text.includes('Slotted words'));
    expect(slotted).toBeDefined();
    const id = slotted?.id ?? '';

    // A framework renders the light DOM again: the old text node is gone, the text is the same.
    const span = document.getElementById('slotted') as HTMLElement;
    span.replaceChildren(document.createTextNode('Slotted words keep their place.'));
    expect(extraction.segmentMap.revalidate(id)).toBe(true);
    const range = extraction.segmentMap.rangeFor(id, 0, undefined);
    expect(range?.toString()).toBe('Slotted words keep their place.');
    expect(range?.startContainer.parentNode).toBe(span);
  });
});

describe('walkComposed', () => {
  it('visits each text node once and only those that are rendered', () => {
    const { document } = page('<div id="host"><b>slotted</b><i slot="none">unslotted</i></div><p>after</p>');
    const host = document.getElementById('host') as HTMLElement;
    host.attachShadow({ mode: 'open' }).innerHTML = '<span>before </span><slot></slot><slot name="other">fallback</slot>';
    const seen: string[] = [];
    walkComposed(document.body, (node) => seen.push(node.data), () => true);
    expect(seen).toEqual(['before ', 'slotted', 'fallback', 'after']);
  });
});
