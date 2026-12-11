import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM build helper without type declarations
import { FIREFOX_MIN_VERSION, GECKO_ID, firefoxManifest } from '../scripts/manifest.mjs';
// @ts-expect-error -- plain ESM build helper without type declarations
import { isModelData, sourceZipFiles } from '../scripts/source-files.mjs';

const chrome = JSON.parse(readFileSync(resolve(__dirname, '../static/manifest.json'), 'utf8'));
const firefox = firefoxManifest(chrome);

describe('per-browser manifests', () => {
  it('keeps the Chrome template untouched', () => {
    expect(chrome.background).toEqual({ service_worker: 'background.js', type: 'module' });
    expect(chrome.permissions).toContain('offscreen');
    expect(chrome.permissions).toContain('contextMenus');
    expect(chrome.browser_specific_settings).toBeUndefined();
  });

  it('gives Firefox an event page instead of the service worker', () => {
    expect(firefox.background).toEqual({ scripts: ['background.js'], type: 'module' });
  });

  it('drops Chrome-only permissions and keys for Firefox', () => {
    expect(firefox.permissions).toEqual(['activeTab', 'menus', 'scripting', 'storage', 'unlimitedStorage']);
    // Firefox's name for contextMenus; content scripts get menus.getTargetElement only with it.
    expect(firefox.permissions).not.toContain('contextMenus');
    for (const key of ['minimum_chrome_version', 'cross_origin_embedder_policy', 'cross_origin_opener_policy', 'options_page']) {
      expect(firefox[key], key).toBeUndefined();
    }
    expect(firefox.options_ui).toEqual({ page: chrome.options_page, open_in_tab: true });
  });

  it('declares the Gecko ID, minimum version and no data collection', () => {
    expect(firefox.browser_specific_settings.gecko).toEqual({
      id: GECKO_ID,
      strict_min_version: FIREFOX_MIN_VERSION,
      data_collection_permissions: { required: ['none'] },
    });
  });

  it('shares name, version, CSP, commands and icons', () => {
    for (const key of ['name', 'version', 'description', 'content_security_policy', 'commands', 'icons', 'action']) {
      expect(firefox[key], key).toEqual(chrome[key]);
    }
    expect(firefox.host_permissions).toBeUndefined();
  });

  it('asks for local files only in Chrome (Firefox extensions cannot read them)', () => {
    expect(chrome.optional_host_permissions).toEqual(['http://*/*', 'https://*/*', 'file:///*']);
    expect(firefox.optional_host_permissions).toEqual(['http://*/*', 'https://*/*']);
  });
});

describe('AMO source zip', () => {
  it('leaves out model data (which belongs on the `models` branch, never on main) and nothing else', () => {
    const tracked = [
      'AMO_SOURCE.md',
      'models/kitten-2-nano-0843ae6/kitten_tts_2_nano_en.onnx',
      'models/kitten-2-nano-0843ae6/voices_en.npz',
      'models/kitten-2-nano-0843ae6/LICENSE',
      'src/engine/download.ts',
      'static/manifest.json',
    ];
    expect(sourceZipFiles(tracked)).toEqual(['AMO_SOURCE.md', 'src/engine/download.ts', 'static/manifest.json']);
    expect(tracked.filter(isModelData)).toHaveLength(2);
  });
});
