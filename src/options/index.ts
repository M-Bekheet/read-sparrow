/**
 * Options page — placeholder.
 *
 * Later tasks add the model variant/download status, auto-scroll toggle, clearing the downloaded
 * model and resetting preferences (PRD UI-5, PRD storage section).
 */

import { getLocalSettings, getSyncSettings } from '../shared/settings';
import { getLanguage } from '../shared/languages';

function renderValue(id: string, value: string): void {
  const element = document.getElementById(id);
  if (element !== null) element.textContent = value;
}

async function main(): Promise<void> {
  const [sync, local] = await Promise.all([getSyncSettings(), getLocalSettings()]);
  renderValue(
    'voices',
    `${getLanguage('en').label}: ${sync.voiceByLang.en} · ${getLanguage('es').label}: ${sync.voiceByLang.es}`,
  );
  renderValue('speed', `${sync.speed.toFixed(1)}x`);
  renderValue('engine', local.engine === 'webgpu' ? 'WebGPU (fp32)' : 'WASM (q8)');
  renderValue('model', local.modelDownloaded ? 'Downloaded' : 'Not downloaded yet');
}

void main();
