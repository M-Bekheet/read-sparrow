/**
 * The Settings donation card (Ko-fi). It is quiet on purpose and only for people who have already
 * heard the extension work: hidden until one successful listening session (`successfulSessions`,
 * the same count the rating prompt uses) and while DONATE_URL is still the placeholder. At narrow
 * widths it moves below the page content instead of sitting above the settings. The player's
 * one-time store-rating prompt stays the only ask in the reading UI.
 */

import { isDonateUrlSet } from '../shared/brand';

export function shouldShowDonate(state: { successfulSessions: number }, url: string): boolean {
  return isDonateUrlSet(url) && state.successfulSessions >= 1;
}

export interface DonatePlacement {
  /** Where the card sits on wide screens (end of the sidebar). */
  sidebar: Element;
  /** The page content; at narrow widths the card goes right after it. */
  main: Element;
  /** `(max-width: 760px)`, the breakpoint where the sidebar stacks above the content. */
  narrow: MediaQueryList;
}

export function mountDonateCard(
  card: HTMLElement,
  options: { url: string; successfulSessions: number } & DonatePlacement,
): void {
  if (!shouldShowDonate(options, options.url)) {
    card.hidden = true;
    return;
  }
  card.querySelector<HTMLAnchorElement>('[data-role="donate-link"]')?.setAttribute('href', options.url);
  const place = (): void => {
    if (options.narrow.matches) {
      if (card.previousElementSibling !== options.main) options.main.after(card);
    } else if (card.parentElement !== options.sidebar) {
      options.sidebar.append(card);
    }
    card.dataset['placement'] = options.narrow.matches ? 'below' : 'sidebar';
  };
  place();
  options.narrow.addEventListener('change', place);
  card.hidden = false;
}
