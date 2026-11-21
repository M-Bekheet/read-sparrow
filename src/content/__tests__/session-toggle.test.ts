import { describe, expect, it } from 'vitest';
import { toggleIntent } from '../session';

const live = { finished: false, stopped: false };

describe('toggleIntent', () => {
  it('pauses while playback is running or preparing (UI-1)', () => {
    expect(toggleIntent('playing', live)).toBe('pause');
    expect(toggleIntent('buffering', live)).toBe('pause');
    expect(toggleIntent('loadingModel', live)).toBe('pause');
  });

  it('resumes only from paused', () => {
    expect(toggleIntent('paused', live)).toBe('resume');
  });

  it('plays from idle and retries from error', () => {
    expect(toggleIntent('idle', live)).toBe('play');
    expect(toggleIntent('error', live)).toBe('play');
  });

  it('starts over after finished or a session replaced by another tab', () => {
    expect(toggleIntent('finished', { finished: true, stopped: false })).toBe('restart');
    expect(toggleIntent('idle', { finished: false, stopped: true })).toBe('restart');
    expect(toggleIntent('playing', { finished: false, stopped: true })).toBe('restart');
  });

  it('cannot start reading before the model download is accepted', () => {
    expect(toggleIntent('downloadConsent', live)).toBe('consentNotice');
  });
});
