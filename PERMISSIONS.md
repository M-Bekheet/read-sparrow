# Permissions

Every permission, manifest key and CSP entry, with the reason it is needed, for both browsers.
The text under each heading can be pasted into the Chrome Web Store "Privacy practices" form and
the AMO reviewer notes.

**Single purpose:** read the current web page or PDF aloud with a voice model that runs on the
user's computer.

| Permission | Chrome | Firefox |
| --- | --- | --- |
| `activeTab`, `scripting`, `storage`, `unlimitedStorage` | yes | yes |
| `contextMenus` | yes | `menus` (Firefox's name for the same API) |
| `offscreen` | yes | no (no such API; the background page hosts the playback document) |
| optional `http://*/*`, `https://*/*` | yes (fallback only; one site at a time, or all sites from an optional onboarding button) | yes (one site at a time) |
| optional `file:///*` | yes (local PDFs only, asked inside a click: toolbar, shortcut or Read from here) | no (Firefox extensions cannot read local files) |
| `host_permissions` | none | none |
| `data_collection_permissions` | n/a | `{ "required": ["none"] }` |

## Permissions

### `activeTab`
Lets the extension read the page the user is looking at, only after they click the toolbar icon,
press the keyboard shortcut or choose "Read from here" in the page's right-click menu. It extracts the article text from that one tab to read it aloud. The
extension has no access to any other tab and no access to a page until the user activates it.

### `scripting`
Used together with `activeTab` to inject the reading script (text extraction, sentence highlight
and the floating player) into the tab the user activated. Nothing is injected into pages the user
did not activate. In Chrome, the same click also runs a small check in that tab: if it shows a PDF,
the PDF is copied (same-origin, with the user's existing access to it) to the extension's PDF
reader page on the same computer.

### `contextMenus` (Firefox: `menus`)
Adds one item, "Read from here", to the right-click menu of web pages (and, in Chrome, local
files): on the page, on selected text, on links and inside frames. Choosing it
starts reading at the selected text, or at the spot that was right-clicked, and continues to the
end of the page; while reading, it jumps there. Like the toolbar button, the click grants
`activeTab` for that tab only, and nothing runs in a page until the user chooses the item. The
extension reads nothing from the menu except whether text was selected and which frame was
clicked; in Firefox it also uses `menus.getTargetElement` in the clicked page to find the
right-clicked element (which is why Firefox needs `menus` rather than its `contextMenus` alias).
Chrome does not tell extensions where the click was, so the first time in a tab Chrome starts at
the selection or else at the first sentence on screen; once the reading script is in the page, it
notes where each right-click lands (in memory, in that page only) to start there.

### `offscreen` (Chrome only)
The voice model runs in a Web Worker inside an offscreen document, which also plays the audio.
Manifest V3 service workers cannot play audio and are stopped when idle, which would unload the
voice model in the middle of reading. The document is closed after a
user-configurable idle time to free memory.

### `storage`
Stores preferences (voice per language, speed, highlight style, auto-scroll; synced through the
user's Chrome profile if Chrome sync is on) and local state (player position, whether the model
is downloaded). No page content is stored.

### `unlimitedStorage`
The voice model pack (English and Spanish) is 42 MB for Nano or 95 MB for the optional Mini, and is kept in the browser's Cache Storage so reading works offline, with resumable download chunks staged in
IndexedDB. Without this permission the default storage quota can refuse or evict the model,
forcing large re-downloads.

### Optional host permissions: `http://*/*`, `https://*/*`
**Nothing is granted at install, and nothing is requested without a click.** When the user opens a
PDF in Read Sparrow's PDF reader and the browser does not let the reader download that PDF (always
the case in Firefox, which does not allow extensions into its PDF viewer; in Chrome only for PDFs
over 40 MB or when copying from the tab fails), the reader shows one button ("Allow reading this
PDF" in Chrome, "Allow <site>" in Firefox). Clicking it asks the browser for permission for **that
one site** (`https://<site>/*`), so the reader can download the PDF the user is already looking at.
If the user declines, the reader says so and points to its file picker; it does not ask again.

Chrome only: the onboarding page also offers an optional button, "Allow reading PDFs from
websites", which asks for `http://*/*` and `https://*/*` in one prompt so the reader does not have
to ask for each site. The extension works the same without it. With or without this grant, the
extension uses these permissions only in the PDF reader, to download the PDF the user asked to
read; reading any page still starts only with the user's click (`activeTab`), and nothing is
injected into pages because of the grant.

The PDF is processed on the computer and never sent anywhere. Users can revoke the permission
(each site, or all sites) in the browser's extension settings at any time.

### Optional host permission: `file:///*` (Chrome only)
**Nothing is granted at install.** A PDF opened from the user's computer (`file://`) cannot copy
its own file, so the reader reads it itself, which needs permission to read local files. When the
user clicks the toolbar button, presses the shortcut or chooses "Read from here" on such a PDF,
Chrome shows its permission
prompt right away, inside that click; if Chrome does not let the click ask, the reader shows an
"Allow reading this PDF" button instead. If the user declines, the reader says so and points to its
file picker; it does not ask again for that PDF. A later click on a local PDF is a new
request to read a local file, so Chrome asks again then (the service worker cannot look up a stored
"no" without leaving the click, which the request needs). Chrome additionally requires the user to turn on "Allow access
to file URLs" for the extension; nothing is read without both (the reader explains this when the
setting is off). Files are only read when the user asks to read that PDF, are processed on the
computer and never sent anywhere. The permission can be revoked in the extension settings at any
time. Without it, local files can still be opened through the reader's file picker, which needs no
permission (the only way in Firefox).

## Other manifest keys

- **`commands`**: the keyboard shortcut (Alt+Shift+R by default) to start or pause reading. Users
  can change it at chrome://extensions/shortcuts or in Firefox's Manage Extension Shortcuts.
- **`cross_origin_embedder_policy: require-corp`** and **`cross_origin_opener_policy: same-origin`**
  (Chrome only): make the extension's own pages cross-origin isolated, which enables
  `SharedArrayBuffer` so the speech engine (ONNX Runtime WebAssembly) can use several CPU threads.
  Without them the CPU path is several times slower than real time. Firefox does not support these
  keys for extensions (bug 1673477), so WebAssembly runs on one thread there.
- **`browser_specific_settings.gecko`** (Firefox only): the add-on ID
  `read-sparrow@read-sparrow.vercel.app`, `strict_min_version` 140.0 (CSS Custom Highlight API), and
  `data_collection_permissions: { required: ["none"] }`: the extension collects and transmits no
  user data.
- **No host permissions.** The model download (huggingface.co, or raw.githubusercontent.com as the
  backup) is a normal CORS request from the extension's own pages; it does not need access to any
  website.

## Content Security Policy

```
script-src 'self' 'wasm-unsafe-eval'; object-src 'self'
```

`wasm-unsafe-eval` is required to compile the bundled WebAssembly modules: ONNX Runtime (runs the
voice model) and eSpeak NG (English pronunciation). There is no `unsafe-eval`, no inline script and
no remote script source.

## Remote code

**No remote code is used.** All JavaScript and WebAssembly ship inside the extension package,
including ONNX Runtime (`ort/`) and pdf.js (`pdf.js`, `pdfjs/pdf.worker.min.mjs`, the unmodified
published build of pdfjs-dist 6.5.438). pdf.js loads nothing remotely: its standard fonts, image
decoders (`pdfjs/wasm/`: JPEG 2000, JBIG2, color management) and color profile are files in the
package, addressed by extension URL; fonts embedded in a PDF are read from the PDF itself; XFA and
PDF scripting are off. The build fails if a bundle references a code CDN.

The only downloads are **data**, all at once for the model the user chose, after the user clicks Download, from one of two hosts:

1. **`https://huggingface.co`** (primary): the pinned revision
   `0843ae614780b04e4260c91b601e374c4b81250d` of `KittenML/kitten-tts-2-nano` (Nano, 42 MB), or
   `8e89ae2a718ee4bb893c67d67657e520e6112faf` of `KittenML/kitten-tts-2-mini` (Mini, 95 MB). Hugging Face answers
   each file request with a redirect to its own CDN, a host under `hf.co` (for example
   `us.aws.cdn.hf.co`; the exact host depends on the region), which serves the bytes.
2. **`https://raw.githubusercontent.com`** (backup, only when the primary fails): the identical
   files committed to this repository, under `kitten-2-nano-0843ae6/` or `kitten-2-mini-8e89ae2/` on its `models` branch. The downloader moves
   on to it after a network error, an HTTP error, 30 s without data, or a file that fails the
   check below, and continues from the bytes already downloaded where it can.

Both are plain CORS requests from the extension's own pages (both hosts send
`Access-Control-Allow-Origin: *`); neither needs a host permission. The files:

- ONNX model files (Nano: one for English, one for Spanish; Mini: one for both; computation graphs
  with weights, executed by the bundled ONNX Runtime),
- two voice archives (`voices_en.npz`, `voices_es.npz`: arrays of floats, one per voice).

**Verified by SHA-256:** the exact size and SHA-256 of each file of each pack are constants in the
extension (`MODEL_PACKS` in `src/engine/download.ts`). A file is stored only when the downloaded
bytes have that size and that SHA-256, from either host; on any mismatch the bytes are deleted and
the file is never used. The check is repeated every time the model is loaded from the browser's
storage. No hash or size is taken from the network.

Nothing downloads before the user clicks Download.
