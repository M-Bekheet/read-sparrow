import { describe, expect, it } from 'vitest';
import { createScope, createSessionId, isCurrent, isStale, nextGeneration } from '../src/shared/ids';

describe('ids', () => {
  it('creates distinct session ids', () => {
    const first = createSessionId();
    const second = createSessionId();
    expect(first).not.toBe(second);
    expect(first).toMatch(/^ra_/);
  });

  it('starts a scope at generation 0 and increments generations', () => {
    const scope = createScope('ra_fixed');
    expect(scope).toEqual({ sessionId: 'ra_fixed', generationId: 0 });
    expect(nextGeneration(scope.generationId)).toBe(1);
    expect(nextGeneration(41)).toBe(42);
  });

  it('treats older generations and other sessions as stale', () => {
    const current = { sessionId: 'a', generationId: 3 };
    expect(isStale({ sessionId: 'a', generationId: 2 }, current)).toBe(true);
    expect(isStale({ sessionId: 'b', generationId: 3 }, current)).toBe(true);
    expect(isStale({ sessionId: 'a', generationId: 3 }, current)).toBe(false);
    expect(isStale({ sessionId: 'a', generationId: 4 }, current)).toBe(false);
  });

  it('matches only the exact current scope', () => {
    const current = { sessionId: 'a', generationId: 3 };
    expect(isCurrent({ sessionId: 'a', generationId: 3 }, current)).toBe(true);
    expect(isCurrent({ sessionId: 'a', generationId: 2 }, current)).toBe(false);
    expect(isCurrent({ sessionId: 'a', generationId: 3 }, null)).toBe(false);
  });
});
