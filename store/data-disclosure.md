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
Download, from huggingface.co (primary, pinned revision; Hugging Face redirects each file to its
CDN under hf.co, e.g. us.aws.cdn.hf.co) or raw.githubusercontent.com (backup: the same files in the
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

**Privacy policy URL**: https://m-bekheet.github.io/read-sparrow/ (GitHub Pages from the `docs/`
folder; `docs/index.html` is the policy, generated from PRIVACY.md by `npm run docs`).

## Firefox Add-ons (AMO)

- **Data collection** is declared in the manifest: `browser_specific_settings.gecko.data_collection_permissions = { "required": ["none"] }`. Firefox shows "no data collection" at install.
- **Source code**: upload `release/read-sparrow-<version>-source.zip` (built by `npm run package`); it contains `AMO_SOURCE.md` with build steps and notes on the known `web-ext lint` warnings.
- **Privacy policy**: same URL as above.
- **Reviewer notes** (paste): "Local text-to-speech. All code and WebAssembly are in the package (ONNX Runtime Web, pdf.js, eSpeak NG via phonemizer). After the user clicks Download, the add-on downloads model weights and voice vectors (data) from a pinned huggingface.co revision, or from the identical copy on raw.githubusercontent.com if that fails; each file must match the size and SHA-256 pinned in src/engine/download.ts. The PDF reader asks for a single site's host permission only when the user wants to read a PDF from that site. No data collection. Build: see AMO_SOURCE.md in the source upload. To test: open any article and click the toolbar button; accept the 42 MB download."
