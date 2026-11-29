/**
 * The "Start or pause reading" keyboard shortcut, shared by onboarding and settings. Chrome binds
 * the manifest's suggested key only at install and only if no other extension already uses it, so
 * the binding can be empty; neither page may then claim the manifest default.
 */

import { openTab } from './dom';

/** The bound shortcut as the browser formats it (e.g. "⌥⇧R" on macOS), or null when none is set. */
export async function toggleShortcut(): Promise<string | null> {
  const commands = await chrome.commands.getAll();
  const shortcut = commands.find((command) => command.name === 'toggle-reading')?.shortcut;
  return shortcut ? shortcut : null;
}

/** Opens the browser's own shortcut editor (extensions cannot bind keys in Chrome). */
export function openShortcutSettings(): void {
  if (__BROWSER__ === 'firefox') {
    // Firefox (137+) refuses extension links to about:addons but opens its shortcut editor here.
    void (chrome.commands as unknown as { openShortcutSettings(): Promise<void> }).openShortcutSettings();
  } else {
    openTab('chrome://extensions/shortcuts');
  }
}
