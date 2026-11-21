/**
 * The playback state machine (PRD "Playback state machine"), as a pure reducer.
 *
 * States: idle → loadingModel → (downloadConsent →) buffering → playing ⇄ paused, with finished
 * and error reachable from the working states, and stop returning to idle. `buffering` is
 * re-entered whenever the next sentence's audio is not ready, so the player shows a spinner instead
 * of silence (ER-6).
 *
 * The reducer owns two things only: the visible state and the user's play intent (`autoplay`).
 * Timers, audio, the worker and the sentence queue live in the controller; this module is pure so
 * every transition can be unit-tested without chrome, Web Audio or a worker.
 */

import type { PlaybackError, PlaybackState } from '../shared/messages';

export interface MachineState {
  state: PlaybackState;
  /** True when the user wants audio to start as soon as it is available. */
  autoplay: boolean;
  error?: PlaybackError;
  /** Only meaningful in `downloadConsent`: bytes the model download needs. */
  downloadSizeBytes?: number;
}

export type MachineEvent =
  /** A session was accepted: load the model (or consult the cache). */
  | { type: 'start' }
  /** The model is not cached; the player asks for consent before downloading. */
  | { type: 'needDownload'; sizeBytes: number }
  /** The user accepted the download. */
  | { type: 'consent' }
  /** The user declined the download. */
  | { type: 'decline' }
  /** The engine finished loading. */
  | { type: 'ready' }
  /** The engine is being reloaded after a GPU fallback or worker crash; keep the play intent. */
  | { type: 'reload' }
  /** Audio for the playhead sentence is scheduled (or was already playing). */
  | { type: 'audioReady' }
  /** The playhead needs audio that has not arrived yet. */
  | { type: 'audioMissing' }
  /** Play: resumes a paused session, or starts again after finished/error. */
  | { type: 'play'; audioReady?: boolean }
  | { type: 'pause' }
  | { type: 'resume'; audioReady?: boolean }
  /** A new playback position/fresh synthesis was requested after an interruption. */
  | { type: 'restart'; playing: boolean }
  /** Stop: end the session. */
  | { type: 'stop' }
  /** The last sentence finished (PB-8). */
  | { type: 'finish' }
  | { type: 'fail'; error: PlaybackError };

export const INITIAL_MACHINE_STATE: MachineState = { state: 'idle', autoplay: false };

function sameError(a: PlaybackError | undefined, b: PlaybackError | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.code === b.code && a.message === b.message;
}

/** True when the two states would produce different player/badge output. */
export function machineStateChanged(previous: MachineState, next: MachineState): boolean {
  return (
    previous.state !== next.state ||
    !sameError(previous.error, next.error) ||
    previous.downloadSizeBytes !== next.downloadSizeBytes ||
    previous.autoplay !== next.autoplay
  );
}

export function reducePlayback(previous: MachineState, event: MachineEvent): MachineState {
  switch (event.type) {
    case 'start':
      return { state: 'loadingModel', autoplay: true };

    case 'needDownload': {
      if (previous.state === 'idle') return previous;
      const size = Number.isFinite(event.sizeBytes) ? Math.max(0, Math.round(event.sizeBytes)) : 0;
      return { state: 'downloadConsent', autoplay: previous.autoplay, downloadSizeBytes: size };
    }

    case 'consent':
      if (previous.state !== 'downloadConsent') return previous;
      return { state: 'loadingModel', autoplay: true };

    case 'decline':
      if (previous.state !== 'downloadConsent') return previous;
      return { ...INITIAL_MACHINE_STATE };

    case 'ready':
      if (previous.state !== 'loadingModel' && previous.state !== 'downloadConsent') return previous;
      return { state: 'buffering', autoplay: previous.autoplay };

    case 'reload':
      return { state: 'loadingModel', autoplay: previous.autoplay };

    case 'audioReady':
      if (previous.state !== 'buffering' && previous.state !== 'loadingModel') return previous;
      return { state: previous.autoplay ? 'playing' : 'paused', autoplay: previous.autoplay };

    case 'audioMissing':
      if (previous.state !== 'playing') return previous;
      return { state: 'buffering', autoplay: true };

    case 'play': {
      switch (previous.state) {
        case 'paused':
          return event.audioReady === true
            ? { state: 'playing', autoplay: true }
            : { state: 'buffering', autoplay: true };
        case 'finished':
        case 'error':
          return { state: 'buffering', autoplay: true };
        case 'buffering':
        case 'loadingModel':
          return { ...previous, autoplay: true };
        default:
          // idle (no session) and downloadConsent (needs an explicit choice) are not playable.
          return previous;
      }
    }

    case 'pause':
      if (
        previous.state !== 'playing' &&
        previous.state !== 'buffering' &&
        previous.state !== 'loadingModel'
      ) {
        return previous;
      }
      return { state: 'paused', autoplay: false };

    case 'resume':
      if (previous.state !== 'paused') return previous;
      return event.audioReady === true
        ? { state: 'playing', autoplay: true }
        : { state: 'buffering', autoplay: true };

    case 'restart':
      return event.playing
        ? { state: 'buffering', autoplay: true }
        : { state: 'paused', autoplay: false };

    case 'stop':
      return { ...INITIAL_MACHINE_STATE };

    case 'finish':
      return { state: 'finished', autoplay: false };

    case 'fail':
      return { state: 'error', autoplay: false, error: event.error };

    default:
      return previous;
  }
}

/** Small helper for the controller: is the state one where audio may be running or wanted? */
export function isWorkingState(state: PlaybackState): boolean {
  return state === 'playing' || state === 'buffering' || state === 'loadingModel';
}
