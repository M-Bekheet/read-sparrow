/**
 * The "System check" panel (options page and onboarding): the CPU threads the voice engine gets and
 * a ~5 s speed test.
 */

import { isBenchmarkResult, isSystemInfoResult, type SystemInfo } from '../shared/control';
import { getLocalSettings } from '../shared/settings';
import { MODEL_CHOICES, describeRtf, engineLabel, recommendModel, rtfVerdict, smoothSpeedText, verdictText } from '../shared/system-check';
import { requestControl } from './control-client';
import { el } from './dom';

export interface SystemPanelOptions {
  announce?: (text: string, kind?: 'info' | 'error') => void;
}

export interface SystemPanel {
  refresh(): Promise<SystemInfo | null>;
  info(): SystemInfo | null;
}

export function mountSystemPanel(root: HTMLElement, options: SystemPanelOptions = {}): SystemPanel {
  const announce = options.announce ?? (() => {});
  let system: SystemInfo | null = null;

  const facts = el('dl', { class: 'facts' });
  const benchmarkButton = el('button', { type: 'button', class: 'button quiet', 'data-role': 'benchmark', text: 'Run speed test' });
  const benchmarkResult = el('div', { class: 'benchmark', 'aria-live': 'polite', hidden: true });
  const benchmarkHint = el('p', {
    class: 'hint',
    text: 'Takes about 5 seconds and loads the voice model. Nothing leaves this computer.',
  });

  root.append(facts, el('div', { class: 'benchmark-row' }, benchmarkButton, benchmarkHint), benchmarkResult);

  benchmarkButton.addEventListener('click', () => {
    void (async () => {
      benchmarkButton.disabled = true;
      benchmarkButton.textContent = 'Testing…';
      benchmarkResult.hidden = false;
      benchmarkResult.replaceChildren(el('p', { class: 'hint', text: 'Loading the model and generating speech…' }));
      const { modelVariant } = await getLocalSettings();
      const response = await requestControl('benchmark', { variant: modelVariant, timeoutMs: 180_000 });
      benchmarkButton.disabled = false;
      benchmarkButton.textContent = 'Run speed test again';
      if (!isBenchmarkResult(response)) {
        benchmarkResult.replaceChildren(
          el('p', { class: 'error-text', text: response.ok ? 'The speed test did not return a result.' : response.error }),
        );
        return;
      }
      const { rtf, device } = response.benchmark;
      const tested = MODEL_CHOICES[response.benchmark.variant].name;
      const verdict = rtfVerdict(rtf);
      // The bar compares compute time against real time: the full width is 1 minute.
      const share = Math.min(1, Math.max(0.02, rtf));
      benchmarkResult.dataset['verdict'] = verdict;
      benchmarkResult.replaceChildren(
        el('p', { class: 'benchmark-figure', text: `${tested}: ${describeRtf(rtf)}` }),
        el(
          'div',
          { class: 'benchmark-bar', 'aria-hidden': 'true' },
          el('span', { class: 'benchmark-fill', style: `width: ${(share * 100).toFixed(1)}%` }),
          el('span', { class: 'benchmark-mark', text: 'real time' }),
        ),
        el('p', {
          class: 'hint',
          text: `${[verdictText(verdict), smoothSpeedText(rtf)].filter(Boolean).join(' ')}${device === 'none' ? ' (Measured with the test engine.)' : ''}`,
        }),
      );
      announce(`${tested}: ${describeRtf(rtf)}`);
    })();
  });

  async function refresh(): Promise<SystemInfo | null> {
    const response = await requestControl('systemInfo');
    if (!isSystemInfoResult(response)) {
      facts.replaceChildren(el('div', {}, el('dt', { text: 'Status' }), el('dd', { text: response.ok ? 'Unknown' : response.error })));
      return null;
    }
    system = response.system;
    const threads = system.isolated
      ? `${system.threads} of ${system.cores} cores`
      : __BROWSER__ === 'firefox'
        ? '1 (Firefox runs extension WebAssembly on one thread)'
        : '1 (cross-origin isolation unavailable)';
    const rows: Array<[string, string]> = [
      ['Voice engine', engineLabel(system)],
      ['CPU threads', threads],
    ];
    if (system.memoryGb !== null) rows.push(['Memory', `${system.memoryGb} GB`]);
    const recommended = recommendModel(system);
    rows.push(['Recommended model', `${MODEL_CHOICES[recommended.variant].name} — ${recommended.reason}`]);
    facts.replaceChildren(...rows.map(([term, value]) => el('div', {}, el('dt', { text: term }), el('dd', { text: value }))));
    return system;
  }

  return { refresh, info: () => system };
}
