/**
 * Session and generation identifiers.
 *
 * - A new page reading session gets a new `sessionId`.
 * - `generationId` is owned by the playback controller (offscreen). It starts at 0 for a session
 *   and is incremented on every interruption (seek, paragraph jump, voice/speed/language change).
 *   Every playback message and every engine result carries the scope so stale work can be dropped.
 */

export type SessionId = string;

export type GenerationId = number;

export interface Scope {
  sessionId: SessionId;
  generationId: GenerationId;
}

const SESSION_PREFIX = 'ra';

function randomToken(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID().replace(/-/g, '').slice(0, 12);
  }
  return Math.random().toString(36).slice(2, 14);
}

/** Creates an opaque, collision-resistant session id. */
export function createSessionId(): SessionId {
  return `${SESSION_PREFIX}_${Date.now().toString(36)}_${randomToken()}`;
}

/** Creates a scope for the first generation of a new session. */
export function createScope(sessionId: SessionId = createSessionId()): Scope {
  return { sessionId, generationId: 0 };
}

export function nextGeneration(current: GenerationId): GenerationId {
  return current + 1;
}

/**
 * True when `incoming` belongs to an older session or generation than `current`, and must be
 * dropped. Ids from a *newer* generation are not stale (the receiver simply hasn't caught up).
 */
export function isStale(incoming: Scope, current: Scope): boolean {
  return incoming.sessionId !== current.sessionId || incoming.generationId < current.generationId;
}

/** True when a message from another context belongs to the session/generation currently running. */
export function isCurrent(incoming: Scope, current: Scope | null): boolean {
  return current !== null && incoming.sessionId === current.sessionId && incoming.generationId === current.generationId;
}
