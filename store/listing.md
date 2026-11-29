# Store listing (Chrome Web Store and Firefox Add-ons)

The same text serves both stores; AMO-specific fields are at the end. The voice is downloaded on
first use (it is not in the package), so every line about offline use says "after the one-time
download".

Character limits are checked by `node scripts/check-listing.mjs` (also run by `npm test` through
`tests/listing.test.ts`).

## Title (max 45)

The Chrome Web Store takes the listing title from the manifest `name` and the summary from the
manifest `description`; `static/manifest.json` carries both (checked by the same script), with
`short_name` "Read Sparrow" for places with little room.

<!-- title -->
Read Sparrow: Offline Text to Speech
<!-- /title -->

## Short description (max 132)

<!-- short -->
Read web pages and PDFs aloud in a natural voice that runs on your computer. Highlights each word. English and Spanish. No account.
<!-- /short -->

## Category

Accessibility

## Language

English

## Full description (max 16,000)

<!-- full -->
Listen to articles and PDFs instead of reading them, in a natural voice that runs on your own computer. Read Sparrow highlights each word as it's spoken, so you can follow along or look away.

Click the sparrow icon (or press Alt+Shift+R) on any article. The first time, it asks to download the voice (42 MB, once). No account, no setup, no daily limit.

WHY PEOPLE USE IT
• Rest your eyes on long articles, reports and papers
• Keep your place: hearing and seeing the same words holds your focus
• Learn Spanish: follow each highlighted word at a slower speed
• Get through a reading list faster: up to 3× in English, and the voice keeps its pitch

WHAT YOU GET
• 14 natural voices: 10 US English, 4 Spanish
• Word and sentence highlighting in the color you pick, readable on light and dark pages
• Reads the article, not the menus. Right-click and choose "Read from here", or select text to start there
• Double-click any word to jump to it
• PDFs open in a built-in reader that keeps the page's look and reads two-column papers in order, skipping page numbers and running heads
• A small floating player: play/pause, previous/next paragraph, voice, speed. Keyboard shortcuts and media keys work
• Works offline after that one download

PRIVATE BY DESIGN
The voice is a small neural network (Kitten TTS 2 nano) that runs on your CPU. The text you listen to never leaves your computer. No account, no analytics, no ads, no server. The only download is the voice, after you agree: from Hugging Face, or from the project's copy on GitHub if that fails, and every file is checked against a fingerprint built into the extension. Apart from that, the extension only fetches a PDF you ask it to read, from the site it's on.

GOOD TO KNOW
• English and Spanish only, for now
• Scanned PDFs without a text layer can't be read (there's no OCR)
• In Firefox the voice runs on one CPU thread

Free and open source (GPL-3.0). Source code, issues and roadmap: https://github.com/M-Bekheet/read-sparrow
<!-- /full -->

## Single purpose (for review)

Reads the text of the current web page or PDF aloud with a text-to-speech model that runs locally.

## Permission justifications

Paste from [PERMISSIONS.md](../PERMISSIONS.md).

## Remote code (for review)

No remote code. All JavaScript, pdf.js and the ONNX Runtime WebAssembly files are bundled in the
package.
The extension downloads model weights (ONNX data) and voice embeddings after the user agrees: from
huggingface.co at a pinned revision (served from Hugging Face's CDN under hf.co), or, only if
that fails, from the identical copy in the
project's GitHub repository (raw.githubusercontent.com). Every file must match the size and SHA-256
pinned in the code, or it is deleted unused. These are data files, not executable code. The CSP is
`script-src 'self' 'wasm-unsafe-eval'`, needed to run the bundled WebAssembly.

## Data use

See [data-disclosure.md](data-disclosure.md). Privacy policy URL:
https://m-bekheet.github.io/read-sparrow/

## Screenshots (1280×800, PNG)

In `store/assets/` (how they were made: `store/assets/README.md`). The store shows them at 640×400,
so each caption is a few large words. Never show the download prompt or the System check.

1. `screenshot-1-article.png`: an article mid-read, sentence highlight plus word underline, player
   at the top. Caption: "Hear any article. Follow every word."
2. `screenshot-2-pdf.png`: a two-column paper in the PDF reader, highlight in the second column.
   Caption: "PDFs too, even two-column papers."
3. `screenshot-3-spanish-dark.png`: a Spanish article in dark mode. Caption: "English and Spanish,
   light and dark."
4. `screenshot-4-voices.png`: the player with the voice menu open, speed at 2×. Caption: "14 voices,
   up to 3×."
5. `screenshot-5-offline.png`: reading continues with the network off. Caption: "Nothing leaves
   your computer."

Small promo tile (440×280) `tile-small-440x280.png` and marquee (1400×560)
`marquee-1400x560.png`: the logo on the brand green, no text.

Promo video: `store/assets/VIDEO.md` (30 s shot list and script).

AMO accepts the same 1280×800 images: they show the page only, no browser toolbar, and the player,
highlights and PDF reader look the same in Firefox.

## Microsoft Edge Add-ons

Upload the Chrome zip (`release/read-sparrow-<version>-chrome.zip`) with the same text and images.
Edge assigns its own product ID; once the listing exists, put it in `EDGE_ADDONS_LISTING_ID`
(`src/shared/platform.ts`). Until then the player never asks Edge users for a rating (it would have
nowhere to send them); Chrome and Firefox are not affected.

## Firefox Add-ons (AMO) fields

- **Name**: Read Sparrow: Offline Text to Speech · **Summary** (max 250): use the short
  description above.
- **Categories**: Accessibility (Firefox desktop only; do not tick Android).
- **Support site**: https://github.com/M-Bekheet/read-sparrow/issues · **Homepage**: https://github.com/M-Bekheet/read-sparrow
- **License**: GNU General Public License v3.0 (or later).
- **Privacy policy**: paste PRIVACY.md (AMO hosts the text).
- **Notes to reviewer** and **source code upload**: see [data-disclosure.md](data-disclosure.md).
- The description already says that in Firefox the voice runs on one CPU thread (Firefox does not
  give extensions multi-threaded WebAssembly).
