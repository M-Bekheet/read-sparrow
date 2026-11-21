import { test, expect, chromium, type BrowserContext } from '@playwright/test';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(HERE, '..', 'dist');
const FIXTURE = join(HERE, 'fixtures', 'article.html');

const PERMISSIONS = ['activeTab', 'scripting', 'offscreen', 'storage', 'unlimitedStorage'];

test('unpacked extension registers its MV3 service worker', async () => {
  // `npm run e2e` expects a fake-engine build; fail with an actionable message if it is missing.
  await access(join(DIST, 'manifest.json')).catch(() => {
    throw new Error('dist/manifest.json is missing — run `npm run build:fake` before `npm run e2e`.');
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
  const userDataDir = await mkdtemp(join(tmpdir(), 'kokoro-read-aloud-'));

  let context: BrowserContext | null = null;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      // The default headless shell cannot load extensions; the full Chromium channel can.
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
    });

    let [worker] = context.serviceWorkers();
    if (worker === undefined) {
      worker = await context.waitForEvent('serviceworker', { timeout: 20_000 });
    }
    expect(worker.url()).toContain('background.js');

    const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe('Kokoro Read Aloud');
    expect(manifest.minimum_chrome_version).toBe('124');
    expect(manifest.permissions).toEqual(PERMISSIONS);
    expect(manifest.host_permissions).toBeUndefined();

    // The fixture page is reachable and the extension's offscreen/manifest entries are present.
    const page = await context.newPage();
    const response = await page.goto(`http://127.0.0.1:${port}/article.html`);
    expect(response?.ok()).toBe(true);
    await expect(page).toHaveTitle('Kokoro Read Aloud test article');
  } finally {
    await context?.close();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(userDataDir, { recursive: true, force: true });
  }
});

test('fake engine pipeline reaches playback through the offscreen document', async () => {
  await access(join(DIST, 'manifest.json')).catch(() => {
    throw new Error('dist/manifest.json is missing — run `npm run build:fake` before `npm run e2e`.');
  });

  const userDataDir = await mkdtemp(join(tmpdir(), 'kokoro-read-aloud-pipeline-'));
  let context: BrowserContext | null = null;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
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
