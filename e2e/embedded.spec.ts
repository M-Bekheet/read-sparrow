import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Probe } from './isolated-world';

/**
 * Open shadow roots and same-origin frames, end to end (fake-engine build, Chrome): the background's
 * real activateTab injects content.js into the top frame only (no all_frames); it reads the open
 * shadow root and the same-origin frame where they sit in the article, skips the closed root and the
 * cross-origin frame (the same page under another host name), and paints the highlight inside the
 * shadow root and inside the frame. As in the other specs, this copy of the build gets `<all_urls>`
 * because automation cannot grant activeTab.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(HERE, '..', 'dist-fake');
const FIXTURES = join(HERE, 'fixtures');

interface Harness {
  context: BrowserContext;
  worker: Worker;
  extensionId: string;
  work: string;
  server: Server;
  origin: string;
}

async function launch(): Promise<Harness> {
  const work = await mkdtemp(join(tmpdir(), 'read-sparrow-embedded-'));
  const extension = join(work, 'ext');
  await cp(DIST, extension, { recursive: true });
  const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['<all_urls>'];
  await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest));

  const server = createServer(async (request, response) => {
    try {
      const name = new URL(request.url ?? '/', 'http://x').pathname.slice(1);
      const body = await readFile(join(FIXTURES, name));
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  // All interfaces: the cross-origin frame is the same server under the name localhost.
  await new Promise<void>((ready) => server.listen(0, ready));
  const { port } = server.address() as AddressInfo;

  const context = await chromium.launchPersistentContext(join(work, 'profile'), {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  });
  let [worker] = context.serviceWorkers();
  if (worker === undefined) worker = await context.waitForEvent('serviceworker', { timeout: 20_000 });
  return { context, worker, extensionId: new URL(worker.url()).host, work, server, origin: `http://127.0.0.1:${port}` };
}

async function shutdown(harness: Harness): Promise<void> {
  await harness.context.close();
  await new Promise<void>((done) => harness.server.close(() => done()));
  await rm(harness.work, { recursive: true, force: true });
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

/**
 * Records, every 10 ms in the page's main world, where the sentence highlight is: in the page (and
 * whether inside the open shadow root) or in the same-origin frame's own registry. A short sentence
 * can be read faster than Playwright's polling interval, so the test reads this log afterwards.
 */
async function recordHighlights(page: Page): Promise<void> {
  await page.evaluate(() => {
    const log: Array<{ place: 'page' | 'shadow' | 'frame' | 'none'; text: string; pageCleared: boolean }> = [];
    (window as unknown as { __highlightLog: typeof log }).__highlightLog = log;
    const first = (registry: HighlightRegistry | undefined): AbstractRange | undefined =>
      [...((registry?.get('read-sparrow-sentence') as Iterable<AbstractRange> | undefined) ?? [])][0];
    const text = (value: AbstractRange): string => {
      const copy = value.startContainer.ownerDocument?.createRange();
      if (copy === undefined) return '';
      copy.setStart(value.startContainer, value.startOffset);
      copy.setEnd(value.endContainer, value.endOffset);
      return copy.toString();
    };
    window.setInterval(() => {
      const range = first(CSS.highlights);
      const frameWindow = (document.getElementById('same') as HTMLIFrameElement).contentWindow as (Window & typeof globalThis) | null;
      const inFrame = first(frameWindow?.CSS.highlights);
      const shadow = document.getElementById('open')?.shadowRoot;
      const entry =
        inFrame !== undefined
          ? { place: 'frame' as const, text: text(inFrame), pageCleared: range === undefined }
          : range !== undefined
            ? { place: range.startContainer.getRootNode() === shadow ? ('shadow' as const) : ('page' as const), text: text(range), pageCleared: false }
            : { place: 'none' as const, text: '', pageCleared: true };
      const last = log[log.length - 1];
      if (last?.place !== entry.place || last.text !== entry.text) log.push(entry);
    }, 10);
  });
}

function highlightLog(page: Page): Promise<Array<{ place: string; text: string; pageCleared: boolean }>> {
  return page.evaluate(() => (window as unknown as { __highlightLog: Array<{ place: string; text: string; pageCleared: boolean }> }).__highlightLog);
}

test('open shadow roots and same-origin frames are read in place and highlighted there; closed roots and cross-origin frames are skipped', async () => {
  const harness = await launch();
  try {
    const page = await harness.context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const url = `${harness.origin}/embedded.html`;
    await page.goto(url);
    // Both frames have loaded (the cross-origin one is only reachable through Playwright's frames).
    await expect.poll(() => page.frames().filter((frame) => frame.url().includes('embedded-frame.html')).length).toBe(2);
    await expect
      .poll(() => page.evaluate(() => (document.getElementById('same') as HTMLIFrameElement).contentDocument?.body?.textContent?.includes('Text inside the frame') ?? false))
      .toBe(true);
    const probe = await Probe.attach(page, harness.extensionId);
    await recordHighlights(page);
    await activate(harness, url);

    await expect.poll(() => probe.eval<number>('window.__readAloudTest?.snapshot()?.sentences.length ?? 0'), { timeout: 20_000 }).toBeGreaterThan(0);
    const texts = (await probe.eval<string[]>('window.__readAloudTest.snapshot().sentences.map((sentence) => sentence.text)')) ?? [];
    const order = [
      'The first light paragraph',
      'Shadow text comes before the slot.',
      'Slotted light text is read exactly once.',
      'Shadow text after the slot ends the card.',
      'The second light paragraph',
      'Text inside the frame is read',
      'The last light paragraph',
    ].map((needle) => texts.findIndex((text) => text.includes(needle)));
    expect(order.every((index) => index >= 0), JSON.stringify(texts)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(texts.filter((text) => text.includes('Slotted light text'))).toHaveLength(1);
    // The cross-origin frame shows the same text: read once means it was skipped.
    expect(texts.filter((text) => text.includes('Text inside the frame'))).toHaveLength(1);
    expect(texts.join(' ')).not.toContain('Closed shadow text');

    // Step through the blocks (Next paragraph) to the shadow root, the frame and the last paragraph:
    // these sentences take a while to play at 1x.
    for (let step = 0; step < 12; step += 1) {
      const log = await highlightLog(page);
      if (log.some((entry) => entry.place === 'page' && entry.text.includes('The last light paragraph'))) break;
      const before = log.length;
      await probe.eval('window.__readAloudTest.next()');
      await expect.poll(async () => (await highlightLog(page)).length, { timeout: 20_000 }).toBeGreaterThan(before);
    }
    const log = await highlightLog(page);
    const shadowAt = log.findIndex((entry) => entry.place === 'shadow' && entry.text.includes('Shadow text comes before the slot.'));
    const frameAt = log.findIndex((entry) => entry.place === 'frame' && entry.text.includes('Text inside the frame'));
    const lastAt = log.findIndex((entry) => entry.place === 'page' && entry.text.includes('The last light paragraph'));
    expect(shadowAt, JSON.stringify(log)).toBeGreaterThanOrEqual(0);
    expect(frameAt, JSON.stringify(log)).toBeGreaterThan(shadowAt);
    expect(lastAt).toBeGreaterThan(frameAt);
    // While the frame shows the highlight, the page's is cleared (one place at a time).
    expect(log[frameAt]?.pageCleared).toBe(true);
    // The shadow root adopted the ::highlight sheet (document rules do not reach into it).
    expect(await page.evaluate(() => document.getElementById('open')?.shadowRoot?.adoptedStyleSheets.length ?? 0)).toBeGreaterThan(0);

    expect(errors).toEqual([]);
  } finally {
    await shutdown(harness);
  }
});
