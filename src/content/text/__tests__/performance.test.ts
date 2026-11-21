import { describe, expect, it } from 'vitest';
import { Window } from 'happy-dom';
import { extract } from '../extract';

/**
 * 10,000-word fixture: 100 paragraphs, each with four ~25-word sentences. DOM creation is outside
 * the timed section; the bound is deliberately generous because happy-dom is slower than Chrome.
 */
function buildLargeDocument(): Document {
  const sentence =
    'The city council approved a plan for a new park after a long public debate about parking ' +
    'and the cost of cleaning the old rail yard';
  const paragraphs = Array.from({ length: 100 }, () =>
    `<p>${Array.from({ length: 4 }, () => sentence).join('. ')}.</p>`,
  ).join('\n');

  const window = new Window({ url: 'https://example.test/long' });
  window.document.write(
    `<html lang="en"><head><title>Long page</title></head>` +
      `<body><article><h1>Long page</h1>${paragraphs}</article></body></html>`,
  );
  return window.document as unknown as Document;
}

describe('extraction performance', () => {
  it('extracts a 10,000-word page well under the test bound', () => {
    const document = buildLargeDocument();
    const start = performance.now();
    const extraction = extract(document, { mode: 'main' });
    const elapsed = performance.now() - start;

    expect(extraction.noMainContent).toBe(false);
    expect(extraction.wordCount).toBeGreaterThanOrEqual(9_500);
    expect(extraction.sentences.length).toBeGreaterThan(300);
    // Generous happy-dom bound; the Chromium budget is 300 ms (AC-EX-3).
    expect(elapsed).toBeLessThan(1_500);
  });

  it('whole-page extraction of the same fixture stays under the bound', () => {
    const document = buildLargeDocument();
    const start = performance.now();
    const extraction = extract(document, { mode: 'wholePage' });
    const elapsed = performance.now() - start;

    expect(extraction.wordCount).toBeGreaterThanOrEqual(9_500);
    expect(elapsed).toBeLessThan(1_500);
  });
});
