# Show HN draft

Character limits are checked by `node scripts/check-listing.mjs` (and `npm test`).

## Title (max 80)

<!-- title -->
Show HN: Read Sparrow – Offline neural read-aloud for web pages and PDFs
<!-- /title -->

## URL

https://github.com/M-Bekheet/read-sparrow

## First comment

I listen to a lot of long articles, and the good voices were all cloud services that send every
page you read to a server. Read Sparrow is a Chrome and Firefox extension that runs Kitten TTS 2
nano (Apache-2.0) with ONNX Runtime Web on WebAssembly, on your CPU.

The voice is not in the package. The first time you press play, it asks to download it: 42 MB,
once. The files come from Hugging Face at a pinned revision, or from a copy in the GitHub repo if
that fails, and each one has to match a SHA-256 hard-coded in the extension or it is thrown away.
After that, reading works offline; the only other request the extension ever makes is fetching a
PDF you ask it to read. Timing measurements so far (one M-series Mac) are in PERF.md.

The parts that took the most work:
- English pronunciation: eSpeak NG's phonemes have to be mapped to the symbols the model was
  trained on. Without that mapping, Whisper's word error rate on the output was 20.6%; with it,
  1.2%.
- Speed: the model's own speed input wrecks intelligibility (15% WER at 2×), so it always
  synthesizes at 1× and time-stretches with WSOLA (1.6% at 2×, 3.7% at 3×).
- Word highlighting uses the model's per-phoneme durations, mapped back to words.
- PDFs: pdf.js draws the pages, and a layout pass puts two-column papers in reading order and
  skips running heads, page numbers and table cells.
- Spanish: there was no GPL-free phonemizer, so I wrote a rule-based one (0.4% phoneme error rate
  against eSpeak's output).

Limits: English and Spanish only, no OCR, single-threaded in Firefox. It's GPL-3.0 because eSpeak
NG is. I'd most like to hear about pages it reads badly.
