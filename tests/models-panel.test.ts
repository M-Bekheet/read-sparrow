// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelVariant } from '../src/engine/download';
import type { ControlResponse, SystemInfo } from '../src/shared/control';

const state = vi.hoisted(() => ({
  local: { modelVariant: 'nano', modelDownloaded: false } as { modelVariant: ModelVariant; modelDownloaded: boolean },
  cached: { nano: false, mini: false } as Record<ModelVariant, boolean>,
  system: { isolated: true, cores: 8, threads: 6, memoryGb: 8 } as SystemInfo,
  writes: [] as Array<Record<string, unknown>>,
  requests: [] as string[],
}));

vi.mock('../src/shared/settings', () => ({
  getLocalSettings: async () => ({ ...state.local }),
  setLocalSettings: async (patch: Record<string, unknown>) => {
    state.writes.push(patch);
    Object.assign(state.local, patch);
    return { ...state.local };
  },
}));

vi.mock('../src/ui/control-client', () => ({
  availableBytes: async () => null,
  onModelDownload: () => () => {},
  requestControl: async (action: string): Promise<ControlResponse> => {
    state.requests.push(action);
    if (action === 'systemInfo') return { ok: true, system: state.system };
    if (action === 'modelInventory') {
      return {
        ok: true,
        inventory: {
          revision: '0843ae6',
          activeDownload: null,
          variants: [
            { variant: 'nano', bytes: 42_000_000, cached: state.cached.nano, onDisk: state.cached.nano ? 42_000_000 : 0, revision: '0843ae614780' },
            { variant: 'mini', bytes: 95_000_000, cached: state.cached.mini, onDisk: state.cached.mini ? 95_000_000 : 0, revision: '8e89ae2a718e' },
          ],
        },
      };
    }
    return { ok: true };
  },
}));

import { mountModelsPanel } from '../src/ui/models-panel';

function radios(root: HTMLElement): HTMLInputElement[] {
  return [...root.querySelectorAll<HTMLInputElement>('input[name="model-variant"]')];
}

describe('models panel', () => {
  let root: HTMLElement;

  beforeEach(() => {
    state.local = { modelVariant: 'nano', modelDownloaded: false };
    state.cached = { nano: false, mini: false };
    state.system = { isolated: true, cores: 8, threads: 6, memoryGb: 8 };
    state.writes = [];
    state.requests = [];
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(() => root.remove());

  it('Settings: shows both models, the recommendation, and selects the stored variant', async () => {
    const panel = mountModelsPanel(root, {});
    await panel.refresh();
    expect(state.requests).toEqual(expect.arrayContaining(['modelInventory', 'systemInfo']));
    expect(root.querySelector('[data-role="recommendation"]')?.textContent).toBe(
      'Recommended for your device (6 CPU threads, 8 GB memory): higher voice quality while staying fast.',
    );
    expect(radios(root).map((radio) => [radio.value, radio.checked])).toEqual([['nano', true], ['mini', false]]);
    const rows = [...root.querySelectorAll('.variant-row')];
    expect(rows[0]?.textContent).toContain('Fast & lightweight · ~42 MB · 14 voices (10 EN, 4 ES)');
    expect(rows[0]?.querySelector('.badge')).toBeNull();
    expect(rows[1]?.textContent).toContain('Higher voice quality · ~95 MB · 24 voices (11 EN, 13 ES)');
    expect(rows[1]?.querySelector('.badge')?.textContent).toBe('Recommended');
    expect(root.querySelector('[data-variant-action="download-nano"]')).not.toBeNull();
    expect(root.querySelector('[data-variant-action="download-mini"]')).not.toBeNull();
    expect(root.querySelector('[data-role="download-primary"]')?.textContent).toContain('Download');
    expect(root.querySelector('[data-role="revision"]')?.textContent).toContain('0843ae6');
    expect(root.querySelector('[data-role="revision"]')?.textContent).toContain('8e89ae2');
  });

  it('Settings: picking Mini saves it, notifies, and retargets the download box', async () => {
    const changed: ModelVariant[] = [];
    const panel = mountModelsPanel(root, { onVariantChange: (variant) => changed.push(variant) });
    await panel.refresh();
    const mini = radios(root)[1];
    mini!.checked = true;
    mini!.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(changed).toEqual(['mini']));
    expect(state.writes).toContainEqual({ modelVariant: 'mini' });
    expect(root.querySelector('.download-status')?.textContent).toContain('Kitten TTS 2 Mini');
    expect(root.querySelector('[data-role="download-primary"]')?.textContent).toBe('Download (95 MB)');
  });

  it('Settings: an installed model offers Redownload and a two-step Delete', async () => {
    state.cached.mini = true;
    state.local.modelVariant = 'mini';
    const panel = mountModelsPanel(root, {});
    await panel.refresh();
    expect(panel.isInstalled()).toBe(true);
    expect(root.querySelector('[data-variant-action="redownload-mini"]')).not.toBeNull();
    const remove = root.querySelector<HTMLButtonElement>('[data-variant-action="delete-mini"]');
    remove?.click();
    expect(remove?.textContent).toBe('Click again to delete');
    expect(state.requests).not.toContain('deleteVariant');
    expect(root.querySelector('.variant-row[data-variant="mini"]')?.textContent).toContain('Installed · 95 MB on disk');
  });

  it('Onboarding: pre-selects the recommendation while nothing is installed', async () => {
    const panel = mountModelsPanel(root, { compact: true });
    await panel.refresh();
    expect(radios(root).map((radio) => radio.checked)).toEqual([false, true]);
    expect(root.querySelector('[data-variant-action]')).toBeNull();
    // Nothing is saved until the user acts.
    expect(state.writes).toEqual([]);
    root.querySelector<HTMLButtonElement>('[data-role="download-primary"]')?.click();
    await vi.waitFor(() => expect(state.requests).toContain('downloadModel'));
    expect(state.writes).toContainEqual({ modelVariant: 'mini' });
  });

  it('Onboarding: keeps the stored choice once a model is installed, and reports any-installed', async () => {
    state.cached.nano = true;
    const calls: Array<[boolean, boolean]> = [];
    const panel = mountModelsPanel(root, { compact: true, onChange: (selected, any) => calls.push([selected, any]) });
    await panel.refresh();
    expect(radios(root).map((radio) => radio.checked)).toEqual([true, false]);
    expect(calls.at(-1)).toEqual([true, true]);
  });

  it('Onboarding: recommends nano on a single-threaded browser', async () => {
    state.system = { isolated: false, cores: 8, threads: 1, memoryGb: null };
    const panel = mountModelsPanel(root, { compact: true });
    await panel.refresh();
    expect(radios(root).map((radio) => radio.checked)).toEqual([true, false]);
    expect(root.querySelectorAll('.badge')).toHaveLength(1);
    expect(root.querySelector('.variant-row[data-variant="nano"] .badge')).not.toBeNull();
  });
});
