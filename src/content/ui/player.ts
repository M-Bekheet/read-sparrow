/**
 * The floating player: a single host element with a closed shadow root (UI-2, UI-3).
 *
 * The player only renders the `PlayerView` it is given and reports user intent through
 * `PlayerAction`s. It owns nothing about playback: no queue, no state machine, no voice storage.
 *
 * Closed shadow DOM keeps page CSS out and our CSS in; the page DOM gains exactly one element.
 */

import {
  curatedVoices,
  moreVoices,
  normalizeVoiceForLang,
  type Lang,
  type VoiceInfo,
} from '../../shared/languages';
import { MODEL_VARIANTS, type ModelVariant } from '../../engine/download';
import { MODEL_CHOICES } from '../../shared/system-check';
import type { LangOverride, PlayerPosition } from '../../shared/settings';
import { MAX_SPEED, MIN_SPEED, SPEED_STEP } from '../../shared/settings';
import { DebouncedValue } from './debounce';
import { createIcon } from './icons';
import { playerKeyAction } from './keyboard';
import {
  BUBBLE_INSET,
  BUBBLE_SIZE,
  NO_SAFE_AREA,
  clampBubblePosition,
  clampPlayerLeft,
  defaultBubblePosition,
  consentPrompt,
  formatSpeed,
  stateAnnouncement,
  type PlayerView,
  type SafeAreaInsets,
} from './model';
import { PLAYER_CSS } from './styles';
import { STORE_NAMES, reviewStore } from '../../shared/platform';

export type PlayerAction =
  | { type: 'togglePlay' }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'previous' }
  | { type: 'next' }
  | { type: 'prevSentence' }
  | { type: 'nextSentence' }
  | { type: 'setVoice'; voice: string }
  /** Audition a voice from the voice menu; never selects it. */
  | { type: 'previewVoice'; lang: Lang; voice: string }
  | { type: 'setSpeed'; speed: number }
  | { type: 'setLangOverride'; langOverride: LangOverride }
  | { type: 'stop' }
  /** Accept the download of `variant` (the model chosen in the prompt). */
  | { type: 'consent'; variant: ModelVariant }
  | { type: 'decline' }
  | { type: 'cancelDownload' }
  | { type: 'openSettings' }
  | { type: 'rate' }
  | { type: 'dismissRating' }
  | { type: 'retry' }
  | { type: 'report' }
  | { type: 'readAgain' }
  | { type: 'readWholePage' }
  | { type: 'selectText' }
  | { type: 'backToReading' }
  | { type: 'minimize' }
  | { type: 'expand' }
  | { type: 'dragEnd'; position: PlayerPosition }
  | { type: 'bubbleDragEnd'; position: PlayerPosition };

export interface PlayerOptions {
  document: Document;
  window: Window;
  /** Persisted top-edge position from `chrome.storage.local`, or null to centre the player. */
  position: PlayerPosition | null;
  /** Persisted bubble top-left, or null for the default bottom-right corner. */
  bubblePosition: PlayerPosition | null;
  onAction: (action: PlayerAction) => void;
  /**
   * Height of the page's own bar at the top of the viewport (the PDF reader's toolbar), which the
   * centred player starts below instead of covering. Zero (the default) on web pages.
   */
  topInset?: () => number;
}

const TOOLBAR_HEIGHT = 44;
/** Gap between the top of the viewport (or the page's bar) and the centred player. */
const DEFAULT_TOP = 12;
const SPEED_DEBOUNCE_MS = 250;
const TICK_VALUES = [1, 1.5, 2, 2.5, 3] as const;

export class Player {
  private readonly document: Document;
  private readonly window: Window;
  private readonly onAction: (action: PlayerAction) => void;
  private readonly topInset: () => number;
  private readonly host: HTMLElement;
  private readonly shadow: ShadowRoot;
  private readonly panel: HTMLElement;
  private readonly playButton: HTMLButtonElement;
  private readonly playIcon: SVGSVGElement;
  private readonly pauseIcon: SVGSVGElement;
  private readonly busySpinner: HTMLSpanElement;
  private readonly minimizeButton: HTMLButtonElement;
  private readonly bubble: HTMLElement;
  private readonly bubblePlay: HTMLButtonElement;
  private readonly bubblePlayIcon: SVGSVGElement;
  private readonly bubblePauseIcon: SVGSVGElement;
  private readonly bubbleBusySpinner: HTMLSpanElement;
  private readonly bubbleExpand: HTMLButtonElement;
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
  private readonly consentChoices: HTMLElement;
  private readonly consentHint: HTMLElement;
  private readonly ratingArea: HTMLElement;
  private readonly downloadArea: HTMLElement;
  private readonly progressFill: HTMLElement;
  private readonly progressTrack: HTMLElement;
  private readonly progressText: HTMLElement;
  private readonly noticeArea: HTMLElement;
  private readonly noticeText: HTMLElement;
  private readonly errorArea: HTMLElement;
  private readonly errorText: HTMLElement;
  private readonly reportButton: HTMLButtonElement;
  private readonly finishedArea: HTMLElement;
  private readonly stoppedArea: HTMLElement;
  private readonly noContentArea: HTMLElement;
  private readonly backArea: HTMLElement;

  private readonly speedDebounce: DebouncedValue<number>;
  private view: PlayerView | null = null;
  private mounted = false;
  private openMenu: 'voice' | 'speed' | null = null;
  private moreVoices = false;
  /** The model picked in the consent prompt; null until the user picks (then the active one counts). */
  private consentVariant: ModelVariant | null = null;
  private consentSignature = '';
  private voiceSignature = '';
  private lastAnnouncement = '';
  private mediaQuery: MediaQueryList | null = null;
  private drag: {
    pointerId: number;
    /** Element holding pointer capture; events keep coming to it after the pointer leaves. */
    capture: Element;
    startX: number;
    startY: number;
    startLeft: number;
    startTop: number;
    width: number;
    /** The bubble moves in both axes; the top bar only along the top edge. */
    vertical: boolean;
    moved: boolean;
  } | null = null;
  /** A drag on the bubble's play button must not also toggle playback on release. */
  private suppressClick = false;
  private minimized = false;
  private persistedBubblePosition: PlayerPosition | null;
  private safeAreaInsets: SafeAreaInsets | null = null;
  private destroyed = false;

  constructor(options: PlayerOptions) {
    this.document = options.document;
    this.window = options.window;
    this.topInset = options.topInset ?? (() => 0);
    this.onAction = options.onAction;
    this.persistedBubblePosition = options.bubblePosition;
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
    this.minimizeButton = this.toolbarButton(
      'minimize',
      'Minimize player',
      createIcon(this.document, 'minimize'),
    );
    const close = this.toolbarButton('close', 'Stop reading', createIcon(this.document, 'close'));

    const firstDivider = this.element('span', 'divider');
    firstDivider.setAttribute('aria-hidden', 'true');
    const secondDivider = this.element('span', 'divider');
    secondDivider.setAttribute('aria-hidden', 'true');
    // Minimize and close sit together at the end of the bar, like a window's title-bar controls.
    const windowControls = this.element('span', 'window-controls');
    windowControls.append(this.minimizeButton, close);

    row.append(
      previous,
      this.playButton,
      next,
      firstDivider,
      this.voiceButton,
      this.speedButton,
      secondDivider,
      settings,
      windowControls,
    );

    this.consentText = this.element('span');
    const consentArea = this.element('div', 'area strong');
    consentArea.dataset['area'] = 'consent';
    this.consentChoices = this.element('div', 'consent-choices');
    this.consentChoices.setAttribute('role', 'radiogroup');
    this.consentChoices.setAttribute('aria-label', 'Voice model');
    this.consentHint = this.element('span', 'consent-hint');
    consentArea.append(
      this.consentText,
      this.consentChoices,
      this.actionButton('consent', 'Download', 'primary'),
      this.actionButton('decline', 'Cancel'),
      this.consentHint,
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
    this.reportButton = this.actionButton('report', 'Report a problem');
    this.reportButton.classList.add('link');
    errorArea.append(this.errorText, this.actionButton('retry', 'Try again'), this.reportButton);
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
      this.text('span', `Enjoying it? A rating on ${STORE_NAMES[reviewStore(this.document.defaultView?.navigator ?? {})]} helps others find it.`),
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

    // Minimized bubble: the play/pause circle is also the drag handle (a click still toggles),
    // and the small corner control restores the full bar.
    this.bubblePlayIcon = createIcon(this.document, 'play');
    this.bubblePauseIcon = createIcon(this.document, 'pause');
    this.bubblePauseIcon.setAttribute('hidden', '');
    this.bubbleBusySpinner = this.spinner();
    this.bubbleBusySpinner.hidden = true;
    this.bubblePlay = this.element('button', 'bubble-play');
    this.bubblePlay.type = 'button';
    this.bubblePlay.dataset['action'] = 'play';
    this.bubblePlay.setAttribute('aria-label', 'Play');
    this.bubblePlay.title = 'Play';
    this.bubblePlay.append(this.bubblePlayIcon, this.bubblePauseIcon, this.bubbleBusySpinner);

    this.bubbleExpand = this.element('button', 'bubble-expand');
    this.bubbleExpand.type = 'button';
    this.bubbleExpand.dataset['action'] = 'expand';
    this.bubbleExpand.setAttribute('aria-label', 'Expand player');
    this.bubbleExpand.title = 'Expand player';
    this.bubbleExpand.append(createIcon(this.document, 'expand'));

    this.bubble = this.element('div', 'bubble');
    this.bubble.setAttribute('role', 'group');
    this.bubble.setAttribute('aria-label', 'Read aloud player, minimized');
    this.bubble.hidden = true;
    this.bubble.append(this.bubblePlay, this.bubbleExpand);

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
    );
    // The live region lives outside the panel so announcements still reach screen readers while
    // the bar is hidden (minimized).
    this.shadow.append(this.panel, this.bubble, this.status);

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
    // Minimized, the bubble floats at the bottom and never covers the top of the page.
    if (this.minimized) return 0;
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
    this.bubble.dataset['theme'] = view.theme;
    this.paintPrimary(
      this.playButton,
      { play: this.playIcon, pause: this.pauseIcon, spinner: this.busySpinner },
      view,
    );
    this.paintPrimary(
      this.bubblePlay,
      { play: this.bubblePlayIcon, pause: this.bubblePauseIcon, spinner: this.bubbleBusySpinner },
      view,
    );

    this.voiceButton.textContent = view.voiceLabel;
    this.voiceButton.setAttribute('aria-label', view.voiceAriaLabel);
    this.voiceButton.title = view.voiceAriaLabel;

    this.speedButton.textContent = view.speedLabel;
    this.speedButton.setAttribute('aria-label', `Speed: ${view.speedLabel}`);
    this.speedButton.title = `Speed: ${view.speedLabel}`;

    this.renderConsent(view);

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
    this.reportButton.hidden = !view.errorReportable;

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
    this.applyMinimized(view.minimized, previous);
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

  /** Mirrors playback state on the bar's and the bubble's primary button (one glyph at a time). */
  private paintPrimary(
    button: HTMLButtonElement,
    glyphs: { play: SVGSVGElement; pause: SVGSVGElement; spinner: HTMLElement },
    view: PlayerView,
  ): void {
    button.setAttribute('aria-label', view.primaryLabel);
    button.title = view.primaryLabel;
    button.classList.toggle('is-busy', view.busy);
    glyphs.spinner.hidden = !view.busy;
    glyphs.play.toggleAttribute('hidden', view.busy || view.playing);
    glyphs.pause.toggleAttribute('hidden', view.busy || !view.playing);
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
    const slow = this.text('span', formatSpeed(MIN_SPEED));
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
    const fast = this.text('span', formatSpeed(MAX_SPEED));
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
    // The click that follows a bubble drag must not also toggle playback.
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (target === null) return;

    const consentModel = target.closest<HTMLElement>('[data-consent-model]');
    if (consentModel !== null) {
      const picked = consentModel.dataset['consentModel'];
      if (MODEL_VARIANTS.some((variant) => variant === picked)) {
        this.consentVariant = picked as ModelVariant;
        if (this.view !== null) this.renderConsent(this.view);
      }
      return;
    }

    const previewOption = target.closest<HTMLElement>('[data-preview-voice]');
    if (previewOption !== null && previewOption.dataset['previewVoice'] !== undefined) {
      // A sample only: it neither selects the voice nor closes the menu.
      event.stopPropagation();
      if (this.view !== null) {
        this.onAction({ type: 'previewVoice', lang: this.view.lang, voice: previewOption.dataset['previewVoice'] });
      }
      return;
    }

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
        this.onAction({ type: 'consent', variant: this.consentVariant ?? this.view?.modelVariant ?? 'nano' });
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
      case 'report':
        this.onAction({ type: 'report' });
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
      case 'minimize':
        this.onAction({ type: 'minimize' });
        break;
      case 'expand':
        this.onAction({ type: 'expand' });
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
      case 'previousSentence':
        this.onAction({ type: 'prevSentence' });
        break;
      case 'nextSentence':
        this.onAction({ type: 'nextSentence' });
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
    // Safe-area insets change with orientation and window size; re-read them when needed.
    this.safeAreaInsets = null;
    if (this.minimized) {
      this.applyBubblePosition(this.persistedBubblePosition);
    } else if (this.host.classList.contains('dragged')) {
      this.applyPosition(this.currentPosition());
    } else {
      // The page's bar can wrap onto a second line in a narrower window.
      this.applyPosition(null);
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

  /** The first-run prompt: the question, a Nano/Mini choice with the device recommendation, Download. */
  private renderConsent(view: PlayerView): void {
    this.consentArea.hidden = !view.showConsent;
    if (!view.showConsent) {
      this.consentVariant = null;
      return;
    }
    const chosen = this.consentVariant ?? view.modelVariant;
    // The controller's size is for the model it proposes; the pills carry the sizes of both.
    this.consentText.textContent = chosen === view.modelVariant ? view.consentText : consentPrompt();
    const recommended = view.recommendedModel;
    this.consentHint.hidden = recommended === null;
    this.consentHint.textContent = recommended === null ? '' : recommended.reason;

    const signature = [chosen, recommended?.variant ?? ''].join('|');
    if (signature === this.consentSignature) return;
    this.consentSignature = signature;
    const focused = this.shadow.activeElement instanceof HTMLElement ? this.shadow.activeElement.dataset['consentModel'] : undefined;
    this.consentChoices.replaceChildren(
      ...MODEL_VARIANTS.map((variant) => {
        const pill = this.element('button', 'pill');
        pill.type = 'button';
        pill.dataset['consentModel'] = variant;
        pill.setAttribute('role', 'radio');
        pill.setAttribute('aria-checked', String(variant === chosen));
        pill.append(this.text('span', MODEL_CHOICES[variant].consent));
        if (recommended?.variant === variant) pill.append(this.element('span', 'pill-badge', 'Recommended'));
        return pill;
      }),
    );
    if (focused !== undefined) this.consentChoices.querySelector<HTMLElement>(`[data-consent-model="${focused}"]`)?.focus();
  }

  private voiceSignatureFor(view: PlayerView): string {
    return [
      view.lang,
      view.langOverride,
      view.voiceByLang.en,
      view.voiceByLang.es,
      view.modelVariant,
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

    const current = normalizeVoiceForLang(view.voiceByLang[view.lang], view.lang, view.modelVariant);
    const voices: VoiceInfo[] = curatedVoices(view.lang, view.modelVariant);
    if (this.moreVoices) voices.push(...moreVoices(view.lang, view.modelVariant));

    this.voiceList.replaceChildren(
      ...voices.map((voice) => this.voiceMenuRow(voice, voice.id === current)),
    );

    const hasMore = moreVoices(view.lang, view.modelVariant).length > 0;
    this.moreButton.hidden = !hasMore;
    this.moreButton.textContent = this.moreVoices ? 'Fewer voices' : 'More voices';

    if (focusedVoice !== undefined) {
      const next = this.voiceList.querySelector<HTMLElement>(
        `[data-voice="${focusedVoice.replace(/"/g, '')}"]`,
      );
      next?.focus();
    }
  }

  /** One row: the radio button that selects the voice, and a sibling button that previews it. */
  private voiceMenuRow(voice: VoiceInfo, checked: boolean): HTMLElement {
    const row = this.element('div', 'voice-row');
    const preview = this.element('button', 'preview-voice');
    preview.type = 'button';
    preview.dataset['previewVoice'] = voice.id;
    preview.setAttribute('aria-label', `Preview ${voice.label}`);
    preview.title = 'Preview voice';
    preview.append(createIcon(this.document, 'play'));
    row.append(this.voiceMenuItem(voice, checked), preview);
    return row;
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

    const onBubble = this.minimized && target.closest('.bubble') !== null;
    if (onBubble) {
      // The play surface is also the drag handle; the small expand control never drags.
      if (target.closest('[data-action="expand"]') !== null) return;
    } else {
      if (this.minimized) return;
      if (target.closest('button, input, a, .popover') !== null) return;
    }

    const rect = this.host.getBoundingClientRect();
    // The bar captures on the host (nothing interactive under the pointer). The bubble captures
    // on the pressed element: capturing on the host would retarget its play button's click to the
    // host, and the button would never activate.
    const capture = onBubble ? target : this.host;
    this.drag = {
      pointerId: pointer.pointerId,
      capture,
      startX: pointer.clientX,
      startY: pointer.clientY,
      startLeft: rect.left,
      startTop: rect.top,
      width: rect.width,
      vertical: onBubble,
      moved: false,
    };
    this.suppressClick = false;
    try {
      capture.setPointerCapture(pointer.pointerId);
    } catch {
      // Pointer capture is a nicety; dragging still works without it.
    }
    // The bubble's button must still receive its click; the bar has no button under the pointer.
    if (!onBubble) event.preventDefault();
  };

  private readonly handlePointerMove = (event: Event): void => {
    const drag = this.drag;
    if (drag === null) return;
    const pointer = event as PointerEvent;
    const deltaX = pointer.clientX - drag.startX;
    const deltaY = pointer.clientY - drag.startY;
    if (!drag.moved && (Math.abs(deltaX) > 3 || (drag.vertical && Math.abs(deltaY) > 3))) {
      drag.moved = true;
    }
    if (!drag.moved) return;
    this.host.classList.add('dragged');
    this.host.style.transform = 'none';
    if (drag.vertical) {
      const next = clampBubblePosition(
        { x: drag.startLeft + deltaX, y: drag.startTop + deltaY },
        BUBBLE_SIZE,
        this.window.innerWidth,
        this.window.innerHeight,
      );
      this.host.style.left = `${next.x}px`;
      this.host.style.top = `${next.y}px`;
      event.preventDefault();
      return;
    }
    const left = clampPlayerLeft(drag.startLeft + deltaX, drag.width, this.window.innerWidth);
    this.host.style.left = `${left}px`;
  };

  private readonly handlePointerUp = (event: Event): void => {
    const drag = this.drag;
    if (drag === null) return;
    this.drag = null;
    try {
      drag.capture.releasePointerCapture(drag.pointerId);
    } catch {
      // Already released.
    }
    if (!drag.moved) return;
    if (drag.vertical) {
      const clamped = clampBubblePosition(
        { x: Number.parseFloat(this.host.style.left), y: Number.parseFloat(this.host.style.top) },
        BUBBLE_SIZE,
        this.window.innerWidth,
        this.window.innerHeight,
      );
      const position = { x: Math.round(clamped.x), y: Math.round(clamped.y) };
      this.host.style.left = `${position.x}px`;
      this.host.style.top = `${position.y}px`;
      this.persistedBubblePosition = position;
      // The pointerup of a drag would otherwise also activate the play button.
      this.suppressClick = true;
      this.window.setTimeout(() => {
        this.suppressClick = false;
      }, 0);
      this.onAction({ type: 'bubbleDragEnd', position });
      event.preventDefault();
      return;
    }
    const left = clampPlayerLeft(
      this.host.getBoundingClientRect().left,
      drag.width,
      this.window.innerWidth,
    );
    this.host.style.left = `${left}px`;
    const position = { x: Math.round(left), y: this.topOffset() };
    // Expanding from the bubble restores this position, not the one the session started with.
    this.persistedPosition = position;
    this.onAction({ type: 'dragEnd', position });
    event.preventDefault();
  };

  // --- minimized bubble ----------------------------------------------------------------------

  /** Switches between the bar and the bubble; focus follows the control that stayed visible. */
  private applyMinimized(minimized: boolean, previous: PlayerView | null): void {
    const changed = this.minimized !== minimized;
    this.minimized = minimized;
    this.panel.hidden = minimized;
    this.bubble.hidden = !minimized;
    this.host.classList.toggle('minimized', minimized);
    if (!changed) return;
    if (minimized) {
      this.closeMenus();
      this.applyBubblePosition(this.persistedBubblePosition);
      // A session restored as minimized must not steal focus from the page on load.
      if (previous !== null) {
        this.bubblePlay.focus({ preventScroll: true });
        this.announce('Player minimized');
      }
      return;
    }
    this.applyPosition(this.persistedPosition);
    if (previous !== null) {
      this.minimizeButton.focus({ preventScroll: true });
      this.announce('Player expanded');
    }
  }

  /** Clamps and applies the bubble's top-left; null recomputes the default bottom-right corner. */
  private applyBubblePosition(position: PlayerPosition | null): void {
    const next =
      position === null
        ? defaultBubblePosition(
            this.window.innerWidth,
            this.window.innerHeight,
            BUBBLE_SIZE,
            BUBBLE_INSET,
            this.safeArea(),
          )
        : clampBubblePosition(
            position,
            BUBBLE_SIZE,
            this.window.innerWidth,
            this.window.innerHeight,
          );
    this.host.style.transform = 'none';
    this.host.style.left = `${Math.round(next.x)}px`;
    this.host.style.top = `${Math.round(next.y)}px`;
  }

  /**
   * Device safe-area insets, read from a zero-size probe whose padding uses `env()`. Zero on
   * browsers or pages that do not expose them (no notch, no rounded corners, no home bar).
   */
  private safeArea(): SafeAreaInsets {
    if (this.safeAreaInsets !== null) return this.safeAreaInsets;
    const probe = this.element('div', 'safe-area-probe');
    probe.setAttribute('aria-hidden', 'true');
    this.shadow.appendChild(probe);
    let insets: SafeAreaInsets = NO_SAFE_AREA;
    try {
      const style = this.window.getComputedStyle(probe);
      const read = (value: string): number => {
        const pixels = Number.parseFloat(value);
        return Number.isFinite(pixels) && pixels > 0 ? pixels : 0;
      };
      insets = {
        top: read(style.paddingTop),
        right: read(style.paddingRight),
        bottom: read(style.paddingBottom),
        left: read(style.paddingLeft),
      };
    } catch {
      // An exotic document without computed styles: the default insets apply.
    }
    probe.remove();
    this.safeAreaInsets = insets;
    return insets;
  }

  // --- position / responsive -----------------------------------------------------------------

  private persistedPosition: PlayerPosition | null = null;

  private applyPosition(position: PlayerPosition | null): void {
    this.persistedPosition = position;
    if (position === null) {
      this.host.classList.remove('dragged');
      this.host.style.transform = 'translateX(-50%)';
      this.host.style.left = '50%';
      this.host.style.top = `${DEFAULT_TOP + Math.max(0, this.topInset())}px`;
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
    return Number.isFinite(top) ? Math.max(0, top) : DEFAULT_TOP;
  }

  private updateCollapsed(): void {
    const collapsed = this.window.innerWidth < 600;
    this.panel.classList.toggle('collapsed', collapsed);
    if (collapsed) this.closeMenus();
  }
}
