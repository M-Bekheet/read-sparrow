/* global chrome, document, CSS */
/**
 * Store screenshots and promo images:  npm run store-assets
 *
 * Writes store/assets/screenshot-{1..5}-*.png (1280×800), tile-small-440x280.png and
 * marquee-1400x560.png. How and why: store/assets/README.md.
 *
 * Each screenshot is the real extension in the real browser (Playwright's Chromium): the
 * `--test-hook` build (`dist-test`: the production bundle with the real engine, plus the e2e
 * activation message, because automation cannot click the toolbar button), reading one of the demo
 * pages in store/assets/src/ with the real voice. The voice files come from the `models` git branch through a local
 * stand-in for raw.githubusercontent.com (the extension's backup source; huggingface.co does not
 * resolve), downloaded once from the Settings page into a seed profile; every shot runs in its own
 * copy of that profile, so the download prompt, the System check and the rating prompt never appear.
 * The fifth shot runs with every host name unresolvable and the browser offline.
 *
 * The capture is placed unscaled into a caption frame on the brand green; the script checks that
 * the framed pixels equal the capture. Audio is muted (`--mute-audio`).
 *
 * Needs `npm run build:real`, the `models` branch (local or origin) and `openssl`.
 */

import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist-test');
const SRC = join(ROOT, 'store', 'assets', 'src');
const OUT = join(ROOT, 'store', 'assets');
const LOGO = join(ROOT, 'assets', 'brand', 'read-sparrow.jpeg');
const RAW_PREFIX = '/M-Bekheet/read-sparrow/models/kitten-2-nano-0843ae6/';

/** The backup copy lives on the orphan `models` branch: `models`, or `origin/models` if not local. */
function modelsRef() {
  for (const ref of ['models', 'origin/models']) {
    try {
      execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: ROOT, stdio: 'ignore' });
      return ref;
    } catch {
      // try the next ref
    }
  }
  throw new Error('Neither the `models` nor the `origin/models` branch exists; fetch it first.');
}

/** Logo ground, `--brand-ground` in static/ui.css. */
const BRAND_GROUND = '#163b34';
const CANVAS = { width: 1280, height: 800 };
/** Where the capture sits in the frame; the caption is centred in the band above it. */
const INSET = { left: 60, top: 140, width: 1160, height: 660 };
/** Device scale of the capture: a 928×528 CSS viewport, drawn at 1.25 like a HiDPI laptop screen. */
const SCALE = 1.25;
const VIEWPORT = { width: INSET.width / SCALE, height: INSET.height / SCALE };
const CORNER = 14;

const SHOTS = [
  { file: 'screenshot-1-article.png', caption: 'Hear any article. Follow every word.' },
  { file: 'screenshot-2-pdf.png', caption: 'PDFs too, even two-column papers.' },
  { file: 'screenshot-3-spanish-dark.png', caption: 'English and Spanish, light and dark.' },
  { file: 'screenshot-4-voices.png', caption: '14 voices, up to 3×.' },
  { file: 'screenshot-5-offline.png', caption: 'Nothing leaves your computer.' },
];

const TYPES = { '.html': 'text/html; charset=utf-8', '.pdf': 'application/pdf' };

function log(message) {
  console.log(message);
}

// ---------------------------------------------------------------------------------------------
// Local servers: the demo pages, and the `models` branch served like raw.githubusercontent.com
// ---------------------------------------------------------------------------------------------

async function pageServer() {
  const served = [];
  const server = createHttpServer(async (request, response) => {
    const name = new URL(request.url ?? '/', 'http://x').pathname.slice(1);
    served.push(name);
    try {
      const body = await readFile(join(SRC, name));
      response.writeHead(200, { 'content-type': TYPES[extname(name)] ?? 'application/octet-stream' });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  return { server, served, origin: `http://127.0.0.1:${server.address().port}` };
}

function certificate(dir) {
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=raw.githubusercontent.com',
    '-addext', 'subjectAltName=DNS:raw.githubusercontent.com',
    '-keyout', key, '-out', cert,
  ], { stdio: 'ignore' });
  return { key, cert };
}

async function modelServer(work) {
  const paths = certificate(work);
  const tls = { key: await readFile(paths.key), cert: await readFile(paths.cert) };
  const requests = [];
  const ref = modelsRef();
  const server = createHttpsServer(tls, async (request, response) => {
    const path = new URL(request.url ?? '/', 'https://raw.githubusercontent.com').pathname;
    requests.push(path);
    const headers = { 'access-control-allow-origin': '*', 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream' };
    if (!path.startsWith(RAW_PREFIX)) {
      response.writeHead(404, headers);
      response.end();
      return;
    }
    try {
      const bytes = execFileSync('git', ['show', `${ref}:kitten-2-nano-0843ae6/${path.slice(RAW_PREFIX.length)}`], {
        cwd: ROOT,
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const start = Number(request.headers.range?.match(/^bytes=(\d+)-$/)?.[1] ?? 0);
      const body = bytes.subarray(start);
      if (start > 0) headers['content-range'] = `bytes ${start}-${bytes.length - 1}/${bytes.length}`;
      headers['content-length'] = String(body.length);
      response.writeHead(start > 0 ? 206 : 200, headers);
      response.end(body);
    } catch {
      response.writeHead(404, headers);
      response.end();
    }
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  return { server, requests, port: server.address().port };
}

// ---------------------------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------------------------

/** Every host name fails to resolve except the loopback demo server (and, online, the voice host). */
function resolverRules(modelPort) {
  const voice = modelPort === null ? '' : `MAP raw.githubusercontent.com 127.0.0.1:${modelPort}, `;
  return `${voice}MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`;
}

async function launch(extension, profile, { modelPort, colorScheme = 'light' }) {
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    viewport: VIEWPORT,
    deviceScaleFactor: SCALE,
    colorScheme,
    ignoreHTTPSErrors: true,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      `--host-resolver-rules=${resolverRules(modelPort)}`,
      '--ignore-certificate-errors',
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
    ],
  });
  let [worker] = context.serviceWorkers();
  if (worker === undefined) worker = await context.waitForEvent('serviceworker', { timeout: 30_000 });
  return { context, extensionId: new URL(worker.url()).host };
}

/** The background's toolbar-click path (activateTab) on the tab showing `url`. */
async function activate(context, extensionId, url) {
  const control = await context.newPage();
  await control.goto(`chrome-extension://${extensionId}/options.html#e2e`);
  await control.evaluate(async (target) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === target);
    if (tab?.id === undefined) throw new Error(`tab not found: ${target}`);
    await chrome.runtime.sendMessage({ channel: 'read-aloud:test-activate', tabId: tab.id });
  }, url);
  await control.close();
}

/**
 * Waits until the sentence highlight contains `sentence` and the word highlight is one of `words`
 * (read in the page's main world: the highlight registry belongs to the document).
 */
async function waitForWord(page, sentence, words, timeout = 120_000) {
  await page.waitForFunction(
    ({ sentence: wanted, words: expected }) => {
      const text = (name) => {
        const highlight = CSS.highlights.get(name);
        const range = highlight === undefined ? undefined : [...highlight][0];
        if (range === undefined) return null;
        const copy = document.createRange();
        copy.setStart(range.startContainer, range.startOffset);
        copy.setEnd(range.endContainer, range.endOffset);
        return copy.toString();
      };
      const bare = (value) => value.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
      const current = text('read-sparrow-sentence');
      const word = text('read-sparrow-word');
      return current !== null && current.replace(/\s+/g, ' ').includes(wanted) && word !== null && expected.map(bare).includes(bare(word));
    },
    { sentence, words },
    { polling: 20, timeout },
  );
}

function findNode(node, test) {
  if (test(node)) return node;
  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? []), ...(node.contentDocument ? [node.contentDocument] : [])]) {
    const found = findNode(child, test);
    if (found !== null) return found;
  }
  return null;
}

/**
 * An element inside the player's closed shadow root, through the DevTools protocol (the only way
 * automation can reach it): its markup and its box in viewport CSS pixels.
 */
async function playerPart(page, selector) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const host = findNode(root, (node) => (node.attributes ?? []).includes('data-read-sparrow-player'));
    const shadow = host?.shadowRoots?.[0];
    if (shadow === undefined) throw new Error('player not found');
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: shadow.nodeId, selector });
    if (nodeId === 0) throw new Error(`player part not found: ${selector}`);
    const { outerHTML } = await cdp.send('DOM.getOuterHTML', { nodeId });
    const { quads } = await cdp.send('DOM.getContentQuads', { nodeId }).catch(() => ({ quads: [] }));
    const quad = quads[0];
    const box = quad === undefined ? null : { x: quad[0], y: quad[1], width: quad[2] - quad[0], height: quad[5] - quad[1] };
    return { html: outerHTML, box };
  } finally {
    await cdp.detach();
  }
}

async function clickPlayerPart(page, selector) {
  const { box } = await playerPart(page, selector);
  if (box === null || box.width === 0) throw new Error(`player part not visible: ${selector}`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

// ---------------------------------------------------------------------------------------------
// The five scenes
// ---------------------------------------------------------------------------------------------

const SCENES = [
  {
    // 1. An article mid-read: sentence highlight and word underline, the player at the top.
    page: 'article.html',
    async act({ page }) {
      await waitForWord(page, 'A walk without a destination turns that arrangement around.', ['arrangement', 'around.']);
    },
  },
  {
    // 2. A two-column paper in the PDF reader, reading in the second column (double-click to jump).
    page: 'paper.pdf',
    async act({ page, extensionId }) {
      await page.waitForURL(`chrome-extension://${extensionId}/pdf.html*`, { timeout: 30_000 });
      await page.locator('.reader-page .textLayer span').first().waitFor({ timeout: 30_000 });
      await page.waitForFunction(() => CSS.highlights.has('read-sparrow-sentence'), null, { timeout: 120_000 });
      const target = await page.evaluate(() => {
        const span = [...document.querySelectorAll('.reader-page .textLayer span')].find((candidate) =>
          candidate.textContent?.startsWith('The model also reports'),
        );
        if (span === undefined) return null;
        span.scrollIntoView({ block: 'center' });
        const box = span.getBoundingClientRect();
        const page = span.closest('.reader-page')?.getBoundingClientRect();
        return { x: box.left, y: box.top + box.height / 2, inSecondColumn: page !== undefined && box.left > page.left + page.width / 2 };
      });
      if (target === null || !target.inSecondColumn) throw new Error('second-column paragraph not found');
      await page.waitForTimeout(800);
      await page.mouse.dblclick(target.x + 8, target.y);
      // A click on the empty reader background clears the word the double-click selected.
      await page.mouse.click(6, VIEWPORT.height - 6);
      await waitForWord(page, 'The model also reports how many audio frames', ['audio', 'frames', 'it', 'spent']);
    },
  },
  {
    // 3. A Spanish article in dark mode (the Spanish voice is chosen from the page language).
    page: 'articulo.html',
    colorScheme: 'dark',
    async act({ page }) {
      await waitForWord(page, 'Carmen vende fruta', ['veinte', 'años', 'en', 'el', 'mismo']);
    },
  },
  {
    // 4. The voice menu open, speed set to 2× in the speed menu.
    page: 'guide.html',
    async act({ page }) {
      await waitForWord(page, 'Shorter days and dry indoor air', ['dry', 'indoor', 'air']);
      await clickPlayerPart(page, '.speed-chip');
      await clickPlayerPart(page, 'input[type="range"]');
      await page.keyboard.press('Home');
      for (let step = 0; step < 15; step += 1) await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(400);
      const speed = await playerPart(page, '.speed-chip');
      if (!speed.html.includes('>2.0x<')) throw new Error(`speed is not 2.0x: ${speed.html}`);
      await clickPlayerPart(page, '.voice-chip');
      const menu = await playerPart(page, '[data-menu="voice"]');
      if (/^<div[^>]*\shidden/.test(menu.html)) throw new Error('voice menu did not open');
      const speedMenu = await playerPart(page, '[data-menu="speed"]');
      if (!/^<div[^>]*\shidden/.test(speedMenu.html)) throw new Error('speed menu is still open');
      await waitForWord(page, 'Growth slows down, leaves droop', ['leaves', 'droop,', 'and', 'the', 'routine']);
    },
  },
  {
    // 5. Reading continues with the browser offline and no host name resolving: the voice is cached.
    page: 'memo.html',
    offline: true,
    async act({ page }) {
      await waitForWord(page, 'Over the past year we have turned away several projects', ['turned', 'away', 'several', 'projects']);
    },
  },
];

async function capture(extension, seed, work, servers, index) {
  const scene = SCENES[index];
  const profile = join(work, `profile-${index + 1}`);
  await cp(seed, profile, { recursive: true });
  const { context, extensionId } = await launch(extension, profile, {
    modelPort: scene.offline ? null : servers.models.port,
    colorScheme: scene.colorScheme,
  });
  const errors = [];
  try {
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    const url = `${servers.pages.origin}/${scene.page}`;
    await page.goto(url);
    const modelRequests = servers.models.requests.length;
    if (scene.offline) await context.setOffline(true);
    await activate(context, extensionId, url);
    await scene.act({ page, extensionId });
    const shot = await page.screenshot({ type: 'png' });
    if (scene.offline && servers.models.requests.length !== modelRequests) throw new Error('the offline shot reached the voice host');
    if (errors.length > 0) throw new Error(`page errors: ${errors.join('; ')}`);
    return shot;
  } finally {
    await context.close();
  }
}

async function seedProfile(extension, seed, servers) {
  const { context, extensionId } = await launch(extension, seed, { modelPort: servers.models.port });
  try {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html#models`);
    await page.locator('[data-role="download-primary"]').click();
    await page.locator('#models-panel .download-status').filter({ hasText: 'The voice model is installed' }).waitFor({ timeout: 180_000 });
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------------------------------------
// Frame, tile and marquee
// ---------------------------------------------------------------------------------------------

function frameHtml(caption) {
  const escaped = caption.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<!doctype html><meta charset="utf-8"><style>
    html, body { margin: 0; width: ${CANVAS.width}px; height: ${CANVAS.height}px; overflow: hidden; background: ${BRAND_GROUND}; }
    .caption { position: absolute; left: 0; right: 0; top: 0; height: ${INSET.top}px; display: flex; align-items: center;
      justify-content: center; color: #f2fbf6; font: 650 50px/1.1 -apple-system, 'SF Pro Display', 'Segoe UI', system-ui, sans-serif;
      letter-spacing: -0.015em; }
    .slot { position: absolute; left: ${INSET.left}px; top: ${INSET.top}px; width: ${INSET.width}px; height: ${INSET.height}px;
      border-radius: ${CORNER}px ${CORNER}px 0 0; background: #000; box-shadow: 0 18px 48px rgb(0 0 0 / 0.38); }
  </style><div class="caption">${escaped}</div><div class="slot"></div>`;
}

/** Frame + the capture, unscaled, with rounded top corners; checks the capture's pixels survived. */
async function compose(browser, caption, shot) {
  const page = await browser.newPage({ viewport: CANVAS, deviceScaleFactor: 1 });
  await page.setContent(frameHtml(caption));
  const frame = await page.screenshot({ type: 'png' });
  await page.close();
  const meta = await sharp(shot).metadata();
  if (meta.width !== INSET.width || meta.height !== INSET.height) throw new Error(`capture is ${meta.width}×${meta.height}`);
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${INSET.width}" height="${INSET.height}">` +
      `<path d="M0 ${CORNER} Q0 0 ${CORNER} 0 H${INSET.width - CORNER} Q${INSET.width} 0 ${INSET.width} ${CORNER} V${INSET.height} H0 Z" fill="#fff"/></svg>`,
  );
  const rounded = await sharp(shot).ensureAlpha().composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  const out = await sharp(frame).composite([{ input: rounded, left: INSET.left, top: INSET.top }]).removeAlpha().png({ compressionLevel: 9 }).toBuffer();
  // Away from the corners, the framed pixels are exactly the capture's.
  const region = { left: CORNER, top: CORNER, width: INSET.width - 2 * CORNER, height: INSET.height - CORNER };
  const framed = await sharp(out).extract({ ...region, left: INSET.left + region.left, top: INSET.top + region.top }).raw().toBuffer();
  const original = await sharp(shot).removeAlpha().extract(region).raw().toBuffer();
  if (!framed.equals(original)) throw new Error('the framed capture differs from the capture');
  return out;
}

/** The mark (bird and book) cut from the logo with soft edges, so it sits on the ground seamlessly. */
async function logoMark() {
  const { data, info } = await sharp(LOGO).raw().toBuffer({ resolveWithObject: true });
  const [r, g, b] = [0x16, 0x3b, 0x34];
  // The rounded square as measured in scripts/icons.mjs (spans 33..990, corner radius 184), taken
  // a further 16 px in: the white margin and its JPEG fringe at the corners are not the mark.
  const square = { left: 33 + 16, top: 33 + 16, right: 990 - 16, bottom: 990 - 16, radius: 184 - 16 };
  const insideSquare = (x, y) => {
    const cx = Math.min(Math.max(x, square.left + square.radius), square.right - square.radius);
    const cy = Math.min(Math.max(y, square.top + square.radius), square.bottom - square.radius);
    return (x - cx) ** 2 + (y - cy) ** 2 <= square.radius ** 2;
  };
  let box = { left: info.width, top: info.height, right: 0, bottom: 0 };
  for (let y = square.top; y <= square.bottom; y += 1) {
    for (let x = square.left; x <= square.right; x += 1) {
      if (!insideSquare(x, y)) continue;
      const i = (y * info.width + x) * info.channels;
      if (Math.abs(data[i] - r) + Math.abs(data[i + 1] - g) + Math.abs(data[i + 2] - b) > 60) {
        box = { left: Math.min(box.left, x), top: Math.min(box.top, y), right: Math.max(box.right, x), bottom: Math.max(box.bottom, y) };
      }
    }
  }
  const pad = 24;
  const crop = { left: box.left - pad, top: box.top - pad, width: box.right - box.left + 2 * pad, height: box.bottom - box.top + 2 * pad };
  const feather = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${crop.width}" height="${crop.height}">` +
      `<defs><filter id="f"><feGaussianBlur stdDeviation="${pad / 3}"/></filter></defs>` +
      `<rect x="${pad / 2}" y="${pad / 2}" width="${crop.width - pad}" height="${crop.height - pad}" rx="${pad}" fill="#fff" filter="url(#f)"/></svg>`,
  );
  return sharp(LOGO).extract(crop).ensureAlpha().composite([{ input: feather, blend: 'dest-in' }]).png().toBuffer();
}

async function promo(mark, width, height, markHeight, file) {
  const scaled = await sharp(mark).resize({ height: markHeight, kernel: 'lanczos3' }).toBuffer();
  const meta = await sharp(scaled).metadata();
  await sharp({ create: { width, height, channels: 3, background: BRAND_GROUND } })
    .composite([{ input: scaled, left: Math.round((width - meta.width) / 2), top: Math.round((height - meta.height) / 2) }])
    .png({ compressionLevel: 9 })
    .toFile(join(OUT, file));
  log(`  ${file}  ${width}×${height}`);
}

// ---------------------------------------------------------------------------------------------

async function main() {
  await access(join(DIST, 'manifest.json')).catch(() => {
    throw new Error('Build the test-hook extension first: npm run build:real');
  });
  const work = await mkdtemp(join(tmpdir(), 'read-sparrow-store-'));
  const extension = join(work, 'ext');
  await cp(DIST, extension, { recursive: true });
  // As in the e2e tests: automation cannot grant activeTab, so this copy may run on every site.
  const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['<all_urls>'];
  await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest));

  const servers = { pages: await pageServer(), models: await modelServer(work) };
  const framer = await chromium.launch({ channel: 'chromium', headless: true });
  try {
    const seed = join(work, 'seed');
    log('Downloading the voice into a seed profile (local copy of the models branch)...');
    await seedProfile(extension, seed, servers);
    for (let index = 0; index < SHOTS.length; index += 1) {
      const { file, caption } = SHOTS[index];
      const shot = await capture(extension, seed, work, servers, index);
      await writeFile(join(OUT, file), await compose(framer, caption, shot));
      log(`  ${file}  ${CANVAS.width}×${CANVAS.height}`);
    }
    const mark = await logoMark();
    await promo(mark, 440, 280, 180, 'tile-small-440x280.png');
    await promo(mark, 1400, 560, 360, 'marquee-1400x560.png');
  } finally {
    await framer.close();
    servers.pages.server.close();
    servers.models.server.close();
    await rm(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
