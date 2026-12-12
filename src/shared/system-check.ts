/**
 * Plain-language copy for the System check panel (options page and onboarding). Pure, so the
 * wording for every hardware situation is unit-tested.
 */

import type { ModelVariant } from '../engine/download';
import type { SystemInfo } from './control';
import { MAX_SPEED } from './settings';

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

/**
 * Threads ORT's WASM pool uses (the engine's own rule, shared so the System check estimate cannot
 * drift). Measured on a 10-core Apple Silicon Mac: Mini RTF 0.58 at 4 threads, 0.39 at 8, 0.46 at
 * 9 (E-cores), so 8+ core CPUs get min(8, cores - 2); smaller ones leave one core free, max 4.
 */
export function wasmThreadCount(isolated: boolean, cores: number): number {
  if (!isolated) return 1;
  if (cores >= 8) return Math.min(8, cores - 2);
  return Math.max(1, Math.min(4, cores - 1));
}

/**
 * Highest speed (0.1 steps) at which synthesis keeps up. The model always runs at 1× and WSOLA
 * compresses the audio, so the compute load is rtf × speed; budget 0.9 of real time. Null when
 * even 1× is out of reach.
 */
export function maxSmoothSpeed(rtf: number): number | null {
  if (!Number.isFinite(rtf) || rtf <= 0) return MAX_SPEED;
  const raw = 0.9 / rtf;
  if (raw < 1) return null;
  return Math.min(MAX_SPEED, Math.floor(raw * 10 + 1e-9) / 10);
}

export function smoothSpeedText(rtf: number): string | null {
  const speed = maxSmoothSpeed(rtf);
  if (speed === null) return null;
  return speed >= MAX_SPEED ? `Smooth up to ${MAX_SPEED}× speed.` : `Smooth up to ${speed.toFixed(1)}× speed.`;
}

export interface ModelRecommendation {
  variant: ModelVariant;
  /** One sentence naming the spec that decided it, shown next to the recommendation. */
  reason: string;
}

/** Memory (GB) from which the larger model is recommended. */
const MINI_MIN_MEMORY_GB = 8;
/** WASM threads from which the larger model is recommended. */
const MINI_MIN_THREADS = 6;

/**
 * Which model to suggest from the machine's specs, never from a benchmark. Mini is 83 MB of int8
 * weights run through the same WASM engine, so it needs the multi-threaded build (cross-origin
 * isolation, Chrome) with at least 6 threads (8+ cores; measured RTF 0.39 at 8 threads, 0.58 at 4), and enough RAM to hold it next to the page.
 * `deviceMemory` is hidden by Firefox and capped at 8 by Chrome, so an unknown value does not rule
 * mini out, but a known value below 8 GB does.
 */
export function recommendModel(system: SystemInfo): ModelRecommendation {
  const { memoryGb } = system;
  if (system.isolated && system.threads >= MINI_MIN_THREADS && (memoryGb === null || memoryGb >= MINI_MIN_MEMORY_GB)) {
    return {
      variant: 'mini',
      reason:
        memoryGb === null
          ? `Recommended for your device (${system.threads} CPU threads available): higher voice quality while staying fast.`
          : `Recommended for your device (${system.threads} CPU threads, ${memoryGb} GB memory): higher voice quality while staying fast.`,
    };
  }
  if (!system.isolated) {
    return { variant: 'nano', reason: 'Recommended for your device (single-threaded WebAssembly): stays fast without pauses.' };
  }
  if (system.threads < MINI_MIN_THREADS) {
    return { variant: 'nano', reason: `Recommended for your device (${system.cores} CPU cores): stays fast at every speed without pauses.` };
  }
  return { variant: 'nano', reason: `Recommended for your device (${memoryGb} GB memory): uses less RAM.` };
}

/**
 * Specs of this browser as the playback document will see them, for pages that cannot ask the
 * engine (the in-page player's first-run prompt). A web page is never cross-origin isolated, but
 * the extension's playback document is on Chrome and never on Firefox, so isolation follows the
 * build target; threads use the engine's own rule (`wasmThreadCount`).
 */
export function estimateLocalSystemInfo(
  env: { hardwareConcurrency?: number; deviceMemory?: unknown } = typeof navigator === 'undefined' ? {} : navigator,
  browser: 'chrome' | 'firefox' = __BROWSER__,
): SystemInfo {
  const cores = typeof env.hardwareConcurrency === 'number' && env.hardwareConcurrency > 0 ? env.hardwareConcurrency : 1;
  const isolated = browser === 'chrome';
  const memory = env.deviceMemory;
  return {
    isolated,
    cores,
    threads: wasmThreadCount(isolated, cores),
    memoryGb: typeof memory === 'number' && Number.isFinite(memory) && memory > 0 ? memory : null,
  };
}

/** Names and one-line descriptions of the two models, shared by every place that offers the choice. */
export const MODEL_CHOICES: Record<ModelVariant, { name: string; short: string; detail: string; consent: string }> = {
  nano: {
    name: 'Kitten TTS 2 Nano',
    short: 'Nano',
    detail: 'Fast & lightweight · ~42 MB · 14 voices (10 EN, 4 ES)',
    consent: 'Nano (42 MB, fast)',
  },
  mini: {
    name: 'Kitten TTS 2 Mini',
    short: 'Mini',
    detail: 'Higher voice quality · ~95 MB · 24 voices (11 EN, 13 ES)',
    consent: 'Mini (95 MB, higher quality)',
  },
};
