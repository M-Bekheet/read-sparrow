import { describe, expect, it } from 'vitest';
import { HYPHEN_BREAK, isForeignScript, layoutPage, paragraphsFromTextContent, runningHeadSignatures, type PdfTextRun } from '../src/pdf/layout';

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

describe('PDF reading order (phase 3)', () => {
  const page = { x0: 0, y0: 0, x1: 600, y1: 800 };
  /** A paragraph of `n` full-width lines in a column at x..x+width, from baseline y down. */
  function column(label: string, x: number, y: number, lines: number, width = 240): PdfTextRun[] {
    return Array.from({ length: lines }, (_, i) => ({
      str: i === lines - 1 ? `${label} ends here.` : `${label} line ${i + 1} of ordinary words in a column`,
      transform: [10, 0, 0, 10, x, y - i * 12],
      width: i === lines - 1 ? width * 0.5 : width,
      height: 10,
      hasEOL: true,
    }));
  }
  const texts = (items: unknown[], options = {}) => paragraphsFromTextContent(items, { page, ...options }).map((p) => p.text);

  it('reads two columns column by column even when their paragraph gaps line up', () => {
    // Left: paragraphs A and B; right: C and D, with the gap between them at the same height.
    const items = [...column('A', 50, 700, 4), ...column('C', 310, 700, 4), ...column('B', 50, 630, 4), ...column('D', 310, 630, 4)];
    const order = texts(items).map((text) => text[0]);
    expect(order).toEqual(['A', 'B', 'C', 'D']);
  });

  it('leaves out rotated text and text tagged as an Artifact', () => {
    const items = [
      { type: 'beginMarkedContentProps', tag: 'Artifact' },
      run('Running head of the journal', 50, 780, { eol: true }),
      { type: 'endMarkedContent' },
      { str: 'arXiv:1234.5678v1', transform: [0, 12, -12, 0, 20, 300], width: 100, height: 12, hasEOL: true },
      run('The body text is read.', 50, 700, { eol: true }),
    ];
    const layout = layoutPage(items, { page });
    expect(layout.paragraphs.map((p) => p.text)).toEqual(['The body text is read.']);
    expect(layout.dropped).toEqual([0, 1]);
  });

  it('leaves out short labels on and around a figure, but reads its caption', () => {
    const items = [
      run('0', 100, 495, { size: 5 }),
      run('10', 160, 495, { size: 5 }),
      run('legend', 150, 560, { size: 6, eol: true }),
      run('Figure 1. A plot of the results.', 50, 470, { eol: true }),
      run('Body text continues below the figure with enough words.', 50, 440, { eol: true }),
    ];
    const graphics = [{ x0: 100, y0: 500, x1: 250, y1: 600 }];
    expect(texts(items, { graphics })).toEqual(['Figure 1. A plot of the results.', 'Body text continues below the figure with enough words.']);
  });

  it('finishes a sentence across a column break before reading the caption in its way', () => {
    const left = column('Left', 50, 700, 50).slice(0, -1);
    const items = [
      ...left,
      { ...run('The sentence starts in the left column and', 50, 112, { size: 10, eol: true }), width: 240 },
      run('Figure 2. The caption at the top of the right column.', 310, 700, { size: 9, eol: true }),
      run('continues at the top of the right column.', 310, 660, { size: 10, eol: true }),
    ];
    const result = texts(items);
    expect(result.slice(-2)).toEqual([
      expect.stringMatching(/The sentence starts in the left column and continues at the top of the right column\.$/),
      'Figure 2. The caption at the top of the right column.',
    ]);
  });

  it('moves footnotes to the end of the page and drops note marks', () => {
    const items = [
      run('A claim that needs a note.', 50, 700),
      run('1', 182, 704, { size: 7, eol: true }),
      run('The next paragraph of body text follows after a gap.', 50, 670, { eol: true }),
      run('1', 50, 104, { size: 6 }),
      run('The note explains the claim.', 54, 100, { size: 8, eol: true }),
      run('More body text that sits below in the other column.', 310, 300, { eol: true }),
    ];
    const result = texts(items);
    expect(result[result.length - 1]).toBe('The note explains the claim.');
    expect(result[0]).toBe('A claim that needs a note.');
  });

  it('does not read table rows of three or more cells', () => {
    const items = [
      run('Prose before the table, long enough to be a line.', 50, 700, { eol: true }),
      run('model', 50, 660),
      run('18', 150, 660),
      run('34', 220, 660, { eol: true }),
      run('plain', 50, 648),
      run('27.94', 150, 648),
      run('28.54', 220, 648, { eol: true }),
      run('Table 1. Errors in percent.', 50, 620, { eol: true }),
    ];
    expect(texts(items)).toEqual(['Prose before the table, long enough to be a line.', 'Table 1. Errors in percent.']);
  });

  it('starts a new paragraph at each entry of a hanging-indent reference list', () => {
    const items = [
      run('[1] Y. Bengio, P. Simard, and P. Frasconi. Learning long-term', 50, 700, { size: 8, eol: true }),
      run('dependencies is difficult. IEEE, 1994.', 62, 690, { size: 8, eol: true }),
      run('[2] C. M. Bishop. Neural networks. Oxford, 1995.', 50, 680, { size: 8, eol: true }),
      run('[3] R. Girshick. Fast R-CNN. In ICCV, 2015.', 50, 670, { size: 8, eol: true }),
    ];
    expect(texts(items).map((text) => text.slice(0, 3))).toEqual(['[1]', '[2]', '[3]']);
  });

  it('finds running heads repeated across pages and leaves them out', () => {
    const pageItems = (n: number) => [
      run('Journal of Tests, vol. 3', 200, 780, { size: 9, eol: true }),
      run(`Body text of page ${n} is ordinary prose.`, 50, 700, { eol: true }),
    ];
    const signatures = [1, 2, 3, 4].map((n) => layoutPage(pageItems(n), { page }).edgeSignatures);
    const heads = runningHeadSignatures(signatures);
    expect([...heads]).toEqual(['journal of tests, vol. #']);
    expect(texts(pageItems(2), { runningHeads: heads })).toEqual(['Body text of page 2 is ordinary prose.']);
    // Two pages are not enough evidence.
    expect(runningHeadSignatures(signatures.slice(0, 2)).size).toBe(0);
  });

  it('does not treat a title repeated on every page of a short document as a running head', () => {
    const pageItems = (n: number) => [
      run('Lesson Plan', 200, 780, { size: 18, eol: true }),
      run(`Body text of page ${n} is ordinary prose for the lesson.`, 50, 700, { eol: true }),
    ];
    const signatures = [1, 2, 3, 4, 5, 6].map((n) => layoutPage(pageItems(n), { page }).edgeSignatures);
    expect(runningHeadSignatures(signatures).size).toBe(0);
    // A short document needs half of its pages: 3 of 8 is not enough, 4 of 8 is.
    expect(runningHeadSignatures([['x y'], ['x y'], ['x y'], [], [], [], [], []]).size).toBe(0);
    expect(runningHeadSignatures([['x y'], ['x y'], ['x y'], ['x y'], [], [], [], []]).size).toBe(1);
  });

  it('keeps the short last line of a paragraph and of a caption next to a figure', () => {
    const graphics = [{ x0: 50, y0: 400, x1: 300, y1: 600 }];
    const items = [
      run('Figure 3: A plot of the loss over the whole training run, with the', 50, 380, { size: 10, eol: true }),
      run('best model marked.', 50, 368, { size: 10, eol: true }),
      run('A long paragraph of ordinary body text sits right under the figure and', 50, 340, { size: 10, eol: true }),
      run('ends here.', 50, 328, { size: 10, eol: true }),
      run('0.5', 40, 500, { size: 7, eol: true }),
    ];
    const read = texts(items, { graphics });
    expect(read.join(' ')).toContain('with the best model marked.');
    expect(read.join(' ')).toContain('figure and ends here.');
    expect(read.join(' ')).not.toContain('0.5');
  });

  it('reads a shaded box of prose instead of dropping its short lines as figure labels', () => {
    const graphics = [{ x0: 40, y0: 600, x1: 500, y1: 720 }];
    const items = [
      run('Note. This shaded box holds a few sentences of real prose for the reader.', 50, 700, { size: 10, eol: true }),
      run('It continues on a second full line with more words to read out loud.', 50, 688, { size: 10, eol: true }),
      run('Short end.', 50, 676, { size: 10, eol: true }),
    ];
    expect(texts(items, { graphics }).join(' ')).toContain('Short end.');
  });

  it('keeps a single line with three cells and blocks of words that mention numbers', () => {
    const items = [
      run('Name', 50, 700, { size: 10 }),
      run('Age', 150, 700, { size: 10 }),
      run('City', 250, 700, { size: 10, eol: true }),
      run('In 2019 we had 12 sites, 40 staff and 3 offices across the region.', 50, 660, { size: 10, eol: true }),
    ];
    const read = texts(items).join(' ');
    expect(read).toContain('Name');
    expect(read).toContain('In 2019 we had 12 sites');
  });

  it('does not join two paragraphs when the first stops short of the column edge', () => {
    const items = [
      run('The first paragraph ends at the bottom of the left column and', 50, 100, { size: 10, eol: true }),
      run('stops short', 50, 88, { size: 10, eol: true }),
      run('A new paragraph begins at the top of the right column with text.', 320, 700, { size: 10, eol: true }),
      run('which continues with words', 340, 688, { size: 10, eol: true }),
    ];
    const read = texts(items);
    expect(read.some((text) => text.includes('stops short which'))).toBe(false);
  });

  it('keeps a page that is mostly rotated text, in the file order', () => {
    const items = [
      { str: 'A landscape table title', transform: [0, 12, -12, 0, 100, 100], width: 150, height: 12, hasEOL: true },
      { str: 'Rotated body line two', transform: [0, 12, -12, 0, 114, 100], width: 150, height: 12, hasEOL: true },
    ];
    expect(texts(items).join(' ')).toContain('A landscape table title');
  });
});

describe('isForeignScript', () => {
  it('flags text that is mostly not Latin letters', () => {
    expect(isForeignScript('نص عربي طويل بما يكفي')).toBe(true);
    expect(isForeignScript('Привет, дорогой мир')).toBe(true);
    expect(isForeignScript('Привет, мир')).toBe(false); // two words: not enough
    expect(isForeignScript('The angle α is small, and β = 2α.')).toBe(false);
    expect(isForeignScript('Él está aquí, ¿verdad?')).toBe(false);
    expect(isForeignScript('12 34')).toBe(false);
  });
});
