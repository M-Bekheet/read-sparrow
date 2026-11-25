/**
 * The layout on a real PDF (e2e/fixtures/paper.pdf, made with LaTeX from e2e/fixtures/src/paper.tex):
 * two columns, running head, page-number footers, footnotes, a plot, a table, a rotated margin
 * stamp and references, read through pdf.js exactly as the reader does.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { beforeAll, describe, expect, it } from 'vitest';
import { graphicBoxes, type DrawingOps } from '../src/pdf/graphics';
import { layoutPage, runningHeadSignatures, type Box } from '../src/pdf/layout';

let pages: string[][] = [];
let claims: { runs: number[]; claimed: number[] }[] = [];

beforeAll(async () => {
  const data = new Uint8Array(await readFile(join(__dirname, '..', 'e2e', 'fixtures', 'paper.pdf')));
  const pdf = await getDocument({ data, verbosity: 0 }).promise;
  const prepared: { items: unknown[]; graphics: Box[]; page: Box }[] = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent({ includeMarkedContent: true });
    const list = await page.getOperatorList();
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = page.view;
    prepared.push({
      items: content.items,
      graphics: graphicBoxes(list.fnArray, list.argsArray, OPS as unknown as DrawingOps),
      page: { x0, y0, x1, y1 },
    });
  }
  const heads = runningHeadSignatures(prepared.map((p) => layoutPage(p.items, { page: p.page, graphics: p.graphics }).edgeSignatures));
  const layouts = prepared.map((p) => layoutPage(p.items, { page: p.page, graphics: p.graphics, runningHeads: heads }));
  pages = layouts.map((layout) => layout.paragraphs.map((q) => q.text));
  claims = prepared.map((p, index) => {
    const layout = layouts[index];
    const runs: number[] = [];
    p.items.filter((item) => typeof item === 'object' && item !== null && 'str' in item).forEach((item, run) => {
      if ((item as { str: string }).str !== '') runs.push(run);
    });
    const claimed = [...(layout?.paragraphs.flatMap((q) => q.parts.filter((part): part is number => typeof part === 'number')) ?? []), ...(layout?.dropped ?? [])];
    return { runs, claimed };
  });
  await pdf.cleanup();
}, 30_000);

describe('reading order on a two-column LaTeX paper', () => {
  it('reads the body paragraphs in order, each whole', () => {
    const numbers = pages.flat().flatMap((text) => [...text.matchAll(/Paragraph (\d+) describes/g)].map((match) => Number(match[1])));
    expect(numbers).toEqual(Array.from({ length: 28 }, (_, i) => i + 1));
  });

  it('leaves out the running head, page numbers, the margin stamp, figure labels and table cells', () => {
    const all = pages.flat().join('\n');
    expect(all).not.toContain('Test Fixture');
    expect(all).not.toContain('arXiv');
    expect(all).not.toMatch(/56-layer|iterations|error \(%\)/);
    expect(all).not.toMatch(/27\.94|28\.54|residual 27/);
    expect(pages.flat()).not.toContain('1');
  });

  it('reads captions and moves footnotes to the end of their page without the note numbers', () => {
    const all = pages.flat();
    expect(all).toContain('Figure 1: Training error of two networks. The caption is read once the sentence it interrupts is finished.');
    expect(all).toContain('Table 1: Top-1 error in percent. The numbers in the table are not read aloud.');
    const first = pages[0] ?? [];
    expect(first.slice(-2)).toEqual(['This footnote belongs to the first page and is read after the page’s text.', 'A second note, on a later page.']);
    expect(first.some((text) => /^\d\s?Paragraph/.test(text))).toBe(false);
  });

  it('puts every non-empty run of every page in exactly one paragraph or the dropped list', () => {
    for (const { runs, claimed } of claims) {
      expect(new Set(claimed).size).toBe(claimed.length);
      expect(runs.every((run) => claimed.includes(run))).toBe(true);
    }
  });

  it('reads the reference list one entry at a time', () => {
    const last = pages[pages.length - 1] ?? [];
    expect(last.filter((text) => /^\[\d\]/.test(text)).map((text) => text.slice(0, 3))).toEqual(['[1]', '[2]', '[3]']);
  });
});
