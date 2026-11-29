import { test, expect, chromium, type BrowserContext } from '@playwright/test';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(HERE, '..', 'dist-fake');
const FIXTURE = join(HERE, 'fixtures', 'article.html');

const PERMISSIONS = ['activeTab', 'contextMenus', 'scripting', 'offscreen', 'storage', 'unlimitedStorage'];

const HIGHLIGHT_KEYS = 'read-sparrow-sentence,read-sparrow-word';

function normalized(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

test('unpacked extension registers its MV3 service worker', async () => {
  // `npm run e2e` expects a fake-engine build; fail with an actionable message if it is missing.
  await access(join(DIST, 'manifest.json')).catch(() => {
    throw new Error('dist-fake/manifest.json is missing — run `npm run e2e` (it builds dist-fake first).');
  });

  const server: Server = createServer(async (_request, response) => {
    try {
      const html = await readFile(FIXTURE);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(html);
    } catch (error) {
      response.writeHead(500);
      response.end(String(error));
    }
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address() as AddressInfo;
  const userDataDir = await mkdtemp(join(tmpdir(), 'read-sparrow-'));

  let context: BrowserContext | null = null;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      // The default headless shell cannot load extensions; the full Chromium channel can.
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--mute-audio'],
    });

    let [worker] = context.serviceWorkers();
    if (worker === undefined) {
      worker = await context.waitForEvent('serviceworker', { timeout: 20_000 });
    }
    expect(worker.url()).toContain('background.js');

    const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe('Read Sparrow: Offline Text to Speech');
    expect(manifest.short_name).toBe('Read Sparrow');
    expect(manifest.minimum_chrome_version).toBe('126');
    expect(manifest.permissions).toEqual(PERMISSIONS);
    expect(manifest.host_permissions).toBeUndefined();

    // The fixture page is reachable and the extension's offscreen/manifest entries are present.
    const page = await context.newPage();
    const response = await page.goto(`http://127.0.0.1:${port}/article.html`);
    expect(response?.ok()).toBe(true);
    await expect(page).toHaveTitle('Read Sparrow test article');
  } finally {
    await context?.close();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(userDataDir, { recursive: true, force: true });
  }
});

test('fake engine pipeline reaches playback through the offscreen document', async () => {
  await access(join(DIST, 'manifest.json')).catch(() => {
    throw new Error('dist-fake/manifest.json is missing — run `npm run e2e` (it builds dist-fake first).');
  });

  const userDataDir = await mkdtemp(join(tmpdir(), 'read-sparrow-pipeline-'));
  let context: BrowserContext | null = null;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--mute-audio'],
    });

    let [worker] = context.serviceWorkers();
    if (worker === undefined) {
      worker = await context.waitForEvent('serviceworker', { timeout: 20_000 });
    }

    // Drive the offscreen document directly (no toolbar gesture in automation): create it, send a
    // startSession command, then collect the events it emits back through the service worker.
    const events = await worker.evaluate(async () => {
      interface Recorded {
        type?: string;
        state?: string;
        wordIndex?: number | null;
      }
      const recorded: Recorded[] = [];
      chrome.runtime.onMessage.addListener((message: unknown) => {
        const envelope = message as { channel?: string; event?: Recorded } | undefined;
        if (envelope?.channel === 'read-aloud:content' && envelope.event) recorded.push(envelope.event);
        return false;
      });

      if (!(await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length) {
        await chrome.offscreen.createDocument({
          url: 'offscreen.html',
          reasons: [chrome.offscreen.Reason.WORKERS, chrome.offscreen.Reason.AUDIO_PLAYBACK],
          justification: 'e2e test of the fake engine pipeline',
        });
      }

      const command = {
        channel: 'read-aloud:offscreen',
        command: {
          type: 'startSession',
          sessionId: 'ra_e2e_pipeline',
          generationId: 0,
          sentences: [
            { id: 's0', blockId: 'b0', text: 'Hello from the fake engine.', lang: 'en' },
            { id: 's1', blockId: 'b1', text: 'Hola desde el motor de prueba.', lang: 'es' },
          ],
          startSentence: 0,
          startChar: 0,
        },
      };

      for (let attempt = 0; attempt < 40; attempt += 1) {
        try {
          await chrome.runtime.sendMessage(command);
          break;
        } catch (error) {
          const text = String(error);
          if (!text.includes('Could not establish connection') && !text.includes('Receiving end does not exist')) {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }

      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const playing = recorded.some((event) => event.type === 'state' && event.state === 'playing');
        const positioned = recorded.some((event) => event.type === 'position');
        if (playing && positioned) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return recorded;
    });

    expect(events.some((event) => event.type === 'state' && event.state === 'playing')).toBe(true);
    expect(events.some((event) => event.type === 'position')).toBe(true);
    expect(events.some((event) => event.type === 'state' && event.state === 'error')).toBe(false);
  } finally {
    await context?.close();
    await rm(userDataDir, { recursive: true, force: true });
  }
});

test('content UI: player host, closed shadow root and CSS highlights', async () => {
  await access(join(DIST, 'manifest.json')).catch(() => {
    throw new Error('dist-fake/manifest.json is missing — run `npm run e2e` (it builds dist-fake first).');
  });

  // Automation cannot grant `activeTab`: that requires a real toolbar-action click, which
  // Playwright cannot perform. The content script is therefore loaded as a same-origin page script
  // on an extension page whose body is replaced with the fixture article. It still runs the real
  // extractor, transport, highlighter, player and offscreen fake-engine pipeline; only the
  // injection path (background → scripting.executeScript) is exercised by the first test.
  const fixture = await readFile(FIXTURE, 'utf8');
  const userDataDir = await mkdtemp(join(tmpdir(), 'read-sparrow-ui-'));
  let context: BrowserContext | null = null;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--mute-audio'],
    });

    let [worker] = context.serviceWorkers();
    if (worker === undefined) {
      worker = await context.waitForEvent('serviceworker', { timeout: 20_000 });
    }
    const extensionId = new URL(worker.url()).host;

    // The action handler normally creates the offscreen document before injecting the script.
    await worker.evaluate(async () => {
      const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
      if (contexts.length > 0) return;
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: [chrome.offscreen.Reason.WORKERS, chrome.offscreen.Reason.AUDIO_PLAYBACK],
        justification: 'e2e test of the content-script player',
      });
    });

    const page = await context.newPage();
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });

    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await page.evaluate((html) => {
      const parsed = new DOMParser().parseFromString(html, 'text/html');
      const article = parsed.querySelector('main');
      document.body.innerHTML = article === null ? html : article.outerHTML;
    }, fixture);
    await page.addScriptTag({ url: 'content.js' });

    // The player is appended to <html> as a single host element with a closed shadow root.
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const host = document.querySelector('[data-read-sparrow-player]');
            return host !== null && host.shadowRoot === null;
          }),
        { timeout: 20_000 },
      )
      .toBe(true);

    // The first position message paints the sentence and word highlights. Capture the ranges in
    // the same evaluation that observes them: the fake engine can reach the end of this short
    // article, and `finished` clears the highlight ranges.
    interface HighlightSnapshot {
      keys: string;
      text: string;
      words: number;
    }
    let snapshot: HighlightSnapshot = { keys: '', text: '', words: 0 };
    await expect
      .poll(
        async () => {
          snapshot = await page.evaluate(() => {
            const sentence = CSS.highlights?.get('read-sparrow-sentence');
            const word =
              CSS.highlights?.get('read-sparrow-word') ??
              CSS.highlights?.get('read-sparrow-word-estimated');
            const text =
              sentence === undefined || sentence === null
                ? ''
                : [...sentence].map((range) => range.toString()).join('');
            return {
              keys: CSS.highlights ? [...CSS.highlights.keys()].sort().join(',') : '',
              text,
              words:
                (word === undefined || word === null ? 0 : [...word].length),
            };
          });
          return snapshot.keys === HIGHLIGHT_KEYS && snapshot.text.length > 0;
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    expect(normalized(snapshot.text).length).toBeGreaterThan(0);
    expect(normalized(fixture)).toContain(normalized(snapshot.text));
    expect(snapshot.words).toBe(1);
    expect(HIGHLIGHT_KEYS.split(',').every((key) => snapshot.keys.includes(key))).toBe(true);

    // Closed shadow DOM is invisible to selectors but stays in the accessibility tree: the real
    // browser exposes exactly the six named controls and the polite live region.
    const client = await context.newCDPSession(page);
    const { nodes } = (await client.send('Accessibility.getFullAXTree')) as {
      nodes: Array<{ role?: { value?: string }; name?: { value?: string } }>;
    };
    const buttonNames = nodes
      .filter((node) => node.role?.value === 'button')
      .map((node) => node.name?.value ?? '');
    expect(buttonNames).toEqual(
      expect.arrayContaining(['Previous paragraph', 'Next paragraph', 'Stop reading']),
    );
    expect(buttonNames.filter((name) => name === 'Play' || name === 'Pause')).toHaveLength(1);
    expect(buttonNames.some((name) => name.startsWith('Voice and language:'))).toBe(true);
    expect(buttonNames.some((name) => name.startsWith('Speed:'))).toBe(true);
    expect(nodes.some((node) => node.role?.value === 'status')).toBe(true);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await context?.close();
    await rm(userDataDir, { recursive: true, force: true });
  }
});
