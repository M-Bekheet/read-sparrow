import { describe, expect, it } from 'vitest';
import {
  INITIAL_MACHINE_STATE,
  machineStateChanged,
  reducePlayback,
  type MachineEvent,
  type MachineState,
} from '../src/offscreen/state-machine';

function reduce(events: MachineEvent[], start: MachineState = INITIAL_MACHINE_STATE): MachineState {
  return events.reduce(reducePlayback, start);
}

describe('playback state machine', () => {
  it('walks idle → loadingModel → buffering → playing', () => {
    expect(reduce([{ type: 'start' }])).toMatchObject({ state: 'loadingModel', autoplay: true });
    expect(reduce([{ type: 'start' }, { type: 'ready' }])).toMatchObject({ state: 'buffering' });
    expect(
      reduce([{ type: 'start' }, { type: 'ready' }, { type: 'audioReady' }]),
    ).toMatchObject({ state: 'playing', autoplay: true });
  });

  it('asks for consent when the model is not cached and resumes loading on consent', () => {
    const consent = reduce([{ type: 'start' }, { type: 'needDownload', sizeBytes: 92_000_000 }]);
    expect(consent).toMatchObject({ state: 'downloadConsent', downloadSizeBytes: 92_000_000 });
    expect(reducePlayback(consent, { type: 'consent' })).toMatchObject({ state: 'loadingModel' });
  });

  it('returns to idle on decline and keeps no consent size', () => {
    const consent = reduce([{ type: 'start' }, { type: 'needDownload', sizeBytes: 10 }]);
    const declined = reducePlayback(consent, { type: 'decline' });
    expect(declined).toEqual(INITIAL_MACHINE_STATE);
  });

  it('pauses and resumes with the user intent, even while buffering', () => {
    const playing = reduce([{ type: 'start' }, { type: 'ready' }, { type: 'audioReady' }]);
    const paused = reducePlayback(playing, { type: 'pause' });
    expect(paused).toMatchObject({ state: 'paused', autoplay: false });
    expect(reducePlayback(paused, { type: 'resume', audioReady: true })).toMatchObject({
      state: 'playing',
      autoplay: true,
    });

    const buffering = reduce([{ type: 'start' }, { type: 'ready' }]);
    const pausedWhileBuffering = reducePlayback(buffering, { type: 'pause' });
    expect(pausedWhileBuffering).toMatchObject({ state: 'paused', autoplay: false });
    // Audio arriving while the user paused must not start playing.
    expect(reducePlayback(pausedWhileBuffering, { type: 'audioReady' })).toMatchObject({
      state: 'paused',
    });
  });

  it('resumes into buffering when the audio is not ready yet', () => {
    const paused = reduce([{ type: 'start' }, { type: 'ready' }, { type: 'pause' }]);
    expect(paused.state).toBe('paused');
    expect(reducePlayback(paused, { type: 'resume', audioReady: false })).toMatchObject({
      state: 'buffering',
    });
  });

  it('re-enters buffering when the next sentence is not ready (ER-6)', () => {
    const playing = reduce([{ type: 'start' }, { type: 'ready' }, { type: 'audioReady' }]);
    expect(reducePlayback(playing, { type: 'audioMissing' })).toMatchObject({
      state: 'buffering',
      autoplay: true,
    });
  });

  it('playing after finished or error restarts in buffering', () => {
    const finished = reduce([{ type: 'start' }, { type: 'ready' }, { type: 'audioReady' }, { type: 'finish' }]);
    expect(finished).toMatchObject({ state: 'finished', autoplay: false });
    expect(reducePlayback(finished, { type: 'play' })).toMatchObject({ state: 'buffering', autoplay: true });

    const failed = reduce([{ type: 'start' }, { type: 'fail', error: { code: 'engine', message: 'x' } }]);
    expect(failed).toMatchObject({ state: 'error', error: { code: 'engine' } });
    expect(reducePlayback(failed, { type: 'play' })).toMatchObject({ state: 'buffering' });
  });

  it('ignores play while idle or awaiting consent', () => {
    expect(reducePlayback(INITIAL_MACHINE_STATE, { type: 'play' }).state).toBe('idle');
    const consent = reduce([{ type: 'start' }, { type: 'needDownload', sizeBytes: 10 }]);
    expect(reducePlayback(consent, { type: 'play' }).state).toBe('downloadConsent');
  });

  it('stops from every working state', () => {
    for (const events of [
      [{ type: 'start' }],
      [{ type: 'start' }, { type: 'ready' }],
      [{ type: 'start' }, { type: 'ready' }, { type: 'audioReady' }],
      [{ type: 'start' }, { type: 'ready' }, { type: 'audioReady' }, { type: 'pause' }],
      [{ type: 'start' }, { type: 'ready' }, { type: 'audioReady' }, { type: 'finish' }],
      [{ type: 'fail', error: { code: 'unknown', message: 'x' } }],
    ] as MachineEvent[][]) {
      const state = reduce(events);
      expect(reducePlayback(state, { type: 'stop' })).toEqual(INITIAL_MACHINE_STATE);
    }
  });

  it('restart keeps the play intent and reload goes back to loadingModel', () => {
    const paused = reduce([{ type: 'start' }, { type: 'ready' }, { type: 'audioReady' }, { type: 'pause' }]);
    expect(reducePlayback(paused, { type: 'restart', playing: true })).toMatchObject({
      state: 'buffering',
      autoplay: true,
    });
    const playing = reduce([{ type: 'start' }, { type: 'ready' }, { type: 'audioReady' }]);
    expect(reducePlayback(playing, { type: 'reload' })).toMatchObject({
      state: 'loadingModel',
      autoplay: true,
    });
  });

  it('reports state changes only when the visible output changes', () => {
    const playing: MachineState = { state: 'playing', autoplay: true };
    expect(machineStateChanged(playing, { ...playing })).toBe(false);
    expect(machineStateChanged(playing, { state: 'paused', autoplay: false })).toBe(true);
    expect(
      machineStateChanged(
        { state: 'error', autoplay: false, error: { code: 'engine', message: 'a' } },
        { state: 'error', autoplay: false, error: { code: 'engine', message: 'b' } },
      ),
    ).toBe(true);
  });
});
