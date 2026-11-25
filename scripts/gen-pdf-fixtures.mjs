#!/usr/bin/env node
/**
 * Writes the PDF test fixtures into e2e/fixtures/ with no dependencies, so they are reproducible:
 *
 *   article.pdf   three pages of text (Helvetica, WinAnsi), two paragraphs per page
 *   scanned.pdf   one page that is only an image (no text layer), like a scanned document
 *   french.pdf    one page in French, which the reader refuses (English and Spanish only)
 *
 *   node scripts/gen-pdf-fixtures.mjs
 */

import { writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'e2e', 'fixtures');

/** Serializes numbered objects into a valid PDF with a correct xref table. */
function pdf(objects) {
  let body = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

function stream(content) {
  return `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`;
}

const escape = (text) => text.replace(/[\\()]/g, (char) => `\\${char}`);

/** One page of wrapped lines; a blank entry leaves a paragraph gap. */
function pageContent(lines) {
  let y = 740;
  let out = 'BT /F1 12 Tf\n';
  for (const line of lines) {
    if (line === '') {
      y -= 12;
      continue;
    }
    out += `1 0 0 1 72 ${y} Tm (${escape(line)}) Tj\n`;
    y -= 16;
  }
  return `${out}ET`;
}

const PAGES = [
  [
    'Reading a PDF aloud',
    '',
    'This is the first paragraph of a small test document. It exists so the',
    'extension can be checked against a real PDF served over HTTP.',
    '',
    'The second paragraph is short. It ends the first page.',
  ],
  [
    'The second page starts here with a paragraph that is long enough to wrap',
    'onto a second line, which checks that wrapped lines join into one sentence.',
    '',
    'A final paragraph on page two keeps the paragraph navigation honest.',
  ],
  ['Page three has one paragraph. Reading should stop after this sentence.'],
];

const FRENCH = [
  [
    'La lecture des documents',
    '',
    "Ce document est écrit en français. Il permet de vérifier que le lecteur ne lit pas",
    "une langue qu'il ne connaît pas avec une voix anglaise ou espagnole, ce qui serait",
    'incompréhensible pour les personnes qui écoutent.',
    '',
    'Les pages sont affichées, mais la lecture à voix haute est refusée avec un message.',
  ],
];

function textPdf(pages) {
  // 1 catalog, 2 pages, 3 font, then (page, content) pairs.
  const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  pages.forEach((lines, index) => {
    const content = 5 + index * 2;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`,
    );
    objects.push(stream(pageContent(lines)));
  });
  return pdf(objects);
}

function scannedPdf() {
  // An 8×8 grayscale checkerboard drawn full page: pixels only, no text operators at all.
  let pixels = '';
  for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) pixels += (x + y) % 2 === 0 ? 'ff' : '40';
  const image = `<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${pixels.length + 1} >>\nstream\n${pixels}>\nendstream`;
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
    image,
    stream('q 612 0 0 792 0 0 cm /Im1 Do Q'),
  ]);
}

await writeFile(join(OUT, 'article.pdf'), textPdf(PAGES));
await writeFile(join(OUT, 'scanned.pdf'), scannedPdf());
await writeFile(join(OUT, 'french.pdf'), textPdf(FRENCH));
console.log('Wrote e2e/fixtures/article.pdf, scanned.pdf and french.pdf');
