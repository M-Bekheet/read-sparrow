import { describe, expect, it } from 'vitest';
import {
  INTERRUPTING_COMMANDS,
  isContentCommand,
  isEngineWorkerEvent,
  isEngineWorkerRequest,
  isOffscreenEvent,
  isPlaybackState,
  type ContentCommand,
  type EngineWorkerEvent,
  type OffscreenEvent,
} from '../src/shared/messages';
import { isContentEventEnvelope, isOffscreenCommandEnvelope } from '../src/shared/messaging';

const scope = { sessionId: 'ra_test_1', generationId: 3 };

const startSession: ContentCommand = {
  type: 'startSession',
  ...scope,
  sentences: [
    { id: 's0', blockId: 'b0', text: 'Hello world.', lang: 'en' },
    { id: 's1', blockId: 'b0', text: 'Hola mundo.', lang: 'es' },
  ],
  startSentence: 1,
  startChar: 4,
};

const position: OffscreenEvent = {
  type: 'position',
  ...scope,
  sentenceId: 's0',
  wordIndex: 2,
  charStart: 6,
  charEnd: 11,
  estimated: false,
  audioTime: 1.25,
};

describe('content command guards', () => {
  it('accepts a well-formed startSession', () => {
    expect(isContentCommand(startSession)).toBe(true);
  });

  it('rejects startSession without scope, sentences or valid indices', () => {
    const { sessionId: _sessionId, ...withoutSession } = startSession;
    expect(isContentCommand(withoutSession)).toBe(false);
    expect(isContentCommand({ ...startSession, sentences: 'nope' })).toBe(false);
    expect(isContentCommand({ ...startSession, startSentence: 'first' })).toBe(false);
    expect(
      isContentCommand({
        ...startSession,
        sentences: [{ id: 's0', blockId: 'b0', text: 'Hello', lang: 'fr' }],
      }),
    ).toBe(false);
    expect(
      isContentCommand({ ...startSession, sentences: [{ id: 's0', text: 'Hello', lang: 'en' }] }),
    ).toBe(false);
  });

  it('accepts simple playback commands', () => {
    for (const type of ['play', 'pause', 'resume', 'stop', 'nextBlock', 'prevBlock'] as const) {
      expect(isContentCommand({ type, ...scope }), type).toBe(true);
      expect(isContentCommand({ type }), type).toBe(false);
    }
  });

  it('guards commands with payloads', () => {
    expect(isContentCommand({ type: 'seek', ...scope, sentenceId: 's1', charOffset: 7 })).toBe(true);
    expect(isContentCommand({ type: 'seek', ...scope, sentenceId: 's1' })).toBe(false);
    expect(isContentCommand({ type: 'setVoice', ...scope, voice: 'af_bella' })).toBe(true);
    expect(isContentCommand({ type: 'setVoice', ...scope, voice: 3 })).toBe(false);
    expect(isContentCommand({ type: 'setSpeed', ...scope, speed: 1.4 })).toBe(true);
    expect(isContentCommand({ type: 'setSpeed', ...scope, speed: 'fast' })).toBe(false);
    expect(isContentCommand({ type: 'setLangOverride', ...scope, langOverride: 'es' })).toBe(true);
    expect(isContentCommand({ type: 'setLangOverride', ...scope, langOverride: 'fr' })).toBe(false);
  });

  it('rejects unknown and non-object messages', () => {
    expect(isContentCommand({ type: 'toggle', ...scope })).toBe(false);
    expect(isContentCommand('play')).toBe(false);
    expect(isContentCommand(null)).toBe(false);
  });

  it('lists exactly the interrupting commands', () => {
    expect([...INTERRUPTING_COMMANDS].sort()).toEqual(
      ['seek', 'nextBlock', 'prevBlock', 'setVoice', 'setSpeed', 'setLangOverride'].sort(),
    );
  });
});

describe('offscreen event guards', () => {
  it('guards state events', () => {
    expect(isOffscreenEvent({ type: 'state', ...scope, state: 'playing' })).toBe(true);
    expect(
      isOffscreenEvent({
        type: 'state',
        ...scope,
        state: 'error',
        error: { code: 'engine', message: 'boom' },
      }),
    ).toBe(true);
    expect(isOffscreenEvent({ type: 'state', ...scope, state: 'dancing' })).toBe(false);
    expect(isOffscreenEvent({ type: 'state', ...scope })).toBe(false);
    expect(isOffscreenEvent({ type: 'state', ...scope, state: 'error', error: 'boom' })).toBe(false);
  });

  it('guards position events', () => {
    expect(isOffscreenEvent(position)).toBe(true);
    expect(isOffscreenEvent({ ...position, wordIndex: null })).toBe(true);
    expect(isOffscreenEvent({ ...position, wordIndex: 1.5 })).toBe(false);
    expect(isOffscreenEvent({ ...position, estimated: 'yes' })).toBe(false);
    expect(isOffscreenEvent({ ...position, sentenceId: 7 })).toBe(false);
  });

  it('guards download progress and notices', () => {
    expect(isOffscreenEvent({ type: 'downloadProgress', ...scope, loaded: 10, total: 20 })).toBe(true);
    expect(
      isOffscreenEvent({ type: 'downloadProgress', ...scope, loaded: 10, total: 20, file: 'model.onnx' }),
    ).toBe(true);
    expect(isOffscreenEvent({ type: 'downloadProgress', ...scope, loaded: '10', total: 20 })).toBe(false);
    expect(isOffscreenEvent({ type: 'notice', ...scope, kind: 'slowerMode' })).toBe(true);
    expect(isOffscreenEvent({ type: 'notice', ...scope, kind: 5 })).toBe(false);
  });

  it('recognizes playback states', () => {
    expect(isPlaybackState('downloadConsent')).toBe(true);
    expect(isPlaybackState('buffering')).toBe(true);
    expect(isPlaybackState('stopped')).toBe(false);
  });
});

describe('engine worker guards', () => {
  it('guards worker requests', () => {
    expect(
      isEngineWorkerRequest({ type: 'load', ...scope, opts: { device: 'auto', wasmPaths: 'x/' } }),
    ).toBe(true);
    expect(isEngineWorkerRequest({ type: 'load', ...scope, opts: { device: 'gpu' } })).toBe(false);
    expect(
      isEngineWorkerRequest({
        type: 'synthesize',
        ...scope,
        jobId: 'job-1',
        request: { text: 'hola', lang: 'es', voice: 'ef_dora', speed: 1 },
      }),
    ).toBe(true);
    expect(
      isEngineWorkerRequest({
        type: 'synthesize',
        ...scope,
        jobId: 'job-1',
        request: { text: 'hola', lang: 'fr', voice: 'ef_dora', speed: 1 },
      }),
    ).toBe(false);
    expect(isEngineWorkerRequest({ type: 'cancel', ...scope })).toBe(true);
    expect(isEngineWorkerRequest({ type: 'cancel', ...scope, jobId: 'job-1' })).toBe(true);
    expect(isEngineWorkerRequest({ type: 'cancel', ...scope, jobId: 1 })).toBe(false);
  });

  it('guards worker events', () => {
    const ready: EngineWorkerEvent = { type: 'ready', ...scope, engine: 'fake', device: 'none' };
    expect(isEngineWorkerEvent(ready)).toBe(true);
    expect(isEngineWorkerEvent({ type: 'progress', ...scope, phase: 'download', loaded: 1, total: 2 })).toBe(true);
    expect(isEngineWorkerEvent({ type: 'progress', ...scope, phase: 'upload', loaded: 1, total: 2 })).toBe(false);
    expect(
      isEngineWorkerEvent({
        type: 'result',
        ...scope,
        jobId: 'job-1',
        result: { audio: new Float32Array(4), sampleRate: 24000 },
      }),
    ).toBe(true);
    expect(
      isEngineWorkerEvent({
        type: 'result',
        ...scope,
        jobId: 'job-1',
        result: { audio: new Float32Array(4), sampleRate: 24000, words: [] },
      }),
    ).toBe(true);
    expect(isEngineWorkerEvent({ type: 'result', ...scope, result: { audio: [], sampleRate: 24000 } })).toBe(false);
    expect(
      isEngineWorkerEvent({
        type: 'error',
        ...scope,
        jobId: 'job-1',
        error: { code: 'synthesis-failed', message: 'nope' },
      }),
    ).toBe(true);
    expect(isEngineWorkerEvent({ type: 'error', ...scope, error: { code: 1, message: 'nope' } })).toBe(false);
  });
});

describe('transport envelopes', () => {
  it('validates the offscreen command envelope', () => {
    expect(isOffscreenCommandEnvelope({ channel: 'read-aloud:offscreen', command: startSession })).toBe(true);
    expect(isOffscreenCommandEnvelope({ channel: 'read-aloud:offscreen', command: { type: 'play' } })).toBe(false);
    expect(isOffscreenCommandEnvelope({ channel: 'other', command: startSession })).toBe(false);
    expect(isOffscreenCommandEnvelope(null)).toBe(false);
  });

  it('validates the content event envelope', () => {
    expect(isContentEventEnvelope({ channel: 'read-aloud:content', event: position })).toBe(true);
    expect(isContentEventEnvelope({ channel: 'read-aloud:content', event: { type: 'state' } })).toBe(false);
    expect(isContentEventEnvelope({ channel: 'read-aloud:offscreen', event: position })).toBe(false);
  });
});
