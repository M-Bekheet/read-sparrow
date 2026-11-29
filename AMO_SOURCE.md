# Building the Firefox package from source (for AMO review)

This archive is the complete source of Read Sparrow's code. The uploaded Firefox package is built
from it with open-source tools only, offline after `npm ci`, and the result is byte-for-byte
identical.

The repository also holds a copy of the voice model (`models/kitten-2-nano-0843ae6/`, four files,
42 MB), which is left out of this archive. It is not part of the add-on package or the build: the
extension downloads those files at run time, after the user agrees, from huggingface.co or (as a
backup) from that repository folder, and accepts a file only if its size and SHA-256 equal the
values pinned in `src/engine/download.ts` (`MODEL_FILES`). Because the folder is left out, two unit
tests in `tests/download.test.ts` that read it ("the files committed as the backup copy are exactly
the pinned files" and "installs the real pack from the backup when Hugging Face is down") fail if
`npm test` is run on this archive; they are not part of the build.

## Requirements

- Any OS (tested on macOS 26 and Ubuntu 24.04), Node.js 20 or newer (tested with 24 and 26) and
  the npm that comes with it.
- About 1 GB of disk for `node_modules`. No network access is needed after `npm ci`.

## Steps

```sh
npm ci --ignore-scripts      # exact versions from package-lock.json; no install scripts are needed
npm run build:firefox        # → dist-firefox/ (the unpacked add-on)
```

`dist-firefox/` is the content of `read-sparrow-<version>-firefox.zip`. To produce the zips
themselves: `npm run package` (also runs `web-ext lint`).

## What the build does

`scripts/build.mjs` bundles the TypeScript entry points in `src/` with esbuild (no minification
beyond constant folding; names and structure are kept readable), copies `static/`, writes the
Firefox manifest derived from `static/manifest.json` (`scripts/manifest.mjs`), and copies these
third-party files unmodified from `node_modules`:

| File in the package | From | Version |
| --- | --- | --- |
| `ort/ort-wasm-simd-threaded.mjs`, `.wasm` | `onnxruntime-web/dist/` (ONNX Runtime Web, CPU build) | 1.22.0-dev.20250409-89f8206ba4 |
| `pdfjs/pdf.worker.min.mjs` | `pdfjs-dist/build/` | 6.5.438 |
| `pdfjs/standard_fonts/*` | `pdfjs-dist/standard_fonts/` (Foxit and Liberation Sans fonts, licenses) | 6.5.438 |
| `pdfjs/wasm/{openjpeg,jbig2,qcms_bg}.wasm`, licenses | `pdfjs-dist/wasm/` | 6.5.438 |
| `pdfjs/iccs/*` | `pdfjs-dist/iccs/` | 6.5.438 |
| `pdfjs/text_layer.css` | the first `.textLayer` rule and the `[data-main-rotation]` rules of `pdfjs-dist/web/pdf_viewer.css`, verbatim, with its license header (extracted by `scripts/build.mjs`) | 6.5.438 |

`pdf.js` (the reader page bundle) contains `pdfjs-dist/build/pdf.min.mjs` unmodified.
`engine-worker.js` contains `onnxruntime-web` (`dist/ort.wasm.min.mjs`, selected by the
`onnxruntime-web-use-extern-wasm` export condition) and `phonemizer` (which embeds eSpeak NG
compiled to WebAssembly, GPL-3.0-or-later; its source is at https://github.com/espeak-ng/espeak-ng
and the phonemizer package at https://www.npmjs.com/package/phonemizer). The build makes no changes
to third-party code; ONNX Runtime loads its WASM files from the extension's own `ort/` folder.

## Notes for reviewers

- **No remote code.** Every script and WebAssembly module is in the package. At runtime the
  extension downloads only data, after the user clicks Download: the Kitten TTS 2 nano ONNX
  models (English, Spanish) and their voice archives (`.npz` float arrays), from a pinned revision
  on huggingface.co or, if that fails, from the project's copy on raw.githubusercontent.com. Each
  file must match the size and SHA-256 pinned in the code, or it is deleted unused. The PDF reader
  downloads the PDF the user is viewing, from that site, only after the user grants that one site
  (optional host permission).
- **No data collection** (`data_collection_permissions: { required: ["none"] }`). Page and PDF text
  stays in the browser.
- **Known `web-ext lint` warnings**, all in third-party code:
  - `DANGEROUS_EVAL` in `ort/ort-wasm-simd-threaded.jsep.mjs` and `engine-worker.js`: Emscripten's
    `Function("return this")()` fallback, reached only when `globalThis` is missing. The CSP
    (`script-src 'self' 'wasm-unsafe-eval'`) forbids eval in any case.
  - `UNSAFE_VAR_ASSIGNMENT` (dynamic `import()`) in `engine-worker.js`, `pdf.js` and
    `pdfjs/pdf.worker.min.mjs`: ONNX Runtime imports its own `.mjs` from the extension URL; pdf.js
    has a dynamic import for optional modules that this configuration never loads.
  - `UNSAFE_VAR_ASSIGNMENT` (innerHTML) in `content.js`: Mozilla's Readability, which works on a
    detached clone of the page to find the article; nothing from it is inserted into the page.
- Firefox-specific code paths are selected at build time (`__BROWSER__`), see
  `src/shared/platform.ts`, `src/background/offscreen.ts` and `src/background/keep-alive.ts`.
