# Changelog

All notable changes are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[semantic versioning](https://semver.org/).

## [Unreleased]

### Changed

- Donations move from Buy Me a Coffee (which does not pay out to Egypt) to Ko-fi. The Settings card
  is quieter (no fill, a hairline border, an outlined button), sits below the page content on
  narrow screens, and appears only after a successful listening session and once the Ko-fi page is
  set (`DONATE_URL`). The player's rating prompt stays the only ask in the reading UI.

- The store name is "Read Sparrow: Offline Text to Speech" (manifest `name`; `short_name` stays
  "Read Sparrow"), with a new summary. Store, Product Hunt and Show HN copy describe the one-time
  voice download, and the privacy policy moved to the GitHub Pages root
  (https://m-bekheet.github.io/read-sparrow/). The settings page lists "14 natural voices: 10 US
  English, 4 Spanish".

- The voice engine is now Kitten TTS 2 nano (KittenML, Apache-2.0) on ONNX Runtime Web, replacing
  Kokoro-82M. One 42 MB download (instead of 92 MB or 326 MB) covers English and Spanish with 14
  voices (10 US English, 4 Spanish). It runs on the CPU in both browsers (measured on an M-series
  Mac: real-time factor 0.12 with 4 threads in Chrome and 0.25 on one thread in Firefox; first
  audio in about 1.5 s with the model cached).
- Speed changes keep the voice's pitch and stay intelligible: speech is generated at 1× and
  time-stretched (WSOLA). The full 0.5–3× range now works in both browsers; Spanish above 2.5× is
  hard to follow.
- The ONNX Runtime files in the package are the CPU-only build (10.6 MB instead of 21.6 MB).
- Updating from 1.0.0 deletes the old Kokoro model files and the removed settings; a stored Kokoro
  voice is replaced by the language's default voice.
- The PDF reader shows the pages as they look in the file (pdf.js canvas with its fonts, images and
  layout) and highlights the sentence and word on the page itself, instead of showing the text as
  plain paragraphs. It has zoom (fit width by default, 25–400%); pages are drawn as they scroll into
  view, so a 300-page PDF is ready in about 1–2 seconds.
  A PDF without text (scanned) is still shown, with the message that it cannot be read; opening
  another file while one is being prepared replaces it.
- Hyphenated line breaks in PDFs are joined into one word without splitting the sentence, and
  auto-scroll follows a sentence that continues into the next column.

- PDF reading order: two-column layouts are read column by column; running heads, page numbers,
  margin stamps, figure labels (axis ticks, legends, diagram words) and table cells are skipped;
  captions are read after the sentence they interrupt, footnotes at the end of their page (without
  their note numbers), and a sentence that continues into the next column is read as one. Reference
  lists are read one entry at a time.
- The PDF reader refuses PDFs in languages other than English and Spanish (it shows them with a
  message instead of reading them with the wrong voice), and skips paragraphs in another script.

- Auto-scroll pauses when you scroll and stays paused, even when reading reaches the next
  paragraph, until you press **Follow reading** in the player (or double-click a word). Reading
  never stops. The button replaces "Back to reading position".
- The default highlight color is a marker yellow (easier on the eyes over long sessions and clearly
  different from links); violet is still available in Settings.
- Onboarding: one main button per step (Download, then Next); Skip and the speed test are secondary.

### Added

- Text in open shadow roots (web components) and in same-origin frames is read where it appears,
  once, in the page's reading order, and highlighted there; in the article view only those inside
  the article. Frames from other origins (another subdomain included) and closed shadow roots are
  skipped. No new permission: the reading script still runs only in the top frame. Double-click
  seek, "Read from here" and auto-scroll work in that text too (auto-scroll moves the page, not a
  frame's own scroll area; inside web components, double-click and the right-click spot need
  Chrome 128 or Firefox 150 or later).

- "Read from here" in the page's right-click menu (also on links and inside frames): starts at the
  selected text, or at the right-clicked spot, and reads on to the end; while reading it jumps
  there. New permission
  `contextMenus` (`menus` in Firefox), no install warning. Chrome does not tell extensions where
  the click was, so the first use in a tab starts at the selection or the first sentence on screen;
  after that the reading script notes where right-clicks land. PDFs open in the reader from the
  start.

- Edge: the one-time rating prompt sends Edge users to the Edge Add-ons listing instead of the
  Chrome Web Store. It stays off in Edge until the listing ID is set (`EDGE_ADDONS_LISTING_ID`).

- Chrome: a toolbar click or the shortcut on a local PDF asks for permission to open local files
  right away and opens the reader; when Chrome cannot ask from the click, the reader offers one
  "Allow reading this PDF" button (also used for site PDFs that cannot be copied from the tab).
  After a "no" the reader points to its file picker and does not ask again. The onboarding page
  offers an optional "Allow reading PDFs from websites" button; nothing requires it.

- If the voice download from Hugging Face fails (network error, HTTP error, 30 s without data, or a
  file that fails its SHA-256 check), it continues automatically from an identical copy in the
  project's GitHub repository, resuming from the bytes already downloaded. The progress bar keeps
  counting and shows "Still downloading from a backup source…". Only when both fail does the player
  show an error, with Try again and Report a problem.

### Security

- The four model files are checked against a size and SHA-256 built into the extension. A file is
  stored only when both match, otherwise it is deleted (before, the hash came from a Hugging Face
  API call, and the check fell back to the size alone when that call failed). The API call is gone.
  Model files stored by earlier builds are deleted once on update and downloaded again. Stored
  files are checked again each time the model loads; a damaged one is deleted and downloaded again.
- A reading session and the settings page can no longer download the model at the same time (they
  share one download).

### Fixed

- Settings on a narrow window (about 420 px): the page links wrap instead of scrolling sideways, so
  "Help and feedback" and "About and privacy" are always on screen.

- Voice download: a stored file of the wrong length is downloaded again instead of being reported
  as installed; a stored file that can no longer be read is deleted and downloaded again instead of
  failing on every play; the free-space check no longer counts already-downloaded bytes twice;
  deleting the voice now also holds back a download requested while it runs; the player's download
  asks the browser to keep the files, like the Settings download.

- Firefox onboarding showed the download size as 0 MB (and an error) on first install.
- The download progress bar filled up on the first file and then sat near 100% with a growing
  total; it now runs once from 0 to 42 MB, and the status line keeps a fixed width and position.

- PDFs whose lines start with an empty text run (for example PDFs printed from Chrome) were split
  into a paragraph per line.

### Removed

- WebGPU, the model choice (92 MB / 326 MB), the backend setting and the 2× speed cap on
  WebAssembly.
- British English voices (Kitten has US English voices only).

## [1.0.0] - 2026-11-23

First public release.

### Added

- Firefox support (Firefox 140+ on desktop) from the same code: per-browser manifests generated at
  build time, the playback document hosted by the Firefox event page, and a keep-alive so Firefox
  does not suspend a reading session.
- PDF reading: a click on a PDF opens it in Read Sparrow's PDF reader (text extracted locally with
  pdf.js), with the same player, highlighting and paragraph navigation. Local PDF files open by
  file picker or drag and drop. Scanned, protected and invalid PDFs get a clear message.
- `npm run package` produces the Chrome zip, the Firefox zip and the AMO source zip.
- Reads web pages aloud with Kokoro-82M running locally (WebGPU with the fp32 model, or
  multi-threaded WebAssembly with the q8 model), in English and Spanish, with 31 voices.
- Main-content extraction, sentence and word highlighting, auto-scroll that pauses when you scroll,
  double-click to seek, read selection only.
- Floating player in a closed Shadow DOM: play/pause, previous/next paragraph, voice, speed up to
  3× (2× on WebAssembly), keyboard control, draggable, light and dark.
- Hardware media keys (play/pause, previous/next) control reading while a session is active,
  through the Media Session API, so other players keep the keys the rest of the time.
- Model download manager: explicit consent before any download, choice of the 92 MB or 326 MB
  model, progress with rate and time left, cancel and resume, delete per model, low-space and
  offline messages.
- Settings, one page per sidebar link: reading options (highlight style and color, auto-scroll,
  idle unload), voice models, a system check with WebGPU details and a 5-second speed test,
  shortcuts, help and feedback, about.
- Read Sparrow name and logo for the toolbar icon and the extension pages (Kokoro is the voice
  engine, credited in Settings).
- First-run onboarding page.
- Feedback: a prefilled GitHub issue link (version, browser and backend only) and a contact link; a
  one-time rating prompt after three successful listening sessions.
- Privacy policy, permission justifications, third-party license notices, and `npm run package`
  for the store zip.
- CI on GitHub Actions: typecheck, lint, unit tests, build, end-to-end tests and the package
  artifact.

### Security

- No remote code: the build strips transformers.js' CDN default for the ONNX Runtime files and
  fails if a bundle references a code CDN.
- Model downloads use a pinned revision and are verified with SHA-256.
