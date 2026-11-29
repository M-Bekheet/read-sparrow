import { test, expect, chromium, type BrowserContext, type CDPSession, type Page, type Worker } from '@playwright/test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * "Read from here" end to end (fake-engine build, Chrome).
 *
 * Automation cannot open the browser's context menu, so the menu click is replaced by the fake
 * build's `read-aloud:test-activate` message carrying the same request the menu listener builds
 * (`readFromHereRequest`); from there the background's real activateTab injects the launch request
 * and content.js, or messages the live content script. Automation cannot grant activeTab either, so
 * this test copy of the build gets `<all_urls>` (the shipped manifest has no host permissions).
 * The injected script lives in the extension's isolated world, which `page.evaluate` cannot see;
 * its test hook is read through that world's CDP execution context (`Probe`).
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

interface Request {
  selection: boolean;
  frameId: number;
}

async function launch(): Promise<Harness> {
  const work = await mkdtemp(join(tmpdir(), 'read-sparrow-menu-'));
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
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address() as AddressInfo;

  const context = await chromium.launchPersistentContext(join(work, 'profile'), {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--autoplay-policy=no-user-gesture-required'],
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

interface ExecutionContext {
  id: number;
  origin: string;
  auxData?: { type?: string };
}

/** Evaluates expressions in the extension's isolated world of a page (where content.js runs). */
class Probe {
  private readonly contexts: ExecutionContext[] = [];

  private constructor(
    private readonly cdp: CDPSession,
    private readonly extensionId: string,
  ) {
    cdp.on('Runtime.executionContextCreated', (event: { context: ExecutionContext }) => this.contexts.push(event.context));
    cdp.on('Runtime.executionContextsCleared', () => {
      this.contexts.length = 0;
    });
  }

  static async attach(page: Page, extensionId: string): Promise<Probe> {
    const probe = new Probe(await page.context().newCDPSession(page), extensionId);
    await probe.cdp.send('Runtime.enable');
    return probe;
  }

  async eval<T>(expression: string): Promise<T | null> {
    const context = this.contexts
      .filter((candidate) => candidate.auxData?.type === 'isolated' && candidate.origin.includes(this.extensionId))
      .at(-1);
    if (context === undefined) return null;
    const answer = (await this.cdp.send('Runtime.evaluate', { expression, contextId: context.id, returnByValue: true })) as {
      result: { value?: T };
    };
    return answer.result.value ?? null;
  }
}

interface Started {
  text: string;
  sessionId: string;
  generationId: number;
}

/**
 * Text and scope of the first position event after `afterSeq` from a generation above
 * `afterGeneration` (the place reading started, or moved to).
 */
function firstPosition(probe: Probe, afterSeq: number, afterGeneration = -1): Promise<Started | null> {
  return probe.eval<Started>(`(() => {
    const api = window.__readAloudTest;
    const event = api?.events().find(
      (candidate) => candidate.type === 'position' && candidate.seq > ${afterSeq} && (candidate.generationId ?? -1) > ${afterGeneration},
    );
    const sentence = api?.snapshot()?.sentences.find((candidate) => candidate.id === event?.sentenceId);
    if (event === undefined || sentence === undefined) return null;
    return { text: sentence.text, sessionId: event.sessionId ?? '', generationId: event.generationId ?? -1 };
  })()`);
}

async function lastSeq(probe: Probe): Promise<number> {
  return (await probe.eval<number>('window.__readAloudTest?.events().at(-1)?.seq ?? 0')) ?? 0;
}

/**
 * The long fixture with one paragraph per screen, so "on screen" is unambiguous. `label` keeps tab
 * URLs distinct (tabs are found by URL).
 */
async function openArticle(harness: Harness, label: string): Promise<{ page: Page; probe: Probe }> {
  const page = await harness.context.newPage();
  await page.goto(`${harness.origin}/long-article.html?${label}`);
  await page.addStyleTag({ content: 'p { margin: 0 0 90vh; }' });
  return { page, probe: await Probe.attach(page, harness.extensionId) };
}

/** Runs the background's menu path ("Read from here") on the tab showing `url`. */
async function readFromHere(harness: Harness, url: string, request: Request): Promise<void> {
  const control = await harness.context.newPage();
  await control.goto(`chrome-extension://${harness.extensionId}/options.html#e2e`);
  await control.evaluate(
    async ({ target, menuRequest }) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === target);
      if (tab?.id === undefined) throw new Error(`tab not found: ${target}`);
      await chrome.runtime.sendMessage({
        channel: 'read-aloud:test-activate',
        tabId: tab.id,
        action: { action: 'readFromHere', request: menuRequest },
      });
    },
    { target: url, menuRequest: request },
  );
  await control.close();
}


test('the menu item exists after install', async () => {
  const harness = await launch();
  try {
    // update() rejects for an unknown id.
    await expect
      .poll(() =>
        harness.worker.evaluate(() =>
          chrome.contextMenus.update('read-from-here', { title: 'Read from here' }).then(
            () => true,
            () => false,
          ),
        ),
      )
      .toBe(true);
  } finally {
    await shutdown(harness);
  }
});

test('Read from here starts at the selection, then at the first paragraph on screen, then seeks to a right-click', async () => {
  const harness = await launch();
  try {
    const errors: string[] = [];

    // 1. Selected text in paragraph seven, script not yet in the page.
    const { page: selected, probe: selectedProbe } = await openArticle(harness, 'selection');
    selected.on('pageerror', (error) => errors.push(error.message));
    await selected.evaluate(() => {
      const text = document.querySelectorAll('p')[6]?.firstChild as Text;
      const range = document.createRange();
      range.setStart(text, 10);
      range.setEnd(text, 20);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await readFromHere(harness, selected.url(), { selection: true, frameId: 0 });
    await expect.poll(() => firstPosition(selectedProbe, 0).then((at) => at?.text ?? null), { timeout: 20_000 }).toContain('Paragraph seven');
    // Reading continues past the selection: the session holds the rest of the article.
    const after = await selectedProbe.eval<string[]>('window.__readAloudTest?.snapshot()?.sentences.map((sentence) => sentence.text) ?? []');
    expect(after?.some((text) => text.includes('Paragraph fifteen'))).toBe(true);

    // 2. No selection, a fresh tab scrolled to paragraph ten: Chrome gives no click position.
    const { page: scrolled, probe } = await openArticle(harness, 'scrolled');
    scrolled.on('pageerror', (error) => errors.push(error.message));
    await scrolled.evaluate(() => document.querySelectorAll('p')[9]?.scrollIntoView({ block: 'start' }));
    await readFromHere(harness, scrolled.url(), { selection: false, frameId: 0 });
    await expect.poll(() => firstPosition(probe, 0).then((at) => at?.text ?? null), { timeout: 20_000 }).toContain('Paragraph ten');

    // 3. While reading: a right-click on paragraph twelve, then the menu: a seek in the same session.
    const before = await firstPosition(probe, 0);
    const since = await lastSeq(probe);
    // Paragraph eleven at the top of the screen, twelve further down: the first sentence on screen
    // (what Chrome's first use falls back to) would be eleven, so twelve proves the caret was used.
    await scrolled.evaluate(() => document.querySelectorAll('p')[10]?.scrollIntoView({ block: 'start' }));
    const box = await scrolled.locator('p').nth(11).boundingBox();
    if (box === null) throw new Error('paragraph twelve has no box');
    expect(box.y + box.height).toBeLessThan(scrolled.viewportSize()?.height ?? 0);
    expect(box.y).toBeGreaterThan(100);
    await scrolled.mouse.click(box.x + 40, box.y + box.height / 2, { button: 'right' });
    await readFromHere(harness, scrolled.url(), { selection: false, frameId: 0 });
    const generation = before?.generationId ?? 0;
    await expect.poll(() => firstPosition(probe, since, generation).then((at) => at?.text ?? null), { timeout: 20_000 }).toContain('Paragraph twelve');
    const seeked = await firstPosition(probe, since, generation);
    expect(seeked?.sessionId).toBe(before?.sessionId);

    expect(errors).toEqual([]);
  } finally {
    await shutdown(harness);
  }
});
