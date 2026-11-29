/**
 * Feedback links (no backend): a prefilled GitHub issue and the hosted contact form, plus the
 * one-time "rate it" rule. Diagnostics are limited to the extension version, the browser version
 * and the engine backend. Page text, URLs and titles are never included.
 */

import { CONTACT_URL, REPO_URL } from './brand';
import { reviewStore, storeReviewUrl, type NavigatorHints } from './platform';

export interface Diagnostics {
  version: string;
  browser: string;
  backend: string;
}

/** Field ids match .github/ISSUE_TEMPLATE/bug_report.yml, which GitHub prefills from the query. */
export function issueUrl(diagnostics: Diagnostics, kind: 'bug' | 'feature' = 'bug'): string {
  const url = new URL(`${REPO_URL}/issues/new`);
  url.searchParams.set('template', kind === 'bug' ? 'bug_report.yml' : 'feature_request.yml');
  url.searchParams.set('version', diagnostics.version);
  url.searchParams.set('browser', diagnostics.browser);
  url.searchParams.set('backend', diagnostics.backend);
  return url.toString();
}

export type ContactReason = 'feedback' | 'bug' | 'collaboration';

export const CONTACT_REASONS: ReadonlyArray<{ value: ContactReason; label: string }> = [
  { value: 'feedback', label: 'Feedback' },
  { value: 'bug', label: 'Bug report' },
  { value: 'collaboration', label: 'Collaboration or hiring' },
];

export function contactUrl(reason: ContactReason): string {
  const url = new URL(CONTACT_URL);
  url.searchParams.set('reason', reason);
  url.searchParams.set('source', 'read-sparrow');
  return url.toString();
}

interface UaBrand {
  brand: string;
  version: string;
}

/** "Chrome 131" / "Firefox 140" from User-Agent Client Hints, falling back to the UA string. */
export function browserVersion(nav: { userAgent?: string; userAgentData?: { brands?: UaBrand[] } }): string {
  const brands = nav.userAgentData?.brands ?? [];
  const preferred =
    brands.find((entry) => entry.brand === 'Google Chrome') ??
    brands.find((entry) => entry.brand === 'Microsoft Edge') ??
    brands.find((entry) => entry.brand === 'Chromium');
  if (preferred !== undefined) return `${preferred.brand.replace('Google ', '')} ${preferred.version}`;
  const firefox = nav.userAgent?.match(/Firefox\/(\d+)/)?.[1];
  if (firefox !== undefined) return `Firefox ${firefox}`;
  const edge = nav.userAgent?.match(/Edg\/(\d+)/)?.[1];
  if (edge !== undefined) return `Edge ${edge}`;
  const chrome = nav.userAgent?.match(/Chrome\/(\d+)/)?.[1];
  if (chrome !== undefined) return `Chrome ${chrome}`;
  return 'unknown';
}

/** A listening session that counts toward the rating prompt: finished, or at least a minute heard. */
export const SUCCESS_LISTEN_SECONDS = 60;
export const RATING_PROMPT_AFTER = 3;

export function isSuccessfulSession(input: { finished: boolean; listenedSeconds: number }): boolean {
  return input.finished || input.listenedSeconds >= SUCCESS_LISTEN_SECONDS;
}

/**
 * Shown once, ever, after the third successful session, and only when there is a store listing to
 * rate it on (`canRate`: not in Edge until its listing ID is set). Without one the prompt is not
 * used up, so it can still appear once a later version knows the listing.
 */
export function shouldShowRatingPrompt(state: { successfulSessions: number; ratingPromptDone: boolean; canRate: boolean }): boolean {
  return state.canRate && !state.ratingPromptDone && state.successfulSessions >= RATING_PROMPT_AFTER;
}

/** The review page of the store this browser installs from; null when there is none (Edge, for now). */
export function storeUrl(nav: NavigatorHints, extensionId: string): string | null {
  return storeReviewUrl(reviewStore(nav), extensionId);
}
