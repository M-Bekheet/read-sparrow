# Kokoro Read Aloud

A Manifest V3 Chrome extension that reads web pages aloud with Kokoro-82M running locally, in
English and Spanish. Page text never leaves the device; the only download is the model itself.

The extension is feature-complete for the MVP scope: live extraction and highlighting, the local
Kokoro engine (WebGPU or WASM), the playback controller in an offscreen document, the floating
player, settings, the restricted-page popup and the options page. A deterministic fake engine is
available for development and end-to-end tests.

Product spec: [`docs/PRD.md`](docs/PRD.md). Engineering decisions: [`AGENTS.md`](AGENTS.md).

## Requirements

- Node.js 20 or newer
- Chrome 124 or newer (Chromium-based browsers are best effort)
- For e2e tests: Playwright's Chromium (`npx playwright install chromium`)

## Build

```bash
npm install

npm run build        # dist/ with the local Kokoro engine (WebGPU/WASM)
npm run build:fake   # dist-fake/ with the deterministic fake engine (tests only; plays tones, not speech)
npm run build:real   # real engine plus the e2e observability hook (TEST_HOOK=1)
npm run watch        # rebuild on change (add FAKE_ENGINE=1 for the fake engine)
npm run icons        # regenerate static/icons/*.png
```

`dist/` is the unpacked extension.

### Load it in Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select the `dist/` folder.
4. Open any article and click the Kokoro Read Aloud toolbar icon (or press `Alt+Shift+R`).

The floating player appears at the top of the page with previous/play/next, voice and speed
controls. With the fake-engine build you hear a short tone per word instead of speech. Restricted
pages (`chrome://…`, the Chrome Web Store, the built-in PDF viewer) show a popup explaining why they
cannot be read.

## Tests

```bash
npm run typecheck    # tsc --noEmit
npm run lint         # eslint .
npm test             # vitest unit tests
npm run e2e          # Playwright; builds dist-fake/ first
```

The real engine has an opt-in M0 feasibility gate (headed Chromium, WebGPU, real model downloads):

```bash
npm run build:real
REAL_ENGINE=1 npx playwright test e2e/real-engine.spec.ts --headed
```

It starts from a fresh profile (first-run consent + model download), measures time-to-first-audio
cold and warm, the WebGPU and WASM rates, Spanish `ef_dora`, and an offline restart with the model
served from the Cache API; it also asserts that no request carries page text and that no extension
context logs an error.

All gates together:

```bash
npm run typecheck && npm run lint && npm test && npm run build && npm run build:fake && npm run e2e
```

### WASM model variant

The WASM path uses Kokoro q8 (`onnx/model_quantized.onnx`) and, for a measurement build only,
`WASM_VARIANT=q4 npm run build:real` selects `model_q4.onnx`. q8 remains the product default: with
ORT threads the M0 gate measured q8 at RTF 1.14 (mean; 0.29 on WebGPU), and q4 at 1.43 in a
separate run — no consistent win for a 305 MB download instead of 92 MB. WASM is at the real-time
boundary and sensitive to host load; individual runs ranged from 1.1 to 2.9.

## Layout

```
src/
  background/     service worker: action, shortcut, injection, offscreen creation, badge, relay
  content/        page-side script: extraction, highlighting, auto-scroll, seek, player, session
  offscreen/      playback controller: state machine, queue, AudioContext clock, worker port
  engine/         TtsEngine contract, fake engine, Kokoro engine + downloader, module worker
  options/        options page: engine/model status, auto-scroll, clear model, reset
  popup/          restricted-page popup
  shared/         message unions + guards, languages, settings, ids, session storage, URLs
static/           manifest, HTML pages, styles, generated icons (copied to dist/)
scripts/          esbuild build, icon generator
tests/            vitest unit tests
e2e/              Playwright smoke tests and fixtures
```

### Contexts and messaging

- The **service worker** routes: it opens a long-lived `chrome.runtime` port per content script,
  creates the offscreen document on demand (`WORKERS` + `AUDIO_PLAYBACK`), and relays messages. It
  keeps tab/session mappings and restricted-page reasons in `chrome.storage.session`.
- The **content script** extracts text and owns the page. It sends `ContentCommand`s and receives
  `OffscreenEvent`s.
- The **offscreen document** owns the playback state machine and audio. It spawns
  `engine-worker.js` and posts `EngineWorkerRequest`s.
- Every playback message and engine result carries `(sessionId, generationId)`. The controller bumps
  the generation on seek / paragraph jump / voice / speed / language changes; older results are
  dropped.

All message shapes and runtime guards live in `src/shared/messages.ts`.

### The fake engine

`FAKE_ENGINE=1` is compiled into `__FAKE_ENGINE__` at build time. The worker then uses
`src/engine/fake.ts`, which produces a quiet tone with word timings derived deterministically from
the text (punctuation and word length included, speed-aware). This lets the whole pipeline — port,
relay, worker, `AudioContext`, position messages — run without the 92 MB model, and gives e2e tests
stable timing.

The fake engine is for development and tests only; it is dead-code-eliminated from the normal build.
The `TEST_HOOK=1` build (`npm run build:real`) keeps the real engine and adds only observability
(`window.__readAloudTest`, synthesis stats); a normal build contains none of it.

### Cross-origin isolation (WASM threads)

`manifest.json` sets `cross_origin_embedder_policy: require-corp` and
`cross_origin_opener_policy: same-origin`, so the offscreen document and its engine worker are
cross-origin isolated and have `SharedArrayBuffer`. ONNX Runtime then uses
`min(4, hardwareConcurrency - 1)` WASM threads; without isolation it is single-threaded and several
times slower than real time.

## Current limitations

- Spanish phonemization is our own rule-based G2P (the `phonemizer` package has no Spanish); some
  loanwords and regional variants may sound approximate.
- WebGPU is preferred but falls back to WASM (with a one-time notice) when unavailable. The WASM
  path needs a reasonably fast machine to keep up at higher speeds.
- PDFs, Google Docs and languages other than English and Spanish are out of scope for the MVP.
