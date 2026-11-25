// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Player, type PlayerAction } from '../ui/player';
import type { PlayerView, PlayerViewInput } from '../ui/model';
import { buildPlayerView } from '../ui/model';
import { loadFixture, type TestPage } from './helpers';

const baseInput: PlayerViewInput = {
  state: 'paused',
  showConsent: false,
  downloadSizeBytes: undefined,
  download: null,
  notice: null,
  error: null,
  finished: false,
  stopped: false,
  noContent: false,
  lang: 'en',
  langOverride: 'auto',
  voiceByLang: { en: 'eleanor', es: 'sofia' },
  speed: 1,
  autoScrollPaused: false,
  theme: 'light',
};

function view(overrides: Partial<PlayerViewInput> = {}): PlayerView {
  return buildPlayerView({ ...baseInput, ...overrides });
}

function click(page: TestPage, element: Element | null): void {
  if (element === null) throw new Error('element not found');
  const event = new page.window.MouseEvent('click', { bubbles: true });
  element.dispatchEvent(event as unknown as Event);
}

function keydown(page: TestPage, target: Element, key: string): void {
  const event = new page.window.KeyboardEvent('keydown', { key, bubbles: true });
  target.dispatchEvent(event as unknown as Event);
}

function textOf(element: Element | null): string {
  return element?.textContent ?? '';
}

describe('Player', () => {
  let page: TestPage;
  let actions: PlayerAction[];
  let player: Player;
  let position: { x: number; y: number } | null;

  beforeEach(() => {
    page = loadFixture('news-article.html');
    actions = [];
    position = null;
    player = new Player({
      document: page.document,
      window: page.window as unknown as Window,
      position,
      onAction: (action) => actions.push(action),
    });
    player.mount();
    player.render(view());
  });

  afterEach(() => {
    player.destroy();
  });

  function toolbarButtons(): HTMLButtonElement[] {
    const toolbar = player.shadowRoot.querySelector('[role="toolbar"]');
    return [...(toolbar?.querySelectorAll('button') ?? [])];
  }

  it('adds exactly one host element with a closed shadow root', () => {
    const hosts = page.document.querySelectorAll('[data-read-sparrow-player]');
    expect(hosts).toHaveLength(1);
    expect(hosts[0]?.parentElement).toBe(page.document.documentElement);
    expect(player.hostElement.shadowRoot).toBeNull();
  });

  it('renders exactly the seven toolbar controls with accessible names (UI-2)', () => {
    const buttons = toolbarButtons();
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Previous paragraph',
      'Play',
      'Next paragraph',
      'Voice and language: English, Eleanor',
      'Speed: 1.0x',
      'Settings',
      'Stop reading',
    ]);
    for (const button of buttons) {
      expect(button.tagName).toBe('BUTTON');
      expect(button.type).toBe('button');
    }
  });

  it('mirrors playback state on the primary button', () => {
    player.render(view({ state: 'playing' }));
    const play = toolbarButtons()[1];
    expect(play?.getAttribute('aria-label')).toBe('Pause');
    expect(play?.classList.contains('is-busy')).toBe(false);

    player.render(view({ state: 'buffering' }));
    expect(play?.classList.contains('is-busy')).toBe(true);
    expect(play?.querySelector('.spinner')).not.toBeNull();

    player.render(view({ state: 'finished', finished: true }));
    expect(play?.getAttribute('aria-label')).toBe('Play');
  });

  it('shows exactly one glyph on the primary button in every state', () => {
    const play = toolbarButtons()[1];
    const visible = (): string[] =>
      Array.from(play?.children ?? [])
        .filter((child) => !child.hasAttribute('hidden'))
        .map((child) => (child.classList.contains('spinner') ? 'spinner' : 'icon'));
    for (const [state, expected] of [
      ['loadingModel', 'spinner'],
      ['buffering', 'spinner'],
      ['playing', 'icon'],
      ['paused', 'icon'],
      ['idle', 'icon'],
    ] as const) {
      player.render(view({ state }));
      expect(visible(), state).toEqual([expected]);
    }
  });

  it('sends commands for the toolbar buttons', () => {
    const buttons = toolbarButtons();
    click(page, buttons[0] ?? null);
    click(page, buttons[1] ?? null);
    click(page, buttons[2] ?? null);
    click(page, buttons[5] ?? null);
    click(page, buttons[6] ?? null);
    expect(actions).toEqual([
      { type: 'previous' },
      { type: 'togglePlay' },
      { type: 'next' },
      { type: 'openSettings' },
      { type: 'stop' },
    ]);
  });

  it('renders consent, progress, notices, errors, finished, stopped and no-content areas', () => {
    player.render(
      view({
        state: 'downloadConsent',
        showConsent: true,
        downloadSizeBytes: 92 * 1_000_000,
        download: { loaded: 12 * 1_000_000, total: 92 * 1_000_000 },
        notice: 'Slower mode',
        error: { code: 'network', message: 'Network lost' },
        finished: true,
        stopped: true,
        noContent: true,
        autoScrollPaused: true,
      }),
    );

    const shadow = player.shadowRoot;
    expect(textOf(shadow.querySelector('[data-area="consent"]'))).toContain(
      'Download voice model (92 MB, one time)?',
    );
    expect(textOf(shadow.querySelector('[data-area="download"]'))).toContain(
      'Downloading voice model, 12 of 92 MB',
    );
    expect(shadow.querySelector('.progress-track')?.getAttribute('aria-valuenow')).toBe('13');
    expect(textOf(shadow.querySelector('[data-area="notice"]'))).toBe('Slower mode');
    expect(textOf(shadow.querySelector('[data-area="error"]'))).toContain('Network lost');
    expect(textOf(shadow.querySelector('[data-area="finished"]'))).toContain('Finished');
    expect(textOf(shadow.querySelector('[data-area="stopped"]'))).toContain('Stopped');
    expect(textOf(shadow.querySelector('[data-area="noContent"]'))).toContain('Read whole page');
    expect(textOf(shadow.querySelector('[data-area="noContent"]'))).toContain(
      'Select text to read',
    );
    expect((shadow.querySelector('[data-area="back"]') as HTMLElement).hidden).toBe(false);
    expect(textOf(shadow.querySelector('[data-area="back"]'))).toBe('Back to reading position');
  });

  it('sends consent, retry, read-again, whole-page, select-text and chip actions', () => {
    player.render(
      view({
        state: 'downloadConsent',
        showConsent: true,
        error: { code: 'engine', message: 'boom' },
        finished: true,
        noContent: true,
        autoScrollPaused: true,
      }),
    );
    const shadow = player.shadowRoot;
    click(page, shadow.querySelector('[data-action="consent"]'));
    click(page, shadow.querySelector('[data-action="retry"]'));
    click(page, shadow.querySelector('[data-action="readAgain"]'));
    click(page, shadow.querySelector('[data-action="readWholePage"]'));
    click(page, shadow.querySelector('[data-action="selectText"]'));
    click(page, shadow.querySelector('[data-action="backToReading"]'));
    expect(actions).toEqual([
      { type: 'consent' },
      { type: 'retry' },
      { type: 'readAgain' },
      { type: 'readWholePage' },
      { type: 'selectText' },
      { type: 'backToReading' },
    ]);
  });

  it('keeps the voice menu open and offers curated voices before "More voices"', () => {
    const voiceChip = toolbarButtons()[3];
    click(page, voiceChip ?? null);
    const menu = player.shadowRoot.querySelector<HTMLElement>('[data-menu="voice"]');
    expect(menu?.hidden).toBe(false);
    expect(voiceChip?.getAttribute('aria-expanded')).toBe('true');

    const visibleVoices = () =>
      [...player.shadowRoot.querySelectorAll<HTMLElement>('[data-voice]')].map(
        (item) => item.dataset['voice'],
      );
    // Every Kitten voice is curated, so the full list shows and "More voices" is hidden.
    expect(visibleVoices()).toEqual([
      'eleanor',
      'martha',
      'serena',
      'iris',
      'grace',
      'edith',
      'otis',
      'vincent',
      'max',
      'danny',
    ]);
    expect(player.shadowRoot.querySelector<HTMLElement>('[data-role="more"]')?.hidden).toBe(true);

    click(page, player.shadowRoot.querySelector('[data-voice="martha"]'));
    expect(actions).toEqual([{ type: 'setVoice', voice: 'martha' }]);
    expect(menu?.hidden).toBe(false);

    // The session re-renders with the new voice; the menu stays open and marks the selection.
    player.render(view({ voiceByLang: { en: 'martha', es: 'sofia' } }));
    expect(menu?.hidden).toBe(false);
    expect(
      player.shadowRoot
        .querySelector('[data-voice="martha"]')
        ?.getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('switches the voice list with the language override and sends the choice', () => {
    click(page, toolbarButtons()[3] ?? null);
    click(page, player.shadowRoot.querySelector('[data-lang="es"]'));
    expect(actions).toEqual([{ type: 'setLangOverride', langOverride: 'es' }]);

    player.render(view({ lang: 'es', langOverride: 'es' }));
    const voices = [...player.shadowRoot.querySelectorAll<HTMLElement>('[data-voice]')].map(
      (item) => item.dataset['voice'],
    );
    expect(voices).toEqual(['sofia', 'elena', 'pablo', 'mateo']);
    expect(textOf(toolbarButtons()[3] ?? null)).toBe('ES · Sofia');
  });

  it('debounces speed changes and sends only the final value (AC-SP-2)', () => {
    vi.useFakeTimers();
    try {
      click(page, toolbarButtons()[4] ?? null);
      const slider = player.shadowRoot.querySelector<HTMLInputElement>('input[type="range"]');
      expect(slider).not.toBeNull();
      if (slider === null) return;
      expect(slider.min).toBe('0.5');
      expect(slider.max).toBe('3');
      expect(slider.step).toBe('0.1');

      for (const speed of ['1.1', '1.2', '1.3', '1.4']) {
        slider.value = speed;
        slider.dispatchEvent(new page.window.Event('input', { bubbles: true }) as unknown as Event);
      }
      expect(actions).toEqual([]);
      vi.advanceTimersByTime(250);
      expect(actions).toEqual([{ type: 'setSpeed', speed: 1.4 }]);

      slider.value = '1.5';
      slider.dispatchEvent(new page.window.Event('input', { bubbles: true }) as unknown as Event);
      slider.dispatchEvent(new page.window.Event('change', { bubbles: true }) as unknown as Event);
      expect(actions).toEqual([
        { type: 'setSpeed', speed: 1.4 },
        { type: 'setSpeed', speed: 1.5 },
      ]);
      expect(textOf(player.shadowRoot.querySelector('[data-role="speedValue"]'))).toBe('1.5x');
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles keyboard shortcuts while focused and never double-handles Space on buttons', () => {
    const shadow = player.shadowRoot;
    const panel = shadow.querySelector<HTMLElement>('.panel');
    expect(panel).not.toBeNull();
    if (panel === null) return;

    keydown(page, panel, ' ');
    keydown(page, panel, 'k');
    keydown(page, panel, 'ArrowLeft');
    keydown(page, panel, 'ArrowRight');
    keydown(page, panel, 'Escape');
    expect(actions).toEqual([
      { type: 'togglePlay' },
      { type: 'togglePlay' },
      { type: 'previous' },
      { type: 'next' },
      { type: 'stop' },
    ]);

    actions.length = 0;
    const play = toolbarButtons()[1];
    if (play !== undefined) keydown(page, play, ' ');
    expect(actions).toEqual([]);

    // Arrow keys are left to the range input.
    click(page, toolbarButtons()[4] ?? null);
    const slider = shadow.querySelector('input[type="range"]');
    if (slider !== null) keydown(page, slider, 'ArrowRight');
    expect(actions).toEqual([]);

    // Escape closes an open menu before it stops the session.
    keydown(page, panel, 'Escape');
    expect(actions).toEqual([]);
    expect(shadow.querySelector<HTMLElement>('[data-menu="speed"]')?.hidden).toBe(true);
  });

  it('renders a compact pill below 600px (UI-3)', () => {
    player.destroy();
    Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 480 });
    const compact = new Player({
      document: page.document,
      window: page.window as unknown as Window,
      position: null,
      onAction: (action) => actions.push(action),
    });
    compact.mount();
    compact.render(view());
    expect(compact.shadowRoot.querySelector('.panel')?.classList.contains('collapsed')).toBe(true);
    compact.destroy();
  });

  it('drags horizontally and reports the persisted position', () => {
    const panel = player.shadowRoot.querySelector<HTMLElement>('.panel');
    expect(panel).not.toBeNull();
    if (panel === null) return;

    const down = new page.window.PointerEvent('pointerdown', {
      bubbles: true,
      button: 0,
      clientX: 400,
      pointerId: 1,
    });
    panel.dispatchEvent(down as unknown as Event);
    const move = new page.window.PointerEvent('pointermove', {
      bubbles: true,
      clientX: 520,
      pointerId: 1,
    });
    player.hostElement.dispatchEvent(move as unknown as Event);
    const up = new page.window.PointerEvent('pointerup', {
      bubbles: true,
      clientX: 520,
      pointerId: 1,
    });
    player.hostElement.dispatchEvent(up as unknown as Event);

    expect(actions).toHaveLength(1);
    const action = actions[0];
    expect(action?.type).toBe('dragEnd');
    if (action?.type === 'dragEnd') {
      // startLeft is 0 in happy-dom (no layout), +120 offset, clamped to the viewport.
      expect(action.position.x).toBeGreaterThan(0);
      expect(action.position.y).toBe(12);
    }
  });

  it('announces state changes through a polite live region', () => {
    player.render(view({ state: 'playing' }));
    const status = player.shadowRoot.querySelector('[role="status"][aria-live="polite"]');
    expect(status?.getAttribute('aria-atomic')).toBe('true');
    player.announce('Voice changed');
    expect(status?.textContent).toBe('Voice changed');
  });

  it('removes the host and all document listeners on destroy', () => {
    player.destroy();
    expect(page.document.querySelector('[data-read-sparrow-player]')).toBeNull();
    expect(actions).toEqual([]);
  });
});
