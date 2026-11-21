import { describe, expect, it } from 'vitest';
import { isContentCommand, isOffscreenEvent } from '../../shared/messages';

const scope = { sessionId: 'ra_test', generationId: 3 };

describe('content command additions for the content UI', () => {
  it('accepts skipSentence, consentDownload and declineDownload with a scope', () => {
    expect(isContentCommand({ ...scope, type: 'skipSentence', sentenceId: 's4' })).toBe(true);
    expect(isContentCommand({ ...scope, type: 'consentDownload' })).toBe(true);
    expect(isContentCommand({ ...scope, type: 'declineDownload' })).toBe(true);
  });

  it('rejects malformed or unscoped variants', () => {
    expect(isContentCommand({ type: 'skipSentence', sentenceId: 's4' })).toBe(false);
    expect(isContentCommand({ ...scope, type: 'skipSentence' })).toBe(false);
    expect(isContentCommand({ ...scope, type: 'skipSentence', sentenceId: 4 })).toBe(false);
    expect(isContentCommand({ type: 'consentDownload', sessionId: 'ra_test' })).toBe(false);
    expect(isContentCommand({ ...scope, type: 'decline' })).toBe(false);
  });
});

describe('state message download size', () => {
  it('accepts an optional downloadSizeBytes number', () => {
    expect(
      isOffscreenEvent({
        ...scope,
        type: 'state',
        state: 'downloadConsent',
        downloadSizeBytes: 92 * 1024 * 1024,
      }),
    ).toBe(true);
    expect(isOffscreenEvent({ ...scope, type: 'state', state: 'loadingModel' })).toBe(true);
    expect(
      isOffscreenEvent({ ...scope, type: 'state', state: 'loadingModel', downloadSizeBytes: '92' }),
    ).toBe(false);
  });
});
