# Read Sparrow — engineering contract

Product spec: `docs/PRD.md` (read the sections relevant to your task). This file records the
load-bearing technical decisions. Do not change them without being told to.

## Stack

- TypeScript (strict), no framework for UI (plain DOM + Shadow DOM). Node >= 20.
- Build: `esbuild` via `scripts/build.mjs` → `dist/` (Chrome) and, with `--browser=firefox`,
  `dist-firefox/`. One source tree: `static/manifest.json` is the Chrome manifest and
  `scripts/manifest.mjs` derives the Firefox one. `__BROWSER__` ('chrome' | 'firefox') is a
  build-time constant (`src/shared/platform.ts`); branch on it with literal `if/else` so the other
  browser's code is folded away. Code uses `chrome.*` (Firefox MV3 aliases it with promises).
- Tests: `vitest` (+ `happy-dom` for DOM tests). `npm test`. Typecheck: `npm run typecheck`.
  Lint: `npm run lint` (eslint flat config, typescript-eslint).
- e2e: Playwright with the unpacked extension (`npm run e2e`), using the fake engine (below).
  Firefox: `npm run e2e:firefox` (WebDriver BiDi, installed Firefox). Store zips + AMO source zip:
  `npm run package` (fails on undocumented permissions or `web-ext lint` errors).

## Contexts (one owner each)

| Context | Entry | Owns | Must not |
| --- | --- | --- | --- |
| Background (Chrome service worker / Firefox event page) | `src/background/index.ts` | action click, `chrome.commands`, inject content script (`activeTab`+`scripting`), PDF tabs → reader (`pdf.ts`), host the playback document (offscreen doc in Chrome, hidden iframe + keep-alive in Firefox: `offscreen.ts`, `keep-alive.ts`), relay messages, badge | hold state in memory that matters after being killed (use `chrome.storage.session`) |
| Content script | `src/content/index.ts` (IIFE bundle) | extraction, segment map (sentence → DOM Range), highlight (CSS Custom Highlight API), auto-scroll, dblclick seek, player UI (closed Shadow DOM) | touch audio or the model; mutate page DOM except one host element for the player |
| Playback document | `src/offscreen/index.ts` + `offscreen.html` | THE playback state machine, job queue, look-ahead (2 sentences), Web Audio playback, position clock | read any page DOM |
| PDF reader page | `src/pdf/index.ts` + `pdf.html` | get PDF bytes (handoff token / fetch with per-site optional permission / file picker), pdf.js text extraction, paragraph layout (`layout.ts`), then load `content.js` into itself | render PDF content as HTML (textContent only), load anything remote |
| TTS worker | `src/engine/worker.ts` (module Worker spawned by offscreen) | load model, phonemize EN/ES, tokenize, synthesize, word timings | know about playback state |

Shared code lives in `src/shared/` (message types, language/voice data, settings, ids). Pure logic
(text pipeline, G2P, timing, state machine) lives in plain modules with unit tests, separate from
the chrome-API glue.

## Messaging

- All messages are typed discriminated unions in `src/shared/messages.ts`.
- Content ↔ offscreen go through the service worker via `chrome.runtime` messages (or a long-lived
  `chrome.runtime.connect` port per tab, preferred: port disconnect = tab gone → stop session).
- Every playback-related message carries `sessionId` and `generationId`. Any seek, paragraph jump,
  voice/speed/language change increments `generationId`; the controller stops & disconnects all
  scheduled `AudioBufferSourceNode`s, clears the queue, sends `cancel` to the engine, and requests
  from the new position. Anything arriving with a stale id is dropped. New session ⇒ new sessionId.
- Page text goes only content → offscreen → worker. Never logged, never sent anywhere else.

## Model / engine decisions

- Do NOT use the `KokoroTTS` class from kokoro-js (it rejects non-English voices). Use
  `@huggingface/transformers` directly: `StyleTextToSpeech2Model.from_pretrained` +
  `AutoTokenizer.from_pretrained` on `onnx-community/Kokoro-82M-v1.0-ONNX-timestamped`, pinned
  revision `dd4401a9add81ac692d20e240d22ec9dda82cc29`. Model inputs: `input_ids`, `style`
  (Float32 [1,256] = voice.bin slice at offset `256 * min(max(numTokens-2,0),509)`), `speed`
  (Float32 [1]). Outputs: `waveform` (24 kHz mono float32) and `durations` (frames per input token,
  40 frames/s, already scaled by speed; index 0 is the start pad token).
- Voices: `https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/<id>.bin`
  (Float32 array, 510×256), cached with the Cache API.
- Device/dtype: decided by the pure `planModel` in `src/shared/model-plan.ts` from the backend
  preference (`auto`/`webgpu`/`wasm`, plus a remembered runtime GPU failure) and the variant
  preference (`auto`/`q8`/`fp32`). `auto`: WebGPU → `fp32`, WASM → `q8` (`model_quantized.onnx`).
  `q8` always runs on WASM; `fp32` uses WebGPU when available. A GPU failure falls back to WASM.
- Consent: no model file is downloaded without the user's click. A worker `load` carries the one
  `downloadVariant` the user agreed to; any other uncached variant fails with `download-required`
  and the controller asks again with the real size. Downloads are abortable (`abortLoad`) and
  resume from the IndexedDB-staged chunks.
- Cross-origin isolation: the manifest sets COOP `same-origin` + COEP `require-corp` so the offscreen
  document and the engine worker get `SharedArrayBuffer`; ORT's WASM pool uses
  `min(4, hardwareConcurrency - 1)` threads when isolated, 1 otherwise. A `WASM_VARIANT=q4` build can
  select `model_q4.onnx` for measurements; q8 stays the default.
- ONNX Runtime WASM files are bundled into `dist/ort/` and `env.backends.onnx.wasm.wasmPaths` points
  at the extension URL (passed into the worker). `env.allowLocalModels = false`. Nothing remote
  is ever loaded as code (MV3). CSP `extension_pages`: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`.
- English phonemization: port kokoro-js's normalize+phonemize pipeline (en-us for `a*` voices, en
  for `b*` voices) using the `phonemizer` package. The package's own code is Apache-2.0, but it
  bundles **eSpeak NG compiled to WASM (GPL-3.0-or-later)**, which ends up in `engine-worker.js`.
  That is why the repository is licensed GPL-3.0-or-later (see `LICENSE`).
- Spanish phonemization: the `phonemizer` package has NO Spanish. We ship our own rule-based
  Spanish G2P in `src/engine/g2p-es.ts` (no GPL code) that emits eSpeak-NG `es` style IPA using
  only symbols in the Kokoro tokenizer vocab.
- Word timings: phonemize word by word, keep a map token-index → word-index, sum `durations` per
  word. Validate (monotonic, non-zero, total ≈ waveform length ±10%); if invalid, return no word
  timings and the UI uses estimated mode (character-proportional, underline-only styling).
- Engine interface (`src/engine/types.ts`): `load(opts)`, `synthesize({text, lang, voice, speed})
  → {audio: Float32Array, sampleRate, words?: {start,end,charStart,charEnd}[]}`, `cancel()`.
  A **fake engine** (`src/engine/fake.ts`, tone/silence with deterministic timings) is selectable
  via the build flag `--fake` (`npm run build:fake`) for e2e tests. A separate `--test-hook` build keeps the real engine
  and adds e2e observability (`__TEST_HOOK__`); it is never part of a normal build.

## Firefox and PDF decisions

- Firefox has no offscreen API and no extension service worker: the event page loads
  `offscreen.html` in an iframe. Firefox suspends an event page after 30 s without API calls *from
  the background page itself* (iframe calls, audio, workers and ports don't count; measured), so
  the background pings `runtime.getPlatformInfo` every 20 s while the iframe exists.
- Firefox extension pages are never cross-origin isolated (bug 1673477): WASM is single-threaded
  there (RTF ≈ 2.6 on an M-series Mac). Don't promise real-time CPU playback in Firefox.
- PDFs: neither browser lets content scripts read its PDF viewer. Chrome: a function injected into
  the PDF tab (activeTab) fetches the PDF same-origin and the bytes are handed to `pdf.html` via
  IndexedDB (`src/shared/pdf-handoff.ts`, single-use token, pruned after 5 min). Firefox: the reader
  fetches `src` and asks `permissions.request` for that one origin
  (`optional_host_permissions: http://*/*, https://*/*`, nothing granted at install).
- pdf.js: `pdfjs-dist` 6.5.438, the published `.min` builds unmodified (bundle alias + copied
  worker). Text only: `disableFontFace`, no XFA, no cMap/font/wasm URLs (nothing remote).
  Chrome minimum is 126 because pdf.js uses `URL.parse`. Firefox minimum 140 (Highlight API).
- Firefox add-on ID `read-sparrow@m-bekheet.github.io` is permanent once listed on AMO.

## Languages and voices

Language support is data in `src/shared/languages.ts` (locale, splitter locale, phonemizer, curated
voices, default voice, hidden voices). Only `en` and `es`. Curated list and defaults: see PRD
"Languages and voices" table. `em_santa` hidden.

## Storage

- `chrome.storage.sync`: `{ voiceByLang: {en, es}, speed (0.5–3; WASM capped at 2 via
  effectiveSpeed), langOverride: 'auto'|'en'|'es', autoScroll, highlight: 'word'|'sentence'|'off',
  highlightColor: '#rrggbb' }`. The highlighter derives fills and a >= 3:1 underline from the color
  per page background (`chooseHighlightPalette`).
- IndexedDB `read-sparrow-pdf`: transient PDF handoffs (Chrome), deleted when taken.
- `chrome.storage.local`: `{ backend: 'auto'|'webgpu'|'wasm', modelVariant: 'auto'|'q8'|'fp32',
  gpuFailed, lastDevice, modelDownloaded, playerPosition, idleUnloadMin: 1|5|15|30|0 }`
  (normalized in `src/shared/settings.ts`).
- Model binaries: Cache API (Transformers.js cache + voices cache).

## Brand assets

- The logo source is `assets/brand/read-sparrow.jpeg`. `npm run icons` (sharp) cuts it out with
  transparent corners into `static/icons/icon-{16,32,48,128}.png`, `static/icons/logo-256.png` and
  `docs/logo.png`. Don't hand-edit the PNGs.

## Licensing and compliance

- The repository is GPL-3.0-or-later (`LICENSE`, copied into every build as `LICENSE.txt`) because
  `phonemizer` bundles eSpeak NG. New dependencies must have a license on the allow list in
  `scripts/licenses.mjs`; the build generates `dist/third-party-licenses.html` from esbuild's
  metafile and `npm run licenses` refreshes `THIRD_PARTY_LICENSES.md`.
- `PERMISSIONS.md`, `PRIVACY.md` (rendered to `docs/privacy.html` by `npm run docs`) and
  `store/data-disclosure.md` must stay true. Adding a permission or a network call means updating them.
- The build fails if a bundle references a code CDN (MV3 remote-code rule).

## Rules for implementers

- Keep changes scoped to the task you were given. No unrelated refactors.
- Commit in small, focused commits that follow `PLAN.md` (one plan item per commit where practical).
  Never commit with failing gates.
- All gates must pass before you finish: `npm run typecheck && npm run lint && npm test && npm run build`
  (and `npm run build:firefox` when touching anything browser-specific).
- Prefer small pure functions with unit tests over clever glue.
- No telemetry, no analytics, no network calls except model/voice downloads from huggingface.co
  and, in the PDF reader, the PDF the user asked to read from its own site.
