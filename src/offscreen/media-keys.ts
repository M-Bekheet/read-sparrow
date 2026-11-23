/**
 * Hardware media keys (play/pause, previous, next) through the Media Session API.
 *
 * Why not `chrome.commands` with `MediaPlayPause`: a registered media-key command makes Chrome own
 * the media keys for as long as the extension is installed, so they stop working for YouTube or
 * Spotify even when nothing is being read. A media session only claims the keys while reading is
 * active and gives them back when it ends.
 *
 * Chrome only creates a media session for a playing media element, not for Web Audio, so while a
 * session is active a silent looping <audio> element plays next to the real Web Audio output. It is
 * longer than 5 seconds because Chrome ignores shorter media for media sessions.
 */

import type { Scope } from '../shared/ids';
import type { ContentCommand, PlaybackState } from '../shared/messages';

export type MediaKeyCommand = 'play' | 'pause' | 'previous' | 'next' | 'stop';

/** What the media session should show for a playback state; `null` releases the media keys. */
export function mediaSessionStateFor(state: PlaybackState): 'playing' | 'paused' | null {
  switch (state) {
    case 'playing':
    case 'buffering':
    case 'loadingModel':
      return 'playing';
    case 'paused':
    case 'downloadConsent':
      return 'paused';
    default:
      return null;
  }
}

/** The controller command for a media key in the current state, or null to ignore the key. */
export function commandForMediaKey(
  key: MediaKeyCommand,
  state: PlaybackState,
  scope: Scope,
): ContentCommand | null {
  switch (key) {
    case 'play':
      return state === 'paused' ? { type: 'resume', ...scope } : null;
    case 'pause':
      return mediaSessionStateFor(state) === 'playing' ? { type: 'pause', ...scope } : null;
    case 'previous':
      return { type: 'prevBlock', ...scope };
    case 'next':
      return { type: 'nextBlock', ...scope };
    case 'stop':
      return { type: 'stop', ...scope };
  }
}

/** A silent mono WAV (8 kHz, 8-bit) of the given length. */
export function silentWav(seconds: number): Uint8Array<ArrayBuffer> {
  const sampleRate = 8000;
  const samples = Math.round(seconds * sampleRate);
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true); // byte rate
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  ascii(36, 'data');
  view.setUint32(40, samples, true);
  bytes.fill(128, 44); // 8-bit PCM silence is the midpoint
  return bytes;
}

export interface MediaKeysOptions {
  document: Document;
  mediaSession: MediaSession;
  onCommand: (command: MediaKeyCommand) => void;
  title: string;
}

export class MediaKeys {
  private audio: HTMLAudioElement | null = null;
  private url: string | null = null;
  private current: 'playing' | 'paused' | null = null;

  constructor(private readonly options: MediaKeysOptions) {}

  update(state: PlaybackState): void {
    const next = mediaSessionStateFor(state);
    if (next === this.current) return;
    this.current = next;
    if (next === null) {
      this.release();
      return;
    }
    const audio = this.ensureAudio();
    const session = this.options.mediaSession;
    session.playbackState = next;
    if (next === 'playing') {
      // Rejections (no autoplay permission) only cost the media keys, never the reading itself.
      void audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }

  private ensureAudio(): HTMLAudioElement {
    if (this.audio !== null) return this.audio;
    const { document, mediaSession, onCommand, title } = this.options;
    this.url = URL.createObjectURL(new Blob([silentWav(10)], { type: 'audio/wav' }));
    const audio = document.createElement('audio');
    audio.loop = true;
    audio.src = this.url;
    document.body.append(audio);
    this.audio = audio;

    mediaSession.metadata = new MediaMetadata({ title, artist: 'Reading aloud' });
    const handlers: Array<[MediaSessionAction, MediaKeyCommand]> = [
      ['play', 'play'],
      ['pause', 'pause'],
      ['previoustrack', 'previous'],
      ['nexttrack', 'next'],
      ['stop', 'stop'],
    ];
    for (const [action, command] of handlers) {
      try {
        mediaSession.setActionHandler(action, () => onCommand(command));
      } catch {
        // An action this Chrome doesn't know; the others still work.
      }
    }
    return audio;
  }

  private release(): void {
    const session = this.options.mediaSession;
    for (const action of ['play', 'pause', 'previoustrack', 'nexttrack', 'stop'] as const) {
      try {
        session.setActionHandler(action, null);
      } catch {
        // See ensureAudio.
      }
    }
    session.metadata = null;
    session.playbackState = 'none';
    if (this.audio !== null) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
      this.audio.remove();
      this.audio = null;
    }
    if (this.url !== null) {
      URL.revokeObjectURL(this.url);
      this.url = null;
    }
  }
}
