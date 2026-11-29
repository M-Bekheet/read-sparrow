import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * PDF reader end-to-end tests (fake-engine build, Chrome).
 *
 * The toolbar click is replaced by the fake build's `read-aloud:test-activate` message, which runs
 * the background's real activateTab on the tab: PDF detection by content type, the in-tab copy of
 * the bytes, the IndexedDB handoff, navigation to pdf.html, text extraction with pdf.js and the
 * content script reading the result. Automation cannot grant activeTab, so this test copy of the
 * build gets `<all_urls>` (the shipped manifest has no host permissions).
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(HERE, '..', 'dist-fake');
const FIXTURES = join(HERE, 'fixtures');

interface Harness {
  context: BrowserContext;
  worker: Worker;
  extensionId: string;
  dirs: string[];
  server: Server;
  origin: string;
}

/** `hosts: false` keeps the shipped manifest (no host permissions granted). */
async function launch({ hosts = true }: { hosts?: boolean } = {}): Promise<Harness> {
  const work = await mkdtemp(join(tmpdir(), 'read-sparrow-pdf-'));
  const extension = join(work, 'ext');
  await cp(DIST, extension, { recursive: true });
  if (hosts) {
    const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
    manifest.host_permissions = ['<all_urls>'];
    await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest));
  }

  const server = createServer(async (request, response) => {
    try {
      const name = new URL(request.url ?? '/', 'http://x').pathname.slice(1);
      const body = await readFile(join(FIXTURES, name));
      response.writeHead(200, { 'content-type': name.endsWith('.pdf') ? 'application/pdf' : 'text/html' });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address() as AddressInfo;

  const profile = join(work, 'profile');
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  });
  let [worker] = context.serviceWorkers();
  if (worker === undefined) worker = await context.waitForEvent('serviceworker', { timeout: 20_000 });
  return { context, worker, extensionId: new URL(worker.url()).host, dirs: [work], server, origin: `http://127.0.0.1:${port}` };
}

async function shutdown(harness: Harness): Promise<void> {
  await harness.context.close();
  await new Promise<void>((done) => harness.server.close(() => done()));
  for (const dir of harness.dirs) await rm(dir, { recursive: true, force: true });
}

/** Runs the background's toolbar-click path on the tab showing `url`. */
async function activate(harness: Harness, url: string): Promise<void> {
  const control = await harness.context.newPage();
  await control.goto(`chrome-extension://${harness.extensionId}/options.html#e2e`);
  await control.evaluate(async (target) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === target);
    if (tab?.id === undefined) throw new Error(`tab not found: ${target}`);
    await chrome.runtime.sendMessage({ channel: 'read-aloud:test-activate', tabId: tab.id });
  }, url);
  await control.close();
}

async function state(page: Page): Promise<string | undefined> {
  return page.evaluate(() => window.__readAloudTest?.snapshot()?.state).catch(() => undefined);
}

test('a toolbar click on a PDF opens the reader, which extracts the text and reads it to the end', async () => {
  const harness = await launch();
  try {
    const page = await harness.context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const url = `${harness.origin}/article.pdf`;
    await page.goto(url);
    await activate(harness, url);

    await expect.poll(() => page.url(), { timeout: 20_000 }).toContain(`chrome-extension://${harness.extensionId}/pdf.html`);
    // The bytes came from the tab (handoff token), not from a second download by the reader.
    expect(new URL(page.url()).searchParams.get('h')).toMatch(/^[0-9a-f]{32}$/);
    await expect(page.locator('.reader-page')).toHaveCount(3);
    await expect(page.locator('.reader-page p').first()).toHaveText('Reading a PDF aloud');
    await expect(page.locator('#status')).toHaveText('3 pages.');

    await expect.poll(() => state(page), { timeout: 20_000 }).toBe('playing');

    // The player starts below the reader's toolbar instead of covering its zoom buttons.
    const layout = await page.evaluate(() => ({
      bar: (document.querySelector('.reader-bar') as HTMLElement).getBoundingClientRect().bottom,
      player: (document.querySelector('[data-read-sparrow-player]') as HTMLElement).getBoundingClientRect().top,
    }));
    expect(layout.player).toBeGreaterThanOrEqual(layout.bar);

    // The page looks as in the file: pdf.js draws it on a canvas, with its transparent text layer
    // on top; paragraphs are box-less wrappers, and the reading highlight is on that text layer.
    await expect.poll(() => page.evaluate(() => document.querySelector<HTMLCanvasElement>('.reader-page canvas')?.width ?? 0)).toBeGreaterThan(0);
    const placement = await page.evaluate(() => {
      const paragraph = document.querySelector('.reader-page .textLayer p') as HTMLElement;
      const span = paragraph.querySelector('span') as HTMLElement;
      const pageBox = (document.querySelector('.reader-page') as HTMLElement).getBoundingClientRect();
      const box = span.getBoundingClientRect();
      return {
        onPage: box.width > 0 && box.top >= pageBox.top && box.bottom <= pageBox.bottom,
        color: getComputedStyle(span).color,
        display: getComputedStyle(paragraph).display,
      };
    });
    expect(placement).toEqual({ onPage: true, color: 'rgba(0, 0, 0, 0)', display: 'contents' });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const highlight = CSS.highlights.get('read-sparrow-sentence');
          const range = highlight === undefined ? undefined : ([...highlight][0] as Range | undefined);
          return range?.startContainer.parentElement?.closest('.textLayer') !== null && range !== undefined;
        }),
      )
      .toBe(true);

    const sentences = await page.evaluate(() => window.__readAloudTest?.snapshot()?.sentences.map((s) => s.text) ?? []);
    // Whole-page extraction: page labels and the reader's buttons are not read.
    expect(sentences[0]).toBe('Reading a PDF aloud');
    expect(sentences.join(' ')).toContain('which checks that wrapped lines join into one sentence.');
    expect(sentences.join(' ')).not.toMatch(/Open a PDF file|Read aloud|Page 1/);

    // Paragraph navigation works on the reader as on any page: Next moves block by block to the end.
    const first = await page.evaluate(() => window.__readAloudTest?.snapshot()?.sentenceIndex ?? -1);
    await page.evaluate(() => window.__readAloudTest?.next());
    await expect.poll(() => page.evaluate(() => window.__readAloudTest?.snapshot()?.sentenceIndex ?? -1)).toBeGreaterThan(first);
    for (let step = 0; step < 6; step += 1) await page.evaluate(() => window.__readAloudTest?.next());
    await expect.poll(() => state(page), { timeout: 30_000 }).toBe('finished');
    expect(errors).toEqual([]);

    // The handoff record is single use: reloading the reader cannot take it again, so it falls
    // back to fetching the URL (allowed here by the test copy's host permission).
    await page.reload();
    await expect(page.locator('.reader-page')).toHaveCount(3);
  } finally {
    await shutdown(harness);
  }
});

test('a scanned PDF without a text layer explains that it cannot be read', async () => {
  const harness = await launch();
  try {
    const page = await harness.context.newPage();
    const url = `${harness.origin}/scanned.pdf`;
    await page.goto(url);
    await activate(harness, url);
    await expect.poll(() => page.url(), { timeout: 20_000 }).toContain('/pdf.html');
    await expect(page.locator('#status')).toContainText('no text to read');
    await expect(page.locator('#status')).toHaveAttribute('data-kind', 'error');
    expect(await page.evaluate(() => window.__readAloudTest === undefined)).toBe(true);
  } finally {
    await shutdown(harness);
  }
});

test('the reader opens a chosen local file without any permission', async () => {
  const harness = await launch();
  try {
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.extensionId}/pdf.html`);
    await expect(page.locator('#status')).toHaveText('Choose a PDF to read it aloud.');
    await page.locator('#choose').setInputFiles(join(FIXTURES, 'article.pdf'));
    await expect(page.locator('.reader-page')).toHaveCount(3);
    await expect.poll(() => state(page), { timeout: 20_000 }).toBe('playing');
  } finally {
    await shutdown(harness);
  }
});

test('a toolbar click on a local PDF (file://) opens it in the reader, which reads the file itself', async () => {
  const harness = await launch();
  try {
    // "Allow access to file URLs" on (the test copy's <all_urls> stands in for the optional
    // file:///* grant). Toggling it restarts the extension.
    const settings = await harness.context.newPage();
    await settings.goto('chrome://extensions');
    await settings.evaluate(async (extensionId) => {
      const api = (chrome as unknown as { developerPrivate: { updateExtensionConfiguration(update: object): Promise<void> } }).developerPrivate;
      await api.updateExtensionConfiguration({ extensionId, fileAccess: true });
    }, harness.extensionId);
    await settings.close();
    await expect.poll(() => harness.context.serviceWorkers().length, { timeout: 20_000 }).toBeGreaterThan(0);

    const page = await harness.context.newPage();
    const url = pathToFileURL(join(FIXTURES, 'article.pdf')).href;
    await page.goto(url);
    await activate(harness, url);

    await expect.poll(() => page.url(), { timeout: 20_000 }).toContain(`chrome-extension://${harness.extensionId}/pdf.html`);
    // The tab cannot fetch its own file:// URL, so there is no handoff token; the reader fetched it.
    const reader = new URL(page.url());
    expect(reader.searchParams.get('h')).toBeNull();
    expect(reader.searchParams.get('src')).toBe(url);
    await expect(page.locator('.reader-page')).toHaveCount(3);
    await expect(page.locator('#allow')).toBeHidden();
    await expect.poll(() => state(page), { timeout: 20_000 }).toBe('playing');
  } finally {
    await shutdown(harness);
  }
});

test('without a site permission the reader offers one button, and after a no in the toolbar prompt it does not ask again', async () => {
  const harness = await launch({ hosts: false });
  try {
    const src = encodeURIComponent(`${harness.origin}/article.pdf`);
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.extensionId}/pdf.html?src=${src}`);
    await expect(page.locator('#allow')).toBeVisible();
    await expect(page.locator('#allow')).toHaveText('Allow reading this PDF');
    await expect(page.locator('#status')).toContainText('download files from 127.0.0.1');

    await page.goto(`chrome-extension://${harness.extensionId}/pdf.html?src=${src}&denied=1`);
    await expect(page.locator('#status')).toHaveText('Permission not given. You can still save the PDF and open it with “Open a PDF file”.');
    await expect(page.locator('#allow')).toBeHidden();
    await expect(page.locator('#choose-label')).toBeVisible();
  } finally {
    await shutdown(harness);
  }
});

test('a two-column paper is read in reading order, without running heads, figure labels or table cells', async () => {
  const harness = await launch();
  try {
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.extensionId}/pdf.html`);
    await page.locator('#choose').setInputFiles(join(FIXTURES, 'paper.pdf'));
    await expect.poll(() => state(page), { timeout: 20_000 }).toBe('playing');
    const text = await page.evaluate(() => window.__readAloudTest?.snapshot()?.sentences.map((s) => s.text).join('\n') ?? '');
    const numbers = [...text.matchAll(/Paragraph (\d+) describes/g)].map((match) => Number(match[1]));
    expect(numbers).toEqual(Array.from({ length: 28 }, (_, i) => i + 1));
    expect(text).not.toMatch(/Test Fixture|arXiv|56-layer|27\.94/);
    expect(text).toContain('This footnote belongs to the first page');
  } finally {
    await shutdown(harness);
  }
});

test('a PDF in a language other than English or Spanish is shown but not read', async () => {
  const harness = await launch();
  try {
    const page = await harness.context.newPage();
    await page.goto(`chrome-extension://${harness.extensionId}/pdf.html`);
    await page.locator('#choose').setInputFiles(join(FIXTURES, 'french.pdf'));
    await expect(page.locator('#status')).toContainText("language Read Sparrow can't read yet");
    await expect(page.locator('#status')).toHaveAttribute('data-kind', 'error');
    await expect(page.locator('.reader-page')).toHaveCount(1);
    await expect(page.locator('#play')).toBeHidden();
    expect(await page.evaluate(() => window.__readAloudTest === undefined)).toBe(true);
  } finally {
    await shutdown(harness);
  }
});
