/**
 * Plain-language copy for the System check panel (options page and onboarding). Pure, so the
 * wording for every hardware situation is unit-tested.
 */

import { IS_FIREFOX } from './platform';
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

/** Below ~0.5 there is headroom for 2× reading; above 1 playback will stall. */
export function rtfVerdict(rtf: number): SpeedVerdict {
  if (rtf <= 0.5) return 'fast';
  if (rtf <= 1) return 'ok';
  return 'slow';
}

export function verdictText(verdict: SpeedVerdict): string {
  switch (verdict) {
    case 'fast':
      return 'Fast enough for 2× and above.';
    case 'ok':
      return 'Fast enough for normal speed; higher speeds may pause to catch up.';
    default:
      return 'Slower than real time: reading will pause between sentences. Try the smaller model or WebGPU.';
  }
}

export function backendLabel(system: Pick<SystemInfo, 'plan' | 'threads' | 'isolated'>): string {
  if (system.plan.device === 'webgpu') return 'WebGPU';
  return system.threads > 1 ? `WASM + ${system.threads} threads` : 'WASM, single thread';
}

export function adapterLabel(gpu: SystemInfo['gpu']): string {
  if (!gpu.available) return 'Not available';
  const parts = [gpu.vendor, gpu.architecture, gpu.description].filter(
    (part): part is string => typeof part === 'string' && part.trim() !== '',
  );
  return parts.length === 0 ? 'Available' : `Available (${parts.join(' · ')})`;
}

/** Help shown when WebGPU is missing: what to try, and that WASM still works. */
export const WEBGPU_HELP: readonly string[] = IS_FIREFOX
  ? [
      'Update Firefox to the latest version (Menu → Help → About Firefox).',
      'Firefox has WebGPU on Windows and on Apple-silicon Macs, not yet on Linux or Intel Macs. about:support lists it under Graphics → WebGPU.',
      'Without WebGPU, Firefox runs the voice on a single CPU thread, which on most computers is slower than real time: expect pauses between sentences. Chrome can use several threads and is faster there.',
    ]
  : [
      'Update Chrome to the latest version (Settings → About Chrome).',
      'Turn on "Use graphics acceleration when available" in Settings → System, then restart Chrome.',
      'Open chrome://gpu and check that WebGPU says "Hardware accelerated". If your GPU is blocklisted, WebGPU stays off.',
      'Reading still works without WebGPU, using WASM on the CPU. It is slower, so the smaller model is recommended.',
    ];
