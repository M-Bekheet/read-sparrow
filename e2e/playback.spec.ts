import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { playerBoxes } from './player-shadow';

/**
 * Playback-controller end-to-end tests, fake-engine build only.
 *
 * Automation cannot grant `activeTab` (it needs a real toolbar-action click), so the content
 * script is loaded as a page script on an extension page whose <body> is replaced with the fixture
 * article — the same approach as the content-UI smoke test. The service worker "toggle" is
 * delivered with `chrome.tabs.sendMessage`, exactly what the action handler does, so the
 * background → content toggle path and the content → offscreen → worker pipeline are real.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(HERE, '..', 'dist-fake');

interface Snapshot {
  active: boolean;
  state: string;
  sessionId: string;
  generationId: number;
  sentenceId: string | null;
  sentenceIndex: number;
  finished: boolean;
  stopped: boolean;
  noContent: boolean;
  consent: boolean;
  statusText: string;
  playerVisible: boolean;
  autoScrollPaused: boolean;
  sentences: Array<{ id: string; blockId: string; text: string }>;
}

interface Harness {
  context: BrowserContext;
  worker: Worker;
  extensionId: string;
  userDataDir: string;
}

async function launch(): Promise<Harness> {
  await access(join(DIST, 'manifest.json')).catch(() => {
    throw new Error('dist-fake/manifest.json is missing — run `npm run e2e` (it builds dist-fake first).');
  });
  const userDataDir = await mkdtemp(join(tmpdir(), 'read-sparrow-playback-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      // Offscreen documents have no user gesture; real Chrome allows extension audio, headless
      // Chromium needs the policy explicitly to let the clock run.
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
    ],
  });
  let [worker] = context.serviceWorkers();
  if (worker === undefined) worker = await context.waitForEvent('serviceworker', { timeout: 20_000 });
  return { context, worker, extensionId: new URL(worker.url()).host, userDataDir };
}

async function shutdown(harness: Harness): Promise<void> {
  await harness.context.close();
  await rm(harness.userDataDir, { recursive: true, force: true });
}

/** Creates a tab running the real content script against a fixture article (see file header). */
async function prepareArticle(harness: Harness, fixture: string, label: string): Promise<Page> {
  const html = await readFile(join(HERE, 'fixtures', fixture), 'utf8');
  const page = await harness.context.newPage();
  await page.goto(`chrome-extension://${harness.extensionId}/options.html#${label}`);
  await page.evaluate((source) => {
    const parsed = new DOMParser().parseFromString(source, 'text/html');
    const article = parsed.querySelector('main');
    document.body.innerHTML = article === null ? source : article.outerHTML;
  }, html);
  await page.addScriptTag({ url: 'content.js' });
  await expect
    .poll(() => page.evaluate(() => window.__readAloudTest !== undefined), { timeout: 20_000 })
    .toBe(true);
  return page;
}

async function snapshot(page: Page): Promise<Snapshot | null> {
  return page.evaluate(() => window.__readAloudTest?.snapshot() ?? null);
}

async function waitForState(page: Page, state: string): Promise<void> {
  await expect.poll(async () => (await snapshot(page))?.state, { timeout: 20_000 }).toBe(state);
}

async function tabIdFor(harness: Harness, page: Page): Promise<number> {
  const url = await page.evaluate(() => location.href);
  return harness.worker.evaluate(async (target) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((candidate) => candidate.url === target);
    if (tab?.id === undefined) throw new Error(`tab not found: ${target}`);
    return tab.id;
  }, url);
}

/** The same message the toolbar action sends to an already-injected content script (UI-1). */
async function serviceWorkerToggle(harness: Harness, tabId: number): Promise<unknown> {
  return harness.worker.evaluate(async (id) => {
    return await chrome.tabs.sendMessage(id, { channel: 'read-aloud:action', action: 'toggle' });
  }, tabId);
}

async function badge(harness: Harness, tabId: number): Promise<string> {
  return harness.worker.evaluate(async (id) => {
    return await chrome.action.getBadgeText({ tabId: id });
  }, tabId);
}

function highlightKeys(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const registry = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS?.highlights;
    if (registry === undefined) return [];
    return [...registry.keys()].filter((key) => key.startsWith('read-sparrow-')).sort();
  });
}

test('toggle starts, pauses and resumes; Next 10× lands on the tenth block; dblclick seeks; stop cleans up', async () => {
  const harness = await launch();
  try {
    const page = await prepareArticle(harness, 'long-article.html', 'a');
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    // The first injection started reading; the pipeline reached the player and highlights.
    await waitForState(page, 'playing');
    await expect
      .poll(() => page.evaluate(() => document.querySelector('[data-read-sparrow-player]') !== null))
      .toBe(true);
    await expect.poll(() => highlightKeys(page)).toEqual(['read-sparrow-sentence', 'read-sparrow-word']);

    const tabId = await tabIdFor(harness, page);
    const started = await serviceWorkerToggle(harness, tabId);
    expect(started).toMatchObject({ channel: 'read-aloud:action', handled: true });

    // UI-1: a toggle while playing pauses; badge mirrors the state (PB-7).
    await waitForState(page, 'paused');
    expect(await badge(harness, tabId)).toBe('II');

    await serviceWorkerToggle(harness, tabId);
    await waitForState(page, 'playing');
    expect(await badge(harness, tabId)).toBe('•');

    // AC-NV-3: ten rapid Next presses land on the tenth block, and only that target's audio is
    // ever scheduled (the intermediate targets only ever emit the immediate highlight position).
    const before = await snapshot(page);
    expect(before).not.toBeNull();
    const eventsBefore = await page.evaluate(() => window.__readAloudTest?.events().length ?? 0);
    const blockIds = [...new Set((before as Snapshot).sentences.map((sentence) => sentence.blockId))];
    expect(blockIds.length).toBeGreaterThan(11);
    const firstBlock = (before as Snapshot).sentences.find(
      (sentence) => sentence.id === (before as Snapshot).sentenceId,
    )?.blockId;
    const currentBlock = Math.max(0, blockIds.indexOf(firstBlock ?? blockIds[0] ?? 'b0'));
    const targetBlock = blockIds[Math.min(currentBlock + 10, blockIds.length - 1)];
    const targetSentence = (before as Snapshot).sentences.find((sentence) => sentence.blockId === targetBlock);

    for (let press = 0; press < 10; press += 1) {
      await page.evaluate(() => window.__readAloudTest?.next());
    }

    await expect
      .poll(async () => (await snapshot(page))?.sentenceId, { timeout: 20_000 })
      .toBe(targetSentence?.id);
    await expect.poll(async () => (await snapshot(page))?.state).toBe('playing');

    const eventsAfter = await page.evaluate(() => window.__readAloudTest?.events() ?? []);
    const newEvents = eventsAfter.slice(eventsBefore);
    const positions = newEvents.filter((event) => event.type === 'position');
    expect(positions.length).toBeGreaterThan(0);
    expect(positions.at(-1)?.sentenceId).toBe(targetSentence?.id);
    // Intermediate targets never got audio: no position with a playing clock for them.
    const intermediate = positions.filter(
      (event) =>
        event.sentenceId !== targetSentence?.id && (event.audioTime ?? 0) > 0.05,
    );
    expect(intermediate).toEqual([]);
    const playingEvents = newEvents.filter(
      (event) => event.type === 'state' && event.state === 'playing',
    );
    expect(playingEvents).toHaveLength(1);

    // SK-4 / AC-SK-3: pause, then double-click a word in a much later paragraph.
    await page.evaluate(() => window.__readAloudTest?.pause());
    await waitForState(page, 'paused');
    const point = await page.evaluate(() => {
      const paragraph = [...document.querySelectorAll('main p')][3];
      if (paragraph === undefined) return null;
      paragraph.scrollIntoView({ block: 'center' });
      const node = paragraph.firstChild;
      const text = node?.textContent ?? '';
      const word = [...text.matchAll(/\S+/g)][2];
      if (node === null || word === undefined) return null;
      const range = document.createRange();
      range.setStart(node, word.index ?? 0);
      range.setEnd(node, (word.index ?? 0) + word[0].length);
      const rect = range.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    expect(point).not.toBeNull();
    await page.mouse.dblclick(point?.x ?? 0, point?.y ?? 0);

    await expect.poll(async () => (await snapshot(page))?.state).toBe('playing');
    await expect
      .poll(async () => {
        const current = await snapshot(page);
        const active = current?.sentences.find((sentence) => sentence.id === current.sentenceId);
        return active?.text ?? '';
      })
      .toContain('Paragraph four');

    // PB-3: stop removes the player, the highlights and the badge.
    await page.evaluate(() => window.__readAloudTest?.stop());
    await expect
      .poll(() =>
        page.evaluate(() => document.querySelector('[data-read-sparrow-player]') === null),
      )
      .toBe(true);
    await expect.poll(() => highlightKeys(page)).toEqual([]);
    await expect.poll(async () => badge(harness, tabId)).toBe('');

    // The service-worker toggle starts a fresh session in the same tab.
    await serviceWorkerToggle(harness, tabId);
    await waitForState(page, 'playing');
    await expect
      .poll(() => page.evaluate(() => document.querySelector('[data-read-sparrow-player]') !== null))
      .toBe(true);

    expect(pageErrors).toEqual([]);
  } finally {
    await shutdown(harness);
  }
});

test('voice menu: each voice name, its gender and the check mark sit on one line', async () => {
  const harness = await launch();
  try {
    const page = await prepareArticle(harness, 'article.html', 'voice-menu');
    await waitForState(page, 'playing');
    const [chip] = await playerBoxes(page, '.voice-chip');
    if (chip === undefined) throw new Error('voice chip not found');
    await page.mouse.click(chip.x + chip.width / 2, chip.y + chip.height / 2);
    await expect.poll(async () => (await playerBoxes(page, '[data-voice]')).length).toBeGreaterThan(1);

    const rows = await playerBoxes(page, '[data-voice]');
    const names = await playerBoxes(page, '[data-voice] > span:first-child');
    const genders = await playerBoxes(page, '[data-voice] > .menu-meta > .menu-meta');
    const checks = await playerBoxes(page, '[data-voice] .check');
    expect([names.length, genders.length, checks.length]).toEqual([rows.length, rows.length, rows.length]);
    rows.forEach((row, index) => {
      const middle = row.y + row.height / 2;
      for (const part of [names[index], genders[index], checks[index]]) {
        expect(Math.abs((part?.y ?? 0) + (part?.height ?? 0) / 2 - middle), `row ${index}`).toBeLessThanOrEqual(2);
      }
      // The check comes after the gender, at the row's end.
      expect(checks[index]?.x ?? 0).toBeGreaterThan(genders[index]?.x ?? 0);
    });
  } finally {
    await shutdown(harness);
  }
});

test('scrolling by hand suspends auto-scroll without stopping reading; Follow reading resumes it (HL-4)', async () => {
  const harness = await launch();
  try {
    const page = await prepareArticle(harness, 'long-article.html', 'scroll');
    await page.setViewportSize({ width: 900, height: 500 });
    await waitForState(page, 'playing');
    await page.mouse.move(450, 300);
    await page.mouse.wheel(0, 1500);
    await expect.poll(async () => (await snapshot(page))?.autoScrollPaused).toBe(true);
    const parked = await page.evaluate(() => window.scrollY);

    // Reading carries on, into later paragraphs, and the page stays where the user put it.
    const startIndex = (await snapshot(page))?.sentenceIndex ?? 0;
    await page.evaluate(() => window.__readAloudTest?.next());
    await page.evaluate(() => window.__readAloudTest?.next());
    await expect.poll(async () => (await snapshot(page))?.sentenceIndex ?? 0, { timeout: 20_000 }).toBeGreaterThan(startIndex);
    await waitForState(page, 'playing');
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => window.scrollY)).toBe(parked);
    expect((await snapshot(page))?.autoScrollPaused).toBe(true);

    // The button: back to the sentence being read, and following again.
    await page.evaluate(() => window.__readAloudTest?.followReading());
    await expect.poll(async () => (await snapshot(page))?.autoScrollPaused).toBe(false);
    const inView = await page.evaluate(() => {
      const highlight = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS?.highlights?.get('read-sparrow-sentence');
      const range = highlight === undefined ? undefined : [...highlight][0];
      if (!(range instanceof Range)) return false;
      const rect = range.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < window.innerHeight;
    });
    expect(inView).toBe(true);
    expect((await snapshot(page))?.state).toBe('playing');
  } finally {
    await shutdown(harness);
  }
});

test('starting in a second tab stops the first, whose player shows Stopped (PB-6)', async () => {
  const harness = await launch();
  const errors: string[] = [];
  harness.worker.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  try {
    const first = await prepareArticle(harness, 'long-article.html', 'first');
    await waitForState(first, 'playing');
    const firstTab = await tabIdFor(harness, first);
    expect(await badge(harness, firstTab)).toBe('•');

    const second = await prepareArticle(harness, 'long-article.html', 'second');
    await waitForState(second, 'playing');

    await expect.poll(async () => (await snapshot(first))?.stopped).toBe(true);
    expect((await snapshot(first))?.statusText).toBe('Stopped');
    await expect
      .poll(() => first.evaluate(() => document.querySelector('[data-read-sparrow-player]') !== null))
      .toBe(true);
    expect(await badge(harness, firstTab)).toBe('');
    expect(errors).toEqual([]);
  } finally {
    await shutdown(harness);
  }
});

test('closing the tab during playback does not throw and the controller keeps working (ER-7)', async () => {
  const harness = await launch();
  const errors: string[] = [];
  harness.worker.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  try {
    const page = await prepareArticle(harness, 'long-article.html', 'closing');
    await waitForState(page, 'playing');
    await page.close();
    // Give the router time to observe tabs.onRemoved and stop the session.
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));

    // A later page still starts and plays: the offscreen controller survived the tab removal.
    const next = await prepareArticle(harness, 'long-article.html', 'after-close');
    const pageErrors: string[] = [];
    next.on('pageerror', (error) => pageErrors.push(error.message));
    await waitForState(next, 'playing');
    expect(pageErrors).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await shutdown(harness);
  }
});

test('a page with no article offers the whole page, and reading it plays (EX-5)', async () => {
  const harness = await launch();
  try {
    const page = await prepareArticle(harness, 'no-article.html', 'no-article');
    await expect.poll(async () => (await snapshot(page))?.noContent, { timeout: 20_000 }).toBe(true);
    expect((await snapshot(page))?.sentences ?? []).toHaveLength(0);

    await page.evaluate(() => window.__readAloudTest?.readWholePage());
    await waitForState(page, 'playing');
    const reading = await snapshot(page);
    expect(reading?.noContent).toBe(false);
    expect(reading?.sentences.map((sentence) => sentence.text)).toContain('Find a branch near you.');
  } finally {
    await shutdown(harness);
  }
});

test('first-run consent: download, cancel mid-way, resume to playback (B2/B3)', async () => {
  const harness = await launch();
  try {
    // Simulate a fresh install: clear the (fake) model through the options control path.
    const options = await harness.context.newPage();
    await options.goto(`chrome-extension://${harness.extensionId}/options.html#about`);
    await options.locator('#clear-model').click();
    await options.locator('#clear-model').click(); // two-step confirmation
    await expect(options.locator('#status')).toContainText('cleared', { timeout: 20_000 });

    const page = await prepareArticle(harness, 'article.html', 'consent');
    const tabId = await tabIdFor(harness, page);
    await serviceWorkerToggle(harness, tabId);
    await waitForState(page, 'downloadConsent');
    expect((await snapshot(page))?.consent).toBe(true);

    await page.evaluate(() => window.__readAloudTest?.consent());
    await expect
      .poll(() => page.evaluate(() => window.__readAloudTest?.events().filter((event) => event.type === 'downloadProgress').length ?? 0))
      .toBeGreaterThan(0);
    await page.evaluate(() => window.__readAloudTest?.cancelDownload());
    await waitForState(page, 'downloadConsent');

    await page.evaluate(() => window.__readAloudTest?.consent());
    await waitForState(page, 'playing');
  } finally {
    await shutdown(harness);
  }
});

test('onboarding opens on install and recognizes an installed model', async () => {
  const harness = await launch();
  try {
    await expect
      .poll(() => harness.context.pages().some((candidate) => candidate.url().includes('welcome.html')), { timeout: 10_000 })
      .toBe(true);
    const page = harness.context.pages().find((candidate) => candidate.url().includes('welcome.html'));
    if (page === undefined) throw new Error('welcome tab missing');
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.locator('[data-step="1"] [data-go="2"]').click();
    // The fake build starts with the pack installed; the download path is covered by the options test.
    await expect(page.locator('#step2-next')).toHaveText('Next', { timeout: 20_000 });
    await page.locator('#step2-next').click();
    await expect(page.locator('#step3-title')).toBeVisible();
    // Chrome offers the optional permission for PDFs from websites; nothing is asked on load.
    await expect(page.locator('#pdf-sites')).toBeVisible();
    await expect(page.locator('[data-role="allow-pdf-sites"]')).toHaveText('Allow reading PDFs from websites');
    expect(await page.evaluate(() => chrome.permissions.contains({ origins: ['https://*/*'] }))).toBe(false);
    expect(pageErrors).toEqual([]);
  } finally {
    await shutdown(harness);
  }
});

test('settings at 420 px: every page link, including Help and About, is on screen without scrolling', async () => {
  const harness = await launch();
  try {
    const page = await harness.context.newPage();
    await page.setViewportSize({ width: 420, height: 800 });
    await page.goto(`chrome-extension://${harness.extensionId}/options.html#reading`);
    for (const name of ['Help and feedback', 'About and privacy']) {
      const box = await page.locator('.pages-nav a', { hasText: name }).boundingBox();
      expect(box, name).not.toBeNull();
      expect((box?.x ?? 0) + (box?.width ?? 0), name).toBeLessThanOrEqual(420);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
    await page.locator('.pages-nav a', { hasText: 'About and privacy' }).click();
    await expect(page.locator('#page-about')).toBeVisible();
  } finally {
    await shutdown(harness);
  }
});

test('options models panel: download with progress, delete, system check benchmark', async () => {
  const harness = await launch();
  try {
    const page = await harness.context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(`chrome-extension://${harness.extensionId}/options.html#models`);
    const row = page.locator('.variant-row').first();
    await expect(row).toContainText('Installed', { timeout: 20_000 });

    await page.locator('[data-variant-action="delete-nano"]').click();
    await page.locator('[data-variant-action="delete-nano"]').click(); // two-step confirmation
    await expect(row).toContainText('Not downloaded', { timeout: 20_000 });

    await page.locator('[data-variant-action="download-nano"]').click();
    await expect(page.locator('.download-status')).toContainText('Downloading', { timeout: 10_000 });
    await expect(row).toContainText('Installed', { timeout: 20_000 });

    // Second option (Kitten TTS 2 Mini) is also offered and can be downloaded and deleted independently.
    const miniRow = page.locator('.variant-row').nth(1);
    await expect(miniRow).toContainText('Kitten TTS 2 Mini');
    await page.locator('[data-variant-action="download-mini"]').click();
    await expect(miniRow).toContainText('Installed', { timeout: 20_000 });
    await page.locator('[data-variant-action="delete-mini"]').click();
    await page.locator('[data-variant-action="delete-mini"]').click();
    await expect(miniRow).toContainText('Not downloaded', { timeout: 20_000 });
    await expect(row).toContainText('Installed');
    // Switch back to Nano for the speed test.
    await page.locator('input[name="model-variant"][value="nano"]').check();

    await page.locator('[data-page-link="system"]').click();
    await expect(page.locator('#system-heading')).toBeFocused();
    await page.locator('[data-role="benchmark"]').click();
    await expect(page.locator('.benchmark-figure')).toContainText('Generates 1 minute of speech', { timeout: 30_000 });
    expect(pageErrors).toEqual([]);
  } finally {
    await shutdown(harness);
  }
});

test('options page shows download status, persists preferences, resets and clears the model (UI-5)', async () => {
  const harness = await launch();
  try {
    const page = await harness.context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(`chrome-extension://${harness.extensionId}/options.html#models`);

    await expect(page.locator('.variant-row').first()).toContainText('Installed', { timeout: 20_000 });
    // Only the selected page is shown; the sidebar link marks it.
    await expect(page.locator('#page-reading')).toBeHidden();
    await expect(page.locator('[data-page-link="models"]')).toHaveAttribute('aria-current', 'page');

    await page.locator('[data-page-link="reading"]').click();
    await expect(page.locator('#voices')).toContainText('Eleanor');
    await expect(page.locator('#autoscroll')).toBeChecked();

    await page.locator('#autoscroll').uncheck();
    await expect
      .poll(async () => harness.worker.evaluate(async () => (await chrome.storage.sync.get('autoScroll')).autoScroll))
      .toBe(false);

    // Highlight color: a preset saves to sync storage.
    await page.locator('input[name="highlight-color"][value="#4338ca"]').check();
    await expect
      .poll(async () => harness.worker.evaluate(async () => (await chrome.storage.sync.get('highlightColor')).highlightColor))
      .toBe('#4338ca');

    await page.locator('[data-page-link="about"]').click();
    await page.locator('#reset').click();
    await expect(page.locator('#status')).toContainText('Preferences reset');
    await page.locator('[data-page-link="reading"]').click();
    await expect(page.locator('#autoscroll')).toBeChecked();
    await expect(page.locator('input[name="highlight-color"][value="#eab308"]')).toBeChecked();

    await page.locator('[data-page-link="about"]').click();
    await page.locator('#clear-model').click();
    await page.locator('#clear-model').click(); // two-step confirmation
    await expect(page.locator('#status')).toContainText('cleared', { timeout: 20_000 });
    await page.locator('[data-page-link="models"]').click();
    await expect(page.locator('.variant-row').first()).toContainText('Not downloaded', { timeout: 20_000 });
    await expect
      .poll(async () => harness.worker.evaluate(async () => (await chrome.storage.local.get('modelDownloaded')).modelDownloaded))
      .toBe(false);

    expect(pageErrors).toEqual([]);
  } finally {
    await shutdown(harness);
  }
});
