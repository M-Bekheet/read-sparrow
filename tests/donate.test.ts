// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { DONATE_URL, isDonateUrlSet } from '../src/shared/brand';

const PLACEHOLDER = 'https://ko-fi.com/KOFI_PAGE_PLACEHOLDER';
import { mountDonateCard, shouldShowDonate } from '../src/ui/donate';

const KOFI = 'https://ko-fi.com/example';

function page() {
  document.body.innerHTML = `<div class="app">
    <aside class="sidebar"><nav></nav>
      <section id="donate" hidden><a data-role="donate-link" href="#">Support on Ko-fi</a></section>
    </aside>
    <main id="main"></main></div>`;
  const listeners: Array<() => void> = [];
  const narrow = {
    matches: false,
    addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
  } as unknown as MediaQueryList & { matches: boolean };
  return {
    card: document.getElementById('donate') as HTMLElement,
    sidebar: document.querySelector('.sidebar') as Element,
    main: document.getElementById('main') as Element,
    narrow,
    resize(matches: boolean) {
      (narrow as { matches: boolean }).matches = matches;
      for (const listener of listeners) listener();
    },
  };
}

describe('donation card', () => {
  it('stays hidden while the Ko-fi URL is a placeholder', () => {
    expect(isDonateUrlSet(PLACEHOLDER)).toBe(false);
    expect(shouldShowDonate({ successfulSessions: 10 }, PLACEHOLDER)).toBe(false);
    const view = page();
    mountDonateCard(view.card, { ...view, url: PLACEHOLDER, successfulSessions: 10 });
    expect(view.card.hidden).toBe(true);
  });

  it('ships with the real Ko-fi page', () => {
    expect(DONATE_URL).toBe('https://ko-fi.com/bekheet');
    expect(isDonateUrlSet(DONATE_URL)).toBe(true);
  });

  it('is never shown before a successful listening session', () => {
    const view = page();
    mountDonateCard(view.card, { ...view, url: KOFI, successfulSessions: 0 });
    expect(view.card.hidden).toBe(true);
  });

  it('shows in the sidebar on wide screens, below the content on narrow ones', () => {
    const view = page();
    mountDonateCard(view.card, { ...view, url: KOFI, successfulSessions: 1 });
    expect(view.card.hidden).toBe(false);
    expect(view.card.parentElement).toBe(view.sidebar);
    expect(view.card.querySelector('a')?.getAttribute('href')).toBe(KOFI);

    view.resize(true);
    expect(view.card.previousElementSibling).toBe(view.main);
    expect(view.card.dataset['placement']).toBe('below');

    view.resize(false);
    expect(view.card.parentElement).toBe(view.sidebar);
    expect(view.card.dataset['placement']).toBe('sidebar');
  });
});
