# Kokoro Read Aloud

A Manifest V3 Chrome extension that reads web pages aloud with Kokoro-82M running locally, in
English and Spanish. Page text never leaves the device; the only download is the model itself.

This repository currently contains the **project scaffold** (task 1 of the implementation): the
build, the messaging contracts, settings/language data, and a minimal end-to-end pipeline that runs
with a deterministic fake engine. The real Kokoro engine, the extractor and the player UI land in
the following tasks.

Product spec: [`docs/PRD.md`](docs/PRD.md). Engineering decisions: [`AGENTS.md`](AGENTS.md).

## Requirements

- Node.js 20 or newer
- Chrome 124 or newer (Chromium-based browsers are best effort)
- For e2e tests: Playwright's Chromium (`npx playwright install chromium`)

## Build

```bash
npm install

npm run build        # dist/ with the real (not yet implemented) Kokoro engine
npm run build:fake   # dist/ with the deterministic fake engine — use this to try the pipeline
npm run watch        # rebuild on change (add FAKE_ENGINE=1 for the fake engine)
npm run icons        # regenerate static/icons/*.png
```

`dist/` is the unpacked extension.

### Load it in Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select the `dist/` folder.
4. Open any article and click the Kokoro Read Aloud toolbar icon (or press `Alt+Shift+R`).

With the fake-engine build you should hear a short tone per word, and the DevTools console of the
page shows `[read-aloud] state` / `[read-aloud] position` lines. Restricted pages (`chrome://…`, the
Chrome Web Store, the built-in PDF viewer) show a popup explaining why they cannot be read.

## Tests

```bash
npm run typecheck    # tsc --noEmit
npm run lint         # eslint .
npm test             # vitest unit tests
npm run e2e          # Playwright; expects `npm run build:fake` first
```

All gates together:

```bash
npm run typecheck && npm run lint && npm test && npm run build && npm run build:fake && npm run e2e
```

## Layout

```
src/
  background/     service worker: action, shortcut, injection, offscreen creation, message relay
  content/        page-side script: placeholder extractor, session start, event logging
  offscreen/      playback controller (state machine, AudioContext, worker)
  engine/         TtsEngine contract, fake engine, real-engine stub, module worker
  options/        options page placeholder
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

## Current limitations

- The real Kokoro engine is a stub: loading it reports "Kokoro engine not implemented yet".
- The extractor is `document.body.innerText` split on blank lines; there is no Readability pass,
  sentence segmentation, highlight or player UI yet.
- The controller synthesizes one sentence at a time (no 2-sentence look-ahead) and restarts the
  current sentence on every interruption.
- No consent dialog, download progress UI, model cache management or badge states yet.
