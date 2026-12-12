# Performance

How fast and how intelligibly Read Sparrow speaks, measured with the real engine. The **real-time
factor (RTF)** is synthesis time divided by audio duration: below 1.0 means speech is generated
faster than it plays.

## Speed (Kitten TTS 2 nano, WebAssembly)

Development machine: Apple M1 Pro (10 cores, 16 GB), November 2026.

| Browser | Threads | RTF (median) | Cold TTFA | Warm TTFA | Notes |
| --- | --- | --- | --- | --- | --- |
| Chromium (Playwright 1.65) | 4 | 0.12 (English), 0.11 (Spanish) | 13.8 s with the 42 MB download (11.6 s of it downloading); 1.4 s from cache after a browser restart | 0.32 s | `e2e/real-engine.spec.ts` |
| Firefox 160 | 1 | 0.25 (benchmark) | — | — | Settings → System check benchmark through `scripts/firefox-probe.mjs`; Firefox does not cross-origin isolate extension pages (bug 1673477) |
| Node 26 (engine smoke test) | 1 | 0.25–0.29 | — | — | `node scripts/engine-smoke.mjs` |

Speeds above 1× add a WSOLA time-stretch of about 24 ms per 4.5 s of audio. Synthesis cost does
not depend on the speed because the model always runs at 1×.

## Kitten TTS 2 Mini & thread scaling (Chromium WASM, ORT 1.31.1)

10-core Apple Silicon Mac, Chromium Worker, `onnxruntime-web@1.31.1`, cross-origin isolated.

| Model | Threads | RTF | Compute per minute of speech |
| --- | --- | --- | --- |
| Mini (82M, int8) | 1 | 1.832 | 109.9 s |
| Mini | 2 | 0.986 | 59.2 s |
| Mini | 4 | 0.581 | 34.9 s |
| Mini | 6 | 0.448 | 26.9 s |
| Mini | **8** | **0.389** | **23.3 s** |
| Mini | 9 | 0.457 | 27.4 s (E-core regression) |
| Nano (17M, int8) | 1 | 0.281 | 16.9 s |
| Nano | 4 | 0.122 | 7.3 s |
| Nano | 6 | 0.105 | 6.3 s |
| Nano | **8** | **0.097** | **5.8 s** |

The pool is capped at 8 threads and leaves 2 cores free on CPUs with 8+ cores (`wasmThreadCount`:
`min(8, cores - 2)`; 10 cores gives 8, avoiding the 9-thread E-core cliff).

Synthesis always runs at 1× and WSOLA compresses the result, so the compute needed per second
played is `RTF × speed`. The System check reports the highest speed as `0.9 / RTF` in 0.1 steps:
Mini at 8 threads is smooth up to 2.3×, Nano up to 3×.

## Intelligibility

Word error rate of Whisper-small transcribing a 30-sentence corpus per language (numbers, dates,
abbreviations, names). The remaining errors are Whisper writing numbers as digits.

| Engine / pipeline | English WER | Spanish WER |
| --- | --- | --- |
| Kitten, our G2P (eSpeak + misaki mapping for English, rule-based Spanish) | 1.2% | 1.3% |
| Kitten, vendor's own Python pipeline | 1.2% | 2.0% |
| Kitten, raw eSpeak IPA without the misaki mapping | 20.6% | — |

All 14 Kitten voices score 1.2–2.0%.

### Speed changes

| Speed | Kitten `speed` input, English | Kitten `speed` input, Spanish | WSOLA, English | WSOLA, Spanish |
| --- | --- | --- | --- | --- |
| 0.5× | 5.3% | — | 1.2% | 1.3% |
| 1.5× | 2.5% | 16% | 1.6% | 2.0% |
| 2× | 15% | 33% | 1.6% | 2.6% |
| 2.5× | — | — | 2.8% | 11.8% |
| 3× | 33% | 46% | 3.7% | 36% |

The 2× and 3× WSOLA rows use the shipped 15 ms frames, the best of a 15/20/30/40 ms sweep at those
speeds (30 ms gave English 6.5% and Spanish 37% at 3×); the 0.5×, 1.5× and 2.5× rows were measured
with 30 ms frames. The extension therefore always synthesizes at 1× and time-stretches.
Spanish at 3× is hard to follow with any method tried.

## PDF reader

Chromium (Playwright, fake engine), 1280×900 window, PDFs printed from Chromium with embedded fonts:

| PDF | Pages | Text runs | Ready to read | Reading starts | JS heap | Canvases held |
| --- | --- | --- | --- | --- | --- | --- |
| Two-column article | 2 | 522 | 0.2 s | 0.5 s | 10 MB | 2 |
| Single-column report | 301 | 18,120 | 1.5 s | 2.3 s | 74 MB | 2 |

"Ready" is the file being chosen until every page's text layer is built and laid out (including
reading each page's operator list for figure boxes, about 1.5 ms per text-only page and 11 ms per
page of a figure-heavy paper); canvases are drawn only
near the viewport, so memory does not grow with the page count.

## Still to measure before the store release

- Windows and Linux machines, and a low-end laptop (4 cores or fewer), in both browsers.
- Long sessions (an hour of reading) for memory growth in the offscreen document.

```bash
npm run build:real
REAL_ENGINE=1 npx playwright test e2e/real-engine.spec.ts --headed
node scripts/firefox-probe.mjs dist-firefox --start=none --download --benchmark
```
