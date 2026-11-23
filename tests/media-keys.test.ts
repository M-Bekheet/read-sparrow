// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { MediaKeys, commandForMediaKey, mediaSessionStateFor, silentWav } from '../src/offscreen/media-keys';

const scope = { sessionId: 's1', generationId: 3 };

describe('mediaSessionStateFor', () => {
  it('claims the media keys only while a reading session is active', () => {
    expect(mediaSessionStateFor('playing')).toBe('playing');
    expect(mediaSessionStateFor('buffering')).toBe('playing');
    expect(mediaSessionStateFor('loadingModel')).toBe('playing');
    expect(mediaSessionStateFor('paused')).toBe('paused');
    expect(mediaSessionStateFor('downloadConsent')).toBe('paused');
    expect(mediaSessionStateFor('idle')).toBeNull();
    expect(mediaSessionStateFor('finished')).toBeNull();
    expect(mediaSessionStateFor('error')).toBeNull();
  });
});

describe('commandForMediaKey', () => {
  it('maps play/pause to resume/pause for the current state only', () => {
    expect(commandForMediaKey('pause', 'playing', scope)).toEqual({ type: 'pause', ...scope });
    expect(commandForMediaKey('pause', 'buffering', scope)).toEqual({ type: 'pause', ...scope });
    expect(commandForMediaKey('play', 'paused', scope)).toEqual({ type: 'resume', ...scope });
    expect(commandForMediaKey('play', 'playing', scope)).toBeNull();
    expect(commandForMediaKey('pause', 'paused', scope)).toBeNull();
    // The download prompt waits for a click; a media key must not answer it.
    expect(commandForMediaKey('play', 'downloadConsent', scope)).toBeNull();
  });

  it('maps previous/next track to paragraphs and stop to stop', () => {
    expect(commandForMediaKey('previous', 'playing', scope)).toEqual({ type: 'prevBlock', ...scope });
    expect(commandForMediaKey('next', 'paused', scope)).toEqual({ type: 'nextBlock', ...scope });
    expect(commandForMediaKey('stop', 'playing', scope)).toEqual({ type: 'stop', ...scope });
  });
});

describe('silentWav', () => {
  it('is a valid 8-bit PCM WAV of silence, longer than Chrome’s 5 s media-session minimum', () => {
    const wav = silentWav(10);
    const text = (offset: number, length: number): string =>
      String.fromCharCode(...wav.subarray(offset, offset + length));
    const view = new DataView(wav.buffer);
    expect(text(0, 4)).toBe('RIFF');
    expect(text(8, 4)).toBe('WAVE');
    expect(view.getUint32(24, true)).toBe(8000);
    const samples = view.getUint32(40, true);
    expect(samples / 8000).toBe(10);
    expect(wav.length).toBe(44 + samples);
    expect(wav.subarray(44).every((byte) => byte === 128)).toBe(true);
  });
});

function fakeSession(): MediaSession & { handlers: Map<string, (() => void) | null> } {
  const handlers = new Map<string, (() => void) | null>();
  return {
    handlers,
    metadata: null,
    playbackState: 'none',
    setActionHandler: (action: string, handler: (() => void) | null) => handlers.set(action, handler),
    setPositionState: () => {},
  } as unknown as MediaSession & { handlers: Map<string, (() => void) | null> };
}

describe('MediaKeys', () => {
  it('holds the media session while reading and releases it when reading ends', () => {
    vi.stubGlobal('MediaMetadata', class { constructor(readonly init: unknown) {} });
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const session = fakeSession();
    const commands: string[] = [];
    const keys = new MediaKeys({ document, mediaSession: session, title: 'Reader', onCommand: (c) => commands.push(c) });

    keys.update('loadingModel');
    expect(session.playbackState).toBe('playing');
    expect(document.querySelectorAll('audio')).toHaveLength(1);
    expect(play).toHaveBeenCalledTimes(1);

    keys.update('playing'); // same media-session state: no extra play()
    expect(play).toHaveBeenCalledTimes(1);

    session.handlers.get('pause')?.();
    session.handlers.get('nexttrack')?.();
    expect(commands).toEqual(['pause', 'next']);

    keys.update('paused');
    expect(session.playbackState).toBe('paused');
    expect(pause).toHaveBeenCalled();

    keys.update('idle');
    expect(session.playbackState).toBe('none');
    expect(session.metadata).toBeNull();
    expect(session.handlers.get('play')).toBeNull();
    expect(document.querySelectorAll('audio')).toHaveLength(0);

    play.mockRestore();
    pause.mockRestore();
    vi.unstubAllGlobals();
  });
});
