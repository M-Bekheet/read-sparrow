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
  minimized: false,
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
      bubblePosition: null,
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

  it('renders the eight toolbar controls with accessible names (UI-2)', () => {
    const buttons = toolbarButtons();
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Previous paragraph',
      'Play',
      'Next paragraph',
      'Voice and language: English, Eleanor',
      'Speed: 1.0x',
      'Settings',
      'Minimize player',
      'Stop reading',
    ]);
    for (const button of buttons) {
      expect(button.tagName).toBe('BUTTON');
      expect(button.type).toBe('button');
    }
    // Minimize sits directly before close.
    expect(buttons[6]?.dataset['action']).toBe('minimize');
    expect(buttons[7]?.dataset['action']).toBe('close');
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
    click(page, buttons[7] ?? null);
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
      'Download the voice (92 MB, one time)? Then it works offline.',
    );
    expect(textOf(shadow.querySelector('[data-area="download"]'))).toContain(
      'Downloading the voice, 12 of 92 MB',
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
    expect(textOf(shadow.querySelector('[data-area="back"]'))).toBe('Follow reading');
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
      { type: 'consent', variant: 'nano' },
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

  it('lists the Mini voices: Diana in English, Lucia first and cross-lingual voices under "More voices" in Spanish', () => {
    const items = () =>
      [...player.shadowRoot.querySelectorAll<HTMLElement>('[data-voice]')].map((item) => item.dataset['voice']);
    click(page, toolbarButtons()[3] ?? null);
    player.render(view({ modelVariant: 'mini' }));
    expect(items()).toContain('diana');
    expect(items()).toHaveLength(11);

    player.render(view({ modelVariant: 'mini', lang: 'es', langOverride: 'es', voiceByLang: { en: 'eleanor', es: 'lucia' } }));
    expect(items()).toEqual(['lucia', 'carmen', 'javier', 'diego']);
    expect(textOf(toolbarButtons()[3] ?? null)).toBe('ES · Lucia');
    const more = player.shadowRoot.querySelector<HTMLElement>('[data-role="more"]');
    expect(more?.hidden).toBe(false);
    click(page, more);
    expect(items()).toHaveLength(13);
    expect(items()).toContain('eleanor');
  });

  it('falls back to the active model\'s default when the stored voice belongs to the other model', () => {
    click(page, toolbarButtons()[3] ?? null);
    // `lucia` is a Mini voice: under Nano the Spanish default (Sofia) is marked instead.
    player.render(view({ lang: 'es', langOverride: 'es', voiceByLang: { en: 'eleanor', es: 'lucia' } }));
    expect(player.shadowRoot.querySelector('[data-voice="sofia"]')?.getAttribute('aria-checked')).toBe('true');
    expect(textOf(toolbarButtons()[3] ?? null)).toBe('ES · Sofia');
  });

  it('offers a Nano/Mini choice in the consent prompt and sends the chosen model', () => {
    player.render(
      view({
        state: 'downloadConsent',
        showConsent: true,
        downloadSizeBytes: 42 * 1_000_000,
        recommendedModel: { variant: 'mini', reason: 'Recommended for your device (4 CPU threads, 8 GB memory): higher voice quality while staying fast.' },
      }),
    );
    const area = player.shadowRoot.querySelector('[data-area="consent"]');
    const pills = [...player.shadowRoot.querySelectorAll<HTMLElement>('[data-consent-model]')];
    expect(pills.map((pill) => textOf(pill))).toEqual(['Nano (42 MB, fast)', 'Mini (95 MB, higher quality)Recommended']);
    expect(textOf(area)).toContain('Recommended for your device (4 CPU threads, 8 GB memory)');
    // The active model (nano) is pre-selected; the recommendation is only a hint.
    expect(pills.map((pill) => pill.getAttribute('aria-checked'))).toEqual(['true', 'false']);

    click(page, pills[1] ?? null);
    const after = [...player.shadowRoot.querySelectorAll<HTMLElement>('[data-consent-model]')];
    expect(after.map((pill) => pill.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    click(page, player.shadowRoot.querySelector('[data-action="consent"]'));
    expect(actions).toEqual([{ type: 'consent', variant: 'mini' }]);
  });

  it('sends the active model when the user does not pick one in the consent prompt', () => {
    player.render(view({ state: 'downloadConsent', showConsent: true }));
    expect(textOf(player.shadowRoot.querySelector('[data-area="consent"]'))).not.toContain('Recommended');
    click(page, player.shadowRoot.querySelector('[data-action="consent"]'));
    expect(actions).toEqual([{ type: 'consent', variant: 'nano' }]);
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
      // The labels at the ends of the slider name its real range.
      const edges = [...player.shadowRoot.querySelectorAll('.edge-label')].map((label) => textOf(label));
      expect(edges).toEqual(['0.5x', '3.0x']);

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

  it('Shift+Arrow moves by sentence while plain arrows keep moving by paragraph', () => {
    const panel = player.shadowRoot.querySelector<HTMLElement>('.panel');
    expect(panel).not.toBeNull();
    if (panel === null) return;
    const shifted = (key: string): void => {
      const event = new page.window.KeyboardEvent('keydown', { key, shiftKey: true, bubbles: true });
      panel.dispatchEvent(event as unknown as Event);
    };

    shifted('ArrowLeft');
    shifted('ArrowRight');
    keydown(page, panel, 'ArrowLeft');
    keydown(page, panel, 'ArrowRight');
    expect(actions).toEqual([
      { type: 'prevSentence' },
      { type: 'nextSentence' },
      { type: 'previous' },
      { type: 'next' },
    ]);

    // The range input keeps its own arrow keys, shifted or not.
    actions.length = 0;
    click(page, toolbarButtons()[4] ?? null);
    const slider = player.shadowRoot.querySelector('input[type="range"]');
    if (slider !== null) {
      const event = new page.window.KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true });
      slider.dispatchEvent(event as unknown as Event);
    }
    expect(actions).toEqual([]);
  });

  it('previews a voice from the menu without selecting it or closing the menu', () => {
    click(page, toolbarButtons()[3] ?? null);
    const menu = player.shadowRoot.querySelector<HTMLElement>('[data-menu="voice"]');
    expect(menu?.hidden).toBe(false);

    const button = player.shadowRoot.querySelector<HTMLButtonElement>('[data-preview-voice="martha"]');
    expect(button).not.toBeNull();
    expect(button?.tagName).toBe('BUTTON');
    expect(button?.type).toBe('button');
    expect(button?.getAttribute('aria-label')).toBe('Preview Martha');
    expect(button?.title).toBe('Preview voice');
    // A sibling of the radio button, not nested inside it (no button in a button).
    expect(button?.closest('[data-voice]')).toBeNull();

    // A click that reaches the document would close the menu; the preview click must not.
    const documentClicks: Event[] = [];
    page.document.addEventListener('click', (event) => documentClicks.push(event));
    click(page, button);
    expect(actions).toEqual([{ type: 'previewVoice', lang: 'en', voice: 'martha' }]);
    expect(actions.some((action) => action.type === 'setVoice')).toBe(false);
    expect(menu?.hidden).toBe(false);
    expect(documentClicks).toHaveLength(0);
  });

  it('previews in the language the player is reading', () => {
    player.render(view({ lang: 'es' }));
    click(page, toolbarButtons()[3] ?? null);
    click(page, player.shadowRoot.querySelector('[data-preview-voice="sofia"]'));
    expect(actions).toEqual([{ type: 'previewVoice', lang: 'es', voice: 'sofia' }]);
  });

  it('renders a compact pill below 600px (UI-3)', () => {
    player.destroy();
    Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 480 });
    const compact = new Player({
      document: page.document,
      window: page.window as unknown as Window,
      position: null,
      bubblePosition: null,
      onAction: (action) => actions.push(action),
    });
    compact.mount();
    compact.render(view());
    expect(compact.shadowRoot.querySelector('.panel')?.classList.contains('collapsed')).toBe(true);
    compact.destroy();
  });

  it('starts below the page\'s own top bar when there is one, and follows it when it grows', () => {
    expect(player.hostElement.style.top).toBe('12px');
    player.destroy();
    let bar = 64;
    const below = new Player({
      document: page.document,
      window: page.window as unknown as Window,
      position: null,
      bubblePosition: null,
      onAction: (action) => actions.push(action),
      topInset: () => bar,
    });
    below.mount();
    below.render(view());
    expect(below.hostElement.style.top).toBe('76px');
    // The bar wraps onto a second line in a narrower window.
    bar = 112;
    page.window.dispatchEvent(new page.window.Event('resize'));
    expect(below.hostElement.style.top).toBe('124px');
    below.destroy();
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

  it('expands back to where the bar was dragged, not where the session started', () => {
    const panel = player.shadowRoot.querySelector<HTMLElement>('.panel');
    if (panel === null) throw new Error('no panel');
    const pointer = (type: string, clientX: number) =>
      new page.window.PointerEvent(type, { bubbles: true, button: 0, clientX, pointerId: 1 }) as unknown as Event;
    panel.dispatchEvent(pointer('pointerdown', 400));
    player.hostElement.dispatchEvent(pointer('pointermove', 520));
    player.hostElement.dispatchEvent(pointer('pointerup', 520));
    const dragged = player.hostElement.style.left;
    expect(dragged).not.toBe('50%');

    player.render(view({ minimized: true }));
    player.render(view({ minimized: false }));
    expect(player.hostElement.style.left).toBe(dragged);
  });

  it('minimizes to the floating bubble and expands back with focus and announcements', () => {
    const shadow = player.shadowRoot;
    const panel = shadow.querySelector<HTMLElement>('.panel');
    const bubble = shadow.querySelector<HTMLElement>('.bubble');
    expect(bubble?.hidden).toBe(true);

    click(page, shadow.querySelector('[data-action="minimize"]'));
    expect(actions).toEqual([{ type: 'minimize' }]);

    // The session persists the choice and re-renders the view as minimized.
    player.render(view({ minimized: true }));
    expect(panel?.hidden).toBe(true);
    expect(bubble?.hidden).toBe(false);
    expect(player.height()).toBe(0);
    expect(shadow.activeElement).toBe(shadow.querySelector('.bubble-play'));
    expect(player.statusText).toBe('Player minimized');

    // Default placement: the bottom-right corner, 16 px inset.
    expect(player.hostElement.style.left).toBe(`${page.window.innerWidth - 48 - 16}px`);
    expect(player.hostElement.style.top).toBe(`${page.window.innerHeight - 48 - 16}px`);

    // The bubble mirrors playing/paused/buffering and still toggles playback.
    player.render(view({ minimized: true, state: 'playing' }));
    const bubblePlay = shadow.querySelector<HTMLButtonElement>('.bubble-play');
    expect(bubblePlay?.getAttribute('aria-label')).toBe('Pause');
    expect(bubblePlay?.classList.contains('is-busy')).toBe(false);
    player.render(view({ minimized: true, state: 'buffering' }));
    expect(bubblePlay?.classList.contains('is-busy')).toBe(true);
    expect(bubblePlay?.querySelector('.spinner')?.hasAttribute('hidden')).toBe(false);
    player.render(view({ minimized: true, state: 'playing' }));
    click(page, bubblePlay);
    expect(actions).toEqual([{ type: 'minimize' }, { type: 'togglePlay' }]);

    click(page, shadow.querySelector('[data-action="expand"]'));
    expect(actions).toEqual([
      { type: 'minimize' },
      { type: 'togglePlay' },
      { type: 'expand' },
    ]);

    player.render(view({ minimized: false, state: 'playing' }));
    expect(panel?.hidden).toBe(false);
    expect(bubble?.hidden).toBe(true);
    expect(player.height()).toBe(44);
    expect(shadow.activeElement).toBe(shadow.querySelector('[data-action="minimize"]'));
    expect(player.statusText).toBe('Player expanded');
  });

  it('starts minimized without announcing or taking focus', () => {
    player.destroy();
    const restored = new Player({
      document: page.document,
      window: page.window as unknown as Window,
      position: null,
      bubblePosition: null,
      onAction: (action) => actions.push(action),
    });
    restored.mount();
    restored.render(view({ minimized: true }));
    expect(restored.shadowRoot.querySelector<HTMLElement>('.panel')?.hidden).toBe(true);
    expect(restored.shadowRoot.querySelector<HTMLElement>('.bubble')?.hidden).toBe(false);
    expect(restored.statusText).not.toBe('Player minimized');
    expect(restored.shadowRoot.activeElement).toBeNull();
    expect(actions).toEqual([]);
    restored.destroy();
  });

  it('conserves the theme on the bubble', () => {
    player.render(view({ minimized: true, theme: 'dark' }));
    const bubble = player.shadowRoot.querySelector<HTMLElement>('.bubble');
    expect(bubble?.dataset['theme']).toBe('dark');
    player.render(view({ minimized: true, theme: 'light' }));
    expect(bubble?.dataset['theme']).toBe('light');
  });

  it('drags the bubble in both axes and suppresses the click that follows a drag', () => {
    player.render(view({ minimized: true }));
    const bubblePlay = player.shadowRoot.querySelector<HTMLButtonElement>('.bubble-play');
    if (bubblePlay === null) return;
    actions.length = 0;

    const down = new page.window.PointerEvent('pointerdown', {
      bubbles: true,
      button: 0,
      clientX: 300,
      clientY: 200,
      pointerId: 2,
    });
    bubblePlay.dispatchEvent(down as unknown as Event);
    const move = new page.window.PointerEvent('pointermove', {
      bubbles: true,
      clientX: 340,
      clientY: 260,
      pointerId: 2,
    });
    player.hostElement.dispatchEvent(move as unknown as Event);
    const up = new page.window.PointerEvent('pointerup', {
      bubbles: true,
      clientX: 340,
      clientY: 260,
      pointerId: 2,
    });
    player.hostElement.dispatchEvent(up as unknown as Event);

    // happy-dom has no layout, so the host's rect starts at (0, 0); only the deltas count.
    expect(player.hostElement.style.left).toBe('40px');
    expect(player.hostElement.style.top).toBe('60px');
    expect(actions).toEqual([{ type: 'bubbleDragEnd', position: { x: 40, y: 60 } }]);

    // A click (the one a real drag would still produce on the play button) does not toggle.
    click(page, bubblePlay);
    expect(actions).toHaveLength(1);

    // A plain click without movement still toggles playback.
    click(page, bubblePlay);
    expect(actions).toEqual([
      { type: 'bubbleDragEnd', position: { x: 40, y: 60 } },
      { type: 'togglePlay' },
    ]);
  });

  it('does not start a drag from the expand control', () => {
    player.render(view({ minimized: true }));
    const expand = player.shadowRoot.querySelector<HTMLButtonElement>('[data-action="expand"]');
    if (expand === null) return;
    const down = new page.window.PointerEvent('pointerdown', {
      bubbles: true,
      button: 0,
      clientX: 10,
      clientY: 10,
      pointerId: 3,
    });
    expand.dispatchEvent(down as unknown as Event);
    const move = new page.window.PointerEvent('pointermove', {
      bubbles: true,
      clientX: 200,
      clientY: 200,
      pointerId: 3,
    });
    player.hostElement.dispatchEvent(move as unknown as Event);
    expect(actions).toEqual([]);
    click(page, expand);
    expect(actions).toEqual([{ type: 'expand' }]);
  });

  it('restores a persisted bubble position and re-clamps it when the window shrinks', () => {
    player.destroy();
    Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 1000 });
    Object.defineProperty(page.window, 'innerHeight', { configurable: true, value: 800 });
    const positioned = new Player({
      document: page.document,
      window: page.window as unknown as Window,
      position: null,
      bubblePosition: { x: 990, y: 790 },
      onAction: (action) => actions.push(action),
    });
    positioned.mount();
    positioned.render(view({ minimized: true }));
    expect(positioned.hostElement.style.left).toBe('944px');
    expect(positioned.hostElement.style.top).toBe('744px');

    Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 400 });
    Object.defineProperty(page.window, 'innerHeight', { configurable: true, value: 300 });
    page.window.dispatchEvent(new page.window.Event('resize'));
    expect(positioned.hostElement.style.left).toBe('344px');
    expect(positioned.hostElement.style.top).toBe('244px');
    positioned.destroy();
  });

  it('keeps the default bubble at the bottom-right when the window is resized', () => {
    player.render(view({ minimized: true }));
    Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 400 });
    Object.defineProperty(page.window, 'innerHeight', { configurable: true, value: 300 });
    page.window.dispatchEvent(new page.window.Event('resize'));
    expect(player.hostElement.style.left).toBe(`${400 - 48 - 16}px`);
    expect(player.hostElement.style.top).toBe(`${300 - 48 - 16}px`);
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
