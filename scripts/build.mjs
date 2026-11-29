#!/usr/bin/env node
/**
 * Builds the unpacked extension into `dist/`.
 *
 *   npm run build          production bundle (real Kitten engine)
 *   npm run build:fake     same bundle with the deterministic fake engine (--fake --out=dist-fake)
 *   npm run build:real     real engine plus the e2e observability hook (--test-hook --out=dist-test)
 *   npm run watch          rebuild on change
 *   npm run build:firefox  the Firefox build (--browser=firefox --out=dist-firefox)
 *
 * One source tree, one manifest template (static/manifest.json, written for Chrome). For Firefox
 * the manifest is derived at build time (`firefoxManifest`): an event-page background instead of
 * the service worker, no `offscreen` permission and no Chrome-only keys, plus the Gecko settings.
 * `__BROWSER__` is folded at compile time so each bundle contains only its browser's branches.
 *
 * `__FAKE_ENGINE__` and `__TEST_HOOK__` are compile-time booleans; the engine worker picks
 * FakeEngine or KittenEngine from the first and the unused branch is eliminated. The test hook
 * (content-script `window.__readAloudTest` plus synthesis stats) is never part of a normal build.
 */

import * as esbuild from 'esbuild';
import { writeLicenseFiles, writeMarkdown } from './licenses.mjs';
import { firefoxManifest } from './manifest.mjs';
import { copyFile, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Build switches come as flags (`--fake`, `--test-hook`, `--out=dist-x`) so the npm scripts work in
// every shell, Windows cmd included. The env variables still work for local use.
const flag = (name) => process.argv.includes(`--${name}`);
const OUT_ARG = process.argv.find((arg) => arg.startsWith('--out='))?.slice('--out='.length);
const BROWSER_ARG = process.argv.find((arg) => arg.startsWith('--browser='))?.slice('--browser='.length);
const BROWSER = BROWSER_ARG ?? process.env.BROWSER ?? 'chrome';
if (BROWSER !== 'chrome' && BROWSER !== 'firefox') throw new Error(`Unknown --browser=${BROWSER} (chrome or firefox)`);
const OUT_NAME = OUT_ARG ?? process.env.OUT_DIR ?? (BROWSER === 'firefox' ? 'dist-firefox' : 'dist');
const DIST = join(ROOT, OUT_NAME);
// Refuse anything but a dist* folder directly inside the repo: this build
// deletes DIST recursively, and an empty or wrong OUT_DIR once resolved to ROOT.
if (!/^dist[\w-]*$/.test(OUT_NAME) || dirname(DIST) !== ROOT) {
  throw new Error(`Refusing to build into ${DIST}: OUT_DIR must be a dist* folder name inside the repo`);
}
const STATIC = join(ROOT, 'static');

const WATCH = process.argv.includes('--watch');
const LICENSES_MD = process.argv.includes('--licenses-md');
const FAKE_ENGINE = flag('fake') || process.env.FAKE_ENGINE === '1' || process.env.FAKE_ENGINE === 'true';
const TEST_HOOK = flag('test-hook') || process.env.TEST_HOOK === '1' || process.env.TEST_HOOK === 'true';
/**
 * ONNX Runtime Web files loaded at runtime by `onnxruntime-web/wasm` (CPU-only build, no WebGPU/JSEP).
 * The engine imports that entry with the `onnxruntime-web-use-extern-wasm` condition, so the JS
 * bundle does not inline the Emscripten factory; ORT requests these two names by URL derived from
 * `env.backends.onnx.wasm.wasmPaths` (the extension's own `ort/` folder):
 *   - the `.mjs` Emscripten factory (also bootstraps pthread workers),
 *   - the `.wasm` binary.
 * They are copied from the same package as the JS so version skew is impossible.
 */
const ORT_DIR = join(ROOT, 'node_modules', 'onnxruntime-web', 'dist');
const ORT_FILES = ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];

const SHARED = {
  bundle: true,
  target: BROWSER === 'firefox' ? 'firefox140' : 'chrome126',
  platform: 'browser',
  define: {
    __FAKE_ENGINE__: FAKE_ENGINE ? 'true' : 'false',
    __TEST_HOOK__: TEST_HOOK ? 'true' : 'false',
    __BROWSER__: JSON.stringify(BROWSER),
  },
  // Fold the `__FAKE_ENGINE__` / `__TEST_HOOK__` branches so a normal build contains no test-only
  // code (e.g. the content script's e2e hook) and the fake build contains no ONNX Runtime.
  minifySyntax: true,
  logLevel: 'warning',
  // Resolve `onnxruntime-web/wasm` to the build that loads its WASM factory from `wasmPaths`.
  conditions: ['onnxruntime-web-use-extern-wasm'],
  // Keep license comments (Apache-2.0 attribution) in the bundled output.
  legalComments: 'eof',
};

/**
 * Code CDNs. MV3 forbids remotely hosted code, and the Chrome Web Store review scans bundles for
 * these hosts. Nothing here is ever fetched (all JS and WASM ship in the package), but a URL left
 * in a library default is exactly what a reviewer flags, so the build
 * refuses to produce a bundle containing any of these hosts.
 */
const FORBIDDEN_CODE_HOSTS = [
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'esm.sh',
  'cdn.skypack.dev',
  'ajax.googleapis.com',
];

async function listFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries.map((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? listFiles(path) : [path];
    }),
  );
  return files.flat();
}

async function assertNoRemoteCodeHosts() {
  const files = (await listFiles(DIST)).filter((file) => /\.(m?js|html)$/.test(file));
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    for (const host of FORBIDDEN_CODE_HOSTS) {
      if (text.includes(host)) {
        throw new Error(`${file.slice(DIST.length + 1)} contains a code CDN host (${host}); MV3 bundles must not reference remote code`);
      }
    }
  }
}

const BUILDS = [
  {
    entry: 'src/background/index.ts',
    outfile: 'background.js',
    format: 'esm',
  },
  {
    entry: 'src/content/index.ts',
    outfile: 'content.js',
    format: 'iife',
  },
  {
    entry: 'src/offscreen/index.ts',
    outfile: 'offscreen.js',
    format: 'esm',
  },
  {
    entry: 'src/engine/worker.ts',
    outfile: 'engine-worker.js',
    format: 'esm',
  },
  {
    entry: 'src/options/index.ts',
    outfile: 'options.js',
    format: 'esm',
  },
  {
    entry: 'src/popup/index.ts',
    outfile: 'popup.js',
    format: 'esm',
  },
  {
    entry: 'src/welcome/index.ts',
    outfile: 'welcome.js',
    format: 'esm',
  },
  {
    entry: 'src/pdf/index.ts',
    outfile: 'pdf.js',
    format: 'esm',
  },
];

/**
 * pdf.js for the PDF reader page: the published minified builds, unmodified (AMO compares
 * third-party code with the release). The page bundle imports `pdfjs-dist` (aliased to the .min
 * build); the worker file is copied as is and loaded from the extension origin.
 */
const PDFJS_DIR = join(ROOT, 'node_modules', 'pdfjs-dist', 'build');
const PDFJS_ALIAS = { 'pdfjs-dist': join(PDFJS_DIR, 'pdf.min.mjs') };
const PDFJS_WORKER = 'pdf.worker.min.mjs';

const EXPECTED_PERMISSIONS = ['activeTab', 'contextMenus', 'scripting', 'offscreen', 'storage', 'unlimitedStorage'];

async function checkManifest() {
  const path = join(STATIC, 'manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));

  if (manifest.manifest_version !== 3) throw new Error('manifest.json must be Manifest V3');
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  if (manifest.version !== pkg.version) {
    throw new Error(`manifest.json version ${manifest.version} must match package.json version ${pkg.version}`);
  }
  if (manifest.background?.type !== 'module') {
    throw new Error('manifest.json background.service_worker must have "type": "module"');
  }
  // 126: URL.parse, used by pdf.js 6 in the PDF reader.
  if (manifest.minimum_chrome_version !== '126') {
    throw new Error('manifest.json minimum_chrome_version must be "126"');
  }
  if ('host_permissions' in manifest) {
    throw new Error('manifest.json must not declare host_permissions');
  }
  // Optional, per-site (or local files, Chrome only; the Firefox manifest drops it), granted only by
  // a click in the PDF reader (PERMISSIONS.md).
  if (JSON.stringify(manifest.optional_host_permissions) !== JSON.stringify(['http://*/*', 'https://*/*', 'file:///*'])) {
    throw new Error('manifest.json optional_host_permissions must be exactly http://*/*, https://*/* and file:///*');
  }
  // ORT's WASM thread pool needs SharedArrayBuffer, i.e. cross-origin isolation of the offscreen
  // document (and therefore of its engine worker). Losing these keys silently makes WASM
  // single-threaded and several times slower than real time, so the build enforces them.
  if (manifest.cross_origin_embedder_policy?.value !== 'require-corp') {
    throw new Error('manifest.json cross_origin_embedder_policy must be { "value": "require-corp" }');
  }
  if (manifest.cross_origin_opener_policy?.value !== 'same-origin') {
    throw new Error('manifest.json cross_origin_opener_policy must be { "value": "same-origin" }');
  }
  if ('default_popup' in (manifest.action ?? {})) {
    throw new Error('manifest.json action must not declare default_popup (set dynamically)');
  }
  const permissions = [...(manifest.permissions ?? [])].sort();
  const expected = [...EXPECTED_PERMISSIONS].sort();
  if (JSON.stringify(permissions) !== JSON.stringify(expected)) {
    throw new Error(
      `manifest.json permissions must be exactly ${EXPECTED_PERMISSIONS.join(', ')} (got ${permissions.join(', ') || 'none'})`,
    );
  }
  if (!manifest.commands?.['toggle-reading']) {
    throw new Error('manifest.json must declare the toggle-reading command');
  }
  for (const icon of Object.values(manifest.icons ?? {})) {
    if (!existsSync(join(STATIC, icon))) {
      throw new Error(`Missing icon ${icon} — run npm run icons`);
    }
  }
  for (const page of ['offscreen.html', 'popup.html', 'options.html', 'welcome.html', 'pdf.html']) {
    if (!existsSync(join(STATIC, page))) throw new Error(`Missing static page ${page}`);
  }
}

async function writeManifest() {
  if (BROWSER !== 'firefox') return;
  const chrome = JSON.parse(await readFile(join(STATIC, 'manifest.json'), 'utf8'));
  await writeFile(join(DIST, 'manifest.json'), `${JSON.stringify(firefoxManifest(chrome), null, 2)}\n`);
}

async function copyStatic() {
  await cp(STATIC, DIST, { recursive: true });
  await writeManifest();
  // GPL-3.0: the license text travels with every copy of the extension.
  await copyFile(join(ROOT, 'LICENSE'), join(DIST, 'LICENSE.txt'));
}

/**
 * pdf.js assets the reader loads from the extension (never from the network): the worker, the
 * standard fonts (for PDFs that don't embed Helvetica/Times/…), the WebAssembly image decoders
 * (JPEG 2000, JBIG2) and color-management module, the ICC profile, and the text-layer rules of
 * pdf_viewer.css. The QuickJS scripting engine and the non-WASM decoder fallbacks are left out.
 */
const PDFJS_ROOT = join(ROOT, 'node_modules', 'pdfjs-dist');
const PDFJS_ASSET_DIRS = {
  standard_fonts: (name) => /\.(pfb|ttf)$|^LICENSE/.test(name),
  wasm: (name) => /^(openjpeg|jbig2|qcms_bg)\.wasm$|^LICENSE_(OPENJPEG|JBIG2|QCMS|PDFJS_OPENJPEG|PDFJS_JBIG2|PDFJS_QCMS)$/.test(name),
  iccs: () => true,
};

/**
 * The first `.textLayer { … }` block and the `[data-main-rotation]` rules of pdf_viewer.css, verbatim.
 * The rest of that file styles pdf.js's full viewer UI, which the reader does not use.
 */
function extractTextLayerCss(css) {
  const blocks = [];
  const take = (start) => {
    let depth = 0;
    for (let index = css.indexOf('{', start); index < css.length; index += 1) {
      if (css[index] === '{') depth += 1;
      else if (css[index] === '}' && (depth -= 1) === 0) return css.slice(start, index + 1);
    }
    throw new Error('Unbalanced braces in pdf_viewer.css');
  };
  // The first .textLayer block is the layer itself; later ones style the annotation editor.
  const layer = /^\.textLayer \{/m.exec(css);
  if (layer === null) throw new Error('pdf_viewer.css has no .textLayer rule; check the pdfjs-dist version');
  blocks.push(take(layer.index));
  for (const match of css.matchAll(/^\[data-main-rotation="\d+"\] \{/gm)) blocks.push(take(match.index));
  return blocks.join('\n\n');
}

async function copyPdfAssets() {
  const target = join(DIST, 'pdfjs');
  await mkdir(target, { recursive: true });
  await copyFile(join(PDFJS_DIR, PDFJS_WORKER), join(target, PDFJS_WORKER));
  for (const [dir, keep] of Object.entries(PDFJS_ASSET_DIRS)) {
    await mkdir(join(target, dir), { recursive: true });
    for (const name of await readdir(join(PDFJS_ROOT, dir))) {
      if (keep(name)) await copyFile(join(PDFJS_ROOT, dir, name), join(target, dir, name));
    }
  }
  const viewerCss = await readFile(join(PDFJS_ROOT, 'web', 'pdf_viewer.css'), 'utf8');
  const license = viewerCss.slice(0, viewerCss.indexOf('*/') + 2);
  await writeFile(
    join(target, 'text_layer.css'),
    `${license}\n\n/* Text-layer rules from pdfjs-dist/web/pdf_viewer.css, unmodified. */\n\n${extractTextLayerCss(viewerCss)}\n`,
  );
}

async function copyOrt() {
  const target = join(DIST, 'ort');
  await mkdir(target, { recursive: true });
  for (const file of ORT_FILES) {
    const source = join(ORT_DIR, file);
    if (!existsSync(source)) {
      throw new Error(
        `Missing ONNX Runtime asset ${file} in onnxruntime-web. ` +
          'Run npm install, or update ORT_FILES in scripts/build.mjs if the package changed.',
      );
    }
    await copyFile(source, join(target, file));
  }
}

/** Serializes asset copies so concurrent watch rebuilds cannot race on the same files. */
let copyQueue = Promise.resolve();
function scheduleCopy() {
  copyQueue = copyQueue.then(async () => {
    await copyStatic();
    await copyOrt();
    await copyPdfAssets();
  });
  return copyQueue;
}

/** In watch mode, refreshes static assets after each successful rebuild. */
function copyAssetsPlugin() {
  return {
    name: 'copy-assets',
    setup(build) {
      build.onEnd((result) => {
        if (!WATCH) return;
        if (result.errors.length > 0) return;
        void scheduleCopy();
      });
    },
  };
}

function buildOptions(entry, outfile, format) {
  return {
    ...SHARED,
    entryPoints: [join(ROOT, entry)],
    outfile: join(DIST, outfile),
    format,
    // ESM pages and the module worker must not be split into chunks: Chrome loads one file per
    // manifest entry, and the worker URL is fixed.
    splitting: false,
    sourcemap: WATCH ? 'inline' : false,
    metafile: !WATCH,
    alias: PDFJS_ALIAS,
    plugins: [copyAssetsPlugin()],
  };
}

async function summarize() {
  const files = ['manifest.json', 'background.js', 'content.js', 'offscreen.html', 'offscreen.js', 'engine-worker.js', 'popup.html', 'options.html', 'pdf.html', 'pdf.js', `pdfjs/${PDFJS_WORKER}`, 'pdfjs/text_layer.css', 'pdfjs/wasm/openjpeg.wasm', 'pdfjs/standard_fonts/FoxitSerif.pfb', 'pdfjs/iccs/CGATS001Compat-v2-micro.icc'];
  for (const file of files) {
    try {
      const info = await stat(join(DIST, file));
      console.log(`  dist/${file.padEnd(18)} ${(info.size / 1024).toFixed(1)} kB`);
    } catch {
      throw new Error(`Build did not produce dist/${file}`);
    }
  }
  const ort = await stat(join(DIST, 'ort', ORT_FILES[1]));
  console.log(`  dist/ort/${ORT_FILES[1].padEnd(14)} ${(ort.size / 1024 / 1024).toFixed(1)} MB`);
}

async function main() {
  const engine = FAKE_ENGINE ? 'FAKE engine' : TEST_HOOK ? 'Kitten engine + test hook' : 'Kitten engine';
  const mode = `${BROWSER}, ${engine}`;
  console.log(`${WATCH ? 'Watching' : 'Building'} Read Sparrow (${mode})${WATCH ? '' : ` → ${DIST}`}`);

  await checkManifest();
  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });

  if (WATCH) {
    const contexts = await Promise.all(
      BUILDS.map(({ entry, outfile, format }) => esbuild.context(buildOptions(entry, outfile, format))),
    );
    await Promise.all(contexts.map((context) => context.watch()));
    // Initial asset copy; the plugin repeats it after each successful rebuild.
    await scheduleCopy();
    console.log('Watching for changes…');
    return;
  }

  const results = await Promise.all(
    BUILDS.map(({ entry, outfile, format }) => esbuild.build(buildOptions(entry, outfile, format))),
  );
  await copyStatic();
  await copyOrt();
  await copyPdfAssets();
  // License notices for exactly the npm packages that ended up in the bundles.
  const packages = new Set();
  for (const result of results) {
    for (const input of Object.keys(result.metafile?.inputs ?? {})) {
      const match = input.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//);
      if (match) packages.add(match[1]);
    }
  }
  const manifest = JSON.parse(await readFile(join(STATIC, 'manifest.json'), 'utf8'));
  await writeLicenseFiles(ROOT, DIST, packages, manifest.short_name ?? manifest.name);
  if (LICENSES_MD) await writeMarkdown(ROOT, packages);
  await assertNoRemoteCodeHosts();
  if (!FAKE_ENGINE) await assertOrtRuntimeBundled();
  await summarize();
}

/**
 * The worker must contain ONNX Runtime Web's WASM backend, which loads `ort/<factory>.mjs` by name.
 * Resolving `onnxruntime-web/wasm` to anything else (e.g. onnxruntime-common through a tsconfig
 * `paths` entry, which esbuild honours) still bundles and typechecks but fails at runtime with
 * "[wasm] backend not found".
 */
async function assertOrtRuntimeBundled() {
  const worker = await readFile(join(DIST, 'engine-worker.js'), 'utf8');
  if (!worker.includes(ORT_FILES[0])) {
    throw new Error(`dist/engine-worker.js does not reference ${ORT_FILES[0]}: the ONNX Runtime WASM backend is missing.`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
