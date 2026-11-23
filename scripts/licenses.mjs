/**
 * Third-party license notices, generated from what the bundles actually contain.
 *
 * The build passes the npm packages esbuild's metafile reports as inputs; this module adds the
 * components that are not npm inputs (code bundled inside another package's dist, the ONNX Runtime
 * WASM files copied into dist/ort, and the model data downloaded at runtime), then writes:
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
    name: '@huggingface/jinja',
    how: 'Bundled inside the @huggingface/transformers distribution.',
    license: 'MIT',
    url: 'https://github.com/huggingface/huggingface.js/tree/main/packages/jinja',
    textFrom: 'node_modules/@huggingface/jinja/LICENSE',
  },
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
    how: 'ort-wasm-simd-threaded.jsep.{mjs,wasm}, copied from the @huggingface/transformers package.',
    license: 'MIT',
    url: 'https://github.com/microsoft/onnxruntime',
    text: MIT_MICROSOFT,
  },
  {
    name: 'Kokoro-82M model weights and voices (downloaded at runtime, not bundled)',
    how:
      'onnx-community/Kokoro-82M-v1.0-ONNX-timestamped (ONNX export) and voices from ' +
      'onnx-community/Kokoro-82M-v1.0-ONNX, based on hexgrad/Kokoro-82M.',
    license: 'Apache-2.0',
    url: 'https://huggingface.co/hexgrad/Kokoro-82M',
    textFrom: 'node_modules/@huggingface/transformers/LICENSE',
    note: 'Apache License 2.0 (same text as above).',
  },
];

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
    entries.push({
      ...extra,
      text: extra.note ?? extra.text ?? (await readFile(join(root, extra.textFrom), 'utf8')).trim(),
    });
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
