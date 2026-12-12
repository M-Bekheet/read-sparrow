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
import { CONTROL_CHANNEL, isControlRequest } from '../src/shared/control';
import { isSystemInfoEvent, isWorkerRequest } from '../src/engine/protocol';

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

  it('validates appendSentences', () => {
    const append = {
      type: 'appendSentences',
      ...scope,
      sentences: [{ id: 's2', blockId: 'b1', text: 'More text.', lang: 'en' }],
    };
    expect(isContentCommand(append)).toBe(true);
    expect(isContentCommand({ ...append, sentences: 'nope' })).toBe(false);
    expect(isContentCommand({ ...append, sentences: [{ id: 's2', text: 'x', lang: 'en' }] })).toBe(false);
    const { sessionId: _sessionId, ...withoutSession } = append;
    expect(isContentCommand(withoutSession)).toBe(false);
  });

  it('accepts simple playback commands', () => {
    for (const type of [
      'play',
      'pause',
      'resume',
      'stop',
      'nextBlock',
      'prevBlock',
      'nextSentence',
      'prevSentence',
    ] as const) {
      expect(isContentCommand({ type, ...scope }), type).toBe(true);
      expect(isContentCommand({ type }), type).toBe(false);
    }
  });

  it('guards commands with payloads', () => {
    expect(isContentCommand({ type: 'seek', ...scope, sentenceId: 's1', charOffset: 7 })).toBe(true);
    expect(isContentCommand({ type: 'seek', ...scope, sentenceId: 's1' })).toBe(false);
    expect(isContentCommand({ type: 'setVoice', ...scope, voice: 'martha' })).toBe(true);
    expect(isContentCommand({ type: 'setVoice', ...scope, voice: 3 })).toBe(false);
    expect(isContentCommand({ type: 'setSpeed', ...scope, speed: 1.4 })).toBe(true);
    expect(isContentCommand({ type: 'setSpeed', ...scope, speed: 'fast' })).toBe(false);
    expect(isContentCommand({ type: 'setLangOverride', ...scope, langOverride: 'es' })).toBe(true);
    expect(isContentCommand({ type: 'setLangOverride', ...scope, langOverride: 'fr' })).toBe(false);
  });

  it('guards previewVoice', () => {
    expect(isContentCommand({ type: 'previewVoice', ...scope, lang: 'es', voice: 'sofia' })).toBe(true);
    expect(isContentCommand({ type: 'previewVoice', ...scope, lang: 'fr', voice: 'sofia' })).toBe(false);
    expect(isContentCommand({ type: 'previewVoice', ...scope, lang: 'en' })).toBe(false);
    expect(isContentCommand({ type: 'previewVoice', lang: 'en', voice: 'eleanor' })).toBe(false);
  });

  it('rejects unknown and non-object messages', () => {
    expect(isContentCommand({ type: 'toggle', ...scope })).toBe(false);
    expect(isContentCommand('play')).toBe(false);
    expect(isContentCommand(null)).toBe(false);
  });

  it('lists exactly the interrupting commands', () => {
    expect([...INTERRUPTING_COMMANDS].sort()).toEqual(
      [
        'seek',
        'nextBlock',
        'prevBlock',
        'nextSentence',
        'prevSentence',
        'setVoice',
        'setSpeed',
        'setLangOverride',
      ].sort(),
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
      isEngineWorkerRequest({ type: 'load', ...scope, opts: { wasmPaths: 'x/' } }),
    ).toBe(true);
    expect(isEngineWorkerRequest({ type: 'load', ...scope, opts: { downloadVariant: 'q8' } })).toBe(false);
    // The legacy single-pack name is no longer a variant.
    expect(isEngineWorkerRequest({ type: 'load', ...scope, opts: { downloadVariant: 'int8' } })).toBe(false);
    expect(isEngineWorkerRequest({ type: 'load', ...scope, opts: { downloadVariant: 'nano', variant: 'nano' } })).toBe(true);
    expect(isEngineWorkerRequest({ type: 'load', ...scope, opts: { downloadVariant: 'mini', variant: 'mini' } })).toBe(true);
    expect(isEngineWorkerRequest({ type: 'load', ...scope, opts: { variant: 'maxi' } })).toBe(false);
    expect(
      isEngineWorkerRequest({
        type: 'synthesize',
        ...scope,
        jobId: 'job-1',
        request: { text: 'hola', lang: 'es', voice: 'sofia', speed: 1 },
      }),
    ).toBe(true);
    expect(
      isEngineWorkerRequest({
        type: 'synthesize',
        ...scope,
        jobId: 'job-1',
        request: { text: 'hola', lang: 'fr', voice: 'sofia', speed: 1 },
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

describe('model variant in messages and control', () => {
  it('consentDownload may name the model the user chose', () => {
    expect(isContentCommand({ type: 'consentDownload', ...scope })).toBe(true);
    expect(isContentCommand({ type: 'consentDownload', ...scope, variant: 'nano' })).toBe(true);
    expect(isContentCommand({ type: 'consentDownload', ...scope, variant: 'mini' })).toBe(true);
    expect(isContentCommand({ type: 'consentDownload', ...scope, variant: 'int8' })).toBe(false);
    expect(isContentCommand({ type: 'consentDownload', ...scope, variant: 'huge' })).toBe(false);
  });

  it('control requests accept nano and mini only', () => {
    const base = { channel: CONTROL_CHANNEL, action: 'downloadModel' as const };
    expect(isControlRequest({ ...base, variant: 'nano' })).toBe(true);
    expect(isControlRequest({ ...base, variant: 'mini' })).toBe(true);
    expect(isControlRequest({ ...base, variant: 'int8' })).toBe(false);
    expect(isControlRequest({ ...base, action: 'benchmark', variant: 'mini' })).toBe(true);
    expect(isControlRequest({ ...base, action: 'modelStatus' })).toBe(true);
  });

  it('control requests accept previewVoice / stopPreview with a validated lang and voice', () => {
    const base = { channel: CONTROL_CHANNEL };
    expect(isControlRequest({ ...base, action: 'previewVoice', lang: 'en', voice: 'eleanor', variant: 'nano' })).toBe(true);
    expect(isControlRequest({ ...base, action: 'stopPreview' })).toBe(true);
    expect(isControlRequest({ ...base, action: 'previewVoice', lang: 'fr', voice: 'x' })).toBe(false);
    expect(isControlRequest({ ...base, action: 'previewVoice', lang: 'en', voice: 3 })).toBe(false);
  });

  it('worker preview requests need no scope but a lang, voice, variant, text and wasmPaths', () => {
    const preview = {
      type: 'preview',
      requestId: 'preview_1',
      lang: 'en',
      voice: 'eleanor',
      variant: 'nano',
      text: 'Hello.',
      wasmPaths: 'chrome-extension://id/ort/',
    };
    expect(isWorkerRequest(preview)).toBe(true);
    expect(isWorkerRequest({ ...preview, lang: 'fr' })).toBe(false);
    expect(isWorkerRequest({ ...preview, variant: 'int8' })).toBe(false);
    expect(isWorkerRequest({ ...preview, requestId: 1 })).toBe(false);
    expect(isWorkerRequest({ ...preview, wasmPaths: undefined })).toBe(false);
  });

  it('worker requests carry an optional variant for status and benchmark', () => {
    expect(isWorkerRequest({ type: 'modelStatus', ...scope })).toBe(true);
    expect(isWorkerRequest({ type: 'modelStatus', ...scope, variant: 'mini' })).toBe(true);
    expect(isWorkerRequest({ type: 'modelStatus', ...scope, variant: 'int8' })).toBe(false);
    expect(isWorkerRequest({ type: 'benchmark', ...scope, variant: 'mini' })).toBe(true);
    expect(isWorkerRequest({ type: 'benchmark', ...scope, variant: 'x' })).toBe(false);
    expect(isWorkerRequest({ type: 'download', ...scope, variant: 'mini' })).toBe(true);
    expect(isWorkerRequest({ type: 'deleteVariant', ...scope, variant: 'int8' })).toBe(false);
  });

  it('system info events carry the device memory (or null)', () => {
    const event = { type: 'systemInfo', ...scope, isolated: true, cores: 8, threads: 4 };
    expect(isSystemInfoEvent({ ...event, memoryGb: 8 })).toBe(true);
    expect(isSystemInfoEvent({ ...event, memoryGb: null })).toBe(true);
    expect(isSystemInfoEvent({ ...event, memoryGb: 'a lot' })).toBe(false);
  });
});
