/**
 * Store packages, one command:  npm run package
 *
 *   release/read-sparrow-<version>-chrome.zip    Chrome Web Store upload (from a fresh dist/)
 *   release/read-sparrow-<version>-firefox.zip   AMO upload (from a fresh dist-firefox/)
 *   release/read-sparrow-<version>-source.zip    AMO source upload: every git-tracked file except
 *                                                 any model data (kept on the `models` branch, not main), so a reviewer
 *                                                 can rebuild the Firefox package exactly (see
 *                                                 AMO_SOURCE.md inside it)
 *
 * Each extension package is a clean production build (real engine, no test hooks, no source
 * maps) checked against the documented permissions; the Firefox one must also pass
 * `web-ext lint` with zero errors. `--browser=chrome|firefox` packages just one.
 */

import { execFileSync } from 'node:child_process';
import { readFile, readdir, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { zipSync } from 'fflate';
import { fileURLToPath } from 'node:url';
import { isModelData, sourceZipFiles } from './source-files.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE = join(ROOT, 'release');
const ONLY = process.argv.find((arg) => arg.startsWith('--browser='))?.slice('--browser='.length);
const TARGETS = ONLY === undefined ? ['chrome', 'firefox'] : [ONLY];

/** PERMISSIONS.md justifies exactly these; a new permission must be documented before it ships. */
const EXPECTED_PERMISSIONS = {
  chrome: ['activeTab', 'contextMenus', 'offscreen', 'scripting', 'storage', 'unlimitedStorage'],
  firefox: ['activeTab', 'menus', 'scripting', 'storage', 'unlimitedStorage'],
};
const EXPECTED_OPTIONAL_HOSTS = {
  chrome: ['http://*/*', 'https://*/*', 'file:///*'],
  firefox: ['http://*/*', 'https://*/*'],
};
const OUT_DIRS = { chrome: 'dist', firefox: 'dist-firefox' };
/** Zip entries get a fixed timestamp so a package depends only on the file contents. */
const MTIME = new Date('2026-01-01T00:00:00Z');

async function listFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? listFiles(join(dir, entry.name)) : [join(dir, entry.name)])),
  );
  return nested.flat();
}

async function zip(baseDir, relativeFiles, zipPath) {
  const entries = {};
  // Zip entries always use forward slashes, whatever the OS path separator is.
  for (const file of [...relativeFiles].sort()) {
    entries[file] = [await readFile(join(baseDir, ...file.split('/'))), { mtime: MTIME }];
  }
  await rm(zipPath, { force: true });
  await writeFile(zipPath, zipSync(entries, { level: 9 }));
  const size = (await stat(zipPath)).size;
  console.log(`${zipPath.slice(ROOT.length + 1)}  ${(size / 1024 / 1024).toFixed(1)} MB, ${relativeFiles.length} files`);
  return size;
}

function build(browser) {
  // Remove the build switches rather than blanking them: an empty OUT_DIR once resolved to the repo root.
  const env = { ...process.env };
  for (const key of ['FAKE_ENGINE', 'TEST_HOOK', 'OUT_DIR', 'WASM_VARIANT', 'BROWSER']) delete env[key];
  execFileSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs'), `--browser=${browser}`], { stdio: 'inherit', env });
}

function lintFirefox(dist) {
  const bin = join(ROOT, 'node_modules', 'web-ext', 'bin', 'web-ext.js');
  let output;
  try {
    output = execFileSync(process.execPath, [bin, 'lint', '--source-dir', dist, '--output', 'json', '--no-config-discovery'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    // web-ext exits non-zero when there are errors; the JSON report is still on stdout.
    output = error.stdout;
  }
  const report = JSON.parse(output);
  console.log(`web-ext lint: ${report.summary.errors} errors, ${report.summary.warnings} warnings (see AMO_SOURCE.md for the known third-party ones)`);
  if (report.summary.errors > 0) {
    for (const message of report.errors) console.error(`  ${message.code}: ${message.message} ${message.file ?? ''}`);
    throw new Error('Refusing to package: web-ext lint reported errors');
  }
}

async function packageBrowser(browser, version) {
  build(browser);
  const dist = join(ROOT, OUT_DIRS[browser]);
  const manifest = JSON.parse(await readFile(join(dist, 'manifest.json'), 'utf8'));
  const relative = (await listFiles(dist)).map((file) => file.slice(dist.length + 1).split(sep).join('/'));

  const permissions = [...(manifest.permissions ?? [])].sort();
  if (JSON.stringify(permissions) !== JSON.stringify(EXPECTED_PERMISSIONS[browser])) {
    throw new Error(`Refusing to package ${browser}: permissions ${permissions.join(', ')} differ from PERMISSIONS.md`);
  }
  if ((manifest.host_permissions ?? []).length > 0) {
    throw new Error('Refusing to package: host permissions are not allowed (activeTab only)');
  }
  // The PDF reader asks for one site (or, in Chrome, local files) at a time, on a click; nothing
  // is granted at install.
  if (JSON.stringify(manifest.optional_host_permissions ?? []) !== JSON.stringify(EXPECTED_OPTIONAL_HOSTS[browser])) {
    throw new Error(`Refusing to package ${browser}: optional_host_permissions differ from PERMISSIONS.md`);
  }
  if (browser === 'firefox' && JSON.stringify(manifest.browser_specific_settings?.gecko?.data_collection_permissions) !== '{"required":["none"]}') {
    throw new Error('Refusing to package firefox: data_collection_permissions must declare no data collection');
  }
  const forbidden = relative.filter((file) => /\.map$|\.DS_Store$/.test(file) || isModelData(file));
  if (forbidden.length > 0) throw new Error(`Refusing to package: ${forbidden.join(', ')}`);
  for (const required of ['manifest.json', 'background.js', 'content.js', 'engine-worker.js', 'pdf.js', 'LICENSE.txt', 'third-party-licenses.html']) {
    if (!relative.includes(required)) throw new Error(`${OUT_DIRS[browser]}/${required} is missing`);
  }
  const worker = await readFile(join(dist, 'engine-worker.js'), 'utf8');
  if (worker.includes('__readAloudTest') || worker.includes('FakeEngine')) {
    throw new Error('Build contains test-only code; FAKE_ENGINE/TEST_HOOK builds must not be packaged');
  }
  const background = await readFile(join(dist, 'background.js'), 'utf8');
  if (background.includes('read-aloud:test-activate')) throw new Error('Build contains the e2e activation hook');
  if (browser === 'firefox') lintFirefox(dist);

  const size = await zip(dist, relative, join(RELEASE, `read-sparrow-${version}-${browser}.zip`));
  // AMO rejects packages over 200 MB; the model is downloaded at runtime, so this is far off.
  if (size > 200 * 1024 * 1024) throw new Error('Package exceeds the 200 MB store limit');
}

async function packageSource(version) {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  const status = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim();
  if (status !== '') console.warn('warning: the working tree has uncommitted changes; the source zip contains the files as they are on disk');
  const files = sourceZipFiles(tracked);
  const model = files.filter(isModelData);
  if (model.length > 0) throw new Error(`Refusing to package source: model data tracked on this branch (it belongs on the models branch): ${model.join(', ')}`);
  await zip(ROOT, files, join(RELEASE, `read-sparrow-${version}-source.zip`));
}

async function main() {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  await mkdir(RELEASE, { recursive: true });
  for (const browser of TARGETS) {
    if (!(browser in OUT_DIRS)) throw new Error(`Unknown --browser=${browser}`);
    await packageBrowser(browser, pkg.version);
  }
  if (TARGETS.includes('firefox')) await packageSource(pkg.version);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
