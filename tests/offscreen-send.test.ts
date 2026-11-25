import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendToOffscreen } from '../src/background/offscreen';

type Callback = (response: unknown) => void;

function stubChrome(answers: Array<{ error?: string; response?: unknown }>): { sends: () => number } {
  let sends = 0;
  const runtime = {
    lastError: undefined as { message: string } | undefined,
    getURL: (path: string) => `chrome-extension://id/${path}`,
    getContexts: () => Promise.resolve([{}]),
    sendMessage: (_message: unknown, callback: Callback) => {
      const answer = answers[Math.min(sends, answers.length - 1)] ?? {};
      sends += 1;
      runtime.lastError = answer.error === undefined ? undefined : { message: answer.error };
      callback(answer.response);
      runtime.lastError = undefined;
    },
  };
  vi.stubGlobal('chrome', { runtime });
  return { sends: () => sends };
}

describe('sendToOffscreen', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('retries a rejected send until the playback document listens (Chrome)', async () => {
    const chrome = stubChrome([{ error: 'Receiving end does not exist.' }, { response: { ok: true } }]);
    await expect(sendToOffscreen({ ping: 1 })).resolves.toEqual({ ok: true });
    expect(chrome.sends()).toBe(2);
  });

  it('retries an undefined answer: Firefox resolves when only a non-answering page listened', async () => {
    const chrome = stubChrome([{ response: undefined }, { response: undefined }, { response: { ok: true, inventory: {} } }]);
    await expect(sendToOffscreen({ ping: 1 })).resolves.toEqual({ ok: true, inventory: {} });
    expect(chrome.sends()).toBe(3);
  });

  it('gives up with an error when nothing ever answers', async () => {
    vi.useFakeTimers();
    try {
      stubChrome([{ response: undefined }]);
      const sent = sendToOffscreen({ ping: 1 });
      const assertion = expect(sent).rejects.toThrow(/did not answer/);
      await vi.runAllTimersAsync();
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});
