import { describe, expect, it } from 'vitest';
import { paragraphsFromTextContent, type PdfTextRun } from '../src/pdf/layout';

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
