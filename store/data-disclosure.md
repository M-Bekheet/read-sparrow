# Store privacy answers (Chrome Web Store and AMO)

## Chrome Web Store ("Privacy practices" tab)

**Single purpose description**
Reads the current web page or PDF aloud with a neural voice that runs entirely on the user's
computer, with sentence highlighting and a floating player.

**Permission justifications**: use the paragraphs in `PERMISSIONS.md` (activeTab, contextMenus,
scripting, offscreen, storage, unlimitedStorage, and the optional host permissions used only by the
PDF reader). Optional permissions are never granted at install and are requested only from a click:
`file:///*` on the toolbar click, the keyboard shortcut or "Read from here" on a local PDF (or the
reader's "Allow reading this PDF" button), one site's `https://<site>/*` from that button when a PDF cannot be copied from its tab, and
`http://*/*` + `https://*/*` only if the user presses the optional "Allow reading PDFs from websites"
button during onboarding.

**Are you using remote code?** No. All JavaScript and WebAssembly are bundled in the package. The
extension downloads model weights and voice vectors (data, not code) after the user clicks
Download, from huggingface.co (primary, pinned revision of KittenML/kitten-tts-2-nano, 42 MB, or the optional KittenML/kitten-tts-2-mini, 95 MB; Hugging Face redirects each file to its
CDN under hf.co, e.g. us.aws.cdn.hf.co) or raw.githubusercontent.com (backup: the same files on the `models` branch of the
project's repository). Each file must match the size and SHA-256 pinned in the
code. They are read by the bundled ONNX Runtime.

**Data usage: what user data do you collect?** Tick **Website content** and nothing else.

Explanation (paste where the form asks): "Page and PDF text is processed on the device only, to
produce speech. It is never transmitted or logged, and it is not kept after reading."
Preferences are stored with chrome.storage and synced only by Chrome itself. No data is sent to the
developer or any third party.

**Certifications** (all true):
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL**: https://read-sparrow.vercel.app/privacy (`docs/privacy/index.html` on the
project site, generated from PRIVACY.md by `npm run docs`).

## Firefox Add-ons (AMO)

- **Data collection** is declared in the manifest: `browser_specific_settings.gecko.data_collection_permissions = { "required": ["none"] }`. Firefox shows "no data collection" at install.
- **Source code**: upload `release/read-sparrow-<version>-source.zip` (built by `npm run package`); it contains `AMO_SOURCE.md` with build steps and notes on the known `web-ext lint` warnings.
- **Privacy policy**: same URL as above.
- **Reviewer notes** (paste):

  ```text
  Reads web pages and PDFs aloud with a text-to-speech model that runs locally. All code and WebAssembly are in the package.

  Network: only after the user clicks Download, it fetches the voice model the user chose (Nano 42 MB or Mini 95 MB, data not code) from huggingface.co, or the same files from raw.githubusercontent.com as a fallback. Each file must match a SHA-256 hash in src/engine/download.ts. The PDF reader asks for access to one site only when the user opens a PDF from it. No data is collected.

  Validator warnings (innerHTML, import): all 5 are in unmodified libraries (Readability, pdf.js, ONNX Runtime). They only touch a detached copy of the page or files inside the add-on.

  To test: open an article, click the toolbar button, accept the download. Build steps: AMO_SOURCE.md.
  ```
