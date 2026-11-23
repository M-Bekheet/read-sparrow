# Chrome Web Store listing

Character limits are checked by `node scripts/check-listing.mjs`.

## Title (max 45)

<!-- title -->
Kokoro Read Aloud: Private Text to Speech
<!-- /title -->

## Short description (max 132)

<!-- short -->
Read web pages aloud with natural neural voices that run on your computer. English and Spanish. Free, offline, no account.
<!-- /short -->

## Category

Accessibility

## Language

English

## Full description

Kokoro Read Aloud reads articles aloud in a natural voice, generated on your own computer. The text
of the pages you listen to never leaves your device.

Click the toolbar icon (or press Alt+Shift+R) on an article. A small player appears, the extension
finds the main text, and it starts reading while it highlights the current sentence and word.

WHAT YOU GET
• 31 natural Kokoro voices in English (US and UK) and Spanish
• Sentence and word highlighting that scrolls with the reading
• Highlight colors to choose from, kept readable on light and dark pages
• Double-click any word to jump to it, or select text to read only that
• Play/pause, previous/next paragraph, voice and speed (up to 3×) from the player or the keyboard
• Works offline after a one-time model download
• Light and dark themes; respects reduced motion; keyboard and screen-reader friendly

PRIVATE BY DESIGN
• Speech is generated locally with the open Kokoro-82M model (WebGPU or WebAssembly)
• No account, no analytics, no ads, no server
• The only downloads are the model and voices, from Hugging Face, and only after you agree

THE DOWNLOAD
The voice is a neural network that runs on your computer, so it needs a one-time download: 92 MB
for the model that runs on any modern computer, or 326 MB for the higher-quality WebGPU model. You
can manage, cancel or delete models in Settings, which also has a system check and a speed test.

Free and open source (GPL-3.0). Source, issues and roadmap: https://github.com/M-Bekheet/read-sparrow

## Single purpose (for review)

Reads the text of the current web page aloud with a text-to-speech model that runs locally.

## Permission justifications

Paste from [PERMISSIONS.md](../PERMISSIONS.md).

## Remote code (for review)

No remote code. All JavaScript and the ONNX Runtime WebAssembly files are bundled in the package.
The extension downloads model weights (ONNX data) and voice embeddings from huggingface.co at a
pinned revision, verified by SHA-256. These are data files, not executable code. The CSP is
`script-src 'self' 'wasm-unsafe-eval'`, needed to run the bundled WebAssembly.

## Data use

See [data-disclosure.md](data-disclosure.md). Privacy policy URL:
https://m-bekheet.github.io/read-sparrow/privacy.html

## Screenshots (1280×800, PNG)

Use the `dist/` build, a clean profile, the light theme unless noted, and a public article with no
ads (a Wikipedia article works).

1. **Reading an article.** Player at the top, sentence highlight plus word underline mid-paragraph.
   Caption: "Natural voices, read on your computer."
2. **Download consent.** First run, player shows the download choice (92 MB / 326 MB). Caption:
   "Nothing downloads until you say so."
3. **Settings: voice models.** Models panel with one model downloaded and the other available.
   Caption: "Manage models and voices."
4. **Settings: system check.** WebGPU detected, speed test result. Caption: "See what your computer
   can do."
5. **Spanish, dark theme.** A Spanish article in dark mode with the player. Caption: "English and
   Spanish, light and dark."

Small promo tile (440×280): the extension icon, the name, and "Private text to speech" on the
accent color `#2f6f5e`.
