import { describe, expect, it } from 'vitest';
import { HYPHEN_BREAK, layoutPage, paragraphsFromTextContent, type PdfTextRun } from '../src/pdf/layout';

/** A run at (x, y) in a size-`size` font; width is estimated from the character count. */
function run(str: string, x: number, y: number, options: { size?: number; eol?: boolean } = {}): PdfTextRun {
  const size = options.size ?? 12;
  return { str, transform: [size, 0, 0, size, x, y], width: str.length * size * 0.5, height: size, hasEOL: options.eol ?? false };
}

describe('PDF text layout', () => {
  it('joins wrapped lines into one paragraph and splits on larger gaps', () => {
    const items = [
      run('This is the first paragraph of a small test document. It exists so the', 72, 700, { eol: true }),
      run('extension can be checked against a real PDF.', 72, 684, { eol: true }),
      run('The second paragraph is short.', 72, 656, { eol: true }),
    ];
    expect(paragraphsFromTextContent(items).map((p) => p.text)).toEqual([
      'This is the first paragraph of a small test document. It exists so the extension can be checked against a real PDF.',
      'The second paragraph is short.',
    ]);
  });

  it('de-hyphenates a word broken across lines, but keeps real hyphens', () => {
    const items = [
      run('a carefully exam-', 72, 700, { eol: true }),
      run('ined clock and a well-', 72, 686, { eol: true }),
      run('Known Maker', 72, 672, { eol: true }),
    ];
    expect(paragraphsFromTextContent(items)[0]?.text).toBe('a carefully examined clock and a well- Known Maker');
  });

  it('infers spaces between separate runs on one baseline', () => {
    const items = [run('Hello', 72, 700), run('world', 72 + 5 * 6 + 4, 700, { eol: true })];
    expect(paragraphsFromTextContent(items)[0]?.text).toBe('Hello world');
  });

  it('marks larger, short lines as headings', () => {
    const items = [
      run('Chapter One', 72, 740, { size: 20, eol: true }),
      run('Body text follows the heading and is long enough to be ordinary prose.', 72, 712, { eol: true }),
      run('More body text on the next line of the same paragraph.', 72, 698, { eol: true }),
    ];
    const paragraphs = paragraphsFromTextContent(items);
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]).toEqual({ text: 'Chapter One', heading: true });
    expect(paragraphs[1]?.heading).toBe(false);
  });

  it('drops bare page numbers and running page labels', () => {
    const items = [
      run('Real content here.', 72, 700, { eol: true }),
      run('12', 300, 40, { eol: true }),
      run('Page 3 of 10', 300, 20, { eol: true }),
      run('Página 4', 300, 10, { eol: true }),
    ];
    expect(paragraphsFromTextContent(items).map((p) => p.text)).toEqual(['Real content here.']);
  });

  it('starts a new paragraph at an empty line and when text jumps back up (next column)', () => {
    const items = [
      run('Left column.', 72, 700, { eol: true }),
      run('', 72, 686, { eol: true }),
      run('After a blank line.', 72, 672, { eol: true }),
      run('Right column top.', 320, 700, { eol: true }),
    ];
    expect(paragraphsFromTextContent(items).map((p) => p.text)).toEqual(['Left column.', 'After a blank line.', 'Right column top.']);
  });

  it('returns nothing for a page without text (scanned image) and ignores marked content', () => {
    expect(paragraphsFromTextContent([])).toEqual([]);
    expect(paragraphsFromTextContent([{ type: 'beginMarkedContent', id: 'x' }, { type: 'endMarkedContent' }])).toEqual([]);
  });
});

describe('PDF page layout (runs and separators)', () => {
  it('ignores empty end-of-line runs, so a hyphenated line break stays in its paragraph', () => {
    // Chrome's PDF writer: "ex" "-" then an empty run with hasEOL at the start of the next line.
    const items = [
      run('the', 72, 700),
      run(' ', 72 + 15, 700),
      run('ex', 72 + 21, 700),
      run('-', 72 + 31, 700),
      { str: '', transform: [12, 0, 0, 12, 72, 686], width: 0, height: 12, hasEOL: true },
      run('traordinary case', 72, 686, { eol: true }),
    ];
    const { paragraphs, dropped } = layoutPage(items);
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0]?.text).toBe('the extraordinary case');
    // Runs 0..3 on the first line, the hyphen-break marker, then run 5; the empty run 4 is unused.
    expect(paragraphs[0]?.parts).toEqual([0, 1, 2, 3, HYPHEN_BREAK, 5]);
    expect(dropped).toEqual([]);
  });

  it('separates words on one line with a space and lines with a line break', () => {
    const items = [run('Hello', 72, 700), run('world', 72 + 5 * 6 + 4, 700, { eol: true }), run('Next line', 72, 686, { eol: true })];
    expect(layoutPage(items).paragraphs[0]?.parts).toEqual([0, ' ', 1, '\n', 2]);
  });

  it('lists the runs of dropped page numbers', () => {
    const items = [run('Body text.', 72, 700, { eol: true }), run('12', 300, 40, { eol: true })];
    const { paragraphs, dropped } = layoutPage(items);
    expect(paragraphs.map((p) => p.parts)).toEqual([[0]]);
    expect(dropped).toEqual([1]);
  });

  it('claims every non-empty run exactly once', () => {
    const items = [
      run('Title', 72, 740, { size: 20, eol: true }),
      run('First para line one', 72, 712, { eol: true }),
      run('line two', 72, 698, { eol: true }),
      run('Second para after a gap', 72, 650, { eol: true }),
      run('3', 300, 40, { eol: true }),
    ];
    const { paragraphs, dropped } = layoutPage(items);
    const runs = [...paragraphs.flatMap((p) => p.parts.filter((part) => typeof part === 'number')), ...dropped];
    expect([...runs].sort()).toEqual([0, 1, 2, 3, 4]);
  });
});
