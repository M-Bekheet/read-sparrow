/* global chrome */
// Temporary probe (not committed): clean Chromium profile, developer mode on (so chrome://extensions
// collects errors), unpacked build, then a real reading flow on an http page. Dumps every error.
import { chromium } from '@playwright/test';
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const SRC = resolve(process.argv[2] ?? 'dist');
const DIST = join(await mkdtemp(join(tmpdir(), 'rs-ext-')), 'ext');
await cp(SRC, DIST, { recursive: true });
// Automation cannot click the toolbar action (activeTab). Grant <all_urls> to this probe copy only.
const m = JSON.parse(await readFile(join(DIST, 'manifest.json'), 'utf8'));
if (process.env.NO_HOSTS !== '1') m.host_permissions = ['<all_urls>'];
await writeFile(join(DIST, 'manifest.json'), JSON.stringify(m));
const fixtures = resolve(import.meta.dirname, '..', 'e2e', 'fixtures');
const server = createServer(async (req, res) => {
  try { const body = await readFile(join(fixtures, req.url.slice(1) || 'article.html')); res.writeHead(200, { 'content-type': req.url.endsWith('.pdf') ? 'application/pdf' : 'text/html' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
}).listen(0);
const port = server.address().port;
const dir = await mkdtemp(join(tmpdir(), 'rs-baseline-'));
import('node:fs').then(()=>0);
await (await import('node:fs/promises')).mkdir(join(dir,'Default'),{recursive:true});
await writeFile(join(dir,'Default','Preferences'), JSON.stringify({extensions:{ui:{developer_mode:true}}}));
const headless = process.env.HEADED !== '1';
const ctx = await chromium.launchPersistentContext(dir, { channel: process.env.CHANNEL ?? 'chromium', headless, args: ['--disable-features=DisableLoadExtensionCommandLineSwitch', `--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`] });
const log = [];
const watch = (p, label) => { p.on('console', m => { if (['error','warning'].includes(m.type())) log.push(`[${label}] console.${m.type()}: ${m.text()}`); });
  p.on('pageerror', e => log.push(`[${label}] pageerror: ${e.message}`)); };
const ext = await ctx.newPage();
await ext.goto('chrome://extensions');
await ext.evaluate(() => new Promise(r => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, r)));
let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
const id = new URL(sw.url()).host;
if (process.env.RELOAD) { await ext.waitForTimeout(1500); log.push('[probe] pages before reload: ' + ctx.pages().map(p=>p.url()).join(' | ')); await ext.evaluate((id) => new Promise(r => chrome.developerPrivate.reload(id, { failQuietly: true }, r)), id); await ext.waitForTimeout(1500); }
sw = ctx.serviceWorkers().find(w => w.url().includes(id));
sw.on('console', m => { if (['error','warning'].includes(m.type())) log.push(`[sw] console.${m.type()}: ${m.text()}`); });
ctx.on('page', p => watch(p, 'auto:' + p.url().slice(0, 80)));
for (const page of ['popup.html', 'options.html', 'welcome.html']) {
  const p = await ctx.newPage(); watch(p, page); await p.goto(`chrome-extension://${id}/${page}`); await p.waitForTimeout(2000); await p.close();
}
const page = await ctx.newPage(); watch(page, 'article');
await page.goto(`http://127.0.0.1:${port}/${process.env.FIXTURE ?? 'article.html'}`);
let res;
if (process.env.START === 'hook') {
  // Fake/test-hook builds: the background runs its real activateTab on the tab (toolbar-click path).
  const control = await ctx.newPage();
  await control.goto(`chrome-extension://${id}/options.html#probe`);
  res = await control.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
    if (!tab) return 'tab not found';
    await chrome.runtime.sendMessage({ channel: 'read-aloud:test-activate', tabId: tab.id });
    return 'activated ' + tab.id;
  }, `http://127.0.0.1:${port}/${process.env.FIXTURE ?? 'article.html'}`);
} else {
  res = await sw.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    try {
      if ((await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length === 0)
        await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['WORKERS', 'AUDIO_PLAYBACK'], justification: 'probe' });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      return 'injected into ' + tab.id + ' url=' + tab.url;
    } catch (e) { return 'inject failed: ' + e; }
  }, `http://127.0.0.1:${port}/*`);
}
log.push('[probe] ' + res);
await page.waitForTimeout(6000);
if (process.env.CLICK) {
  for (const step of process.env.CLICK.split(';')) {
    if (step.startsWith('wait:')) { await page.waitForTimeout(Number(step.slice(5))); continue; }
    const [x, y] = step.split(',').map(Number);
    await page.mouse.click(x, y);
    log.push('[probe] clicked ' + step);
    await page.waitForTimeout(1500);
  }
}
await page.waitForTimeout(Number(process.env.WAIT ?? 0));
const info = await ext.evaluate((id) => new Promise(r => chrome.developerPrivate.getExtensionInfo(id, r)), id);
console.log(JSON.stringify({ id, installWarnings: info.installWarnings, manifestErrors: info.manifestErrors?.map(e => e.message), runtimeErrors: info.runtimeErrors?.map(e => `${e.message} @ ${e.source}:${e.lineNumber} (ctx ${e.contextUrl})`), runtimeWarnings: info.runtimeWarnings }, null, 2));
console.log(log.join('\n') || '(no console errors)');
if (process.env.SHOT) { const shotPage = ctx.pages().find((p) => p.url().includes('pdf.html')) ?? page; await shotPage.screenshot({ path: process.env.SHOT }); log.push('[probe] screenshot of ' + shotPage.url().slice(0, 120)); }
log.push('[probe] pages at end: ' + ctx.pages().map(p=>p.url()).join(' | '));
for (const p of ctx.pages()) if (p.url().includes('welcome')) log.push('[probe] welcome chrome.runtime=' + await p.evaluate(() => typeof chrome.runtime + ' id=' + chrome.runtime?.id));
console.log(log.slice(-4).join('\n'));
await ctx.close(); server.close(); await rm(dir, { recursive: true, force: true });
