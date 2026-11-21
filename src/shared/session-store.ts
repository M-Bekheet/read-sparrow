/**
 * `chrome.storage.session` is the only state the service worker keeps between wake-ups. It is
 * cleared when the browser closes, and content scripts cannot read it (trusted contexts only).
 *
 * Everything here is per-tab or per-session bookkeeping for the router, never page text.
 */

import type { SessionId } from './ids';

const SESSION_TAB_PREFIX = 'sessionTab:';
const TAB_SESSION_PREFIX = 'tabSession:';
const RESTRICTED_REASON_PREFIX = 'restrictedReason:';

export function restrictedReasonKey(tabId: number): string {
  return `${RESTRICTED_REASON_PREFIX}${tabId}`;
}

function sessionAvailable(): boolean {
  return typeof chrome !== 'undefined' && chrome.storage !== undefined && chrome.storage.session !== undefined;
}

export async function rememberSessionTab(sessionId: SessionId, tabId: number): Promise<void> {
  if (!sessionAvailable()) return;
  await chrome.storage.session.set({
    [`${SESSION_TAB_PREFIX}${sessionId}`]: tabId,
    [`${TAB_SESSION_PREFIX}${tabId}`]: sessionId,
  });
}

export async function getSessionTab(sessionId: SessionId): Promise<number | null> {
  if (!sessionAvailable()) return null;
  const key = `${SESSION_TAB_PREFIX}${sessionId}`;
  const stored = await chrome.storage.session.get(key);
  const value: unknown = stored[key];
  return typeof value === 'number' ? value : null;
}

export async function getTabSession(tabId: number): Promise<SessionId | null> {
  if (!sessionAvailable()) return null;
  const key = `${TAB_SESSION_PREFIX}${tabId}`;
  const stored = await chrome.storage.session.get(key);
  const value: unknown = stored[key];
  return typeof value === 'string' ? value : null;
}

export async function forgetSession(sessionId: SessionId, tabId?: number): Promise<void> {
  if (!sessionAvailable()) return;
  const keys = [`${SESSION_TAB_PREFIX}${sessionId}`];
  if (tabId !== undefined) {
    // A restart in the same tab already remembered the new session; only drop the backward
    // pointer when it still names the session being forgotten.
    const current = await getTabSession(tabId);
    if (current === sessionId) keys.push(`${TAB_SESSION_PREFIX}${tabId}`);
  }
  await chrome.storage.session.remove(keys);
}

export async function forgetTab(tabId: number): Promise<void> {
  if (!sessionAvailable()) return;
  const sessionId = await getTabSession(tabId);
  const keys = [`${TAB_SESSION_PREFIX}${tabId}`];
  if (sessionId) keys.push(`${SESSION_TAB_PREFIX}${sessionId}`);
  await chrome.storage.session.remove(keys);
}

/** Remembers why a tab is unreadable so the dynamically-set popup can explain it. */
export async function setRestrictedReason(tabId: number, message: string): Promise<void> {
  if (!sessionAvailable()) return;
  await chrome.storage.session.set({ [restrictedReasonKey(tabId)]: message });
}

export async function getRestrictedReason(tabId: number): Promise<string | null> {
  if (!sessionAvailable()) return null;
  const key = restrictedReasonKey(tabId);
  const stored = await chrome.storage.session.get(key);
  const value: unknown = stored[key];
  return typeof value === 'string' ? value : null;
}

export async function clearRestrictedReason(tabId: number): Promise<void> {
  if (!sessionAvailable()) return;
  await chrome.storage.session.remove(restrictedReasonKey(tabId));
}
