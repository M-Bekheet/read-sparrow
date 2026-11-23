/**
 * Builds the Chrome Web Store zip: a clean production build of dist/ (real engine, no test hooks,
 * no source maps), a few release assertions, then release/<name>-<version>.zip.
 */

import { execFileSync } from 'node:child_process';
import { readFile, readdir, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { zipSync } from 'fflate';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const RELEASE = join(ROOT, 'release');

async function listFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? listFiles(join(dir, entry.name)) : [join(dir, entry.name)])),
  );
  return nested.flat();
}

async function main() {
  // Always package a fresh production build, never a leftover test build.
  // Remove the build switches rather than blanking them: an empty OUT_DIR once resolved to the repo root.
  const env = { ...process.env };
  for (const key of ['FAKE_ENGINE', 'TEST_HOOK', 'OUT_DIR', 'WASM_VARIANT']) delete env[key];
  execFileSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs')], { stdio: 'inherit', env });

  const manifest = JSON.parse(await readFile(join(DIST, 'manifest.json'), 'utf8'));
  const files = await listFiles(DIST);
  // Zip entries always use forward slashes, whatever the OS path separator is.
  const relative = files.map((file) => file.slice(DIST.length + 1).split(sep).join('/')).sort();
  // PERMISSIONS.md justifies exactly these; a new permission must be documented before it ships.
  const EXPECTED_PERMISSIONS = ['activeTab', 'offscreen', 'scripting', 'storage', 'unlimitedStorage'];
  const permissions = [...(manifest.permissions ?? [])].sort();
  if (JSON.stringify(permissions) !== JSON.stringify(EXPECTED_PERMISSIONS)) {
    throw new Error(`Refusing to package: permissions ${permissions.join(', ')} differ from PERMISSIONS.md`);
  }
  if ((manifest.host_permissions ?? []).length > 0) {
    throw new Error('Refusing to package: host permissions are not allowed (activeTab only)');
  }
  // The PDF reader asks for one site at a time, on a click; nothing is granted at install.
  if (JSON.stringify(manifest.optional_host_permissions ?? []) !== JSON.stringify(['http://*/*', 'https://*/*'])) {
    throw new Error('Refusing to package: optional_host_permissions differ from PERMISSIONS.md');
  }
  const forbidden = relative.filter((file) => /\.map$|\.DS_Store$/.test(file));
  if (forbidden.length > 0) throw new Error(`Refusing to package: ${forbidden.join(', ')}`);
  for (const required of ['manifest.json', 'background.js', 'content.js', 'engine-worker.js', 'LICENSE.txt', 'third-party-licenses.html']) {
    if (!relative.includes(required)) throw new Error(`dist/${required} is missing`);
  }
  const worker = await readFile(join(DIST, 'engine-worker.js'), 'utf8');
  if (worker.includes('__readAloudTest') || worker.includes('FakeEngine')) {
    throw new Error('dist/ contains test-only code; FAKE_ENGINE/TEST_HOOK builds must not be packaged');
  }

  await mkdir(RELEASE, { recursive: true });
  const slug = manifest.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const zipPath = join(RELEASE, `${slug}-${manifest.version}.zip`);
  await rm(zipPath, { force: true });
  // Zipped in Node (no `zip` binary on Windows). Sorted entries and a fixed timestamp make the zip
  // depend only on the file contents.
  const mtime = new Date('2026-01-01T00:00:00Z');
  const entries = {};
  for (const file of relative) {
    entries[file] = [await readFile(join(DIST, ...file.split('/'))), { mtime }];
  }
  await writeFile(zipPath, zipSync(entries, { level: 9 }));
  const size = (await stat(zipPath)).size;
  console.log(`\n${zipPath.slice(ROOT.length + 1)}  ${(size / 1024 / 1024).toFixed(1)} MB, ${relative.length} files`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
