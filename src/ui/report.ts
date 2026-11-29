/**
 * "Report a bug" / "Report a problem" from the extension pages: a prefilled GitHub issue with the
 * extension version, browser version and speech backend only (shared/feedback.ts). Never page text.
 */

import { browserVersion, issueUrl, type Diagnostics } from '../shared/feedback';
import { engineLabel } from '../shared/system-check';
import { requestControl } from './control-client';
import { openTab } from './dom';

export async function diagnostics(): Promise<Diagnostics> {
  const version = chrome.runtime.getManifest().version;
  const browser = browserVersion(navigator as Navigator & { userAgentData?: { brands?: { brand: string; version: string }[] } });
  const response = await requestControl('systemInfo');
  const backend = response.ok && 'system' in response ? engineLabel(response.system) : 'unknown';
  return { version, browser, backend };
}

export function openIssue(kind: 'bug' | 'feature' = 'bug'): void {
  void diagnostics().then((info) => openTab(issueUrl(info, kind)));
}
