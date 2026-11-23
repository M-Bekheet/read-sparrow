/**
 * Builds the Chrome Web Store zip: a clean production build of dist/ (real engine, no test hooks,
 * no source maps), a few release assertions, then release/<name>-<version>.zip.
 */

import { execFileSync } from 'node:child_process';
import { readFile, readdir, mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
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
  execFileSync('node', [join(ROOT, 'scripts', 'build.mjs')], { stdio: 'inherit', env });

  const manifest = JSON.parse(await readFile(join(DIST, 'manifest.json'), 'utf8'));
  const files = await listFiles(DIST);
  const relative = files.map((file) => file.slice(DIST.length + 1));
  // PERMISSIONS.md justifies exactly these; a new permission must be documented before it ships.
  const EXPECTED_PERMISSIONS = ['activeTab', 'offscreen', 'scripting', 'storage', 'unlimitedStorage'];
  const permissions = [...(manifest.permissions ?? [])].sort();
  if (JSON.stringify(permissions) !== JSON.stringify(EXPECTED_PERMISSIONS)) {
    throw new Error(`Refusing to package: permissions ${permissions.join(', ')} differ from PERMISSIONS.md`);
  }
  if ((manifest.host_permissions ?? []).length > 0 || (manifest.optional_host_permissions ?? []).length > 0) {
    throw new Error('Refusing to package: host permissions are not allowed (activeTab only)');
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
  // -X: no extra file attributes, so the zip only depends on the file contents.
  execFileSync('zip', ['-q', '-r', '-X', zipPath, '.'], { cwd: DIST, stdio: 'inherit' });
  const size = (await stat(zipPath)).size;
  console.log(`\n${zipPath.slice(ROOT.length + 1)}  ${(size / 1024 / 1024).toFixed(1)} MB, ${relative.length} files`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
