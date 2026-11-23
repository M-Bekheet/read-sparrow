# Performance

How fast Read Sparrow speaks, measured with the real engine. The **real-time factor (RTF)** is
synthesis time divided by audio duration: below 1.0 means speech is generated faster than it plays.

## Targets (from the PRD)

| Metric | WebGPU (fp32) | WASM (q8) |
| --- | --- | --- |
| Time to first audio, warm model | under 2 s | under 6 s |
| Time to first audio, cold start from cache | under 6 s | under 12 s |
| RTF | well under 1.0 | under 1.0 at 1× |

## Measured so far (M0 gate, development machine)

| Backend | Model | RTF (mean) | Notes |
| --- | --- | --- | --- |
| WebGPU | fp32 (326 MB) | 0.29 | about 3.4× faster than real time |
| WASM, 4 threads | q8 (92 MB) | 1.14 | at the real-time boundary; single runs ranged from 1.1 to 2.9 depending on host load |
| WASM, 4 threads | q4 (305 MB) | 1.43 | one run; no win over q8 for a larger download, so q8 stays the default |

### Firefox (Firefox 154, same Apple-silicon Mac, 10 cores; Settings → System check benchmark)

| Backend | Model | RTF | Notes |
| --- | --- | --- | --- |
| WebGPU (headed) | fp32 (326 MB) | 1.01 | works with ONNX Runtime's WebGPU backend; keeps up with playback but with no margin |
| WASM, 1 thread | q8 (92 MB) | 2.6–2.7 | Firefox does not cross-origin isolate extension pages (bug 1673477), so no threads |

Firefox without WebGPU is therefore usable only with pauses between sentences; the system check
says so. Headless Firefox has no WebGPU adapter.

What this means for the product:

- On WebGPU, speed up to 3× is safe.
- On WASM, the player caps speed at 2×, and the two-sentence look-ahead hides some of the
  slowness. Slow machines may still pause between sentences. The System check speed test in
  Settings tells users which case they are in.
- WASM is only usable because the offscreen document is cross-origin isolated (COOP/COEP in the
  manifest), which gives ONNX Runtime its threads. Single-threaded it is several times slower.

## To fill in before the store release

These need headed runs on a real machine (WebGPU and real model downloads), about 30 minutes:

```bash
npm run build:real
REAL_ENGINE=1 npx playwright test e2e/real-engine.spec.ts --headed
```

The test prints a summary table at the end. Copy it here with the machine details:

| Machine | Chrome | Backend | Cold TTFA | Warm TTFA | RTF | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| _e.g. MacBook Air M2, 16 GB_ | | WebGPU | | | | |
| | | WASM | | | | |

Also check by ear at 3× on WebGPU that the speech stays intelligible (it is time-stretched by the
model, not by the audio clock).
