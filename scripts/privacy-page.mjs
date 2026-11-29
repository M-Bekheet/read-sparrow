/**
 * Renders PRIVACY.md into docs/privacy/index.html (served as https://read-sparrow.vercel.app/privacy,
 * PRIVACY_URL in src/shared/brand.ts) so the hosted policy and
 * the repository copy never drift. Supports the Markdown subset PRIVACY.md uses: headings,
 * paragraphs, bullet/numbered lists, **bold**, `code` and bare URLs.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function escapeHtml(value) {
  return value.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
}

function inline(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(https?:\/\/[^\s<)]+[^\s<).,])/g, '<a href="$1">$1</a>');
}

export function markdownToHtml(markdown) {
  const out = [];
  let paragraph = [];
  let list = null;
  const flush = () => {
    if (paragraph.length > 0) out.push(`<p>${inline(paragraph.join(' '))}</p>`);
    paragraph = [];
    if (list !== null) out.push(`<${list.tag}>${list.items.map((item) => `<li>${inline(item)}</li>`).join('')}</${list.tag}>`);
    list = null;
  };
  for (const raw of markdown.split('\n')) {
    const line = raw.trimEnd();
    const heading = line.match(/^(#{1,3}) (.*)$/);
    const bullet = line.match(/^- (.*)$/);
    const numbered = line.match(/^\d+\. (.*)$/);
    if (heading) {
      flush();
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (bullet || numbered) {
      if (paragraph.length > 0) flush();
      const tag = bullet ? 'ul' : 'ol';
      if (list !== null && list.tag !== tag) flush();
      list ??= { tag, items: [] };
      list.items.push((bullet ?? numbered)[1]);
    } else if (line.startsWith('  ') && list !== null && line.trim() !== '') {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
    } else if (line.trim() === '') {
      flush();
    } else {
      if (list !== null) flush();
      paragraph.push(line.trim());
    }
  }
  flush();
  return out.join('\n');
}

async function main() {
  const markdown = await readFile(join(ROOT, 'PRIVACY.md'), 'utf8');
  const body = markdownToHtml(markdown);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Privacy policy · Read Sparrow</title>
<style>
  :root { color-scheme: light dark; --paper: #f5f7f5; --ink: #18201c; --soft: #4f5a54; --accent: #2f6f5e; }
  @media (prefers-color-scheme: dark) { :root { --paper: #121614; --ink: #e9eeeb; --soft: #a3aea8; --accent: #7fc9b2; } }
  body { margin: 0; background: var(--paper); color: var(--ink); font: 16px/1.6 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; }
  main { max-width: 68ch; margin: 0 auto; padding: 48px 20px 64px; }
  h1 { font-size: 28px; line-height: 1.2; margin: 0 0 8px; }
  h2 { font-size: 20px; margin: 32px 0 8px; }
  a { color: var(--accent); }
  code { font-size: 0.9em; }
  p, li { color: var(--ink); }
</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
  await mkdir(join(ROOT, 'docs', 'privacy'), { recursive: true });
  await writeFile(join(ROOT, 'docs', 'privacy', 'index.html'), html);
  console.log('docs/privacy/index.html written');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
