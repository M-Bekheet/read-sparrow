# Changelog

All notable changes are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[semantic versioning](https://semver.org/).

## [1.1.1] - 2026-12-12

### Changed

- Raised the WebAssembly thread pool cap from 4 to 8 on 8+ core CPUs (`min(8, cores - 2)`), cutting
  Kitten TTS 2 Mini generation time by ~33% (34.9 s → 23.3 s per minute of speech on a 10-core
  Apple Silicon Mac) and Nano by ~21% (7.3 s → 5.8 s).
- Tightened the spec-based recommendation for Kitten TTS 2 Mini to require at least 6 WASM threads
  (8+ cores in Chrome) and 8 GB memory, keeping Nano as the recommendation on smaller laptops.
- System check speed tests now report the highest smooth playback speed (accounting for 1×
  synthesis + WSOLA time-stretching).

## [1.1.0] - 2026-12-12

### Added

- A second voice model, **Kitten TTS 2 Mini** (`KittenML/kitten-tts-2-mini`, ~95 MB, 24 voices:
  11 English, 13 Spanish), next to Nano (~42 MB, 14 voices). Settings recommends one from your
  computer's threads and memory; you choose, and the download still needs your click.
- Voice previews in Settings and in the player's voice menu.
- `Shift+←/→` skips to the previous or next sentence.
- Progressive reading of PDFs of more than 12 pages: reading starts after the first 8 pages; the
  rest are prepared in the background and appended.

### Changed

- Speed changes are instant: speech is always synthesized at 1×, the 1× audio of the current and
  upcoming sentences is cached, and WSOLA time-stretching is re-applied on a speed change.
- Each language's model session loads on first use instead of both at startup.
- ONNX Runtime Web 1.31.1.
- The backup copy of the model files lives on the orphan `models` branch (`kitten-2-nano-0843ae6/`,
  `kitten-2-mini-8e89ae2/`), not on `main`.

## [1.0.0] - 2026-11-29

First public release, for Chrome (126+) and Firefox (140+ on desktop).

### Reading

- Reads web pages aloud in English and Spanish with Kitten TTS 2 nano (KittenML, Apache-2.0),
  running locally with ONNX Runtime Web on WebAssembly: 14 voices (10 US English, 4 Spanish).
  Measured on an M-series Mac: real-time factor 0.12 with 4 threads in Chrome and 0.25 on one
  thread in Firefox; first audio in about 1.5 s with the voice cached.
- Speed from 0.5× to 3× without changing the voice's pitch: speech is generated at 1× and
  time-stretched (WSOLA). Spanish above 2.5× is hard to follow.
- Main-content extraction, read selection only, and "Read from here" in the right-click menu (also
  on links and inside frames). Pages built with page builders such as Elementor (WordPress) are
  read: their content wrappers are no longer mistaken for sidebar widgets.
- Text in open shadow roots (web components) and in same-origin frames is read where it appears,
  in the page's reading order, and highlighted there. Frames from other origins and closed shadow
  roots are skipped. Inside web components, double-click and the right-click spot need Chrome 128
  or Firefox 150 or later.
- Sentence and word highlighting in a color you pick (marker yellow by default), readable on light
  and dark pages.
- Auto-scroll that pauses when you scroll and stays paused until you press **Follow reading** (or
  double-click a word); double-click any word to jump there.
- Floating player in a closed Shadow DOM: play/pause, previous/next paragraph, voice, speed,
  keyboard control, draggable, light and dark. Hardware media keys work while a session is active.

### PDFs

- A click on a PDF opens it in Read Sparrow's PDF reader, which shows the pages as they look in the
  file (pdf.js canvas with its fonts and images) and highlights the sentence and word on the page.
  Zoom from 25% to 400%; pages are drawn as they scroll into view.
- Reading order: two-column layouts are read column by column; running heads, page numbers, figure
  labels and table cells are skipped; captions are read after the sentence they interrupt and
  footnotes at the end of their page; a sentence that continues into the next column is read as
  one. Hyphenated line breaks are joined.
- PDFs in languages other than English and Spanish are shown with a message instead of being read
  with the wrong voice. Scanned, protected and invalid PDFs get a clear message.
- Local PDF files open from the reader's file picker or by drag and drop; in Chrome a toolbar click
  on a local PDF asks for local file access once.

### Voice download

- Nothing is downloaded until you agree. One 42 MB download covers both languages, in resumable
  8 MB chunks, with progress, cancel and delete in Settings.
- Files come from Hugging Face at a pinned revision; if that fails, the download continues from an
  identical copy in this repository (raw.githubusercontent.com). Every file must match a size and
  SHA-256 built into the extension, or it is deleted unused.
- After the download, reading works offline.

### Extension pages

- First-run onboarding, and Settings with reading options, the voice download, a system check with
  a 5-second speed test, shortcuts, help and feedback, and about.
- Feedback: a prefilled GitHub issue link (version, browser and backend only) and a contact link; a
  one-time rating prompt after three successful listening sessions; an optional Ko-fi link in
  Settings after a successful listening session.

### Privacy and security

- No account, no analytics, no backend. Page and PDF text stays on the device.
- No remote code: the build fails if a bundle references a code CDN.
- Privacy policy, permission justifications and third-party license notices are included;
  `npm run package` builds the Chrome zip, the Firefox zip and the AMO source zip.
