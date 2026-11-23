<p align="center"><img src="docs/logo.png" alt="" width="112" height="112" /></p>

# Kokoro Read Aloud

Listen to any article in a natural voice, read on your own computer. Kokoro Read Aloud is a free,
open-source Chrome extension that runs the [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M)
neural text-to-speech model locally, in English and Spanish. The text of the pages you listen to
never leaves your device.

<!-- Demo GIF: 1280×800, article page, player at the top, sentence and word highlight moving. -->

## Features

- **Natural voices, offline.** 31 Kokoro voices (28 English, 3 Spanish). After the one-time model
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
- **System check.** Settings shows whether WebGPU is available and runs a 5-second speed test.
- **Private by design.** No account, no analytics, no ads, no backend. See [PRIVACY.md](PRIVACY.md).

## Install

- **Chrome Web Store:** link coming with the 1.0 listing.
- **From source:** see [Build](#build), then load `dist/` unpacked.

Requires Chrome 124 or newer on desktop. Other Chromium browsers (Edge, Brave) should work but are
best effort.

## FAQ

**Why is there a large download?** The voice is a neural network that runs on your computer instead
of a server. That is what keeps your reading private and makes it work offline. It downloads once
and is reused.

**Which model should I pick?** If Settings → System check shows WebGPU, the 326 MB model sounds a
little better and is fast. Otherwise use the 92 MB model, which runs on the CPU (WebAssembly).

**Why is speed capped at 2× on some computers?** Without WebGPU, the CPU has to generate speech
faster than it is played. Above 2× most computers can't keep up, so playback would stall.

**Which pages can't be read?** Chrome's own pages (`chrome://…`), the Chrome Web Store and the
built-in PDF viewer don't allow extensions. Text inside iframes isn't read yet.

**Does it send anything anywhere?** It downloads the model and voices from huggingface.co, and
nothing else. Your settings sync through your Chrome profile if Chrome sync is on.

## Build

Requirements: Node.js 20 or newer. For e2e tests, also Playwright's Chromium
(`npx playwright install chromium`).

```bash
npm install

npm run build        # dist/: the extension with the local Kokoro engine (WebGPU/WASM)
npm run build:fake   # dist-fake/: deterministic fake engine for tests (plays tones, not speech)
npm run build:real   # dist-test/: real engine plus the e2e observability hook
npm run watch        # rebuild on change (`npm run watch -- --fake` for the fake engine)
npm run package      # release/kokoro-read-aloud-<version>.zip for the Chrome Web Store
npm run licenses     # regenerate THIRD_PARTY_LICENSES.md
npm run docs         # regenerate docs/privacy.html from PRIVACY.md
```

To load it: open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and
select `dist/`. Then open an article and click the toolbar icon (or press `Alt+Shift+R`).

## Tests

```bash
npm run typecheck && npm run lint && npm test && npm run build && npm run e2e
```

`npm run e2e` builds `dist-fake/` and runs the Playwright suite in headless Chromium. CI runs the
same gates on every push and pull request ([.github/workflows/ci.yml](.github/workflows/ci.yml)).

The real engine has an opt-in check (headed Chromium, WebGPU, real model downloads):

```bash
npm run build:real
REAL_ENGINE=1 npx playwright test e2e/real-engine.spec.ts --headed
```

It starts from a fresh profile and measures time to first audio (cold and warm), the WebGPU and
WASM real-time factors, Spanish, and an offline restart. It also asserts that no request carries
page text. Results are in [PERF.md](PERF.md).

## How it works

```
src/
  background/     service worker: toolbar action, shortcut, injection, offscreen document, badge
  content/        page side: extraction, highlighting, auto-scroll, seek, floating player
  offscreen/      playback controller: state machine, look-ahead queue, Web Audio clock
  engine/         Kokoro engine, G2P, tokenizer, resumable verified downloader, worker
  options/        settings page (reading, models, system check, shortcuts, feedback, about)
  welcome/        first-run onboarding
  ui/             shared extension-page components
  shared/         message contracts, settings, model plan, brand and links
static/           manifest, HTML, CSS, icons (copied to dist/)
scripts/          build, package, licenses, privacy page, icons (from assets/brand/)
```

- The **content script** extracts text with Readability on a clone of the page, maps sentences back
  to live DOM ranges, and draws highlights with the CSS Custom Highlight API. The player lives in
  a closed Shadow DOM.
- The **offscreen document** owns playback: it asks the engine worker for the current sentence plus
  two ahead, schedules audio on an `AudioContext`, and drops stale results by generation id.
- The **engine worker** runs Kokoro through transformers.js and ONNX Runtime Web: WebGPU with the
  fp32 model, or WebAssembly (multi-threaded, thanks to cross-origin isolation) with the q8 model.
- Model files come from a pinned Hugging Face revision. They download in 8 MB resumable chunks, are
  checked against SHA-256 hashes, and are then kept in the Cache API.
- Permissions are `activeTab`, `scripting`, `offscreen`, `storage` and `unlimitedStorage`, with no
  host permissions. See [PERMISSIONS.md](PERMISSIONS.md).

Engineering notes for contributors: [AGENTS.md](AGENTS.md). Product spec: [docs/PRD.md](docs/PRD.md).

## Contributing

Bug reports and feature requests are welcome in GitHub issues. The "Report a bug" link in Settings
fills in your extension version, browser and backend; it never includes page content. For code,
please run the test gates above before opening a pull request.

Plans for later versions are in [ROADMAP.md](ROADMAP.md).

## License

GPL-3.0-or-later ([LICENSE](LICENSE)). The extension bundles eSpeak NG (GPL) through the
`phonemizer` package for English pronunciation, which is why the whole extension is GPL. The
Kokoro-82M model and voices are Apache-2.0. Full notices are in
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

## Support

If it's useful to you, you can [buy me a coffee](https://buymeacoffee.com/read-sparrow).
