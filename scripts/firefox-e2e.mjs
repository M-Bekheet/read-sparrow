/* global browser, document, window, location, CSS */
/**
 * Firefox end-to-end checks (fake-engine build), over WebDriver BiDi with the installed Firefox:
 *
 *   npm run e2e:firefox         (builds dist-firefox-fake first)
 *
 * Each check starts Firefox with a fresh profile and installs the build as a temporary add-on
 * (`webExtension.install`, the about:debugging path). Automation cannot click the toolbar button,
 * so a copy of the build gets `<all_urls>` and the fake build's `read-aloud:test-activate` message
 * runs the background's real activateTab. Exits non-zero on the first failed check.
 */

import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const SRC = join(ROOT, 'dist-firefox-fake');
const FIXTURES = join(ROOT, 'e2e', 'fixtures');
const FIREFOX = process.env.FIREFOX_BIN ?? (process.platform === 'darwin' ? '/Applications/Firefox.app/Contents/MacOS/firefox' : 'firefox');
const UUID = '0d3c9a51-6f7e-4b2a-8c1d-5e6f7a8b9c0d';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function harness({ hosts = true } = {}) {
  const work = await mkdtemp(join(tmpdir(), 'rs-ffe2e-'));
  const ext = join(work, 'ext');
  await cp(SRC, ext, { recursive: true });
  const manifest = JSON.parse(await readFile(join(ext, 'manifest.json'), 'utf8'));
  if (hosts) manifest.host_permissions = ['<all_urls>'];
  await writeFile(join(ext, 'manifest.json'), JSON.stringify(manifest));
  const id = manifest.browser_specific_settings.gecko.id;
  const profile = join(work, 'profile');
  await mkdir(profile);
  await writeFile(join(profile, 'user.js'), [
    `user_pref("extensions.webextensions.uuids", ${JSON.stringify(JSON.stringify({ [id]: UUID }))});`,
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
  ].join('\n'));

  const server = createServer(async (req, res) => {
    try {
      const name = new URL(req.url, 'http://x').pathname.slice(1);
      const body = await readFile(join(FIXTURES, name));
      res.writeHead(200, { 'content-type': name.endsWith('.pdf') ? 'application/pdf' : 'text/html; charset=utf-8' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  }).listen(0);
  const origin = `http://127.0.0.1:${server.address().port}`;

  const port = 9800 + Math.floor(Math.random() * 400);
  const ff = spawn(FIREFOX, ['--remote-debugging-port', String(port), '--profile', profile, '--no-remote', '--headless'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    // Firefox >= 160 gates BiDi access to privileged (extension) contexts behind this variable.
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
  });
  await new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('Firefox did not start WebDriver BiDi')), 30_000);
    ff.stderr.on('data', (d) => { if (String(d).includes('WebDriver BiDi listening')) { clearTimeout(timer); ok(); } });
  });
  const ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  let next = 1;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { ok, fail } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.type === 'error') fail(new Error(`${msg.error}: ${msg.message}`));
      else ok(msg.result);
    } else if (msg.method === 'log.entryAdded' && msg.params.level === 'error') {
      errors.push(msg.params.text);
    }
  };
  const send = (method, params = {}) => new Promise((ok, fail) => {
    const msgId = next++;
    pending.set(msgId, { ok, fail });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });
  await send('session.new', { capabilities: {} });
  await send('session.subscribe', { events: ['log.entryAdded'] });
  await send('webExtension.install', { extensionData: { type: 'path', path: ext } });

  const contexts = async () => (await send('browsingContext.getTree', {})).contexts;
  const find = async (prefix) => {
    for (let i = 0; i < 50; i += 1) {
      const hit = (await contexts()).find((c) => c.url.startsWith(prefix));
      if (hit) return hit.context;
      await sleep(200);
    }
    throw new Error(`no tab at ${prefix}`);
  };
  const evaluate = async (context, fn, ...args) => {
    const result = await send('script.callFunction', {
      functionDeclaration: fn.toString(),
      target: { context },
      arguments: args.map((value) => ({ type: 'string', value: String(value) })),
      awaitPromise: true,
      resultOwnership: 'none',
    });
    if (result.type === 'exception') throw new Error(result.exceptionDetails.text);
    return result.result?.value;
  };
  const poll = async (what, fn, timeout = 20_000) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      last = await fn().catch((error) => `error: ${error.message}`);
      if (last === true) return;
      await sleep(250);
    }
    throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
  };
  const ext_ = `moz-extension://${UUID}`;
  // The add-on opens welcome.html on install; scripts in it have the extension APIs.
  const control = await find(`${ext_}/welcome.html`);
  const open = async (url) => {
    const { context } = await send('browsingContext.create', { type: 'tab' });
    await send('browsingContext.navigate', { context, url, wait: 'complete' });
    return context;
  };
  // `action` (JSON) replaces the toolbar's toggle, e.g. the "Read from here" menu request.
  const activate = (url, action = 'null') => evaluate(control, async (target, actionJson) => {
    const tabs = await browser.tabs.query({});
    const tab = tabs.find((t) => t.url === target);
    if (tab === undefined) throw new Error('tab not found');
    const message = { channel: 'read-aloud:test-activate', tabId: tab.id };
    const parsed = JSON.parse(actionJson);
    if (parsed !== null) message.action = parsed;
    await browser.runtime.sendMessage(message);
    return true;
  }, url, action);
  const close = async () => {
    await send('session.end').catch(() => {});
    ff.kill();
    server.close();
    await sleep(300);
    await rm(work, { recursive: true, force: true });
  };
  return { send, evaluate, poll, open, activate, control, origin, ext: ext_, errors, find, close };
}

const checks = [
  ['extension pages load without errors; manifest is the Firefox one', async (h) => {
    const info = await h.evaluate(h.control, async () => JSON.stringify({
      title: document.title,
      manifest: browser.runtime.getManifest().background,
      offscreen: typeof browser.offscreen,
    }));
    const parsed = JSON.parse(info);
    if (parsed.title !== 'Welcome to Read Sparrow') throw new Error(`welcome title ${parsed.title}`);
    // Firefox normalizes getManifest(): absolute script URLs and null placeholders for unused keys.
    if (parsed.manifest.service_worker != null || !String(parsed.manifest.scripts?.[0]).endsWith('/background.js') || parsed.manifest.type !== 'module') {
      throw new Error(`background ${JSON.stringify(parsed.manifest)}`);
    }
    if (parsed.offscreen !== 'undefined') throw new Error('chrome.offscreen exists in Firefox?');
    for (const page of ['options.html', 'popup.html', 'pdf.html']) {
      const context = await h.open(`about:blank`);
      await h.evaluate(h.control, (url) => browser.tabs.create({ url }).then(() => true), `${h.ext}/${page}`);
      await h.find(`${h.ext}/${page}`);
      void context;
    }
  }],
  ['an article is read with the player and highlights (playing in the background iframe)', async (h) => {
    const url = `${h.origin}/article.html`;
    const article = await h.open(url);
    await h.activate(url);
    await h.poll('player host', () => h.evaluate(article, () => document.querySelector('[data-read-sparrow-player]') !== null));
    await h.poll('sentence highlight', () => h.evaluate(article, () => (CSS.highlights.get('read-sparrow-sentence')?.size ?? 0) > 0));
    const frame = await h.evaluate(h.control, async () => (await browser.runtime.getBackgroundPage()).document.getElementById('read-sparrow-playback') !== null);
    if (frame !== true) throw new Error('playback iframe missing from the background page');
  }],
  ['"Read from here" exists in the menu (menus) and starts at the selected text', async (h) => {
    await h.poll('menu item', () => h.evaluate(h.control, () => browser.menus.update('read-from-here', { title: 'Read from here' }).then(() => true, () => false)));
    const url = `${h.origin}/long-article.html`;
    const article = await h.open(url);
    // Record the first sentence highlight from the page (the content script's own state is in its
    // sandbox), then select text in paragraph nine.
    await h.evaluate(article, () => {
      window.__firstHighlight = null;
      window.__watch = window.setInterval(() => {
        const range = [...(CSS.highlights.get('read-sparrow-sentence') ?? [])][0];
        if (range !== undefined && window.__firstHighlight === null) window.__firstHighlight = range.toString();
      }, 10);
      const text = document.querySelectorAll('p')[8].firstChild;
      const range = document.createRange();
      range.setStart(text, 10);
      range.setEnd(text, 20);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      return true;
    });
    await h.activate(url, JSON.stringify({ action: 'readFromHere', request: { selection: true, frameId: 0 } }));
    await h.poll('first highlight', () => h.evaluate(article, () => window.__firstHighlight !== null));
    const first = await h.evaluate(article, () => window.__firstHighlight);
    if (!String(first).startsWith('Paragraph nine')) throw new Error(`reading started at ${JSON.stringify(first)}`);

    // No selection, scrolled to paragraph ten (one paragraph per screen): the launch request left by
    // the service worker makes it start on screen rather than at the top.
    const scrolledUrl = `${h.origin}/long-article.html?scrolled`;
    const scrolled = await h.open(scrolledUrl);
    await h.evaluate(scrolled, () => {
      const style = document.createElement('style');
      style.textContent = 'p { margin: 0 0 90vh; }';
      document.head.append(style);
      document.querySelectorAll('p')[9].scrollIntoView({ block: 'start' });
      window.__firstHighlight = null;
      window.__watch = window.setInterval(() => {
        const range = [...(CSS.highlights.get('read-sparrow-sentence') ?? [])][0];
        if (range !== undefined && window.__firstHighlight === null) window.__firstHighlight = range.toString();
      }, 10);
      return true;
    });
    await h.activate(scrolledUrl, JSON.stringify({ action: 'readFromHere', request: { selection: false, frameId: 0 } }));
    await h.poll('first highlight (scrolled)', () => h.evaluate(scrolled, () => window.__firstHighlight !== null));
    const onScreen = await h.evaluate(scrolled, () => window.__firstHighlight);
    if (!String(onScreen).startsWith('Paragraph ten')) throw new Error(`scrolled reading started at ${JSON.stringify(onScreen)}`);
  }],
  ['a PDF opens in the reader, is extracted and read to the end', async (h) => {
    const url = `${h.origin}/article.pdf`;
    const tab = await h.open(url);
    await h.activate(url);
    await h.poll('reader with 3 pages', () => h.evaluate(tab, () => location.pathname.endsWith('/pdf.html') && document.querySelectorAll('.reader-page').length === 3));
    await h.poll('playing', () => h.evaluate(tab, () => window.__readAloudTest?.snapshot()?.state === 'playing'));
    // Drawn by pdf.js on a canvas, highlighted on its text layer.
    await h.poll('page drawn', () => h.evaluate(tab, () => (document.querySelector('.reader-page canvas')?.width ?? 0) > 0));
    await h.poll('highlight on the text layer', () => h.evaluate(tab, () => {
      const range = [...(CSS.highlights.get('read-sparrow-sentence') ?? [])][0];
      return range !== undefined && range.startContainer.parentElement?.closest('.textLayer') !== null;
    }));
    await h.evaluate(tab, () => { for (let i = 0; i < 8; i += 1) window.__readAloudTest?.next(); return true; });
    await h.poll('finished', () => h.evaluate(tab, () => window.__readAloudTest?.snapshot()?.state === 'finished'));
  }],
  ['a PDF in another language is shown but not read', async (h) => {
    const url = `${h.origin}/french.pdf`;
    const tab = await h.open(url);
    await h.activate(url);
    await h.poll('language message', () => h.evaluate(tab, () => document.getElementById('status')?.textContent.includes("can't read yet") === true));
    const read = await h.evaluate(tab, () => window.__readAloudTest !== undefined);
    if (read !== false) throw new Error('the French PDF started reading');
  }],
  ['a scanned PDF explains that there is no text', async (h) => {
    const url = `${h.origin}/scanned.pdf`;
    const tab = await h.open(url);
    await h.activate(url);
    await h.poll('no-text message', () => h.evaluate(tab, () => document.getElementById('status')?.textContent.includes('no text to read') === true));
  }],
];

const checksWithoutHosts = [
  ['without a site permission the reader asks for that site only', async (h) => {
    const tab = await h.open('about:blank');
    await h.send('browsingContext.navigate', { context: tab, url: `${h.ext}/pdf.html` }).catch(() => {});
    // BiDi may not navigate to moz-extension:// itself; open the reader from the extension instead.
    await h.evaluate(h.control, (url) => browser.tabs.create({ url }).then(() => true), `${h.ext}/pdf.html?src=${encodeURIComponent(`${h.origin}/article.pdf`)}`);
    const reader = await h.find(`${h.ext}/pdf.html?src=`);
    await h.poll('Allow button', () => h.evaluate(reader, () => {
      const allow = document.getElementById('allow');
      return allow !== null && !allow.hidden && allow.textContent === 'Allow 127.0.0.1';
    }));
  }],
];

let failed = 0;
for (const [list, options] of [[checks, { hosts: true }], [checksWithoutHosts, { hosts: false }]]) {
  for (const [name, check] of list) {
    const h = await harness(options);
    try {
      await check(h);
      const errors = h.errors.filter((text) => !/favicon|404/.test(text));
      if (errors.length > 0) throw new Error(`console errors: ${errors.join(' | ')}`);
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`  ✘ ${name}\n      ${error.message}`);
    } finally {
      await h.close();
    }
  }
}
console.log(failed === 0 ? '\nFirefox e2e: all checks passed' : `\nFirefox e2e: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
