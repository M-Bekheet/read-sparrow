/**
 * The floating player: a single host element with a closed shadow root (UI-2, UI-3).
 *
 * The player only renders the `PlayerView` it is given and reports user intent through
 * `PlayerAction`s. It owns nothing about playback: no queue, no state machine, no voice storage.
 *
 * Closed shadow DOM keeps page CSS out and our CSS in; the page DOM gains exactly one element.
 */

import {
  LANGUAGES,
  curatedVoices,
  moreVoices,
  type VoiceInfo,
} from '../../shared/languages';
import type { LangOverride, PlayerPosition } from '../../shared/settings';
import { MAX_SPEED, MIN_SPEED, SPEED_STEP } from '../../shared/settings';
import { DebouncedValue } from './debounce';
import { createIcon } from './icons';
import { playerKeyAction } from './keyboard';
import {
  clampPlayerLeft,
  formatSpeed,
  stateAnnouncement,
  type PlayerView,
} from './model';
import { PLAYER_CSS } from './styles';
import { STORE_NAME } from '../../shared/platform';

export type PlayerAction =
  | { type: 'togglePlay' }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'previous' }
  | { type: 'next' }
  | { type: 'setVoice'; voice: string }
  | { type: 'setSpeed'; speed: number }
  | { type: 'setLangOverride'; langOverride: LangOverride }
  | { type: 'stop' }
  | { type: 'consent' }
  | { type: 'decline' }
  | { type: 'cancelDownload' }
  | { type: 'openSettings' }
  | { type: 'rate' }
  | { type: 'dismissRating' }
  | { type: 'retry' }
  | { type: 'readAgain' }
  | { type: 'readWholePage' }
  | { type: 'selectText' }
  | { type: 'backToReading' }
  | { type: 'dragEnd'; position: PlayerPosition };

export interface PlayerOptions {
  document: Document;
  window: Window;
  /** Persisted top-edge position from `chrome.storage.local`, or null to centre the player. */
  position: PlayerPosition | null;
  onAction: (action: PlayerAction) => void;
}

const TOOLBAR_HEIGHT = 44;
const SPEED_DEBOUNCE_MS = 250;
const TICK_VALUES = [1, 1.5, 2, 2.5, 3] as const;

export class Player {
  private readonly document: Document;
  private readonly window: Window;
  private readonly onAction: (action: PlayerAction) => void;
  private readonly host: HTMLElement;
  private readonly shadow: ShadowRoot;
  private readonly panel: HTMLElement;
  private readonly playButton: HTMLButtonElement;
  private readonly playIcon: SVGSVGElement;
  private readonly pauseIcon: SVGSVGElement;
  private readonly busySpinner: HTMLSpanElement;
  private readonly voiceButton: HTMLButtonElement;
  private readonly speedButton: HTMLButtonElement;
  private readonly voiceMenu: HTMLElement;
  private readonly speedMenu: HTMLElement;
  private readonly langRow: HTMLElement;
  private readonly voiceList: HTMLElement;
  private readonly moreButton: HTMLButtonElement;
  private readonly slider: HTMLInputElement;
  private readonly speedValue: HTMLElement;
  private readonly status: HTMLElement;
  private readonly consentText: HTMLElement;
  private readonly consentArea: HTMLElement;
  private readonly ratingArea: HTMLElement;
  private readonly downloadArea: HTMLElement;
  private readonly progressFill: HTMLElement;
  private readonly progressTrack: HTMLElement;
  private readonly progressText: HTMLElement;
  private readonly noticeArea: HTMLElement;
  private readonly noticeText: HTMLElement;
  private readonly errorArea: HTMLElement;
  private readonly errorText: HTMLElement;
  private readonly finishedArea: HTMLElement;
  private readonly stoppedArea: HTMLElement;
  private readonly noContentArea: HTMLElement;
  private readonly backArea: HTMLElement;

  private readonly speedDebounce: DebouncedValue<number>;
  private view: PlayerView | null = null;
  private mounted = false;
  private openMenu: 'voice' | 'speed' | null = null;
  private moreVoices = false;
  private voiceSignature = '';
  private lastAnnouncement = '';
  private mediaQuery: MediaQueryList | null = null;
  private drag: {
    pointerId: number;
    startX: number;
    startLeft: number;
    width: number;
    moved: boolean;
  } | null = null;
  private destroyed = false;

  constructor(options: PlayerOptions) {
    this.document = options.document;
    this.window = options.window;
    this.onAction = options.onAction;
    this.speedDebounce = new DebouncedValue<number>({
      delayMs: SPEED_DEBOUNCE_MS,
      emit: (speed) => this.onAction({ type: 'setSpeed', speed }),
    });

    this.host = this.document.createElement('div');
    this.host.setAttribute('data-read-sparrow-player', '');
    this.shadow = this.host.attachShadow({ mode: 'closed' });

    this.adoptStyles();

    this.panel = this.element('div', 'panel');
    this.panel.setAttribute('role', 'region');
    this.panel.setAttribute('aria-label', 'Read aloud player');
    this.panel.dataset['theme'] = 'light';

    const row = this.element('div', 'row');
    row.setAttribute('role', 'toolbar');
    row.setAttribute('aria-label', 'Read aloud controls');

    const previous = this.toolbarButton('previous', 'Previous paragraph', createIcon(this.document, 'previous'));
    this.playIcon = createIcon(this.document, 'play');
    this.pauseIcon = createIcon(this.document, 'pause');
    this.pauseIcon.setAttribute('hidden', '');
    this.busySpinner = this.spinner();
    this.busySpinner.hidden = true;
    this.playButton = this.toolbarButton('play', 'Play', this.playIcon, this.pauseIcon, this.busySpinner);
    this.playButton.classList.add('play');
    const next = this.toolbarButton('next', 'Next paragraph', createIcon(this.document, 'next'));

    this.voiceButton = this.chip('voice', 'Voice and language', 'EN · Heart');
    this.voiceButton.classList.add('voice-chip');
    this.voiceButton.setAttribute('aria-haspopup', 'dialog');
    this.voiceButton.setAttribute('aria-expanded', 'false');

    this.speedButton = this.chip('speed', 'Speed: 1.0x', '1.0x');
    this.speedButton.setAttribute('aria-haspopup', 'dialog');
    this.speedButton.setAttribute('aria-expanded', 'false');
    this.speedButton.classList.add('speed-chip');

    const settings = this.toolbarButton('settings', 'Settings', createIcon(this.document, 'settings'));
    const close = this.toolbarButton('close', 'Stop reading', createIcon(this.document, 'close'));

    const firstDivider = this.element('span', 'divider');
    firstDivider.setAttribute('aria-hidden', 'true');
    const secondDivider = this.element('span', 'divider');
    secondDivider.setAttribute('aria-hidden', 'true');

    row.append(
      previous,
      this.playButton,
      next,
      firstDivider,
      this.voiceButton,
      this.speedButton,
      secondDivider,
      settings,
      close,
    );

    this.consentText = this.element('span');
    const consentArea = this.element('div', 'area strong');
    consentArea.dataset['area'] = 'consent';
    consentArea.append(
      this.consentText,
      this.actionButton('consent', 'Download', 'primary'),
      this.actionButton('decline', 'Cancel'),
    );
    this.consentArea = consentArea;

    this.progressFill = this.element('div', 'progress-fill');
    this.progressTrack = this.element('div', 'progress-track');
    this.progressTrack.setAttribute('role', 'progressbar');
    this.progressTrack.setAttribute('aria-valuemin', '0');
    this.progressTrack.setAttribute('aria-valuemax', '100');
    this.progressTrack.setAttribute('aria-valuenow', '0');
    this.progressTrack.setAttribute('aria-label', 'Voice model download progress');
    this.progressTrack.append(this.progressFill);
    this.progressText = this.element('span', 'progress-text');
    const cancelDownload = this.actionButton('cancelDownload', 'Cancel');
    cancelDownload.setAttribute('aria-label', 'Cancel download');
    const downloadArea = this.element('div', 'area');
    downloadArea.dataset['area'] = 'download';
    downloadArea.append(
      this.progressTrack,
      this.progressText,
      cancelDownload,
    );
    this.downloadArea = downloadArea;

    this.noticeText = this.element('span');
    const noticeArea = this.element('div', 'area');
    noticeArea.dataset['area'] = 'notice';
    noticeArea.append(this.noticeText);
    this.noticeArea = noticeArea;

    this.errorText = this.element('span');
    const errorArea = this.element('div', 'area error');
    errorArea.dataset['area'] = 'error';
    errorArea.setAttribute('role', 'alert');
    errorArea.append(this.errorText, this.actionButton('retry', 'Retry'));
    this.errorArea = errorArea;

    const finishedArea = this.element('div', 'area ok');
    finishedArea.dataset['area'] = 'finished';
    finishedArea.append(
      this.text('span', 'Finished'),
      this.actionButton('readAgain', 'Read again', 'primary'),
      this.actionButton('stop', 'Close'),
    );
    this.finishedArea = finishedArea;

    const stoppedArea = this.element('div', 'area strong');
    stoppedArea.dataset['area'] = 'stopped';
    stoppedArea.append(this.text('span', 'Stopped'), this.actionButton('stop', 'Close'));
    this.stoppedArea = stoppedArea;

    const noContentArea = this.element('div', 'area strong');
    noContentArea.dataset['area'] = 'noContent';
    noContentArea.append(
      this.text('span', 'No readable text found on this page.'),
      this.actionButton('readWholePage', 'Read whole page', 'primary'),
      this.actionButton('selectText', 'Select text to read'),
      this.actionButton('stop', 'Close'),
    );
    this.noContentArea = noContentArea;

    const ratingArea = this.element('div', 'area');
    ratingArea.dataset['area'] = 'rating';
    ratingArea.append(
      this.text('span', `Enjoying it? A rating on ${STORE_NAME} helps others find it.`),
      this.actionButton('rate', 'Rate it', 'primary'),
      this.actionButton('dismissRating', 'No thanks'),
    );
    this.ratingArea = ratingArea;

    // Shown while auto-scroll is suspended (the user scrolled): one click jumps back to the
    // sentence being read and follows it again. Reading itself never stopped.
    const backButton = this.element('button', 'back-chip');
    backButton.type = 'button';
    backButton.dataset['action'] = 'backToReading';
    backButton.title = 'Auto-scroll paused because you scrolled. Jump back to the sentence being read and follow it again.';
    backButton.append(createIcon(this.document, 'follow'), this.text('span', 'Follow reading'));
    const backArea = this.element('div', 'area');
    backArea.dataset['area'] = 'back';
    backArea.append(backButton);
    this.backArea = backArea;

    this.voiceMenu = this.buildVoiceMenu();
    this.speedMenu = this.buildSpeedMenu();
    this.langRow = this.voiceMenu.querySelector<HTMLElement>('[data-role="languages"]') ?? this.element('div');
    this.voiceList = this.voiceMenu.querySelector<HTMLElement>('[data-role="voices"]') ?? this.element('div');
    this.moreButton = this.voiceMenu.querySelector<HTMLButtonElement>('[data-role="more"]') ?? this.element('button');
    const slider = this.speedMenu.querySelector<HTMLInputElement>('[data-role="slider"]');
    if (slider === null) throw new Error('Speed slider missing');
    this.slider = slider;
    this.speedValue = this.speedMenu.querySelector<HTMLElement>('[data-role="speedValue"]') ?? this.element('div');

    this.status = this.element('div', 'sr-only');
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');
    this.status.setAttribute('aria-atomic', 'true');

    this.panel.append(
      row,
      this.consentArea,
      this.downloadArea,
      this.noticeArea,
      this.errorArea,
      this.finishedArea,
      this.stoppedArea,
      this.noContentArea,
      this.ratingArea,
      this.backArea,
      this.voiceMenu,
      this.speedMenu,
      this.status,
    );
    this.shadow.appendChild(this.panel);

    for (const area of [
      this.consentArea,
      this.downloadArea,
      this.noticeArea,
      this.errorArea,
      this.finishedArea,
      this.stoppedArea,
      this.noContentArea,
      this.ratingArea,
      this.backArea,
      this.voiceMenu,
      this.speedMenu,
    ]) {
      area.hidden = true;
    }

    this.slider.addEventListener('input', this.handleSliderInput);
    this.slider.addEventListener('change', this.handleSliderChange);
    this.moreButton.addEventListener('click', this.handleMoreVoices);
    this.applyPosition(options.position);
  }

  /** Appends the host to the page. This is the only DOM node the content script adds. */
  mount(): void {
    if (this.mounted || this.destroyed) return;
    this.mounted = true;
    this.document.documentElement.appendChild(this.host);

    this.shadow.addEventListener('click', this.handleClick);
    this.shadow.addEventListener('keydown', this.handleKeyDown);
    // Pointer capture retargets moves to the host, so both the shadow tree (before capture) and
    // the host (after capture) listen for drag events.
    this.shadow.addEventListener('pointerdown', this.handlePointerDown);
    this.shadow.addEventListener('pointermove', this.handlePointerMove);
    this.shadow.addEventListener('pointerup', this.handlePointerUp);
    this.shadow.addEventListener('pointercancel', this.handlePointerUp);
    this.host.addEventListener('pointermove', this.handlePointerMove);
    this.host.addEventListener('pointerup', this.handlePointerUp);
    this.host.addEventListener('pointercancel', this.handlePointerUp);
    this.host.addEventListener('click', this.stopPageEvent);
    this.host.addEventListener('mousedown', this.stopPageEvent);
    this.host.addEventListener('dblclick', this.stopPageEvent);
    // Keys typed in the player (arrows on the speed slider) are not page scrolling: without this
    // they reach the page's listeners, auto-scroll's included, which would suspend following.
    this.host.addEventListener('keydown', this.stopPageEvent);
    this.document.addEventListener('click', this.handleDocumentClick);
    this.window.addEventListener('resize', this.handleResize);

    const media = this.window.matchMedia?.('(max-width: 599px)') ?? null;
    this.mediaQuery = media;
    media?.addEventListener?.('change', this.handleResize);
    this.updateCollapsed();
    this.applyPosition(this.persistedPosition);
  }

  get hostElement(): HTMLElement {
    return this.host;
  }

  /** Shadow root accessor for tests and accessibility checks (closed to page scripts). */
  get shadowRoot(): ShadowRoot {
    return this.shadow;
  }

  isInside(node: Node | null): boolean {
    return node !== null && (node === this.host || this.host.contains(node));
  }

  /** Measured player height, used to keep auto-scroll below the player (one layout read). */
  height(): number {
    return this.host.getBoundingClientRect().height || TOOLBAR_HEIGHT;
  }

  announce(text: string): void {
    if (text === this.lastAnnouncement) {
      // Re-set so a repeated message is announced again by screen readers.
      this.status.textContent = '';
    }
    this.status.textContent = text;
    this.lastAnnouncement = text;
  }

  /** Current aria-live text (diagnostics and the fake-build e2e hook). */
  get statusText(): string {
    return this.status.textContent ?? '';
  }

  render(view: PlayerView): void {
    if (this.destroyed) return;
    const previous = this.view;
    this.view = view;

    this.panel.dataset['theme'] = view.theme;
    this.playButton.setAttribute('aria-label', view.primaryLabel);
    this.playButton.title = view.primaryLabel;
    this.playButton.classList.toggle('is-busy', view.busy);
    // One glyph at a time: spinner while loading or buffering, otherwise play or pause.
    this.busySpinner.hidden = !view.busy;
    this.playIcon.toggleAttribute('hidden', view.busy || view.playing);
    this.pauseIcon.toggleAttribute('hidden', view.busy || !view.playing);

    this.voiceButton.textContent = view.voiceLabel;
    this.voiceButton.setAttribute('aria-label', view.voiceAriaLabel);
    this.voiceButton.title = view.voiceAriaLabel;

    this.speedButton.textContent = view.speedLabel;
    this.speedButton.setAttribute('aria-label', `Speed: ${view.speedLabel}`);
    this.speedButton.title = `Speed: ${view.speedLabel}`;

    this.consentText.textContent = view.consentText;
    this.consentArea.hidden = !view.showConsent;

    this.downloadArea.hidden = view.downloadText === null;
    if (view.downloadText !== null) {
      this.progressText.textContent = view.downloadText;
      const percent = Math.round((view.downloadFraction ?? 0) * 100);
      this.progressFill.style.width = `${percent}%`;
      this.progressTrack.setAttribute('aria-valuenow', String(percent));
    }

    this.ratingArea.hidden = !view.ratingPrompt;
    this.noticeArea.hidden = view.notice === null;
    this.noticeText.textContent = view.notice ?? '';

    this.errorArea.hidden = view.errorMessage === null;
    this.errorText.textContent = view.errorMessage ?? '';

    this.finishedArea.hidden = !view.finished;
    this.stoppedArea.hidden = !view.stopped;
    this.noContentArea.hidden = !view.noContent;
    this.backArea.hidden = !view.backToReading;

    if (this.openMenu === 'voice') this.refreshVoiceMenu(view);
    else this.voiceSignature = '';
    if (this.openMenu === 'speed') this.syncSlider(view);

    if (previous === null || previous.state !== view.state) {
      const text = stateAnnouncement(view.state, {
        stopped: view.stopped,
        errorMessage: view.errorMessage,
      });
      if (text !== null) this.announce(text);
    }
    if (previous !== null && previous.notice !== view.notice && view.notice !== null) {
      this.announce(view.notice);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.speedDebounce.cancel();
    this.shadow.removeEventListener('click', this.handleClick);
    this.shadow.removeEventListener('keydown', this.handleKeyDown);
    this.shadow.removeEventListener('pointerdown', this.handlePointerDown);
    this.shadow.removeEventListener('pointermove', this.handlePointerMove);
    this.shadow.removeEventListener('pointerup', this.handlePointerUp);
    this.shadow.removeEventListener('pointercancel', this.handlePointerUp);
    this.host.removeEventListener('pointermove', this.handlePointerMove);
    this.host.removeEventListener('pointerup', this.handlePointerUp);
    this.host.removeEventListener('pointercancel', this.handlePointerUp);
    this.host.removeEventListener('click', this.stopPageEvent);
    this.host.removeEventListener('mousedown', this.stopPageEvent);
    this.host.removeEventListener('dblclick', this.stopPageEvent);
    this.host.removeEventListener('keydown', this.stopPageEvent);
    this.document.removeEventListener('click', this.handleDocumentClick);
    this.window.removeEventListener('resize', this.handleResize);
    this.mediaQuery?.removeEventListener?.('change', this.handleResize);
    this.mediaQuery = null;
    this.host.remove();
  }

  // --- construction helpers -------------------------------------------------------------------

  /** Adopts the CSS string into this shadow root (constructable sheet, `<style>` fallback). */
  private adoptStyles(): void {
    const Ctor = (this.window as unknown as { CSSStyleSheet?: new () => CSSStyleSheet }).CSSStyleSheet ??
      (globalThis as { CSSStyleSheet?: new () => CSSStyleSheet }).CSSStyleSheet;
    if (typeof Ctor === 'function') {
      try {
        const sheet = new Ctor();
        sheet.replaceSync(PLAYER_CSS);
        this.shadow.adoptedStyleSheets = [sheet];
        return;
      } catch {
        // Constructable stylesheets unavailable; fall back to an element in our own shadow tree.
      }
    }
    const style = this.document.createElement('style');
    style.textContent = PLAYER_CSS;
    this.shadow.appendChild(style);
  }

  private element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ): HTMLElementTagNameMap[K] {
    const element = this.document.createElement(tag);
    if (className !== undefined) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  private text(tag: 'span' | 'p', value: string): HTMLElement {
    return this.element(tag, undefined, value);
  }

  private toolbarButton(
    action: string,
    label: string,
    ...children: Node[]
  ): HTMLButtonElement {
    const button = this.element('button', 'toolbar-button');
    button.type = 'button';
    button.dataset['action'] = action;
    button.classList.add(action);
    button.setAttribute('aria-label', label);
    button.title = label;
    button.append(...children);
    return button;
  }

  private chip(action: string, label: string, text: string): HTMLButtonElement {
    const button = this.element('button', 'chip');
    button.type = 'button';
    button.dataset['action'] = action;
    button.setAttribute('aria-label', label);
    button.textContent = text;
    return button;
  }

  private actionButton(action: string, label: string, variant?: 'primary'): HTMLButtonElement {
    const button = this.element('button', variant === 'primary' ? 'action primary' : 'action');
    button.type = 'button';
    button.dataset['action'] = action;
    button.textContent = label;
    return button;
  }

  private spinner(): HTMLSpanElement {
    const spinner = this.element('span', 'spinner');
    spinner.setAttribute('aria-hidden', 'true');
    return spinner;
  }

  private buildVoiceMenu(): HTMLElement {
    const menu = this.element('div', 'popover');
    menu.dataset['menu'] = 'voice';
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', 'Voice and language');
    menu.hidden = true;

    const title = this.text('p', 'Language');
    title.className = 'menu-title';
    const languages = this.element('div', 'lang-row');
    languages.dataset['role'] = 'languages';
    for (const option of [
      { value: 'auto' as const, label: 'Auto' },
      { value: 'en' as const, label: 'English' },
      { value: 'es' as const, label: 'Spanish' },
    ]) {
      const button = this.element('button', 'lang-option');
      button.type = 'button';
      button.dataset['lang'] = option.value;
      button.setAttribute('aria-pressed', 'false');
      button.textContent = option.label;
      languages.append(button);
    }

    const voiceTitle = this.text('p', 'Curated voices');
    voiceTitle.className = 'menu-title';
    const voices = this.element('div');
    voices.dataset['role'] = 'voices';
    voices.setAttribute('role', 'radiogroup');
    voices.setAttribute('aria-label', 'Voices');

    const more = this.element('button', 'more');
    more.type = 'button';
    more.dataset['role'] = 'more';
    more.textContent = 'More voices';

    menu.append(title, languages, voiceTitle, voices, more);
    return menu;
  }

  private buildSpeedMenu(): HTMLElement {
    const menu = this.element('div', 'popover');
    menu.dataset['menu'] = 'speed';
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', 'Reading speed');
    menu.hidden = true;

    const title = this.text('p', 'Speed');
    title.className = 'menu-title';
    const value = this.element('div', 'speed-value');
    value.dataset['role'] = 'speedValue';
    value.textContent = '1.0x';

    const sliderRow = this.element('div', 'slider-row');
    const slow = this.text('span', '0.5x');
    slow.className = 'edge-label';
    const slider = this.element('input');
    slider.type = 'range';
    slider.min = String(MIN_SPEED);
    slider.max = String(MAX_SPEED);
    slider.step = String(SPEED_STEP);
    slider.value = '1';
    slider.dataset['role'] = 'slider';
    slider.setAttribute('aria-label', 'Speed');
    slider.setAttribute('aria-valuetext', '1.0x');
    const fast = this.text('span', '2.0x');
    fast.className = 'edge-label';
    sliderRow.append(slow, slider, fast);

    const ticks = this.element('div', 'ticks');
    ticks.setAttribute('aria-hidden', 'true');
    for (const tick of TICK_VALUES) {
      const mark = this.element('span', 'tick', formatSpeed(tick));
      mark.style.left = `${((tick - MIN_SPEED) / (MAX_SPEED - MIN_SPEED)) * 100}%`;
      ticks.append(mark);
    }

    menu.append(title, value, sliderRow, ticks);
    return menu;
  }

  // --- interaction ---------------------------------------------------------------------------

  private readonly handleClick = (event: Event): void => {
    const target = event.target instanceof Element ? event.target : null;
    if (target === null) return;

    const voiceOption = target.closest<HTMLElement>('[data-voice]');
    if (voiceOption !== null && voiceOption.dataset['voice'] !== undefined) {
      this.onAction({ type: 'setVoice', voice: voiceOption.dataset['voice'] });
      return;
    }

    const langOption = target.closest<HTMLElement>('[data-lang]');
    if (langOption !== null) {
      const value = langOption.dataset['lang'];
      if (value === 'auto' || value === 'en' || value === 'es') {
        this.onAction({ type: 'setLangOverride', langOverride: value });
      }
      return;
    }

    const actionElement = target.closest<HTMLElement>('[data-action]');
    if (actionElement === null) {
      // A click inside a menu (slider track, menu padding) never closes it; a click elsewhere on
      // the player background does.
      if (target.closest('.popover') === null) this.closeMenus();
      return;
    }

    switch (actionElement.dataset['action']) {
      case 'previous':
        this.onAction({ type: 'previous' });
        break;
      case 'next':
        this.onAction({ type: 'next' });
        break;
      case 'play':
        this.onAction({ type: 'togglePlay' });
        break;
      case 'close':
      case 'stop':
        this.onAction({ type: 'stop' });
        break;
      case 'voice':
        this.toggleMenu('voice');
        break;
      case 'speed':
        this.toggleMenu('speed');
        break;
      case 'consent':
        this.closeMenus();
        this.onAction({ type: 'consent' });
        break;
      case 'decline':
        this.closeMenus();
        this.onAction({ type: 'decline' });
        break;
      case 'cancelDownload':
        this.onAction({ type: 'cancelDownload' });
        break;
      case 'settings':
        this.onAction({ type: 'openSettings' });
        break;
      case 'rate':
        this.onAction({ type: 'rate' });
        break;
      case 'dismissRating':
        this.onAction({ type: 'dismissRating' });
        break;
      case 'retry':
        this.onAction({ type: 'retry' });
        break;
      case 'readAgain':
        this.onAction({ type: 'readAgain' });
        break;
      case 'readWholePage':
        this.onAction({ type: 'readWholePage' });
        break;
      case 'selectText':
        this.onAction({ type: 'selectText' });
        break;
      case 'backToReading':
        this.onAction({ type: 'backToReading' });
        break;
      default:
        break;
    }
  };

  private readonly handleKeyDown = (event: Event): void => {
    const keyboard = event as KeyboardEvent;
    if (keyboard.key === 'Escape' && this.openMenu !== null) {
      this.closeMenus();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const action = playerKeyAction(keyboard);
    if (action === null) return;
    event.preventDefault();
    event.stopPropagation();
    switch (action) {
      case 'toggle':
        this.onAction({ type: 'togglePlay' });
        break;
      case 'previous':
        this.onAction({ type: 'previous' });
        break;
      case 'next':
        this.onAction({ type: 'next' });
        break;
      case 'stop':
        this.onAction({ type: 'stop' });
        break;
    }
  };

  private readonly handleDocumentClick = (event: MouseEvent): void => {
    if (event.target === this.host) return;
    this.closeMenus();
  };

  private readonly stopPageEvent = (event: Event): void => {
    event.stopPropagation();
  };

  private readonly handleResize = (): void => {
    this.updateCollapsed();
    if (this.host.classList.contains('dragged')) {
      this.applyPosition(this.currentPosition());
    }
    if (this.openMenu === 'voice') this.positionMenu(this.voiceMenu);
    if (this.openMenu === 'speed') this.positionMenu(this.speedMenu);
  };

  // --- menus ---------------------------------------------------------------------------------

  private toggleMenu(menu: 'voice' | 'speed'): void {
    if (this.openMenu === menu) {
      this.closeMenus();
      return;
    }
    this.openMenu = menu;
    const active = menu === 'voice' ? this.voiceMenu : this.speedMenu;
    this.positionMenu(active);
    this.voiceMenu.hidden = menu !== 'voice';
    this.speedMenu.hidden = menu !== 'speed';
    this.voiceButton.setAttribute('aria-expanded', String(menu === 'voice'));
    this.speedButton.setAttribute('aria-expanded', String(menu === 'speed'));
    if (this.view !== null) {
      if (menu === 'voice') this.refreshVoiceMenu(this.view);
      else this.syncSlider(this.view);
    }
  }

  /**
   * Anchors the popover to the panel's right edge but keeps it inside the viewport, even after the
   * player was dragged to a corner (UI-3). One layout read per menu opening.
   */
  private positionMenu(menu: HTMLElement): void {
    const panelRect = this.panel.getBoundingClientRect();
    const width = Math.min(340, Math.max(200, this.window.innerWidth - 24));
    const viewportLeft = clampPlayerLeft(
      panelRect.right - width - 6,
      width,
      this.window.innerWidth,
      8,
    );
    menu.style.width = `${width}px`;
    menu.style.left = `${viewportLeft - panelRect.left}px`;
    menu.style.right = 'auto';
  }

  private closeMenus(): void {
    if (this.openMenu === null) return;
    this.openMenu = null;
    this.voiceMenu.hidden = true;
    this.speedMenu.hidden = true;
    this.voiceButton.setAttribute('aria-expanded', 'false');
    this.speedButton.setAttribute('aria-expanded', 'false');
  }

  private voiceSignatureFor(view: PlayerView): string {
    return [
      view.lang,
      view.langOverride,
      view.voiceByLang.en,
      view.voiceByLang.es,
      this.moreVoices ? 'more' : 'less',
    ].join('|');
  }

  private refreshVoiceMenu(view: PlayerView): void {
    const signature = this.voiceSignatureFor(view);
    if (signature === this.voiceSignature) return;
    this.voiceSignature = signature;

    for (const button of this.langRow.querySelectorAll<HTMLButtonElement>('[data-lang]')) {
      button.setAttribute('aria-pressed', String(button.dataset['lang'] === view.langOverride));
    }

    const focusedVoice =
      this.shadow.activeElement instanceof HTMLElement
        ? this.shadow.activeElement.dataset['voice']
        : undefined;

    const current = view.voiceByLang[view.lang] ?? LANGUAGES[view.lang].defaultVoice;
    const voices: VoiceInfo[] = curatedVoices(view.lang);
    if (this.moreVoices) voices.push(...moreVoices(view.lang));

    this.voiceList.replaceChildren(
      ...voices.map((voice) => this.voiceMenuItem(voice, voice.id === current)),
    );

    const hasMore = moreVoices(view.lang).length > 0;
    this.moreButton.hidden = !hasMore;
    this.moreButton.textContent = this.moreVoices ? 'Fewer voices' : 'More voices';

    if (focusedVoice !== undefined) {
      const next = this.voiceList.querySelector<HTMLElement>(
        `[data-voice="${focusedVoice.replace(/"/g, '')}"]`,
      );
      next?.focus();
    }
  }

  private voiceMenuItem(voice: VoiceInfo, checked: boolean): HTMLButtonElement {
    const button = this.element('button', 'menu-item');
    button.type = 'button';
    button.dataset['voice'] = voice.id;
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(checked));

    const label = this.text('span', voice.label);
    const meta = this.text('span', voice.gender === 'female' ? 'F' : 'M');
    meta.title = voice.description;
    meta.className = 'menu-meta';
    const check = createIcon(this.document, 'check');
    check.classList.add('check');

    const right = this.element('span');
    right.className = 'menu-meta';
    right.append(meta, check);
    button.append(label, right);
    return button;
  }

  private readonly handleMoreVoices = (): void => {
    this.moreVoices = !this.moreVoices;
    this.voiceSignature = '';
    if (this.view !== null) this.refreshVoiceMenu(this.view);
  };

  private syncSlider(view: PlayerView): void {
    if (this.shadow.activeElement !== this.slider) this.slider.value = String(view.speed);
    this.slider.setAttribute('aria-valuetext', view.speedLabel);
    this.speedValue.textContent = view.speedLabel;
  }

  private readonly handleSliderInput = (): void => {
    const value = Number.parseFloat(this.slider.value);
    const label = formatSpeed(value);
    this.speedValue.textContent = label;
    this.slider.setAttribute('aria-valuetext', label);
    this.speedButton.textContent = label;
    this.speedDebounce.push(value);
  };

  private readonly handleSliderChange = (): void => {
    this.speedDebounce.flush();
  };

  // --- dragging ------------------------------------------------------------------------------

  private readonly handlePointerDown = (event: Event): void => {
    const pointer = event as PointerEvent;
    if (pointer.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target === null) return;
    if (target.closest('button, input, a, .popover') !== null) return;
    const rect = this.host.getBoundingClientRect();
    this.drag = {
      pointerId: pointer.pointerId,
      startX: pointer.clientX,
      startLeft: rect.left,
      width: rect.width,
      moved: false,
    };
    try {
      this.host.setPointerCapture(pointer.pointerId);
    } catch {
      // Pointer capture is a nicety; dragging still works without it.
    }
    event.preventDefault();
  };

  private readonly handlePointerMove = (event: Event): void => {
    const drag = this.drag;
    if (drag === null) return;
    const delta = (event as PointerEvent).clientX - drag.startX;
    if (Math.abs(delta) > 3) drag.moved = true;
    if (!drag.moved) return;
    const left = clampPlayerLeft(drag.startLeft + delta, drag.width, this.window.innerWidth);
    this.host.style.transform = 'none';
    this.host.style.left = `${left}px`;
    this.host.classList.add('dragged');
  };

  private readonly handlePointerUp = (event: Event): void => {
    const drag = this.drag;
    if (drag === null) return;
    this.drag = null;
    try {
      this.host.releasePointerCapture(drag.pointerId);
    } catch {
      // Already released.
    }
    if (!drag.moved) return;
    const left = clampPlayerLeft(
      this.host.getBoundingClientRect().left,
      drag.width,
      this.window.innerWidth,
    );
    this.host.style.left = `${left}px`;
    this.onAction({ type: 'dragEnd', position: { x: Math.round(left), y: this.topOffset() } });
    event.preventDefault();
  };

  // --- position / responsive -----------------------------------------------------------------

  private persistedPosition: PlayerPosition | null = null;

  private applyPosition(position: PlayerPosition | null): void {
    this.persistedPosition = position;
    if (position === null) {
      this.host.classList.remove('dragged');
      this.host.style.transform = 'translateX(-50%)';
      this.host.style.left = '50%';
      this.host.style.top = '12px';
      return;
    }
    const width = this.host.getBoundingClientRect().width;
    const left = clampPlayerLeft(position.x, width, this.window.innerWidth);
    this.host.classList.add('dragged');
    this.host.style.transform = 'none';
    this.host.style.left = `${left}px`;
    this.host.style.top = `${Math.max(0, position.y)}px`;
  }

  private currentPosition(): PlayerPosition {
    const left = Number.parseFloat(this.host.style.left);
    return {
      x: Number.isFinite(left) ? left : 0,
      y: this.topOffset(),
    };
  }

  private topOffset(): number {
    const top = Number.parseFloat(this.host.style.top);
    return Number.isFinite(top) ? Math.max(0, top) : 12;
  }

  private updateCollapsed(): void {
    const collapsed = this.window.innerWidth < 600;
    this.panel.classList.toggle('collapsed', collapsed);
    if (collapsed) this.closeMenus();
  }
}
