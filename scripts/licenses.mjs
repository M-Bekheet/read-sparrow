/**
 * Third-party license notices, generated from what the bundles actually contain.
 *
 * The build passes the npm packages esbuild's metafile reports as inputs; this module adds the
 * components that are not npm inputs (code bundled inside another package's dist, the ONNX Runtime
 * WASM files copied into dist/ort, pdf.js's fonts and decoders copied into dist/pdfjs, and the
 * model data downloaded at runtime), then writes:
 *   - dist/third-party-licenses.html (shipped, linked from the options page)
 *   - THIRD_PARTY_LICENSES.md (repository, `npm run licenses`)
 */

import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const MIT_MICROSOFT = `MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

/** Components that are not separate npm inputs to esbuild. */
const EXTRA = [
  {
    name: 'eSpeak NG',
    how:
      'Compiled to WebAssembly inside the phonemizer package (English pronunciation only). ' +
      'Its GPL-3.0-or-later license is why this extension is distributed under GPL-3.0-or-later.',
    license: 'GPL-3.0-or-later',
    url: 'https://github.com/espeak-ng/espeak-ng',
    text:
      'Copyright (C) 2005-2016 Jonathan Duddington; 2015-2021 Reece H. Dunn and contributors.\n' +
      'Licensed under the GNU General Public License, version 3 or later. The full license text is\n' +
      'in the LICENSE file of this extension. Source code: https://github.com/espeak-ng/espeak-ng\n' +
      'WebAssembly build source: https://github.com/xenova/phonemizer.js',
  },
  {
    name: 'ONNX Runtime Web (WASM binaries in ort/)',
    how: 'ort-wasm-simd-threaded.{mjs,wasm} (CPU build), copied from the onnxruntime-web package.',
    license: 'MIT',
    url: 'https://github.com/microsoft/onnxruntime',
    text: MIT_MICROSOFT,
  },
  {
    name: 'Kitten TTS 2 nano model weights and voices (downloaded at runtime, not bundled)',
    how:
      'KittenML/kitten-tts-2-nano: kitten_tts_2_nano_{en,es}.onnx and voices_{en,es}.npz, ' +
      'fetched at run time (huggingface.co at a pinned revision, or this repository\'s copy on the ' +
      '`models` branch, kitten-2-nano-0843ae6/) after the user agrees to the download.',
    license: 'Apache-2.0',
    url: 'https://huggingface.co/KittenML/kitten-tts-2-nano',
    textFrom: 'node_modules/phonemizer/LICENSE',
    note: 'Apache License 2.0 (same text as the phonemizer entry above).',
  },
  {
    name: 'Kitten TTS 2 mini model weights and voices (downloaded at runtime, not bundled)',
    how:
      'KittenML/kitten-tts-2-mini: kitten_tts_2_mini.onnx and voices_{en,es}.npz, ' +
      'fetched at run time (huggingface.co at a pinned revision, or this repository\'s copy on the ' +
      '`models` branch, kitten-2-mini-8e89ae2/) after the user agrees to the download.',
    license: 'Apache-2.0',
    url: 'https://huggingface.co/KittenML/kitten-tts-2-mini',
    textFrom: 'node_modules/phonemizer/LICENSE',
    note: 'Apache License 2.0 (same text as the phonemizer entry above).',
  },
  {
    name: 'pdf.js standard fonts: Foxit (pdfjs/standard_fonts/Foxit*.pfb)',
    how: 'Copied unmodified from pdfjs-dist; used by the PDF reader for PDFs that do not embed Times, Courier, Symbol or Dingbats.',
    license: 'BSD-3-Clause',
    url: 'https://pdfium.googlesource.com/pdfium/',
    textFrom: ['node_modules/pdfjs-dist/standard_fonts/LICENSE_FOXIT'],
  },
  {
    name: 'pdf.js standard fonts: Liberation Sans (pdfjs/standard_fonts/LiberationSans-*.ttf)',
    how:
      'Font files copied unmodified from pdfjs-dist and loaded as data by the PDF reader for PDFs that ' +
      'do not embed Helvetica/Arial. Distributed alongside the extension as separate files.',
    license: 'GPL-2.0 with font exception',
    url: 'https://github.com/liberationfonts/liberation-fonts',
    textFrom: ['node_modules/pdfjs-dist/standard_fonts/LICENSE_LIBERATION'],
  },
  {
    name: 'OpenJPEG (pdfjs/wasm/openjpeg.wasm)',
    how: 'JPEG 2000 image decoder compiled to WebAssembly, copied unmodified from pdfjs-dist.',
    license: 'BSD-2-Clause (decoder); Apache-2.0 (pdf.js wrapper)',
    url: 'https://github.com/uclouvain/openjpeg',
    textFrom: ['node_modules/pdfjs-dist/wasm/LICENSE_OPENJPEG', 'node_modules/pdfjs-dist/wasm/LICENSE_PDFJS_OPENJPEG'],
  },
  {
    name: 'PDFium JBIG2 decoder (pdfjs/wasm/jbig2.wasm)',
    how: 'JBIG2 image decoder compiled to WebAssembly, copied unmodified from pdfjs-dist.',
    license: 'BSD-3-Clause (decoder); Apache-2.0 (pdf.js wrapper)',
    url: 'https://pdfium.googlesource.com/pdfium/',
    textFrom: ['node_modules/pdfjs-dist/wasm/LICENSE_JBIG2', 'node_modules/pdfjs-dist/wasm/LICENSE_PDFJS_JBIG2'],
  },
  {
    name: 'qcms (pdfjs/wasm/qcms_bg.wasm)',
    how: 'Color management compiled to WebAssembly, copied unmodified from pdfjs-dist.',
    license: 'MIT (qcms); Apache-2.0 (pdf.js wrapper)',
    url: 'https://github.com/FirefoxGraphics/qcms',
    textFrom: ['node_modules/pdfjs-dist/wasm/LICENSE_QCMS', 'node_modules/pdfjs-dist/wasm/LICENSE_PDFJS_QCMS'],
  },
  {
    name: 'CGATS001 ICC color profile (pdfjs/iccs/)',
    how: 'Copied unmodified from pdfjs-dist; used by the PDF reader for CMYK colors.',
    license: 'CC0-1.0',
    url: 'https://github.com/mozilla/pdf.js',
    note: 'Public domain dedication (CC0 1.0 Universal); the full text ships as pdfjs/iccs/LICENSE.',
  },
];

async function extraText(root, extra) {
  if (extra.note !== undefined) return extra.note;
  if (extra.text !== undefined) return extra.text;
  const files = Array.isArray(extra.textFrom) ? extra.textFrom : [extra.textFrom];
  const texts = await Promise.all(files.map(async (file) => (await readFile(join(root, file), 'utf8')).trim()));
  return texts.join('\n\n----------------------------------------\n\n');
}

const KNOWN_TEXT = {
  'onnxruntime-web': MIT_MICROSOFT,
  'onnxruntime-common': MIT_MICROSOFT,
};

async function licenseText(root, name) {
  if (KNOWN_TEXT[name] !== undefined) return KNOWN_TEXT[name];
  for (const file of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license']) {
    const path = join(root, 'node_modules', name, file);
    if (existsSync(path)) return (await readFile(path, 'utf8')).trim();
  }
  throw new Error(`No license text found for ${name}; add it to KNOWN_TEXT in scripts/licenses.mjs`);
}

/** Licenses compatible with distributing the whole under GPL-3.0-or-later. */
const ALLOWED = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'GPL-3.0-or-later']);

export async function collectLicenses(root, packages) {
  const entries = [];
  for (const name of [...packages].sort()) {
    const pkg = JSON.parse(await readFile(join(root, 'node_modules', name, 'package.json'), 'utf8'));
    const license = typeof pkg.license === 'string' ? pkg.license : 'UNKNOWN';
    if (!ALLOWED.has(license)) throw new Error(`${name} has license ${license}, which is not on the allow list`);
    const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
    entries.push({
      name: `${name} ${pkg.version}`,
      how: 'npm package, bundled into the extension.',
      license,
      url: (pkg.homepage ?? repo ?? `https://www.npmjs.com/package/${name}`).replace(/^git\+/, '').replace(/\.git$/, ''),
      text: await licenseText(root, name),
    });
  }
  for (const extra of EXTRA) {
    entries.push({ ...extra, text: await extraText(root, extra) });
  }
  return entries;
}

function escapeHtml(value) {
  return value.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
}

export function renderMarkdown(entries) {
  const lines = [
    '# Third-party licenses',
    '',
    'Generated by `npm run licenses` from the packages the extension bundles (esbuild metafile).',
    'The extension as a whole is distributed under GPL-3.0-or-later (see `LICENSE`).',
    '',
    '| Component | License | How it is used |',
    '| --- | --- | --- |',
    ...entries.map((entry) => `| [${entry.name}](${entry.url}) | ${entry.license} | ${entry.how} |`),
    '',
  ];
  for (const entry of entries) {
    lines.push(`## ${entry.name}`, '', `License: ${entry.license}. Source: ${entry.url}`, '', '```text', entry.text, '```', '');
  }
  return lines.join('\n');
}

export function renderHtml(entries, productName) {
  const items = entries
    .map(
      (entry) => `<section>
  <h2>${escapeHtml(entry.name)}</h2>
  <p>${escapeHtml(entry.license)} · <a href="${escapeHtml(entry.url)}" target="_blank" rel="noopener">${escapeHtml(entry.url)}</a></p>
  <p class="hint">${escapeHtml(entry.how)}</p>
  <pre>${escapeHtml(entry.text)}</pre>
</section>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(productName)}: third-party licenses</title>
<link rel="stylesheet" href="ui.css" />
<style>
  main { max-width: 760px; margin: 0 auto; padding: 32px 16px 48px; }
  section { border-top: 1px solid var(--line); padding: 16px 0; }
  pre { white-space: pre-wrap; font-size: 12px; max-height: 260px; overflow: auto; background: var(--surface); padding: 12px; border-radius: 6px; }
</style>
</head>
<body>
<main>
<h1>Third-party licenses</h1>
<p>${escapeHtml(productName)} is free software under the GNU General Public License v3.0 or later. It includes the components below.</p>
${items}
</main>
</body>
</html>
`;
}

export async function writeLicenseFiles(root, dist, packages, productName) {
  const entries = await collectLicenses(root, packages);
  await writeFile(join(dist, 'third-party-licenses.html'), renderHtml(entries, productName));
  return entries;
}

export async function writeMarkdown(root, packages) {
  const entries = await collectLicenses(root, packages);
  await writeFile(join(root, 'THIRD_PARTY_LICENSES.md'), renderMarkdown(entries));
}
