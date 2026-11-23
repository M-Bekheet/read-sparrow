<p align="center"><img src="docs/logo.png" alt="" width="112" height="112" /></p>

# Read Sparrow

Listen to any article or PDF in a natural voice, read on your own computer. Read Sparrow is a
free, open-source extension for Chrome and Firefox. Speech is generated locally by a neural
text-to-speech model ([Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M)), in English and
Spanish. The text of the pages and documents you listen to never leaves your device.

<!-- Demo GIF: 1280×800, article page, player at the top, sentence and word highlight moving. -->

## Features

- **Natural voices, offline.** 31 voices (28 English, 3 Spanish). After the one-time model
  download, reading works without a network connection.
- **Follows along.** Highlights the current sentence and word in the color you pick, scrolls with
  the reading, and pauses auto-scroll when you scroll yourself. Double-click any word to jump there.
- **Reads the article, not the menus.** Finds the main content of the page; select text first to
  read only that.
- **A small floating player.** Play/pause, previous/next paragraph, voice, speed (up to 3×), and
  keyboard control (Space, ←/→, Esc). Your keyboard's media keys work while reading. Drag it
  anywhere; it follows your light or dark theme.
- **You choose the download.** Nothing is downloaded until you agree. A 92 MB model runs on any
  modern computer; a higher-quality 326 MB model runs on WebGPU. Manage, cancel or delete models in
  Settings.
- **PDFs too.** Click the icon on a PDF and it opens in Read Sparrow's PDF reader, with the same
  player and highlighting. Local PDF files open from the reader's file picker or by drag and drop.
- **System check.** Settings shows whether WebGPU is available and runs a 5-second speed test.
- **Private by design.** No account, no analytics, no ads, no backend. See [PRIVACY.md](PRIVACY.md).

## Install

- **Chrome Web Store / Firefox Add-ons:** links coming with the 1.0 listings.
- **From source:** see [Build](#build), then load `dist/` (Chrome) or `dist-firefox/` (Firefox).

## Supported browsers and platforms

| | Chrome (and Edge, Brave: best effort) | Firefox |
| --- | --- | --- |
| Minimum version | 126 | 140 (desktop; Android is not supported) |
| WebGPU (fast, 326 MB model) | Windows, macOS, ChromeOS; Linux from Chrome 144 on supported GPUs | Windows (141+), Apple-silicon macOS (145+); not Linux or Intel Macs |
| Without WebGPU (92 MB model, CPU) | several threads; around real time on a recent CPU | **one thread**: usually slower than real time, with pauses between sentences |
| Web pages | yes | yes |
| PDFs from websites | yes, no extra permission | yes, after allowing that site once |
| Local PDF files | reader file picker / drag and drop | reader file picker / drag and drop |

Measured on an Apple M-series Mac (10 cores): Chrome WebGPU RTF 0.29, Chrome WASM (4 threads)
RTF about 1.1, Firefox WebGPU RTF 1.0, Firefox WASM (1 thread) RTF 2.6 (lower is faster; at or
below 1.0 keeps up with playback). See [PERF.md](PERF.md). Windows and Linux are expected to behave the same way per the
table above but have not been tested on real machines yet.

Keyboard shortcut: `Alt+Shift+R` (`Option+Shift+R` on a Mac) in both browsers. Change it at
`chrome://extensions/shortcuts` or in Firefox's add-on settings (Settings → Shortcuts has a button
for both).

## FAQ

**Why is there a large download?** The voice is a neural network that runs on your computer instead
of a server. That is what keeps your reading private and makes it work offline. It downloads once
and is reused.

**Which model should I pick?** If Settings → System check shows WebGPU, the 326 MB model sounds a
little better and is fast. Otherwise use the 92 MB model, which runs on the CPU (WebAssembly).

**Why is speed capped at 2× on some computers?** Without WebGPU, the CPU has to generate speech
faster than it is played. Above 2× most computers can't keep up, so playback would stall.

**Which pages can't be read?** The browser's own pages (`chrome://…`, `about:…`), the Chrome Web
Store and Mozilla's add-on and account sites don't allow extensions. Text inside iframes isn't read
yet.

**Which PDFs can't be read?** Scanned PDFs without a text layer (there is no OCR),
password-protected PDFs, and PDFs whose text is stored as outlines or images. Reading order follows
the PDF's own order, so complex multi-column layouts and tables may be read in an odd order. Very
large PDFs take a moment to prepare (the text of every page is extracted before reading starts).

**Does it send anything anywhere?** It downloads the model and voices from huggingface.co, and, in
the PDF reader, the PDF you are looking at from its own site. Nothing else. Your settings sync
through your browser account if browser sync is on.

## Build

Requirements: Node.js 20 or newer. For e2e tests, Playwright's Chromium
(`npx playwright install chromium`) and, for the Firefox checks, an installed Firefox.

```bash
npm ci

npm run build              # dist/: Chrome, real engine (WebGPU/WASM)
npm run build:firefox      # dist-firefox/: Firefox, real engine
npm run build:fake         # dist-fake/: Chrome with a deterministic fake engine (tones, for tests)
npm run build:firefox:fake # dist-firefox-fake/
npm run build:real         # dist-test/: real engine plus the e2e observability hook
npm run watch              # rebuild on change
npm run package            # release/: Chrome zip, Firefox zip, AMO source zip (runs web-ext lint)
npm run lint:firefox       # web-ext lint on the Firefox build
npm run licenses           # regenerate THIRD_PARTY_LICENSES.md
npm run docs               # regenerate docs/privacy.html from PRIVACY.md
```

Load it in **Chrome**: `chrome://extensions` → Developer mode → **Load unpacked** → `dist/`.
In **Firefox**: `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** →
`dist-firefox/manifest.json` (or `npx web-ext run --source-dir dist-firefox`).

## Tests

```bash
npm run typecheck && npm run lint && npm test && npm run build && npm run e2e && npm run e2e:firefox
```

- `npm run e2e` builds `dist-fake/` and runs the Playwright suite in headless Chromium (pages, PDF
  reader, playback controls, consent and downloads, settings).
- `npm run e2e:firefox` builds `dist-firefox-fake/` and drives the installed Firefox over WebDriver
  BiDi: temporary add-on install, article playback, PDF reader, scanned PDF, permission prompt.
- `scripts/chrome-probe.mjs` and `scripts/firefox-probe.mjs` install any build in a clean profile
  and report every error (used for the release checks, including real-engine runs).

CI runs the Chromium gates on every push and pull request
([.github/workflows/ci.yml](.github/workflows/ci.yml)).

The real engine has an opt-in check (headed Chromium, WebGPU, real model downloads):

```bash
npm run build:real
REAL_ENGINE=1 npx playwright test e2e/real-engine.spec.ts --headed
```

## How it works

```
src/
  background/     toolbar action, shortcut, injection, PDF hand-off, playback document host, badge
  content/        page side: extraction, highlighting, auto-scroll, seek, floating player
  offscreen/      playback controller: state machine, look-ahead queue, Web Audio clock
  engine/         Kokoro engine, G2P, tokenizer, resumable verified downloader, worker
  pdf/            PDF reader page: pdf.js text extraction and paragraph layout
  options/        settings page (reading, models, system check, shortcuts, feedback, about)
  welcome/        first-run onboarding
  ui/             shared extension-page components
  shared/         message contracts, settings, model plan, platform, brand and links
static/           manifest template, HTML, CSS, icons (copied to dist*/)
scripts/          build, per-browser manifest, package, probes, Firefox e2e, licenses, icons
```

- **One codebase, two browsers.** `static/manifest.json` is the Chrome manifest; the build derives
  the Firefox one (`scripts/manifest.mjs`). `__BROWSER__` is folded at build time, so each bundle
  has only its browser's branches. Code uses `chrome.*`, which Firefox provides (with promises) in
  Manifest V3; no polyfill.
- The **background** is a service worker in Chrome and an event page in Firefox. It never holds
  state that matters (`storage.session`).
- The **playback document** (`offscreen.html`) owns audio and the engine worker. Chrome runs it as
  an offscreen document. Firefox has no offscreen API, so the background page loads the same
  document in a hidden iframe and keeps itself awake while it exists (Firefox would otherwise
  suspend it after 30 seconds without extension API activity, even mid-sentence).
- The **content script** extracts text with Readability on a clone of the page, maps sentences back
  to live DOM ranges, and draws highlights with the CSS Custom Highlight API. The player lives in
  a closed Shadow DOM.
- The **PDF reader** (`pdf.html`) is used because neither browser lets extensions read text inside
  its built-in PDF viewer. In Chrome the toolbar click copies the PDF out of the tab (activeTab,
  same-origin) and hands it over through the extension's IndexedDB; in Firefox the reader fetches
  it after the user allows that one site. pdf.js extracts the text page by page, the reader lays it
  out as paragraphs, and the normal content script reads it.
- The **engine worker** runs Kokoro through transformers.js and ONNX Runtime Web: WebGPU with the
  fp32 model, or WebAssembly with the q8 model (multi-threaded in Chrome thanks to cross-origin
  isolation; single-threaded in Firefox, which does not isolate extension pages).
- Model files come from a pinned Hugging Face revision. They download in 8 MB resumable chunks, are
  checked against SHA-256 hashes, and are then kept in the Cache API.
- Permissions: `activeTab`, `scripting`, `storage`, `unlimitedStorage`, plus `offscreen` in Chrome,
  and optional per-site host permissions requested only by the PDF reader. See
  [PERMISSIONS.md](PERMISSIONS.md).

Engineering notes for contributors: [AGENTS.md](AGENTS.md). Product spec: [docs/PRD.md](docs/PRD.md).

## Contributing

Bug reports and feature requests are welcome in GitHub issues. The "Report a bug" link in Settings
fills in your extension version, browser and backend; it never includes page content. For code,
please run the test gates above before opening a pull request.

Plans for later versions are in [ROADMAP.md](ROADMAP.md).

## License

GPL-3.0-or-later ([LICENSE](LICENSE)). The extension bundles eSpeak NG (GPL) through the
`phonemizer` package for English pronunciation, which is why the whole extension is GPL. The
Kokoro-82M model and voices are Apache-2.0; pdf.js is Apache-2.0. Full notices are in
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

## Support

If it's useful to you, you can [buy me a coffee](https://buymeacoffee.com/read-sparrow).
