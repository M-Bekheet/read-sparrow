/**
 * Plain-language copy for the System check panel (options page and onboarding). Pure, so the
 * wording for every hardware situation is unit-tested.
 */

import type { SystemInfo } from './control';

/** "Generates 1 minute of speech in 17 s" (RTF = compute seconds per second of audio). */
export function describeRtf(rtf: number): string {
  if (!Number.isFinite(rtf) || rtf <= 0) return 'Generates speech faster than it can be measured';
  const seconds = rtf * 60;
  if (seconds < 0.1) return 'Generates 1 minute of speech in under 0.1 s';
  const amount = seconds < 10 ? seconds.toFixed(1) : String(Math.round(seconds));
  return `Generates 1 minute of speech in ${amount} s`;
}

export type SpeedVerdict = 'fast' | 'ok' | 'slow';

/**
 * The player synthesizes two sentences ahead, so an engine close to real time still runs dry: a
 * device at RTF 0.9 pauses within a few sentences. Below 0.35 there is room to spare; up to 0.7
 * reading is smooth; above that, pauses between sentences are likely.
 */
export function rtfVerdict(rtf: number): SpeedVerdict {
  if (rtf <= 0.35) return 'fast';
  if (rtf <= 0.7) return 'ok';
  return 'slow';
}

export function verdictText(verdict: SpeedVerdict): string {
  switch (verdict) {
    case 'fast':
      return 'Fast: reading never waits for the voice.';
    case 'ok':
      return 'Fast enough: reading is smooth, with little to spare when the computer is busy.';
    default:
      return 'Slower than reading needs: expect pauses between sentences. Closing other heavy tabs or apps helps.';
  }
}

export function engineLabel(system: Pick<SystemInfo, 'threads'>): string {
  return system.threads > 1 ? `CPU, ${system.threads} threads` : 'CPU, single thread';
}
