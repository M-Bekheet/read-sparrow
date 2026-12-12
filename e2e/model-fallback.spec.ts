/**
 * Model download fallback in the real browser, with the production build (`dist/`, real
 * downloader) and no internet access:
 *
 *   - huggingface.co (and its CDN) does not resolve, like a network that blocks it;
 *   - raw.githubusercontent.com is mapped to a local HTTPS server that serves the files committed in
 *     the `models` git branch with the same headers the real host sends (Access-Control-Allow-Origin: *, byte
 *     ranges, Content-Range hidden from CORS readers).
 *
 * The local server cuts the first response for the English model after 5 MB, so the first attempt
 * runs out of sources. The test then checks the whole user path in the settings page: the backup
 * line appears (no error while the backup works), the error after both sources failed offers
 * Try again and Report a problem, and Try again resumes from the bytes already saved (a Range
 * request) and installs a pack that passes the pinned SHA-256 checks.
 *
 * Needs `npm run build` (the e2e script builds it) and `openssl` for the test certificate.
 */

import { expect, test, chromium, type BrowserContext } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(HERE, '..', 'dist');
const PREFIX = '/M-Bekheet/read-sparrow/models/kitten-2-nano-0843ae6/';
const CUT_AFTER = 5 * 1024 * 1024;

interface Seen {
  path: string;
  range: string | null;
}

function certificate(dir: string): { key: Buffer; cert: Buffer } {
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=raw.githubusercontent.com',
    '-addext', 'subjectAltName=DNS:raw.githubusercontent.com',
    '-keyout', key, '-out', cert,
  ], { stdio: 'ignore' });
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

/** The backup copy lives on the orphan `models` branch; read it from the local clone. */
function modelsRef(): string {
  for (const ref of ['models', 'origin/models']) {
    try {
      execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: HERE, stdio: 'ignore' });
      return ref;
    } catch {
      // try the next ref
    }
  }
  throw new Error('Neither the `models` nor the `origin/models` branch exists; fetch it first.');
}

/** Serves the `models` branch like raw.githubusercontent.com, cutting the first English model response. */
function rawHost(tls: { key: Buffer; cert: Buffer }, seen: Seen[]): Server {
  let cut = false;
  const ref = modelsRef();
  return createServer(tls, (req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'https://raw.githubusercontent.com').pathname;
      const range = req.headers.range ?? null;
      seen.push({ path, range });
      const headers: Record<string, string> = {
        'access-control-allow-origin': '*',
        'accept-ranges': 'bytes',
        'content-type': 'application/octet-stream',
      };
      if (!path.startsWith(PREFIX)) {
        res.writeHead(404, headers);
        res.end();
        return;
      }
      let bytes: Buffer;
      try {
        bytes = execFileSync('git', ['show', `${ref}:kitten-2-nano-0843ae6/${path.slice(PREFIX.length)}`], {
          cwd: HERE,
          maxBuffer: 64 * 1024 * 1024,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
      } catch {
        res.writeHead(404, headers);
        res.end();
        return;
      }
      const start = Number(range?.match(/^bytes=(\d+)-$/)?.[1] ?? 0);
      const body = bytes.subarray(start);
      // Like the real host: Content-Range is sent but not exposed to CORS readers.
      if (start > 0) headers['content-range'] = `bytes ${start}-${bytes.length - 1}/${bytes.length}`;
      headers['content-length'] = String(body.length);
      res.writeHead(start > 0 ? 206 : 200, headers);
      if (!cut && path.endsWith('kitten_tts_2_nano_en.onnx')) {
        cut = true;
        res.write(body.subarray(0, CUT_AFTER), () => setTimeout(() => res.destroy(), 50));
        return;
      }
      res.end(body);
    })();
  });
}

test('the model comes from the GitHub copy when Hugging Face is unreachable; Try again resumes', async () => {
  test.setTimeout(180_000);
  await access(join(DIST, 'manifest.json')).catch(() => {
    throw new Error('Build the production extension first: npm run build');
  });
  const work = await mkdtemp(join(tmpdir(), 'rs-fallback-'));
  const seen: Seen[] = [];
  const server = rawHost(certificate(work), seen);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  let context: BrowserContext | null = null;
  try {
    context = await chromium.launchPersistentContext(join(work, 'profile'), {
      channel: 'chromium',
      headless: true,
      ignoreHTTPSErrors: true,
      args: [
        `--disable-extensions-except=${DIST}`,
        `--load-extension=${DIST}`,
        `--host-resolver-rules=MAP huggingface.co ~NOTFOUND, MAP *.huggingface.co ~NOTFOUND, MAP *.hf.co ~NOTFOUND, MAP raw.githubusercontent.com 127.0.0.1:${port}`,
        '--ignore-certificate-errors',
        '--mute-audio',
      ],
    });
    let [worker] = context.serviceWorkers();
    if (worker === undefined) worker = await context.waitForEvent('serviceworker', { timeout: 30_000 });
    const extensionId = new URL(worker.url()).host;

    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html#models`);
    const status = page.locator('#models-panel .download-status');
    await expect(status).toContainText('not downloaded yet');
    // Every status line the panel shows, in order (progress lines change too fast to poll).
    await page.evaluate(() => {
      const node = document.querySelector('#models-panel .download-status');
      const texts: string[] = [];
      (window as unknown as { __statusTexts: string[] }).__statusTexts = texts;
      if (node !== null) new MutationObserver(() => texts.push(node.textContent ?? '')).observe(node, { childList: true, characterData: true, subtree: true });
    });

    await page.locator('[data-role="download-primary"]').click();
    await expect(status).toContainText("Couldn't download the voice", { timeout: 60_000 });
    const firstAttempt = await page.evaluate(() => (window as unknown as { __statusTexts: string[] }).__statusTexts);
    const backupAt = firstAttempt.findIndex((text) => text.includes('Still downloading from a backup source'));
    const errorAt = firstAttempt.findIndex((text) => text.includes("Couldn't download the voice"));
    expect(backupAt, 'the backup line is shown while the backup downloads').toBeGreaterThanOrEqual(0);
    expect(backupAt, 'no error before the backup had its turn').toBeLessThan(errorAt);
    await expect(page.locator('[data-role="download-report"]')).toBeVisible();
    await expect(page.locator('[data-role="download-primary"]')).toHaveText('Try again');
    const enRequests = seen.filter((entry) => entry.path.endsWith('kitten_tts_2_nano_en.onnx'));
    expect(enRequests).toEqual([{ path: `${PREFIX}kitten_tts_2_nano_en.onnx`, range: null }]);

    await page.locator('[data-role="download-primary"]').click();
    await expect(status).toContainText('Kitten TTS 2 Nano is installed', { timeout: 120_000 });
    // The retry continued the English model from the saved bytes instead of starting over.
    const resumed = seen.filter((entry) => entry.path.endsWith('kitten_tts_2_nano_en.onnx')).at(-1);
    expect(resumed?.range).toMatch(/^bytes=\d+-$/);
    expect(Number(resumed?.range?.match(/\d+/)?.[0])).toBeGreaterThan(0);
    for (const file of ['voices_en.npz', 'kitten_tts_2_nano_es.onnx', 'voices_es.npz']) {
      expect(seen.some((entry) => entry.path === `${PREFIX}${file}`), `${file} came from the backup`).toBe(true);
    }

    const cached = await page.evaluate(async () => {
      const cache = await caches.open('read-sparrow-models-v2');
      return (await cache.keys()).map((request) => request.url).sort();
    });
    // Cached under the canonical pinned-revision URLs, whichever host served the bytes.
    expect(cached).toEqual([
      'https://huggingface.co/KittenML/kitten-tts-2-nano/resolve/0843ae614780b04e4260c91b601e374c4b81250d/kitten_tts_2_nano_en.onnx',
      'https://huggingface.co/KittenML/kitten-tts-2-nano/resolve/0843ae614780b04e4260c91b601e374c4b81250d/kitten_tts_2_nano_es.onnx',
      'https://huggingface.co/KittenML/kitten-tts-2-nano/resolve/0843ae614780b04e4260c91b601e374c4b81250d/voices_en.npz',
      'https://huggingface.co/KittenML/kitten-tts-2-nano/resolve/0843ae614780b04e4260c91b601e374c4b81250d/voices_es.npz',
    ]);
  } finally {
    await context?.close();
    server.close();
    await rm(work, { recursive: true, force: true });
  }
});
