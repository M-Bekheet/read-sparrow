<p align="center"><img src="docs/logo.png" alt="" width="112" height="112" /></p>

# Read Sparrow

Listen to any article or PDF in a natural voice, read on your own computer. Read Sparrow is a
free, open-source extension for Chrome and Firefox. Speech is generated locally by a neural
text-to-speech model ([Kitten TTS 2](https://huggingface.co/KittenML), Nano or Mini, your choice), in
English and Spanish. The text of the pages and documents you listen to never leaves your device.

![Read Sparrow reading an article: the current sentence is highlighted and the player sits at the top of the page](store/assets/screenshot-1-article.png)

## Features

- **Two voice models, your choice.** **Nano** (~42 MB, fast, 14 voices: 10 US English, 4 Spanish) or
  **Mini** (~95 MB, higher quality, 24 voices: 11 English, 13 Spanish). Settings recommends one from
  your computer's threads and memory. After the one-time download, reading works without a network
  connection. Voice previews in Settings and in the player let you hear a voice before you pick it.
- **Follows along.** Highlights the current sentence and word in the color you pick, scrolls with
  the reading, and stops scrolling when you scroll yourself until you press **Follow reading**. Double-click any word to jump there.
- **Reads the article, not the menus.** Finds the main content of the page; select text first to
  start there, or right-click and choose **Read from here**.
- **A small floating player.** Play/pause, previous/next paragraph, voice, speed (0.5× to 3×, the
  voice keeps its pitch), and
  keyboard control (Space, ←/→ for paragraphs, Shift+←/→ for sentences, Esc). Your keyboard's media keys work while reading. Drag it
  anywhere; it follows your light or dark theme.
- **You choose the download.** Nothing is downloaded until you agree. The voice runs on the
  CPU; no GPU needed. Cancel or delete it in Settings.
- **PDFs too.** Click the icon on a PDF and it opens in Read Sparrow's PDF reader, which shows the
  pages exactly as they look and highlights the words on the page as they are read. Local PDF files
  open from the reader's file picker or by drag and drop.
- **System check.** Settings shows how many CPU threads the voice can use and runs a 5-second speed
  test.
- **Private by design.** No account, no analytics, no ads, no backend. See [PRIVACY.md](PRIVACY.md).

## Install

- **Chrome** (and other Chromium browsers): [Chrome Web Store](https://chromewebstore.google.com/detail/read-sparrow-offline-text/gigmmdpgokbbonpgbfmbffeicjklpjdb)
- **Firefox** (desktop): [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/read-sparrow/)
- **Release zips:** [GitHub Releases](https://github.com/M-Bekheet/read-sparrow/releases)
- **From source:** see [Build](#build), then load `dist/` (Chrome) or `dist-firefox/` (Firefox).

## Supported browsers and platforms

| | Chrome (and other Chromium browsers such as Brave: best effort) | Firefox |
| --- | --- | --- |
| Minimum version | 126 | 140 (desktop; Android is not supported) |
| Voice engine (CPU, WebAssembly) | up to 8 threads | **one thread** (Firefox does not isolate extension pages) |
| Web pages | yes | yes |
| PDFs from websites | yes (very large PDFs: after allowing that site once) | yes, after allowing that site once |
| Local PDF files | toolbar click (allow local files once; Chrome's "Allow access to file URLs" must be on), or the reader's file picker / drag and drop | reader file picker / drag and drop |

Measured on an Apple M-series Mac (10 cores): Chrome (8 threads) Nano RTF 0.10, Mini RTF 0.39
(~23 s of compute per minute of speech, smooth up to ~2.3× speed), Firefox (1 thread) Nano RTF 0.25 (time to generate speech divided by its length: lower is faster; below 1.0 keeps up with
playback). See [PERF.md](PERF.md). Windows and Linux are expected to behave the same way per the
table above but have not been tested on real machines yet.

Keyboard shortcut: `Alt+Shift+R` (`Option+Shift+R` on a Mac) in both browsers, unless another
extension already uses that key at install (Chrome then leaves it unset; onboarding only shows a
shortcut the browser reports as bound). Change it at
`chrome://extensions/shortcuts` or in Firefox's add-on settings (Settings → Shortcuts has a button
for both).

## FAQ

**Why is there a large download?** The voice is a neural network that runs on your computer instead
of a server. That is what keeps your reading private and makes it work offline. It downloads once
and is reused.

**Why do fast speeds sound clear?** Speech is always generated at normal speed and then shortened
without changing the pitch. English stays easy to follow up to 3×; Spanish gets hard to follow
above about 2.5×.

**Is there a British English voice?** Not yet: the voice model only has US English voices.

**Which pages can't be read?** The browser's own pages (`chrome://…`, `about:…`), the Chrome Web
Store and Mozilla's add-on and account sites don't allow extensions. On other pages, frames from
the page's own origin (same protocol, domain and port) and open web components are read where they
appear; frames from anywhere else, another subdomain included (embedded videos, ads, comment
widgets), and closed web components can't be read and are skipped. Selecting text inside a web
component to start there isn't supported yet: right-click it and choose **Read from here**, or
double-click a word while reading. Both need Chrome 128 or Firefox 150 or later inside a web
component; on older versions Read from here starts at the first sentence on screen there, and a
double-click does nothing.

**Which PDFs can't be read?** Scanned PDFs without a text layer (there is no OCR),
password-protected PDFs, and PDFs whose text is stored as outlines or images. PDFs in languages
other than English and Spanish are shown but not read. Columns are read one after the other;
running heads, page numbers, figure labels and table cells are skipped; captions are read after the
sentence they interrupt and footnotes at the end of their page. Unusual layouts (magazines, forms,
slides) can still come out in an odd order. PDFs of more than 12 pages start reading after the first 8 pages are
prepared; the rest are prepared in the background and added to the reading as it goes.

**Does it send anything anywhere?** No. After you agree, it downloads the voice once from
huggingface.co, or from this repository's copy on its `models` branch (raw.githubusercontent.com) if that fails; in the PDF
reader it fetches the PDF you are looking at from its own site. Nothing else. Your settings sync
through your browser account if browser sync is on.

## Build

Requirements: Node.js 20 or newer. For e2e tests, Playwright's Chromium
(`npx playwright install chromium`) and, for the Firefox checks, an installed Firefox.

```bash
npm ci

npm run build              # dist/: Chrome, real engine
npm run build:firefox      # dist-firefox/: Firefox, real engine
npm run build:fake         # dist-fake/: Chrome with a deterministic fake engine (tones, for tests)
npm run build:firefox:fake # dist-firefox-fake/
npm run build:real         # dist-test/: real engine plus the e2e observability hook
npm run watch              # rebuild on change
npm run package            # release/: Chrome zip, Firefox zip, AMO source zip (runs web-ext lint)
npm run lint:firefox       # web-ext lint on the Firefox build
npm run licenses           # regenerate THIRD_PARTY_LICENSES.md
npm run docs               # regenerate docs/privacy/index.html (the hosted privacy policy) from PRIVACY.md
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

The real engine has an opt-in check (headed Chromium, real model download, offline restart):

```bash
npm run build:real
REAL_ENGINE=1 npx playwright test e2e/real-engine.spec.ts --headed
```

## How it works

```
src/
  background/     toolbar action, shortcut, "Read from here" menu, injection, PDF hand-off, playback document host, badge
  content/        page side: extraction, highlighting, auto-scroll, seek, floating player
  offscreen/      playback controller: state machine, look-ahead queue, Web Audio clock
  engine/         Kitten engine, G2P, tokenizer, time-stretch, resumable verified downloader, worker
  pdf/            PDF reader page: pdf.js text extraction and paragraph layout
  options/        settings page (reading, models, system check, shortcuts, feedback, about)
  welcome/        first-run onboarding
  ui/             shared extension-page components
  shared/         message contracts, settings, languages, platform, brand and links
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
- The **engine worker** runs Kitten with ONNX Runtime Web on WebAssembly (multi-threaded in Chrome
  thanks to cross-origin isolation; single-threaded in Firefox, which does not isolate extension
  pages). It turns text into phonemes (eSpeak NG for English, a rule-based converter for Spanish),
  synthesizes at 1× (the player caches that audio, so changing speed is instant), time-stretches to the chosen speed, and derives word timings from the model's
  per-phoneme durations.
- Model files come from a pinned Hugging Face revision, with this repository's copy
  (`kitten-2-nano-0843ae6/` or `kitten-2-mini-8e89ae2/` on the orphan `models` branch, served by
  raw.githubusercontent.com; never on `main`) as the automatic backup. Language sessions load lazily.
  They download in 8 MB resumable chunks, must match the size and SHA-256 pinned in
  `src/engine/download.ts`, and are then kept in the Cache API.
- Permissions: `activeTab`, `contextMenus` (`menus` in Firefox), `scripting`, `storage`,
  `unlimitedStorage`, plus `offscreen` in Chrome,
  and optional host permissions (one site, local files in Chrome, or all sites from an optional
  onboarding button in Chrome), requested only from a click and used only by the PDF reader. See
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
Kitten TTS 2 (Nano and Mini) models and voices are Apache-2.0; pdf.js is Apache-2.0. Full notices are in
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

## Support

Read Sparrow is free and stays free: no ads, no accounts, no tracking. If it saves you time, you
can chip in on [Ko-fi](https://ko-fi.com/bekheet). It's optional.
