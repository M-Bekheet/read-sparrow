# Store listing (Chrome Web Store and Firefox Add-ons)

The same text serves both stores; AMO-specific fields are at the end.

Character limits are checked by `node scripts/check-listing.mjs`.

## Title (max 45)

<!-- title -->
Read Sparrow: Private Text to Speech
<!-- /title -->

## Short description (max 132)

<!-- short -->
Read web pages and PDFs aloud with natural voices that run on your computer. English and Spanish. Free, offline, no account.
<!-- /short -->

## Category

Accessibility

## Language

English

## Full description

Read Sparrow reads articles and PDFs aloud in a natural voice, generated on your own computer. The
text of the pages you listen to never leaves your device.

Click the toolbar icon (or press Alt+Shift+R) on an article. A small player appears, the extension
finds the main text, and it starts reading while it highlights the current sentence and word.

WHAT YOU GET
• 31 natural voices in English (US and UK) and Spanish
• PDFs: click the icon on a PDF to read it in the built-in PDF reader, or open a PDF file
• Sentence and word highlighting that scrolls with the reading
• Highlight colors to choose from, kept readable on light and dark pages
• Double-click any word to jump to it, or select text to read only that
• Play/pause, previous/next paragraph, voice and speed (up to 3×) from the player or the keyboard
• Works offline after a one-time model download
• Light and dark themes; respects reduced motion; keyboard and screen-reader friendly

PRIVATE BY DESIGN
• Speech is generated locally on your CPU (WebAssembly) — no account, no analytics, no ads, no server
• The only download is the voice model and its voices, from Hugging Face, and only after you agree
• Voice model: Kitten TTS 2 nano by KittenML (Apache-2.0)

THE DOWNLOAD
The voice is a neural network that runs on your computer, so it needs a one-time 42 MB download
with 10 English and 4 Spanish voices. It runs faster than real time on the CPU of a typical
computer. You can cancel or delete the download in Settings, which also has a speed test.

Free and open source (GPL-3.0). Source, issues and roadmap: https://github.com/M-Bekheet/read-sparrow

## Single purpose (for review)

Reads the text of the current web page or PDF aloud with a text-to-speech model that runs locally.

## Permission justifications

Paste from [PERMISSIONS.md](../PERMISSIONS.md).

## Remote code (for review)

No remote code. All JavaScript, pdf.js and the ONNX Runtime WebAssembly files are bundled in the
package.
The extension downloads model weights (ONNX data) and voice embeddings after the user agrees: from
huggingface.co at a pinned revision, or, only if that fails, from the identical copy in the
project's GitHub repository (raw.githubusercontent.com). Every file must match the size and SHA-256
pinned in the code, or it is deleted unused. These are data files, not executable code. The CSP is
`script-src 'self' 'wasm-unsafe-eval'`, needed to run the bundled WebAssembly.

## Data use

See [data-disclosure.md](data-disclosure.md). Privacy policy URL:
https://m-bekheet.github.io/read-sparrow/privacy.html

## Screenshots (1280×800, PNG)

Use the `dist/` build, a clean profile, the light theme unless noted, and a public article with no
ads (a Wikipedia article works).

1. **Reading an article.** Player at the top, sentence highlight plus word underline mid-paragraph.
   Caption: "Natural voices, read on your computer."
2. **Download consent.** First run, player shows the download prompt (42 MB). Caption:
   "Nothing downloads until you say so."
3. **Settings: voice model.** Models panel with the pack installed.
   Caption: "One small download, English and Spanish."
4. **Settings: system check.** CPU threads and speed test result. Caption: "See what your computer
   can do."
5. **A PDF in the reader.** A public-domain PDF open in the PDF reader, mid-paragraph highlight.
   Caption: "PDFs too."
6. **Spanish, dark theme.** A Spanish article in dark mode with the player. Caption: "English and
   Spanish, light and dark."

Small promo tile (440×280): the extension icon, the name, and "Private text to speech" on the
accent color `#2f6f5e`.

Take the Firefox screenshots from `dist-firefox/` the same way (AMO accepts 1280×800 too).

## Firefox Add-ons (AMO) fields

- **Name**: Read Sparrow · **Summary** (max 250): use the short description above.
- **Categories**: Accessibility (Firefox desktop only; do not tick Android).
- **Support site**: https://github.com/M-Bekheet/read-sparrow/issues · **Homepage**: https://github.com/M-Bekheet/read-sparrow
- **License**: GNU General Public License v3.0 (or later).
- **Privacy policy**: paste PRIVACY.md (AMO hosts the text).
- **Notes to reviewer** and **source code upload**: see [data-disclosure.md](data-disclosure.md).
- Mention in the description that, in Firefox, the voice runs on one CPU thread (Firefox does not
  give extensions multi-threaded WebAssembly); it is still faster than real time on typical computers.
