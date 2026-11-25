/* global browser, chrome, document, navigator, window, CSS, crossOriginIsolated */
/**
 * Firefox install check over WebDriver BiDi (no extra dependencies; Node's built-in WebSocket).
 *
 *   node scripts/firefox-probe.mjs [dist-firefox] [--headed] [--fixture=article.html] [--wait=ms]
 *
 * Starts the installed Firefox with a fresh profile, installs the build as a temporary add-on
 * (`webExtension.install`, like about:debugging), opens the extension pages, then starts a real
 * reading session on a page from e2e/fixtures served over loopback HTTP. Every console message
 * and JS error from page contexts is printed, plus background-page state read through
 * runtime.getBackgroundPage().
 *
 * Automation cannot click the toolbar button, so (like scripts/chrome-probe.mjs) the probe copy of
 * the build gets `<all_urls>` and the session is started by sending the `toggle-reading` command
 * path's equivalent: the content script is injected from an extension page.
 */

import { spawn } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => args.find((arg) => arg.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? fallback;
const SRC = resolve(args.find((arg) => !arg.startsWith('--')) ?? 'dist-firefox');
const HEADED = args.includes('--headed');
const FIXTURE = option('fixture', 'article.html');
const WAIT = Number(option('wait', '8000'));
const FIREFOX = process.env.FIREFOX_BIN ?? '/Applications/Firefox.app/Contents/MacOS/firefox';
const UUID = '6b1c4f5e-2d3a-4b8c-9e7f-0a1b2c3d4e5f';
const PORT = 9300 + Math.floor(Math.random() * 500);

const work = await mkdtemp(join(tmpdir(), 'rs-ff-'));
const DIST = join(work, 'ext');
await cp(SRC, DIST, { recursive: true });
const manifest = JSON.parse(await readFile(join(DIST, 'manifest.json'), 'utf8'));
if (!args.includes('--no-hosts')) manifest.host_permissions = ['<all_urls>'];
await writeFile(join(DIST, 'manifest.json'), JSON.stringify(manifest));
const ID = manifest.browser_specific_settings.gecko.id;

const profile = join(work, 'profile');
await (await import('node:fs/promises')).mkdir(profile);
const prefs = {
  'extensions.webextensions.uuids': JSON.stringify({ [ID]: UUID }),
  'browser.shell.checkDefaultBrowser': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.reportingpolicy.firstRun': false,
  'browser.aboutwelcome.enabled': false,
  'extensions.background.idle.timeout': Number(option('idle', '30000')),
  ...JSON.parse(option('prefs', '{}')),
};
await writeFile(join(profile, 'user.js'), Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));

const fixtures = resolve(import.meta.dirname, '..', 'e2e', 'fixtures');
const server = createServer(async (req, res) => {
  try {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname.slice(1)) || 'article.html';
    const body = await readFile(join(fixtures, name));
    res.writeHead(200, { 'content-type': name.endsWith('.pdf') ? 'application/pdf' : 'text/html; charset=utf-8' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
}).listen(0);
const httpPort = server.address().port;

const ff = spawn(FIREFOX, ['--remote-debugging-port', String(PORT), '--profile', profile, '--no-remote', ...(HEADED ? [] : ['--headless'])], {
  stdio: ['ignore', 'pipe', 'pipe'],
  // Firefox >= 160 gates BiDi access to privileged (extension) contexts behind this variable.
  env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
});
let stderr = '';
ff.stderr.on('data', (d) => { stderr += d; });
const ready = new Promise((r) => ff.stderr.on('data', (d) => { if (String(d).includes('WebDriver BiDi listening')) r(); }));
await Promise.race([ready, new Promise((_, j) => setTimeout(() => j(new Error('Firefox did not start BiDi: ' + stderr.slice(-500))), 30000))]);

const ws = new WebSocket(`ws://127.0.0.1:${PORT}/session`);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let nextId = 1;
const pending = new Map();
const log = [];
if (args.includes('--live')) log.push = (...items) => { for (const item of items) console.log(item); return 0; };
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id !== undefined && pending.has(msg.id)) {
    const { resolve: ok, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.type === 'error') reject(new Error(`${msg.error}: ${msg.message}`));
    else ok(msg.result);
  } else if (msg.method === 'log.entryAdded') {
    const p = msg.params;
    log.push(`[${p.source?.context?.slice(0, 6) ?? '?'}] ${p.type}.${p.level}: ${p.text}${p.stackTrace?.callFrames?.[0] ? ` @ ${p.stackTrace.callFrames[0].url}:${p.stackTrace.callFrames[0].lineNumber}` : ''}`);
  }
};
const send = (method, params = {}) => new Promise((ok, reject) => {
  const id = nextId++;
  pending.set(id, { resolve: ok, reject });
  ws.send(JSON.stringify({ id, method, params }));
});

await send('session.new', { capabilities: {} });
await send('session.subscribe', { events: ['log.entryAdded'] });
const installed = await send('webExtension.install', { extensionData: { type: 'path', path: DIST } });
log.push(`[probe] installed ${installed.extension}`);
const ext = `moz-extension://${UUID}`;

async function open(url) {
  const { context } = await send('browsingContext.create', { type: 'tab' });
  await send('browsingContext.navigate', { context, url, wait: 'complete' }).catch((e) => log.push(`[probe] navigate ${url}: ${e.message}`));
  return context;
}
async function evaluate(context, fn, ...fnArgs) {
  const result = await send('script.callFunction', {
    functionDeclaration: fn.toString(),
    target: { context },
    arguments: fnArgs.map((value) => ({ type: 'string', value: String(value) })),
    awaitPromise: true,
    resultOwnership: 'none',
  });
  if (result.type === 'exception') return `EXCEPTION ${result.exceptionDetails.text}`;
  return result.result?.value;
}

// BiDi may not navigate to moz-extension:// URLs, but the add-on opens welcome.html on install;
// scripts evaluated in that tab run with the extension's APIs, and it can open the other pages.
await new Promise((r) => setTimeout(r, 2500));
async function findContext(prefix) {
  const { contexts } = await send('browsingContext.getTree', {});
  return contexts.find((c) => c.url.startsWith(prefix))?.context;
}
const control = await findContext(`${ext}/welcome.html`);
if (control === undefined) throw new Error('welcome.html did not open on install');
log.push(`[probe] welcome title=${await evaluate(control, () => document.title)}`);
for (const page of ['options.html', 'popup.html']) {
  await evaluate(control, (url) => chrome.tabs.create({ url, active: false }).then(() => 'ok'), `${ext}/${page}`);
}
await new Promise((r) => setTimeout(r, 2500));
for (const page of ['options.html', 'popup.html']) {
  const context = await findContext(`${ext}/${page}`);
  log.push(`[probe] ${page} title=${context === undefined ? 'NOT OPEN' : await evaluate(context, () => document.title)}`);
}
log.push('[probe] env ' + await evaluate(control, async () => {
  const bg = await browser.runtime.getBackgroundPage();
  return JSON.stringify({ bgUrl: bg?.location.href, perms: await browser.permissions.getAll(), isolated: crossOriginIsolated, gpu: typeof navigator.gpu, highlights: typeof CSS.highlights });
}));

const article = await open(`http://127.0.0.1:${httpPort}/${FIXTURE}`);
const START = option('start', 'inject');
if (START === 'keys') {
  // The real path: the toggle-reading shortcut (Alt+Shift+R) grants activeTab, like a toolbar click.
  await send('input.performActions', { context: article, actions: [{ type: 'key', id: 'kbd', actions: [
    { type: 'keyDown', value: '\uE00A' }, { type: 'keyDown', value: '\uE008' }, { type: 'keyDown', value: 'R' },
    { type: 'keyUp', value: 'R' }, { type: 'keyUp', value: '\uE008' }, { type: 'keyUp', value: '\uE00A' }] }] });
  log.push('[probe] sent Alt+Shift+R');
}
if (START === 'reader') {
  // Opens the PDF reader on the fixture URL directly (what the toolbar click does for a PDF tab).
  log.push('[probe] reader ' + await evaluate(control, async (url) => {
    await browser.tabs.update((await browser.tabs.query({})).reduce((a, b) => (b.id > a.id ? b : a)).id, {
      url: browser.runtime.getURL('pdf.html') + '?src=' + encodeURIComponent(url),
    });
    return 'opened';
  }, `http://127.0.0.1:${httpPort}/${FIXTURE}`));
}
if (START === 'hook') {
  // Fake/test-hook builds: the background runs its real activateTab on the tab (toolbar-click path).
  log.push('[probe] hook ' + await evaluate(control, async (url) => {
    const tabs = await browser.tabs.query({});
    // Without host permissions tab.url is hidden; the article tab is the newest one.
    const tab = tabs.find((t) => t.url === url) ?? tabs.reduce((a, b) => (b.id > a.id ? b : a));
    await browser.runtime.sendMessage({ channel: 'read-aloud:test-activate', tabId: tab.id });
    return `activated ${tab.id}`;
  }, `http://127.0.0.1:${httpPort}/${FIXTURE}`));
}
if (START === 'inject') log.push('[probe] start ' + await evaluate(control, async (url) => {
  const tab = (await browser.tabs.query({})).find((t) => t.url === url);
  if (tab === undefined) return 'tab not found';
  try {
    // What the action handler does: make sure the playback document exists, then inject.
    const bg = await browser.runtime.getBackgroundPage();
    if (!bg.document.getElementById('read-sparrow-playback')) {
      const frame = bg.document.createElement('iframe');
      frame.id = 'read-sparrow-playback';
      frame.src = browser.runtime.getURL('offscreen.html');
      bg.document.body.append(frame);
    }
    await browser.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    return `injected into ${tab.id} (${tab.url})`;
  } catch (error) {
    return `inject failed: ${error}`;
  }
}, `http://127.0.0.1:${httpPort}/${FIXTURE}`));

await new Promise((r) => setTimeout(r, 4000));
const clicks = option('click', '');
if (clicks) {
  for (const point of clicks.split(';')) {
    if (point.startsWith('wait:')) {
      await new Promise((r) => setTimeout(r, Number(point.slice(5))));
      continue;
    }
    const [x, y] = point.split(',').map(Number);
    await send('input.performActions', { context: article, actions: [{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerMove', x, y }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
    log.push(`[probe] clicked ${x},${y}`);
    await new Promise((r) => setTimeout(r, 1500));
  }
}
await new Promise((r) => setTimeout(r, WAIT));
const shot = option('shot', '');
if (shot) {
  const { data } = await send('browsingContext.captureScreenshot', { context: article });
  await writeFile(shot, Buffer.from(data, 'base64'));
}
log.push('[probe] bg ' + await evaluate(control, async () => {
  const bg = await browser.runtime.getBackgroundPage();
  const frame = bg?.document.getElementById('read-sparrow-playback');
  return JSON.stringify({ frame: frame !== null && frame !== undefined, frameIsolated: frame?.contentWindow?.crossOriginIsolated });
}));
if (args.includes('--control')) {
  for (const action of ['modelStatus', 'modelInventory', 'systemInfo']) {
    log.push(`[probe] control ${action} ` + String(await evaluate(control, async (a) => JSON.stringify(await browser.runtime.sendMessage({ channel: 'read-aloud:control', action: a })), action)).slice(0, 300));
  }
}
if (args.includes('--download')) {
  await evaluate(control, () => { window.__dl = []; browser.runtime.onMessage.addListener((m) => { if (m?.channel === 'read-aloud:model-download') window.__dl.push(m); }); return true; });
  log.push('[probe] download ' + await evaluate(control, (variant) => browser.runtime.sendMessage({ channel: 'read-aloud:control', action: 'downloadModel', variant }).then((r) => JSON.stringify(r)), option('variant', 'int8')));
  for (let i = 0; i < 400; i += 1) {
    await new Promise((r) => setTimeout(r, 2000));
    const status = await evaluate(control, async () => JSON.stringify(await browser.runtime.sendMessage({ channel: 'read-aloud:control', action: 'modelStatus' })));
    if (String(status).includes('"cached":true')) { log.push(`[probe] model cached after ${(i + 1) * 2}s`); break; }
    if (i === 3) log.push('[probe] broadcasts ' + String(await evaluate(control, () => JSON.stringify(window.__dl.slice(-5)))).slice(0, 800));
    if (i % 10 === 0) log.push(`[probe] t=${(i + 1) * 2}s inventory ` + String(await evaluate(control, async () => JSON.stringify((await browser.runtime.sendMessage({ channel: 'read-aloud:control', action: 'modelInventory' })).inventory?.activeDownload ?? null))).slice(0, 200) + ' estimate ' + String(await evaluate(control, async () => JSON.stringify(await navigator.storage.estimate()))));
  }
}
if (args.includes('--benchmark')) {
  const started = Date.now();
  log.push('[probe] benchmark ' + await evaluate(control, async () => JSON.stringify(await browser.runtime.sendMessage({ channel: 'read-aloud:control', action: 'benchmark' }))) + ` (${Date.now() - started} ms)`);
  log.push('[probe] system ' + await evaluate(control, async () => JSON.stringify(await browser.runtime.sendMessage({ channel: 'read-aloud:control', action: 'systemInfo' }))));
}
console.log(log.join('\n'));
await send('session.end').catch(() => {});
ff.kill();
server.close();
await new Promise((r) => setTimeout(r, 500));
await rm(work, { recursive: true, force: true });
process.exit(0);
