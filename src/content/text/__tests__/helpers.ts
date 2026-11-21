import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import type { Extraction } from '../types';

/** Loads one HTML fixture into a fresh happy-dom document (one window per test). */
export function loadFixture(name: string): Document {
  const window = new Window({ url: 'https://example.test/article' });
  const html = readFileSync(new URL(`../__fixtures__/${name}`, import.meta.url), 'utf8');
  window.document.write(html);
  return window.document as unknown as Document;
}

/** Every sentence of an extraction joined with a space, for simple inclusion assertions. */
export function allSentenceText(extraction: Extraction): string {
  return extraction.sentences.map((sentence) => sentence.text).join(' ');
}

export function sentenceContaining(extraction: Extraction, needle: string): string | null {
  const sentence = extraction.sentences.find((candidate) => candidate.text.includes(needle));
  return sentence === undefined ? null : sentence.text;
}

export function textNodeOf(element: Element | null, index = 0): Text {
  if (element === null) throw new Error('element not found');
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  let current = walker.nextNode();
  let position = 0;
  while (current !== null) {
    if (position === index) return current as Text;
    position += 1;
    current = walker.nextNode();
  }
  throw new Error(`text node ${index} not found`);
}
