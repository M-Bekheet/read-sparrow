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
- e2e: Playwright with the unpacked extension (`npm run e2e`), using the fake engine (below), plus
  `e2e/model-fallback.spec.ts`, which runs the production build's real downloader against a local
  stand-in for raw.githubusercontent.com with huggingface.co unresolvable.
  Firefox: `npm run e2e:firefox` (WebDriver BiDi, installed Firefox). Store zips + AMO source zip:
  `npm run package` (fails on undocumented permissions or `web-ext lint` errors).

## Contexts (one owner each)

| Context | Entry | Owns | Must not |
| --- | --- | --- | --- |
| Background (Chrome service worker / Firefox event page) | `src/background/index.ts` | action click, `chrome.commands`, "Read from here" menu (`context-menu.ts`; `contextMenus`, Firefox `menus`), inject content script (`activeTab`+`scripting`), PDF tabs → reader (`pdf.ts`), host the playback document (offscreen doc in Chrome, hidden iframe + keep-alive in Firefox: `offscreen.ts`, `keep-alive.ts`), relay messages, badge | hold state in memory that matters after being killed (use `chrome.storage.session`) |
| Content script | `src/content/index.ts` (IIFE bundle) | extraction (also open shadow roots and same-origin frames, read through `contentDocument` from the top frame: `text/embedded.ts`; no `all_frames`, no extra permission), segment map (sentence → DOM Range), highlight (CSS Custom Highlight API; per frame document its own registry, and the `::highlight` sheet adopted per shadow root), auto-scroll, dblclick seek, "Read from here" start point, player UI (closed Shadow DOM) | touch audio or the model; mutate page DOM except one host element for the player (plus the highlight sheet in `adoptedStyleSheets` of the page and of the open shadow roots it highlights in, re-adopted if the page drops it) |
| Playback document | `src/offscreen/index.ts` + `offscreen.html` | THE playback state machine, job queue, look-ahead (2 sentences), Web Audio playback, position clock | read any page DOM |
| PDF reader page | `src/pdf/index.ts` + `pdf.html` | get PDF bytes (handoff token / fetch with per-site optional permission / file picker), show the pages as pdf.js draws them (lazy canvases + pdf.js `TextLayer`, `viewer.ts`), paragraph layout (`layout.ts`) and regrouping of the text-layer spans into `<p>`/`<h2>` wrappers (`text-layer.ts`), zoom, then load `content.js` into itself | render PDF content as HTML (text-layer spans hold textContent only), load anything remote, add/move/remove nodes or change text inside a page after it is built (the content script holds live Ranges; only the canvas's size attributes and pixels change) |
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

- Models: two selectable Apache-2.0 packs (`ModelVariant = 'nano' | 'mini'`, default nano; metadata in
  `MODEL_PACKS` / `MODEL_CHOICES`). Each is one pack with one consent.
  - **Kitten TTS 2 Nano** (`KittenML/kitten-tts-2-nano`, pinned revision
    `0843ae614780b04e4260c91b601e374c4b81250d`, `0843ae6`): one int8 ONNX file per language
    (`kitten_tts_2_nano_{en,es}.onnx`, 17.4 MB each) and one voice archive per language
    (`voices_{en,es}.npz`: uncompressed zip of `<f4` 510×256 arrays, parsed by `src/engine/npz.ts`);
    four files, ~42 MB, 14 voices (10 EN / 4 ES). Language sessions are created lazily, on the first
    synthesis in that language.
  - **Kitten TTS 2 Mini** (`KittenML/kitten-tts-2-mini`, revision
    `8e89ae2a718ee4bb893c67d67657e520e6112faf`, `8e89ae2`): ONE int8 ONNX file
    (`kitten_tts_2_mini.onnx`, 83 MB) shared by both languages (one session), plus lazily loaded
    per-language `voices_{en,es}.npz`; ~95 MB, 24 voices (11 EN / 13 ES).
  - `recommendModel` (`src/shared/system-check.ts`) suggests one from the machine's specs (threads and
    memory), never from a benchmark; the user always chooses (`modelVariant`).
  - Sources (`MODEL_SOURCES`): Hugging Face at the pinned revision, then this repo's committed copy in
    `kitten-2-nano-0843ae6/` or `kitten-2-mini-8e89ae2/` on the orphan `models` branch (never on `main`) via
    raw.githubusercontent.com (no LFS; never GitHub Release URLs, which send no CORS header). One
    attempt tries each source at most once, in order; delivery failures keep staged bytes,
    size/SHA-256 failures discard them. One pack download runs per worker (`pack-download.ts`); other
    callers join it. Staging keys are `<variant>/<file>`, so the packs' partial downloads can't
    collide. The AMO source zip excludes any `models/` path (`SOURCE_ZIP_EXCLUDED_DIRS`), so model
    data can't land on `main`.
  - The int4 files do not load in ORT (duplicate node names); don't switch to them.
- Run with `onnxruntime-web` directly (`import * as ort from 'onnxruntime-web/wasm'`, CPU-only build,
  no transformers.js, no WebGPU). Types come from `src/onnxruntime-web-wasm.d.ts` (ambient); never
  add a tsconfig `paths` entry for it: esbuild honours `paths` and would bundle onnxruntime-common
  (the build asserts the worker references `ort-wasm-simd-threaded.mjs`).
- Synthesis recipe (vendor `kittentts2_tiny`, `src/engine/kitten.ts` + `tokenize.ts`): `input_ids =
  [0, ...phoneme ids, 10 ('…'), 0]` (character vocab `kitten-vocab.ts`, `(`/`)` read as `,`), at most
  350 phoneme tokens per call; `style` = voice row `min(numTokens - 1, 509)`; `speed` = 1 always.
  Outputs `waveform` (24 kHz) and `durations` (frames per token). Trim `(dur[0]-1)` frames from the
  start except on the first chunk and `(dur[last]-1)` frames from the end, clip, 5 ms fades, 0.15 s
  between chunks.
- Speed: the model's own `speed` input wrecks intelligibility (Whisper WER, English: 15% at 2×, 33%
  at 3×; Spanish 16% already at 1.5×). The worker always synthesizes at 1×; the offscreen controller
  caches the 1× PCM of the active sentence and the look-ahead window and time-stretches it with WSOLA
  (`src/engine/stretch.ts`, 15 ms frames, pitch kept) when scheduling and on every speed change, so
  a speed change is instant and never re-synthesizes. Quality: English WER 1.6% at 2×, 3.7% at 3×; Spanish
  2.6% at 2× but ~36% at 3× (inherent in compressing Spanish that much). Word timings are divided by
  the speed. The same 0.5–3× range applies in both browsers.
- Device: WASM only, both browsers. Kitten on one thread is faster than real time (RTF ≈ 0.25 on an
  M-series Mac in Firefox; 0.12 with 4 threads in Chrome), so there is no WebGPU path and no speed
  cap. Mini is ~5× the nano model size, hence the spec-based recommendation.
- Voice previews: `previewVoice` / `stopPreview` (controller → `AudioScheduler`) play a short sample
  of a voice from Settings and the player's voice menu; starting playback stops it. Sentence skipping: `Shift+←/→` (`src/content/ui/keyboard.ts`) → `previousSentence` /
  `nextSentence`; plain `←/→` stay paragraph jumps.
- Consent: no model file is downloaded without the user's click. A worker `load` carries
  `downloadVariant: 'nano' | 'mini'` (the chosen pack) only after the user agreed; otherwise an uncached pack fails with
  `download-required` and the controller asks with the real size. Downloads are abortable
  (`abortLoad`) and resume from the IndexedDB-staged chunks (`model-downloads`).
- Cross-origin isolation: the manifest sets COOP `same-origin` + COEP `require-corp` so the offscreen
  document and the engine worker get `SharedArrayBuffer`; ORT's WASM pool uses
  up to 8 threads when isolated (`wasmThreadCount` in `src/shared/system-check.ts`: `min(8, cores - 2)` from 8 cores, else `min(4, cores - 1)`), 1 otherwise.
- ONNX Runtime WASM files (`ort-wasm-simd-threaded.{mjs,wasm}`, non-JSEP, 14.8 MB) are copied from
  `onnxruntime-web/dist` into `dist/ort/`; esbuild resolves `onnxruntime-web/wasm` with the
  `onnxruntime-web-use-extern-wasm` condition and `ort.env.wasm.wasmPaths` points at the extension
  URL (passed into the worker). Nothing remote is ever loaded as code (MV3). CSP `extension_pages`:
  `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`.
- Stored voice ids that are not Kitten voices (or belong to the other language) map to the
  language default (`normalizeVoiceForLang`).
- English phonemization: port of kokoro-js's normalize+phonemize pipeline (en-us) using the
  `phonemizer` package, then misaki's eSpeak→Kitten symbol mapping (`toMisakiPhonemes` in
  `g2p-en.ts`; without it Whisper WER is 20.6%, with it 1.2%, same as the vendor's pipeline). The package's own code is Apache-2.0, but it
  bundles **eSpeak NG compiled to WASM (GPL-3.0-or-later)**, which ends up in `engine-worker.js`.
  That is why the repository is licensed GPL-3.0-or-later (see `LICENSE`).
- Spanish phonemization: the `phonemizer` package has NO Spanish. We ship our own rule-based
  Spanish G2P in `src/engine/g2p-es.ts` (no GPL code) that emits eSpeak-NG `es` style IPA using
  only symbols in the Kitten vocab (0.4% phoneme error rate against the vendor's eSpeak output).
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
- Firefox resolves `runtime.sendMessage` with `undefined` (Chrome rejects) when only listeners
  that don't answer received it, e.g. an options/onboarding tab while the playback iframe is still
  loading. `sendToOffscreen` therefore retries an `undefined` answer; every offscreen handler must
  answer every message it handles.
- Firefox extension pages are never cross-origin isolated (bug 1673477): WASM is single-threaded
  there. Kitten still runs at RTF ≈ 0.25 on an M-series Mac; slower machines may buffer.
- PDFs: neither browser lets content scripts read its PDF viewer. Chrome: a function injected into
  the PDF tab (activeTab) fetches the PDF same-origin and the bytes are handed to `pdf.html` via
  IndexedDB (`src/shared/pdf-handoff.ts`, single-use token, pruned after 5 min). Firefox: the reader
  fetches `src` and asks `permissions.request` for that one origin
  (`optional_host_permissions: http://*/*, https://*/*`, nothing granted at install).
  Chrome permission requests happen only inside a click: a local (`file:`) PDF asks for `file:///*`
  synchronously in `action.onClicked` / `commands.onCommand` (`requestLocalPdfAccess`, before any
  await) and opens the reader directly; otherwise, or when Chrome refuses to ask, the reader's one
  button ("Allow reading this PDF", `src/pdf/access.ts`) asks. A "no" is final for that page
  (`denied=1`). Onboarding optionally offers `http://*/*` + `https://*/*` (`src/ui/pdf-sites.ts`);
  never required.
- pdf.js: `pdfjs-dist` 6.5.438, the published `.min` builds unmodified (bundle alias + copied
  worker). The reader keeps the PDF's look: pages are drawn on canvases (embedded fonts via
  FontFace from the PDF's bytes; `standardFontDataUrl`, `wasmUrl` (JPEG 2000, JBIG2, qcms) and
  `iccUrl` point at copies inside the extension under `pdfjs/`; no cMaps, no XFA, no scripting).
  Nothing is fetched remotely.
- PDF text layer: pdf.js's `TextLayer` makes one span per text run (`textDivs[i]` = run `i`, the
  same order `layoutPage` counts). `arrangeTextLayer` moves every span into exactly one wrapper:
  `<p>`/`<h2 class="markedContent">` per paragraph (`display: contents`, so nothing moves) or an
  `aria-hidden` wrapper for unread runs (page numbers). Separators between runs are text nodes:
  `' '`, `'\n'`, or `'\u00ad\n'` after a hyphenated line end, which `normalizeSlices` always joins.
  The `.textLayer` CSS is copied verbatim from `pdf_viewer.css` into `pdfjs/text_layer.css` by the
  build. Zoom is one variable (`--total-scale-factor` on `#document`); canvases are drawn near the
  viewport and blanked far from it (`CanvasScheduler`).
- Progressive PDF reading (PDFs of more than 12 pages, `PROGRESSIVE_THRESHOLD` in
  `src/pdf/progressive.ts`): the reader builds the first 8 pages, starts the content script, then
  builds the rest in batches of 4 and hands each batch to the live session (`SegmentMap.append` in
  the content script, `appendSentences` to the controller, continuing sentence ids). Pages are only
  ever added after the last built page and never touched once in `#document`, so the live-Range
  invariant above holds; running heads are found on the initial batch and applied (`relayout`) to
  each later page before it is appended. Shorter PDFs build every page before reading starts.
- PDF reading order (`layout.ts`, pure, tested on synthetic runs and on the LaTeX fixture
  `e2e/fixtures/paper.pdf` through pdf.js in `tests/pdf-fixture-layout.test.ts`): text is fetched
  with `includeMarkedContent` (Artifact-tagged text is not read) and the operator list gives figure
  boxes (`graphics.ts`). Not read: rotated text (unless most of the page is rotated), page numbers
  (bare numbers in the top/bottom 10%), running heads (isolated edge lines no larger than body text,
  repeated on ≥ 3 pages and ≥ 25% of them, ≥ 50% for ≤ 8 pages; found after all pages are built,
  then `relayout`), short lines on/around figures (not a paragraph's or caption's last line, not in
  a box holding prose), table rows (bands of ≥ 3 lines beside numeric rows, or of ≥ 3 separate cells
  beside another such row), number-only blocks (≥ 70% numeric lines, or numeric rows under ≤ 2 short
  header lines), note marks. Order: XY-cut (columns at white-space gutters, each ≥ 8 em wide with
  ≥ 3 words per line; bands grouped by shared gutter; tables read row-wise). Captions wait for the
  interrupted sentence; footnotes go to the page end; a paragraph cut mid-sentence (reaching its
  column's right edge) continues where the next column starts in lower case.
- Languages in the reader: a PDF whose text is clearly not English or Spanish
  (`detectTextLanguage` → `other`, confidence ≥ 0.6 on ≥ 40 words sampled across all pages) and whose metadata doesn't declare en/es is
  shown with an error and not read; paragraphs mostly in another script (`foreign`) are left out of
  reading. Web pages keep the LG-4 behaviour (read with the default voice, notice once).
  Chrome minimum is 126 because pdf.js uses `URL.parse`. Firefox minimum 140 (Highlight API).
- Firefox add-on ID `read-sparrow@read-sparrow.vercel.app` is permanent once listed on AMO.

## Languages and voices

Language support is data in `src/shared/languages.ts` (locale, splitter locale, phonemizer, curated
voices, default voice). Only `en` and `es`. Nano: 10 US English (default `eleanor`) and 4 Spanish
(default `sofia`). Mini: 11 English and 13 Spanish (4 native + 9 cross-lingual: English voices
speaking Spanish through `voices_es.npz`), so a voice id can exist in both languages. All curated. There are no British English voices.

## Storage

- `chrome.storage.sync`: `{ voiceByLang: {en, es}, speed (0.5–3), langOverride: 'auto'|'en'|'es', autoScroll, highlight: 'word'|'sentence'|'off',
  highlightColor: '#rrggbb' (default marker yellow `#eab308`) }`. The highlighter derives fills and a >= 3:1 underline from the color
  per page background (`chooseHighlightPalette`).
- IndexedDB `read-sparrow-pdf`: transient PDF handoffs (Chrome), deleted when taken.
- `chrome.storage.local`: `{ modelDownloaded, modelVariant: 'nano'|'mini', playerPosition, playerMinimized, bubblePosition, idleUnloadMin: 1|5|15|30|0 }`
  (normalized in `src/shared/settings.ts`).
- Model binaries: Cache API store `read-sparrow-models-v2`, keyed by pinned-revision URL. Only files
  whose size and SHA-256 equal the pinned constants of the selected pack (`MODEL_PACKS` in `src/engine/download.ts`) are ever
  published there (fail closed; no hash comes from the network).

## Brand assets

- The logo source is `assets/brand/read-sparrow.jpeg`. `npm run icons` (sharp) cuts it out with
  transparent corners into `static/icons/icon-{16,32,48,128}.png`, `static/icons/logo-256.png` and
  `docs/logo.png`. Don't hand-edit the PNGs.

## Licensing and compliance

- The repository is GPL-3.0-or-later (`LICENSE`, copied into every build as `LICENSE.txt`) because
  `phonemizer` bundles eSpeak NG. New dependencies must have a license on the allow list in
  `scripts/licenses.mjs`; the build generates `dist/third-party-licenses.html` from esbuild's
  metafile and `npm run licenses` refreshes `THIRD_PARTY_LICENSES.md`.
- `PERMISSIONS.md`, `PRIVACY.md` (rendered to `docs/privacy/index.html`, served as https://read-sparrow.vercel.app/privacy, by `npm run docs`) and
  `store/data-disclosure.md` must stay true. Adding a permission or a network call means updating them.
- The build fails if a bundle references a code CDN (MV3 remote-code rule).

## Rules for implementers

- Keep changes scoped to the task you were given. No unrelated refactors.
- Commit in small, focused commits that follow `PLAN.md` (one plan item per commit where practical).
  Never commit with failing gates.
- All gates must pass before you finish: `npm run typecheck && npm run lint && npm test && npm run build`
  (and `npm run build:firefox` when touching anything browser-specific).
- Prefer small pure functions with unit tests over clever glue.
- No telemetry, no analytics, no network calls except model/voice downloads (huggingface.co, and
  raw.githubusercontent.com as the backup) and, in the PDF reader, the PDF the user asked to read
  from its own site.
