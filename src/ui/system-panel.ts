/**
 * The "System check" panel (options page and onboarding): WebGPU, the backend the engine will use,
 * a ~5 s benchmark, and the troubleshooting backend override.
 */

import { isBenchmarkResult, isSystemInfoResult, type SystemInfo } from '../shared/control';
import { isBackendPreference, type BackendPreference } from '../shared/model-plan';
import { getLocalSettings, setLocalSettings } from '../shared/settings';
import {
  WEBGPU_HELP,
  adapterLabel,
  backendLabel,
  describeRtf,
  rtfVerdict,
  verdictText,
} from '../shared/system-check';
import { requestControl } from './control-client';
import { el } from './dom';

export interface SystemPanelOptions {
  /** Show the backend override and idle settings (options page only). */
  advanced?: boolean;
  announce?: (text: string, kind?: 'info' | 'error') => void;
  /** Called after settings that change the plan (backend), so the models panel can follow. */
  onPlanChange?: () => void;
}

export interface SystemPanel {
  refresh(): Promise<SystemInfo | null>;
  info(): SystemInfo | null;
}

const BACKEND_COPY: Record<BackendPreference, { title: string; detail: string }> = {
  auto: { title: 'Automatic', detail: 'WebGPU when it works, otherwise WASM.' },
  webgpu: { title: 'Always WebGPU', detail: 'For troubleshooting. Reading fails instead of switching to WASM.' },
  wasm: { title: 'Always WASM', detail: 'Uses the CPU only. Slower, but avoids GPU driver problems.' },
};

export function mountSystemPanel(root: HTMLElement, options: SystemPanelOptions = {}): SystemPanel {
  const announce = options.announce ?? (() => {});
  let system: SystemInfo | null = null;

  const facts = el('dl', { class: 'facts' });
  const help = el(
    'div',
    { class: 'callout', hidden: true, 'data-role': 'webgpu-help' },
    el('p', { class: 'callout-title', text: 'WebGPU is not available' }),
    el('ul', {}, ...WEBGPU_HELP.map((line) => el('li', { text: line }))),
  );
  const gpuRetry = el(
    'div',
    { class: 'callout', hidden: true, 'data-role': 'gpu-failed' },
    el('p', { text: 'WebGPU failed during reading earlier, so the extension switched to WASM.' }),
  );
  const retryButton = el('button', { type: 'button', class: 'button quiet', text: 'Try WebGPU again' });
  gpuRetry.append(retryButton);

  const benchmarkButton = el('button', { type: 'button', class: 'button', 'data-role': 'benchmark', text: 'Run speed test' });
  const benchmarkResult = el('div', { class: 'benchmark', 'aria-live': 'polite', hidden: true });
  const benchmarkHint = el('p', {
    class: 'hint',
    text: 'Takes about 5 seconds and loads the voice model. Nothing leaves this computer.',
  });

  root.append(facts, help, gpuRetry, el('div', { class: 'benchmark-row' }, benchmarkButton, benchmarkHint), benchmarkResult);

  const backendRadios = new Map<BackendPreference, HTMLInputElement>();
  if (options.advanced === true) {
    const fieldset = el('fieldset', { class: 'choices' }, el('legend', { class: 'field-label', text: 'Backend' }));
    for (const value of ['auto', 'webgpu', 'wasm'] as const) {
      const input = el('input', { type: 'radio', name: 'backend', value });
      backendRadios.set(value, input);
      fieldset.append(
        el(
          'label',
          { class: 'choice' },
          input,
          el(
            'span',
            { class: 'choice-body' },
            el('span', { class: 'choice-title', text: BACKEND_COPY[value].title }),
            el('span', { class: 'choice-detail', text: BACKEND_COPY[value].detail }),
          ),
        ),
      );
      input.addEventListener('change', () => {
        if (!input.checked || !isBackendPreference(input.value)) return;
        const backend = input.value;
        // An explicit choice also forgets a remembered GPU failure, so Automatic retries WebGPU.
        void setLocalSettings({ backend, gpuFailed: false }).then(async () => {
          announce(`Backend set to ${BACKEND_COPY[backend].title.toLowerCase()}.`);
          await refresh();
          options.onPlanChange?.();
        });
      });
    }
    root.append(fieldset);
  }

  retryButton.addEventListener('click', () => {
    void setLocalSettings({ gpuFailed: false }).then(async () => {
      announce('WebGPU will be tried again the next time you read.');
      await refresh();
      options.onPlanChange?.();
    });
  });

  benchmarkButton.addEventListener('click', () => {
    void (async () => {
      benchmarkButton.disabled = true;
      benchmarkButton.textContent = 'Testing…';
      benchmarkResult.hidden = false;
      benchmarkResult.replaceChildren(el('p', { class: 'hint', text: 'Loading the model and generating speech…' }));
      const response = await requestControl('benchmark', { timeoutMs: 180_000 });
      benchmarkButton.disabled = false;
      benchmarkButton.textContent = 'Run speed test again';
      if (!isBenchmarkResult(response)) {
        benchmarkResult.replaceChildren(
          el('p', { class: 'error-text', text: response.ok ? 'The speed test did not return a result.' : response.error }),
        );
        return;
      }
      const { rtf, device, dtype } = response.benchmark;
      const verdict = rtfVerdict(rtf);
      // The bar compares compute time against real time: the full width is 1 minute.
      const share = Math.min(1, Math.max(0.02, rtf));
      benchmarkResult.dataset['verdict'] = verdict;
      benchmarkResult.replaceChildren(
        el('p', { class: 'benchmark-figure', text: describeRtf(rtf) }),
        el(
          'div',
          { class: 'benchmark-bar', 'aria-hidden': 'true' },
          el('span', { class: 'benchmark-fill', style: `width: ${(share * 100).toFixed(1)}%` }),
          el('span', { class: 'benchmark-mark', text: 'real time' }),
        ),
        el('p', {
          class: 'hint',
          text: `${verdictText(verdict)} Measured on ${device === 'webgpu' ? 'WebGPU' : device === 'wasm' ? 'WASM' : 'the test engine'}${dtype === undefined ? '' : ` with the ${dtype} model`}.`,
        }),
      );
      announce(describeRtf(rtf));
    })();
  });

  async function refresh(): Promise<SystemInfo | null> {
    const [local, response] = await Promise.all([getLocalSettings(), requestControl('systemInfo')]);
    for (const [value, input] of backendRadios) input.checked = value === local.backend;
    gpuRetry.hidden = !(local.gpuFailed && local.backend === 'auto');
    if (!isSystemInfoResult(response)) {
      facts.replaceChildren(el('div', {}, el('dt', { text: 'Status' }), el('dd', { text: response.ok ? 'Unknown' : response.error })));
      return null;
    }
    system = response.system;
    const rows: Array<[string, string]> = [
      ['WebGPU', adapterLabel(system.gpu)],
      ['Engine uses', `${backendLabel(system)} · ${system.plan.variant === 'fp32' ? 'best-quality model' : 'smaller model'}`],
      ['CPU threads', system.isolated ? `${system.threads} of ${system.cores} cores` : __BROWSER__ === 'firefox' ? '1 (Firefox runs extension WebAssembly on one thread)' : '1 (cross-origin isolation unavailable)'],
    ];
    facts.replaceChildren(...rows.map(([term, value]) => el('div', {}, el('dt', { text: term }), el('dd', { text: value }))));
    help.hidden = system.gpu.available;
    return system;
  }

  return { refresh, info: () => system };
}
