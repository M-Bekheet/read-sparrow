# PLAN: Read Sparrow v1.0 release

Status: **implemented on `release/v1.0`** (approved with D1 GPL-3.0-or-later, D3 click-to-read, D4 3×
on WebGPU only, D5 commits, D6 q8 vs fp32). Commit 10 (shared design tokens for the player) was cut
and moved to ROADMAP.md. Still manual: PERF.md headed runs, the reading corpus, store screenshots.

> **Historical document.** This plan was written for the Kokoro-82M engine. Kokoro was later
> replaced by Kitten TTS 2 nano (one 42 MB download, WASM only, 14 voices: 10 US English, 4
> Spanish, up to 3×), so the model sizes, WebGPU path, backend choice and 2× cap below no longer
> apply. The current design is in AGENTS.md and CHANGELOG.md.

Time box: about 2 weekends of evening work. I count that as **~24 hours**. Every commit below has an
estimate. Anything outside the box is in "Moved to ROADMAP.md" at the end.

---

## 1. Audit (state at `bb597a8`)

### Architecture

| Context | Entry | What it does today |
| --- | --- | --- |
| Service worker | `src/background/index.ts`, `offscreen.ts` | Toolbar click and `Alt+Shift+R` → `activateTab`: restricted URL → one-shot popup; tab already injected → `toggle`; otherwise `ensureOffscreenDocument()` then `scripting.executeScript(content.js)`. Relays content ⇄ offscreen over a `chrome.runtime` port per tab. Badge mirrors state. Bridges settings for the offscreen doc. Keeps state in `chrome.storage.session`. |
| Content script | `src/content/index.ts` → `session.ts` | Extraction, segment map (sentence → live DOM Range), CSS Custom Highlight API, auto-scroll (pauses on user scroll, "Back to reading position" chip), double-click seek, floating player in a closed Shadow DOM (draggable, position in `storage.local`, light/dark, `prefers-reduced-motion`, ARIA live status, keyboard: Space/K, ←/→ paragraph, Esc). |
| Offscreen doc | `src/offscreen/controller.ts` (1.7k lines) | Playback state machine (`idle → loadingModel → downloadConsent → buffering → playing ⇄ paused → finished/error`), look-ahead of 2 sentences, Web Audio scheduling, position clock, `generationId` cancellation, GPU→WASM fallback (ER-5), worker crash recovery (ER-8), 10 min paused stop, **5 min idle → close document** (frees GPU memory). |
| TTS worker | `src/engine/worker.ts` → `kokoro.ts` | `@huggingface/transformers` `StyleTextToSpeech2Model` on the pinned timestamped ONNX. WebGPU → fp32 (326 MB), else WASM q8 (92 MB). Our own G2P (EN via `phonemizer`, ES rule-based), token chunking, word timings from `durations`. |

**Where inference runs:** only in the module worker spawned by the offscreen document. Never on a
page or the service worker.

**How audio plays:** the worker transfers the PCM `Float32Array` to the offscreen controller. The
controller builds an `AudioBuffer` and schedules `AudioBufferSourceNode`s on one `AudioContext`. The
same context's clock drives the position heartbeat (250 ms) that moves the highlight.

**Text extraction and splitting:** `extract(document, {mode})` runs Readability on a *clone*, maps
clone text nodes back to live ones (`readability.ts`), then normalizes, detects language per block
and splits with `Intl.Segmenter` plus repairs for abbreviations and min/max lengths (`segment.ts`:
25 / 280 / 380 chars). Modes: `main`, `wholePage` (fallback), `selection`.

**Model loading and caching:** custom resumable downloader (`src/engine/download.ts`). 8 MB chunks
are staged in IndexedDB, verified by size and SHA-256 (from the HF tree API), then published to the
Cache API under the exact URL Transformers.js asks for, so `from_pretrained` never hits the network.
Voices download lazily, only the voice in use (`ensureVoice`). The ORT WASM files are bundled into
`dist/ort/`. COOP/COEP make the offscreen doc cross-origin isolated, so ORT gets up to 4 threads.

**Permissions:** `activeTab`, `scripting`, `offscreen`, `storage`, `unlimitedStorage`. No host
permissions. CSP: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`. Already minimal.

**Gates:** typecheck ✅, tests ✅ (38 files, 340 tests), build ✅, **lint ❌** (see B1).

Most of work items 4 (player, states, extraction, highlight, a11y) and 5 (worker, look-ahead,
idle unload) **already exist and work**. The v1.0 work is mostly onboarding, settings, system check,
the download UX, compliance and release material.

### Bugs

| # | Bug | Evidence |
| --- | --- | --- |
| B1 | `npm run lint` fails with 6,605 errors. Commit `0a8be95` moved test builds to `dist-fake/` and `dist-test/`, but `eslint.config.js` ignores only `dist/**`, so it lints minified bundles. | Ran `npm run lint`. Passes with `--ignore-pattern 'dist-*/**'`. |
| B2 | **Silent 92 MB download without consent.** Consent is checked only in `prepareModel()`. `fallbackToWasm()` → `reloadEngine()` → `startEngineLoad()` loads WASM, and `KokoroEngine.prepareFiles('q8')` downloads q8 with no prompt. The same happens inside `KokoroEngine.load()` when fp32 *loads* but the WebGPU session fails: fp32 (326 MB) plus q8 (92 MB) get downloaded on one consent. | `controller.ts` `fallbackToWasm`/`reloadEngine`, `kokoro.ts` `load()` |
| B3 | Stopping during the model download doesn't stop it. `downloadModel` takes an `AbortSignal`, but `KokoroEngine.prepareFiles` never passes one, and worker `cancel` only sets `this.cancelled`. Bytes keep coming until the idle timer closes the document 5 minutes later. There is no Cancel button. | `kokoro.ts` `prepareFiles`, `worker.ts` `handleCancel` |
| B4 | The bundle contains the string `cdn.jsdelivr.net/npm/@huggingface/transformers@…` (Transformers.js's default `wasmPaths`). It is overridden at runtime and never fetched, but it's exactly what a "remote code" reviewer greps for. | `grep jsdelivr dist/engine-worker.js` |
| B5 | Speed is clamped in three places (`settings.ts`, `kokoro.ts`, `fake.ts`), each hard-coding 2. Raising the max would silently desync them. | — |
| B6 | `AGENTS.md` says `phonemizer` is "English-only build, Apache-2.0". The package *is* Apache-2.0, but it ships **eSpeak NG compiled to WASM** (GPL-3.0+). The 140 `espeak` symbols end up in `dist/engine-worker.js`. See D1. | `node_modules/phonemizer/dist/phonemizer.js` |

### MV3 / Chrome Web Store risks

- **License (high):** see B6/D1. Shipping GPL code in a zip labelled MIT is the one real compliance problem.
- **Remote code (low):** none is loaded. Fix B4 so a static scan doesn't raise the question, and add
  a build-time assertion that bundles contain no remote URL except `huggingface.co`.
- **`unlimitedStorage` (low):** justified (a model of up to 326 MB, Cache API plus IndexedDB staging). Explain it in `PERMISSIONS.md`.
- **COEP `require-corp` (low):** already verified with real HF downloads in `e2e/real-engine.spec.ts`.
- **`navigator.storage.persist()`** is never called. Cheap to add.

### Performance

- WASM q8 is at the real-time edge (README: RTF 1.14 mean, range 1.1–2.9). WebGPU fp32 RTF 0.29.
  Raising max speed to 3× won't keep up on WASM. See D4.
- First-run cost on WebGPU is 326 MB. `model_fp16.onnx` (163 MB) exists at the pinned revision, but
  needs `shader-f16` and a listening test. Moved to the roadmap (PRD open question).
- Memory is not measured. The offscreen doc is cross-origin isolated, so
  `performance.measureUserAgentSpecificMemory()` is available there for PERF.md.

### UX gaps against the brief

- No onboarding. There is no `runtime.onInstalled`, and the first download is offered inside the player on first read.
- Progress shows percent only: no MB, speed or ETA, and no Cancel (B3).
- No model variant choice. The variant follows the backend implicitly.
- Options page: engine radio, auto-scroll, clear model, reset. Missing: voice per language, speed,
  default language, highlight style, player-position reset, shortcuts, Models section, System check, feedback.
- No popup except the restricted-page one: clicking the icon starts reading (PRD UI-1). See D3.
- No highlight-off option. The player's ←/→ move by **paragraph** (PRD choice), not sentence.
- No feedback links, rating prompt, LICENSE, CI, packaging script or store material.

---

## 2. Decisions I need from you (one answer each)

| # | Question | My recommendation |
| --- | --- | --- |
| **D1** | **License.** English G2P bundles eSpeak NG (GPL-3.0+). Options: (a) license the repo **GPL-3.0-or-later**; (b) keep MIT for our source, but state that the *distributed extension* is GPL-3.0 because it contains eSpeak NG, ship its license and a source link; (c) replace English G2P with a permissive lexicon plus rules (weeks, not hours). | **(a) GPL-3.0-or-later.** It's the only option that is unambiguous for a store reviewer and for users. (b) is defensible but muddy. (c) doesn't fit the time box. Spanish G2P is ours and has no GPL code; I'll confirm that in `THIRD_PARTY_LICENSES.md`. (Not legal advice.) |
| **D2** | GitHub repo URL (for issue links, README, privacy page hosting). | `github.com/<you>/kokoro-read-aloud`, privacy page on GitHub Pages from `docs/privacy.html`. |
| **D3** | **Popup.** The brief asks for "quick controls in the popup", but today a click starts reading (one click, PRD UI-1), and the floating player already has every quick control. A default popup would make reading two clicks. | **Keep click-to-read.** Quick controls stay in the player. Settings, feedback and support live on the Options page, reachable via right-click → Options and a gear button in the player. The restricted-page popup gets a small "Settings" footer link. |
| **D4** | Max speed 3×? WASM can't produce 3× in real time, and Kokoro quality above about 2× is untested. | Raise to **3× on WebGPU only**. WASM stays at 2×, and the slider says why. If 3× sounds bad in a listening test, cap at 2× everywhere and note it in the roadmap. |
| **D5** | Commits. `AGENTS.md` says implementers must not commit ("the orchestrator commits"). Your brief says to work in small commits. | I prepare one change set per commit below, run all gates, and **you commit** (I give you the message). Say "commit them yourself" to override. |
| **D6** | Model variants offered. | Two: **"Smaller / faster": q8, 92 MB** (runs on WASM, works everywhere) and **"Best quality": fp32, 326 MB** (WebGPU). Default from the detected backend. fp16 goes to the roadmap. |

---

## 3. Commits (in order, with estimates)

Legend: ⏱ estimate · 🧪 how it's verified. Every commit passes
`npm run typecheck && npm run lint && npm test && npm run build`, plus `npm run e2e` when UI changes.

### Phase A: fixes (2.5 h)

1. **Fix lint gate** (B1): ignore `dist-*/**`. ⏱ 0.1 h 🧪 `npm run lint`.
2. **No download without consent; cancellable downloads** (B2, B3). Plumb an `AbortController` from
   worker `cancel`/`stop` into `downloadModel`/`ensureVoice`. `KokoroEngine.load()` no longer downloads
   a second variant: it reports `needsDownload(variant, bytes)`, and the controller re-enters
   `downloadConsent` with the new size. Add speed and ETA to progress (moving average in the controller). ⏱ 2 h
   🧪 unit tests in `tests/offscreen-controller.test.ts` (fallback → consent, stop aborts fetch) and `tests/download.test.ts` (abort mid-chunk keeps resumable chunks).
3. **Remote-URL hygiene** (B4): an esbuild `onLoad` replace for the default `wasmPaths`, and a build step that fails if any bundle contains `https?://` hosts other than `huggingface.co` (plus an allowlist of license/comment URLs). ⏱ 0.4 h 🧪 `npm run build`.

### Phase B: model download manager (5 h)

4. **Download manager core.** A pure `src/shared/download-state.ts` state machine (`absent → consent → checkingSpace → downloading ⇄ paused/cancelled → verifying → installed | error{offline,quota,http,integrity}`). Before downloading, call `navigator.storage.estimate()` and show a warning when free space is under 2× the size, then call `navigator.storage.persist()`. Offline detection uses `navigator.onLine` plus the `network` error code, with a plain-language message. New control actions `downloadModel{variant}`, `cancelDownload`, `deleteVariant{variant}`, `modelInventory`. Progress is broadcast on a runtime channel so options and onboarding pages can render it. ⏱ 2.5 h 🧪 unit tests for every transition (the brief's "download manager state machine" test).
   *Storage choice: keep the Cache API.* Transformers.js reads the Cache API by URL, so the model
   loads with zero glue. OPFS would need a custom `env.customCache` adapter and a second copy path for
   no benefit, since resume is already handled by IndexedDB staging.
5. **Variant choice** (D6): add `modelVariant: 'q8'|'fp32'|'auto'` to `storage.local`. The player consent card and onboarding show both options with their real sizes from `modelBytes()`. The device follows the variant (fp32 ⇒ WebGPU if available, else ask to switch to q8). ⏱ 1.5 h 🧪 unit tests, plus an e2e test with the fake engine (consent → choose → progress → ready).
6. **Options → Models section**: installed variants, size on disk (sum of cached `content-length`), revision `dd4401a`, cached voices, plus Delete and Redownload per variant. ⏱ 1 h 🧪 extend the existing options e2e test.

### Phase C: settings and system check (5.5 h)

7. **Settings model.** Sync settings gain `highlight: 'word'|'sentence'|'off'`, and `defaultLang` (the existing `langOverride`, relabelled). Local settings gain `idleUnloadMin: 1|5|15|0`. One `MAX_SPEED` source of truth (B5), with the D4 logic. Content `applyExternalSettings` applies highlight changes live. The controller reads `idleUnloadMin`. ⏱ 1.5 h 🧪 `tests/settings.test.ts` (normalize and repair), plus a highlighter unit test for `off`.
8. **Options page rewrite** (no framework, same as today): sections Reading (language, voice per language, speed, highlight, auto-scroll, reset player position), Models, System check, Shortcuts (shows the current binding via `chrome.commands.getAll`, button opens `chrome://extensions/shortcuts` with `tabs.create`), Feedback & support, About. ⏱ 2 h 🧪 e2e options test plus a manual pass.
9. **System check panel** (options and onboarding): WebGPU yes/no and `adapter.info` (vendor/architecture); `crossOriginIsolated`; thread count; selected backend (WebGPU / WASM + N threads / WASM single-thread). The **benchmark** runs a new control action `benchmark` in the worker: synthesize fixed sentences for about 5 s, report RTF as "generates 1 minute of speech in N s". When WebGPU is missing, show plain-language help (update Chrome, `chrome://gpu`, hardware acceleration) and say WASM still works, just slower. The existing engine radio becomes Auto / Force WebGPU / Force WASM. Mid-session fallback and its notice already exist (ER-5). ⏱ 2 h 🧪 unit test for the RTF formatting; manual on your machine (real engine).

### Phase D: onboarding and polish (4.5 h)

10. **Design tokens.** One token set (spacing 4/8/12/16/24/32, type scale 12/14/16/20/28, radii, colors, light and dark) in `static/tokens.css`, mirrored into the player's `styles.ts`. No visual rewrite of the player, just token alignment. ⏱ 1 h 🧪 screenshot check, light and dark.
11. **Onboarding** (`welcome.html`, opened from `runtime.onInstalled` with reason `install`), 3 steps: (1) what it does and the privacy promise; (2) system check plus model choice plus **Download** button (nothing downloads before the click; progress, cancel, retry); (3) how to use it (icon or `Alt+Shift+R`, select text to start there, double-click to jump, ←/→). The player consent card stays for users who skip onboarding. ⏱ 2.5 h 🧪 e2e with the fake engine: install opens welcome, download completes, reading starts without a consent card.
12. **Player gear button and accessibility pass**: the gear opens Options; check focus-visible, tab order and screen-reader labels with VoiceOver on one page; fix what's found. ⏱ 1 h 🧪 manual, plus the existing `player.test.ts`.

### Phase E: feedback, support, rating (1.5 h)

13. **Feedback & support** in Options (and a link in the restricted popup): "Report a bug / request a feature" opens `github.com/…/issues/new?template=bug.yml&version=…&browser=…&backend=…` (never page content or URLs); a reason select (feedback / bug / collaboration-hiring) plus a button that opens `https://bekheet.vercel.app/contact?reason=…` in a new tab; "Work with me" → `https://bekheet.vercel.app`; "Buy me a coffee" → `https://buymeacoffee.com/read-sparrow` (later replaced by Ko-fi, section 8) (Options and README only, never the player or a popup). **Rating prompt:** count sessions that reach `finished` or play ≥ 60 s (`storage.local.successfulSessions`). After the 3rd, show one dismissible line in the player's status area, once ever (`ratingPromptShown`). It links to `https://chromewebstore.google.com/detail/${chrome.runtime.id}`. ⏱ 1.5 h 🧪 unit test for the counter rule.

### Phase F: compliance and release (6 h)

14. **Compliance docs:** `PERMISSIONS.md` (one paragraph per permission, plus the manifest CSP/COOP/COEP keys, ready to paste); `PRIVACY.md` and `docs/privacy.html` (page text stays on the device; no analytics, accounts or cookies; the only network requests are model and voice files plus one metadata request to `huggingface.co`; settings sync through your Chrome profile); store data-use answers (`store/data-disclosure.md`: nothing collected). ⏱ 1.5 h
15. **Licensing:** `LICENSE` (per D1); `THIRD_PARTY_LICENSES.md` generated by `scripts/licenses.mjs` from bundled packages only (transformers.js, onnxruntime-web, readability, phonemizer + eSpeak NG); Kokoro-82M and voices Apache-2.0 attribution, also shown in Options → About; confirmation that `g2p-es.ts` is original. Fix the AGENTS.md wording (B6). ⏱ 1 h
16. **Release tooling:** version 1.0.0 (package.json and manifest from one source in the build); `npm run package` → `release/kokoro-read-aloud-1.0.0.zip` (from `dist/`, no source maps, asserts the manifest permissions); `.github/workflows/ci.yml` (Node 20: typecheck, lint, test, build, `build:fake` plus e2e under xvfb); issue templates. ⏱ 1 h 🧪 run `npm run package`, then load the zip contents unpacked.
17. **Docs and launch copy:** `README.md` rewrite (pitch, GIF placeholder, features, privacy, requirements, install from store or source, FAQ: why the download is large, why WebGPU; contributing, license, support); `store/listing.md` (title ≤ 45, short description ≤ 132 with character counts checked by a script, full description, category: Accessibility, remote-code note for reviewers, screenshot plan of 5 × 1280×800 plus a 440×280 tile); `launch/producthunt.md`; `CHANGELOG.md`; `ROADMAP.md`. ⏱ 2 h
18. **PERF.md:** extend the existing `TEST_HOOK` real-engine run to record time to first audio (cold and warm), RTF and memory (`measureUserAgentSpecificMemory` in the offscreen doc) for WebGPU and WASM, then write it up. ⏱ 0.5 h for my part, plus about 30 min of headed runs on your machine.

### Phase G: quality (1 h of my time, plus manual)

19. **Tests and corpus:** unit tests for sentence splitting and normalizers already exist (`segment.test.ts`, `normalize.test.ts`, `g2p-*.test.ts`). Add the settings and download-manager tests from commits 4/7. Smoke e2e already reads a fixture page (`smoke.spec.ts`). Add a "page with no clear article" fixture and test (wholePage fallback). **Manual corpus:** a news article, Wikipedia, a long blog post, a Spanish page, a no-article page, recorded in `docs/corpus-results.md`. ⏱ 1 h plus about 45 min manual.

### Total

| Phase | Hours |
| --- | --- |
| A fixes | 2.5 |
| B download manager | 5.0 |
| C settings and system check | 5.5 |
| D onboarding and polish | 4.5 |
| E feedback | 1.5 |
| F compliance and release | 6.0 |
| G quality | 1.0 |
| **Total** | **26 h** (about 2 h over) |

**Over the box by about 2 h.** If we must cut, cut in this order: commit 10 (tokens, the UI is already
coherent), the benchmark half of commit 9 (keep the static checks), then commit 12's gear button.
Automated Playwright screenshots are **not** in the 26 h: I'll write the shot list and a fixture
page, and you take the screenshots by hand (or I script them if time is left).

---

## 4. Already done (verified in code, no work planned)

Inference in a dedicated worker · offscreen audio · 2-sentence look-ahead with first sentence played
as soon as ready · generation-id cancellation · GPU→WASM fallback with notice · worker crash
recovery · idle unload (5 min, made configurable in commit 7) · Readability extraction with whole-page
fallback · start from selection · double-click seek · auto-scroll that pauses on manual scroll ·
closed Shadow DOM player, draggable, remembered position, light/dark, reduced motion, ARIA live
status, keyboard control · lazy voice downloads · resumable SHA-256-verified model download ·
`activeTab`+`scripting` with no host permissions · CSP limited to `wasm-unsafe-eval` · strict TypeScript.

## 5. Moved to ROADMAP.md

- fp16 model (163 MB) for WebGPU (obsolete in v1.1: Kitten runs on the CPU).
- Voice preview button (needs a session-less synthesis path; PRD lists it as v1.1).
- Right-click "Read from here" (adds `contextMenus`) (done in the release pass, section 8).
- Sentence-level ←/→ in the player (the PRD chose paragraphs; could be Shift+←/→).
- Speed above 2× on WASM (done in v1.1: no cap with Kitten).
- Permissive English G2P to replace eSpeak NG, if D1 goes the MIT route later.
- Automated Playwright screenshot pipeline (done: `npm run store-assets`, section 8).
- Iframes and shadow-DOM page content (done, section 8), PDFs (done in v1.1), more languages
  (existing PRD roadmap).

---

## 6. v1.1: Kitten engine, PDF viewer, reading order (approved 2026-11-24)

| Phase | Scope | Status |
| --- | --- | --- |
| 0 | Qualify Kitten TTS 2 nano: phoneme coverage, Whisper WER against Kokoro and the vendor pipeline, speed handling | Done (see PERF.md) |
| 1 | Replace Kokoro with Kitten (WASM only, both browsers): engine, npz voices, one 42 MB pack, WSOLA speed, settings/UI cleanup, upgrade cleanup, docs | Done |
| 2 | pdf.js viewer that keeps the PDF's own look, highlighting on the page; remote and local PDFs | Done |
| 3 | Reading order (columns, footnotes, figure labels, running heads); refuse unsupported languages on the reader page | Done |
| 4 | OS `speechSynthesis` (local voices only) as an option and fallback, never the default | Deferred (2026-11-25): moved to ROADMAP.md as a nice to have |

Phase 1 commits: the Kitten engine (npz, vocab, tokenizer, G2P mapping, timing, time-stretch, engine,
worker, build); controller/UI/settings without WebGPU and variants plus the update migration;
tests and e2e; docs.

Phase 2: the viewer (canvas + pdf.js text layer regrouped into paragraph wrappers, lazy canvases,
zoom), cross-node hyphenation in the normalizer, pdf.js fonts/decoders/ICC copied into the package,
license notices, e2e checks in both browsers; docs.

## 7. UX fixes after v1.1 (2026-11-25)

Improvements to existing features, not a new phase; phase statuses above are unchanged.

| Item | Status |
| --- | --- |
| Auto-scroll stays suspended after the user scrolls until "Follow reading" (or a double-click seek) resumes it; it no longer resumes by itself at the next paragraph. Scrollbar presses and `scrollend` refine the user-vs-own-scroll detection; keys typed in the player no longer suspend it. Playback is never affected. | Done |
| Firefox onboarding showed "0 MB": the background treated Firefox's `undefined` answer (sent when only a non-answering page listened) as final instead of retrying. The panel also falls back to the pinned pack size and shows "Checking…" until the inventory answers. | Done |
| Download progress jumped: each file's size was reported as the pack total. Now the pack total, progress events throttled to 10/s in the worker, fixed-width status text, a reserved status height, a transform-animated bar, no row rebuilds or live-region chatter per event. | Done |
| Onboarding step 2 had three filled buttons: Download is the only filled one until the model is installed, then Next; Skip and Run speed test are outlined. | Done |
| Default highlight color: marker yellow instead of violet (light fills scaled by luminance on dark pages so text keeps ≥ 7:1). Violet stays a preset. | Done |

## 8. Release pass (2026-11-29)

| Item | Status |
| --- | --- |
| Model integrity (pinned size and SHA-256, fail closed) and download fallback to this repository's copy | Done |
| Store and launch copy; Chrome PDF permissions inside the click; review fixes | Done |
| Edge rating link (placeholder listing ID); donations via Ko-fi (placeholder URL, card hidden until set) | Done |
| Settings links wrap at 420 px; "Read from here" (right-click menu); open shadow roots and same-origin frames | Done |
| Store screenshots, tile, marquee and video plan (`store/assets/`); packages verified (`npm run package`) | Done |
