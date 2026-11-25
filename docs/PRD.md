# PRD: Read Sparrow (originally "Kokoro Read Aloud") for Chrome

Nov 21, 2026 · @Mahmoud

> **Amendment, Nov 25, 2026: voice engine.** The engine is now **Kitten TTS 2 nano** (KittenML,
> Apache-2.0) on ONNX Runtime Web, WebAssembly only, replacing Kokoro-82M. Where this document's
> research, options and requirements assume Kokoro, WebGPU, the 92/326 MB models or a WASM speed
> cap, this amendment wins:
>
> - **Download:** one 42 MB pack (English and Spanish models plus all voices), one consent.
> - **Device:** CPU only in both browsers (RTF 0.12 with 4 threads in Chrome, 0.25 on one thread
>   in Firefox, M1 Pro). There is no WebGPU path, so ER-5 and AC-ER-4 no longer apply, and the
>   time-to-first-audio targets are the WASM ones.
> - **Voices:** 10 US English and 4 Spanish, all curated; defaults `eleanor` (English) and `sofia`
>   (Spanish). No British English voices. The Kokoro voice table under Research is historical.
> - **Speed (SP-1):** 0.5× to 3× in both browsers. Speech is synthesized at 1× and time-stretched
>   with pitch kept (WSOLA), because Kitten's own speed input loses intelligibility (see
>   `PERF.md`).
> - **Intelligibility:** Whisper-small WER 1.2% English, 1.3% Spanish (Kokoro: 1.9%, 1.3%).
>
> Engineering details are in `AGENTS.md`.

## Overview

We will build a Manifest V3 Chrome extension that reads web pages aloud in English and Spanish with Kokoro-82M running fully in the browser, with a floating Edge-style player and synchronized text highlighting. Page text never leaves the device in the default configuration.

**Problem.** Chrome has no built-in read-aloud experience comparable to Edge's. Existing extensions either send page text to cloud TTS services or use the robotic system voices exposed by the Web Speech API. Kokoro is an open-weight (Apache 2.0) 82M-parameter model that sounds far more natural and can now run locally in the browser.

**Value proposition.** Natural neural voices for English and Spanish, free and private: no account, no API key, no cloud, and it keeps working offline after the first model download.

**What we take from Edge Read Aloud** ([Microsoft support](https://support.microsoft.com/en-au/edge/use-immersive-reader-in-microsoft-edge), [Edge blog](https://techcommunity.microsoft.com/t5/articles/microsoft-edge-read-aloud-now-with-pdf-support/m-p/1951068)):

- Keep: a ribbon toolbar at the top of the page with play, previous/next paragraph and a single "voice options" menu for voice and speed; word-by-word highlighting; double-click to jump while reading; a one-key global shortcut.
- Improve: outside Immersive Reader, Edge reads ads, author bios, image credits and footers ([MakeUseOf](https://www.makeuseof.com/how-to-set-up-microsoft-edge-read-aloud/)). We extract the main content by default and keep the page itself in place.
- Improve: users report the Edge shortcut always reads from the top even with text selected ([Edge Insider forum](https://techcommunity.microsoft.com/t5/discussions/read-text-aloud-improve-shortcut-for-selection-variable-reading/m-p/1750395)). Our shortcut starts from the selection when there is one.
- Improve: hyphenated words split across lines get mispronounced ([Edge forum](https://techcommunity.microsoft.com/t5/articles/microsoft-edge-read-aloud-now-with-pdf-support/m-p/1418076)). We rejoin soft-hyphenated words before synthesis.

**Other alternatives.** The built-in Web Speech API gives instant but robotic OS voices; commercial extensions with neural voices send text to their servers and usually need a subscription. We trade a one-time download for natural voices with no data leaving the device.

**Goals (v1)**

1. Reliable, natural-sounding English and Spanish speech generated locally by Kokoro.
2. Play, pause, resume, stop, previous/next paragraph, speed and voice controls in a compact floating player.
3. Highlighting that follows the speech: word-level where timing is reliable, phrase or sentence-level otherwise, never faked.
4. Double-click anywhere in the readable content to jump there and continue playback.
5. Graceful behavior on long, complex, and unsupported pages.

**Non-goals (v1)**

- Languages other than English and Spanish (Kokoro ships French, Italian, Portuguese, Hindi, Japanese and Mandarin voices; we leave them hidden).
- Reading PDFs in Chrome's built-in viewer, Google Docs canvas content, or images (OCR).
- Exporting audio files, voice cloning, translation, summarization, or cloud sync of preferences.
- Firefox, Safari, or mobile Chrome (no extension support on mobile Chrome).
- Copying Microsoft branding, icons, or assets. Edge Read Aloud is a UX reference only.

## Personas, journeys and user stories

Three personas drive the MVP; all use desktop Chrome and read long-form text pages.

| Persona | Context | What they need most | What would make them quit |
| --- | --- | --- | --- |
| **Listener** (primary): a professional who reads many English articles and docs | Listens while reading to stay focused or to rest their eyes | One-click start, natural voice, reliable pause/resume | Robotic voice, reading menus and ads, losing their place |
| **Language learner**: learning Spanish, reads Spanish news and blogs | Follows the highlighted words to connect sound and spelling | Correct Spanish pronunciation, accurate word highlight, slower speeds | English accent on Spanish text, highlight that drifts from the audio |
| **Bilingual reader**: switches between English and Spanish pages daily | Moves between languages without reconfiguring | Automatic language and voice switching, remembered preferences | Having to change voice every time the page language changes |

### Key journeys

1. **First run.** Install, click the icon on an article, see a one-line explanation of the model download with its size, confirm, watch progress in the player, and hear the first sentence when the download finishes. Expected: no settings screen before first audio.
2. **Daily listening.** Click the icon or press the shortcut, audio starts within 2 s, the page scrolls with the highlight, the user pauses for a call and resumes on the same word.
3. **Skimming.** While listening, the user skips two paragraphs with Next, then double-clicks a word further down to jump there.
4. **Spanish page.** On a Spanish article, the language is detected and the Spanish voice is used automatically; the user slows to 0.8x and follows each word.
5. **Something goes wrong.** On a page with no readable article, or a restricted page, the user gets a clear message and a way forward (read selection, read whole page) instead of silence.

### User stories

| ID | As a... | I want to... | Expected outcome | MoSCoW |
| --- | --- | --- | --- | --- |
| US-1 | Listener | Start reading the current article with one click or shortcut | Audio of the first content sentence (not the menu) starts within 2 s on a warm model | Must |
| US-2 | Listener | Start from text I selected | Reading begins at the first word of my selection and continues past it | Must |
| US-3 | Listener | Pause and resume | Resume continues from the paused word; nothing is repeated or skipped beyond the current word | Must |
| US-4 | Any | Follow the spoken text | The current word and sentence are highlighted and stay on screen without the page jumping | Must |
| US-5 | Any | Change speed while listening | New speed is heard from the current sentence within 1.5 s | Must |
| US-6 | Learner | Pick a Spanish voice | Only Spanish voices are offered when the language is Spanish; my choice is remembered | Must |
| US-7 | Listener | Double-click a word to jump there | Old audio stops immediately; reading resumes from that word | Must |
| US-8 | Listener | Skip to the next or previous paragraph | Playback moves to the start of the adjacent paragraph and the highlight follows | Must |
| US-9 | Bilingual | Have the language detected | A Spanish page is read with my Spanish voice without me touching settings | Should |
| US-10 | Bilingual | Override a wrong detection | Choosing a language in the player re-reads from the current sentence in that language | Should |
| US-11 | Any | Understand why a page can't be read | I see the reason and an alternative action within 1 s of clicking the icon | Must |
| US-12 | Any | Keep using it offline | After the first download, reading works with the network disconnected | Should |

## Research findings (Stage 1)

In-browser Kokoro is feasible today for English out of the box; Spanish works in the same model but needs our own text-to-phoneme step, and word timing must come from the model's duration output rather than a ready-made API. Each finding below is marked with how confident we are.

### Kokoro model and runtime

- **Model.** Kokoro-82M v1.0 (Jan 2025), Apache 2.0 weights, 24 kHz output, 54 voices across 8 languages ([model card](https://huggingface.co/hexgrad/Kokoro-82M)). *Verified.*
- **Browser library.** [kokoro-js](https://npmjs.com/package/kokoro-js) (v1.2.x) runs the ONNX export through Transformers.js on `webgpu` or `wasm`, with dtypes fp32, fp16, q8, q4, q4f16, and a streaming API that yields `{ text, phonemes, audio }` per sentence. The README recommends fp32 on WebGPU. *Verified.*
- **kokoro-js is English-only as published.** Its README and voice list cover only American and British English voices. *Verified.*
- **Spanish voice files exist in the browser model repo.** The [ONNX voices folder](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/main/voices) includes `ef_dora`, `em_alex`, `em_santa` (about 522 kB each). *Verified.*
- **Spanish needs our own phonemization.** Upstream Kokoro handles Spanish with `lang_code='e'` and an espeak-ng `es` fallback ([VOICES.md](https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md)). In the browser, the [phonemizer](https://www.jsdelivr.com/package/npm/phonemizer) package (eSpeak NG compiled to WASM, already a kokoro-js dependency) can produce Spanish IPA, which we feed to the model with a Spanish voice. *Plausible; must be proven in the Week 1 spike.*
- **Model download sizes** ([timestamped ONNX repo](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped)): fp32 326 MB, fp16 163 MB, q8 92 MB, q8f16 86 MB. Voices are about 0.5 MB each. *Verified.*
- **Speed.** WebGPU/fp32 in Chrome reached a real-time factor of 0.30 (about 3x faster than real time, first audio in about 1 s); WASM/q4 in Chrome was 2.87 RTF, slower than real time ([HeadTTS benchmarks](https://unpkg.com/@met4citizen/headtts@0.2.0/README.md)). *Verified as reported; we will re-measure on our target devices.*

### Languages and voices

Kokoro's own docs warn that non-English support "may be absent or thin" and Spanish voices carry no quality grade, unlike English. We ship a curated default list and hide the weakest voices behind "More voices".

| Voice | Language | Upstream grade | v1 role |
| --- | --- | --- | --- |
| af\_heart | English (US), F | A | Default English |
| af\_bella | English (US), F | A- | Curated |
| af\_nicole | English (US), F | B- | Curated |
| am\_michael | English (US), M | C+ | Curated male default |
| am\_fenrir | English (US), M | C+ | Curated |
| bf\_emma | English (UK), F | B- | Curated |
| bm\_george | English (UK), M | C | Curated |
| ef\_dora | Spanish, F | Not graded | Default Spanish |
| em\_alex | Spanish, M | Not graded | Curated |
| em\_santa | Spanish, M | Not graded | Hidden (novelty voice) |

Voices are language-specific: a Spanish voice reading English (or the reverse) gives poor results, so the voice picker is filtered by the active language. Kokoro has one Spanish variant; its accent is closer to Spain than Latin America, and we will label it plainly as "Spanish" until listening tests say otherwise. *Open question.*

### Timing and alignment

- Kokoro is a StyleTTS 2 style model with a duration predictor, so per-phoneme durations exist inside the model. The [timestamped ONNX export](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped) exposes them, and [HeadTTS](https://unpkg.com/@met4citizen/headtts@0.2.0/README.md) turns them into word start times and durations in the browser, for English only. *Verified that it works for English.*
- Hosted Kokoro word timestamps are documented as English-only ([Replicate wrapper](https://replicate.com/siegerts/kokoro-tts-82m/readme)). For Spanish we will phonemize word by word, keep word boundaries, and sum phoneme durations per word ourselves. *Plausible; spike.*
- Fallback when timing is missing or fails validation: highlight the sentence being spoken (exact, since each sentence is its own audio chunk) and estimate the word inside it by character-proportional timing, styled more subtly so it isn't presented as precise.

### Chrome extension constraints

- MV3 forbids remotely hosted code; all JS and WASM must ship in the package, while model weights are data and may be downloaded. WASM needs `'wasm-unsafe-eval'` in the `extension_pages` CSP ([Chrome CSP docs](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy)).
- Transformers.js fetches its ONNX Runtime WASM helpers from a CDN by default, which MV3 blocks; they must be bundled and `wasmPaths` pointed at the extension ([write-up](https://medium.com/@vprprudhvi/running-transformers-js-inside-a-chrome-extension-manifest-v3-a-practical-patch-d7ce4d6a0eac)).
- The MV3 service worker cannot play audio and is killed when idle. The [offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen) (Chrome 109+) provides a hidden document; `AUDIO_PLAYBACK` documents close after 30 s without audio, `WORKERS` has no lifetime limit. Only one offscreen document per profile.
- WebGPU in service workers is on by default since Chrome 124 ([web-llm example](https://github.com/mlc-ai/web-llm/blob/HEAD/examples/chrome-extension-webgpu-service-worker/)); we still run inference in a dedicated Worker inside the offscreen document so the service worker stays stateless.

### Option comparison

| Criterion | A. In-browser WebGPU | B. In-browser WASM | C. Local companion service | D. Cloud API |
| --- | --- | --- | --- | --- |
| Audio quality | Full (fp32) | Slightly lower (q8/q4) | Full | Full |
| Latency to first audio | About 1 s | Several seconds | Under 1 s on a GPU | Network bound |
| Sustained speed | 3x real time | Often slower than real time | Fastest | Fast |
| Memory and compute | Hundreds of MB GPU/RAM | Heavy CPU, fans | Separate process | None locally |
| Extension compatibility | Good via offscreen + Worker | Good, needs CSP flag | Needs native messaging or localhost | Good |
| First-run download | 326 MB (fp32) | 92 MB (q8) | Separate installer | None |
| Privacy | Text stays local | Text stays local | Text stays local | Text leaves device |
| Install and distribution | Web Store only | Web Store only | Extension plus Python/Docker setup | Web Store plus API keys and cost |
| Device coverage | Desktops with WebGPU | Any desktop, slow on weak CPUs | Power users | Any |

**Decision.** A is the default path, B is the automatic fallback when WebGPU is unavailable (with a warning that speech may stutter on slow machines), C is a v2 "advanced" option, and D is out of scope because it breaks the local-first requirement.

## Recommended technical approach (summary for Stage 3)

Four contexts with one owner each: the content script owns the page (text, highlight, player UI), the offscreen document owns audio, a Worker inside it owns Kokoro, and the service worker only routes messages and creates the offscreen document. The model is loaded once per browser profile and shared by all tabs, but only one tab reads at a time.

&#91;embedded content: extension architecture · 4 contexts, 3 stores\]

Every message between contexts carries the session and generation ids; page text never goes past the offscreen document, and the only network call is the one-time model download.

### Components

| Component | Context | Owns | Must not |
| --- | --- | --- | --- |
| Extractor | Content script | Finding readable content, building the segment map (DOM ranges to text), sentence splitting | Touch audio or the model |
| Highlighter | Content script | Drawing word and sentence highlights, auto-scroll, click-to-seek hit testing | Mutate page DOM or styles |
| Player UI | Content script, Shadow DOM | Floating toolbar, voice/speed/language menus, keyboard handling | Hold playback truth (it renders state it receives) |
| Router | Service worker | Toolbar action and shortcuts, creating the offscreen document, relaying messages, settings defaults | Keep state in memory (it can be killed any time) |
| Playback controller | Offscreen document | The single state machine, queue of sentence jobs, Web Audio playback, playback clock | Read the page DOM |
| TTS engine | Worker in offscreen document | Loading Kokoro (WebGPU or WASM), phonemizing EN/ES, synthesis, word timings | Know about playback state |
| Settings | `chrome.storage.sync` / `local` | Voice per language, speed, language override, model variant |  |

### Data flow for one session

1. User clicks the toolbar icon or presses the shortcut. The router injects the content script into the active tab (via `activeTab` + `scripting`) and ensures the offscreen document exists.
2. The Extractor finds the main content, splits it into blocks (paragraph, heading, list item) and sentences, and records each sentence's DOM `Range` and character offsets. It detects the language per block.
3. The content script sends the sentence list (text, language, ids; no DOM) to the playback controller with a new **session id**.
4. The controller asks the TTS engine for sentence N plus a look-ahead of 2 sentences (about 10 to 20 s of audio). The engine returns PCM audio plus word timings, tagged with session id and **generation id**.
5. The controller schedules audio on an `AudioContext` gaplessly and sends `position` messages (sentence id, word index, audio time) at each word boundary, plus a 250 ms heartbeat.
6. The Highlighter paints the word and sentence from the `Range` map and scrolls if the sentence is leaving the comfortable viewport band.

### Playback state machine

States: `idle` → `loadingModel` → `buffering` → `playing` ⇄ `paused`, with `error` reachable from any state and `stop` returning to `idle`. `buffering` is re-entered whenever the next sentence's audio isn't ready (shown as a spinner on the play button, not an error).

### Interruption and stale work

Every request and every audio chunk carries `(sessionId, generationId)`. Any seek, paragraph jump, voice change, speed change, or language override increments `generationId`, then: stop and disconnect scheduled audio sources, clear the queue, send `cancel` to the engine (it drops queued jobs and discards the result of the job in flight when it finishes, since ONNX inference can't be aborted midway), and request audio from the new position. Results with an old id are dropped on arrival. A new page load, tab close, or `stop` ends the session id entirely. This one rule prevents old audio from ever playing after a change.

### Speed changes

Kokoro takes a native `speed` input that changes the generated duration with natural prosody, which sounds better than time-stretching. A speed change therefore regenerates from the start of the current sentence (typically under 1 s on WebGPU). Range 0.5x to 2.0x in 0.1 steps, default 1.0x. *To verify in spike: kokoro-js exposes `speed`; if not, we pass it to the model input directly.*

### Memory and lifecycle

- The offscreen document is created with reasons `WORKERS` and `AUDIO_PLAYBACK`. After 5 minutes idle the controller closes it to free GPU memory; the next play reloads the model from cache (a few seconds).
- Model files are cached with the Cache API in the extension origin after first download, with `unlimitedStorage` so Chrome doesn't evict them.
- Content script listeners, highlights, and the player are removed on stop, on `pagehide`, and on SPA URL changes.

## Functional requirements

Priorities use MoSCoW for the MVP: **Must** ships in v1, **Should** ships in v1 unless it threatens a Must, **Could** is v1.x, **Won't** is explicitly out. Every Must works before any Should is started.

### Playback and state

| ID | Requirement | MoSCoW |
| --- | --- | --- |
| PB-1 | Play starts from the first sentence of the main content, or from the first word of the current text selection | Must |
| PB-2 | Pause stops audio within 100 ms; resume continues from the paused word, not the sentence start | Must |
| PB-3 | Stop ends the session, clears highlights, removes the player and releases audio | Must |
| PB-4 | Speech is generated locally with Kokoro, streamed sentence by sentence with a 2-sentence look-ahead so playback has no gaps beyond natural pauses | Must |
| PB-5 | A short extra pause after headings and between paragraphs (about 300 ms) | Should |
| PB-6 | Only one tab reads at a time; starting in another tab stops the first and its player shows "Stopped" | Must |
| PB-7 | The visible state (loading, buffering, playing, paused, error) is identical in the player, toolbar icon badge and highlight at all times | Must |
| PB-8 | Reaching the end stops cleanly and the player offers "Read again" | Should |
| PB-9 | Text normalization: rejoin hyphenated line breaks, expand common abbreviations and numbers, read URLs as "link", skip emoji | Should |

### Paragraph navigation

| ID | Requirement | MoSCoW |
| --- | --- | --- |
| NV-1 | Next jumps to the first sentence of the next block (paragraph, heading, list item) | Must |
| NV-2 | Previous restarts the current block; pressed again within 2 s of a block start, it goes to the previous block | Must |
| NV-3 | Navigation works while paused: the highlight moves and playback stays paused until Play | Should |
| NV-4 | Next on the last block ends the session as in PB-8; Previous on the first block restarts it | Must |

### Double-click to seek

| ID | Requirement | MoSCoW |
| --- | --- | --- |
| SK-1 | While a session exists (playing or paused), double-clicking a word inside the extracted content starts playback from that word | Must |
| SK-2 | All queued and in-flight audio from the old position is discarded; no old audio is heard after the seek | Must |
| SK-3 | The page's own double-click selection still happens; we clear the selection only after a successful seek | Must |
| SK-4 | Double-clicks outside the extracted content, on links, buttons or form fields are ignored | Must |
| SK-5 | With no active session, double-click does nothing (the extension never hijacks normal browsing) | Must |

### Highlighting and auto-scroll

| ID | Requirement | MoSCoW |
| --- | --- | --- |
| HL-1 | Highlight the current sentence softly and the current word strongly, without modifying page DOM or layout | Must |
| HL-2 | Use model-derived word timings when they pass validation; otherwise show sentence highlight plus an estimated word marker styled as approximate | Must |
| HL-3 | Auto-scroll smoothly when the current sentence leaves the middle 60% of the viewport | Must |
| HL-4 | Manual scrolling suspends auto-scroll (playback continues); a "Follow reading" button appears and auto-scroll resumes only when it's clicked (or on a double-click seek), never by itself at the next paragraph | Must |
| HL-5 | Highlight colors stay visible on light and dark pages (at least 3:1 contrast with the background) | Must |
| HL-6 | User can turn auto-scroll off in settings | Should |

### Language

| ID | Requirement | MoSCoW |
| --- | --- | --- |
| LG-1 | Supported reading languages are English and Spanish only | Must |
| LG-2 | Auto-detect language per page from the `lang` attribute and text analysis; per block when blocks clearly differ | Should |
| LG-3 | Manual override (Auto, English, Spanish) in the voice menu; it applies from the current sentence and lasts for the session | Must |
| LG-4 | If detection finds another language, read with the user's default language and show "Language not supported, reading as English" once | Should |

### Voice

| ID | Requirement | MoSCoW |
| --- | --- | --- |
| VC-1 | Voice list is filtered by the active language; curated voices (see Research) shown first, the rest under "More voices" | Must |
| VC-2 | One remembered voice per language (default `eleanor` for English, `sofia` for Spanish; Kokoro-era `af_heart`/`ef_dora` before the Nov 25 amendment) | Must |
| VC-3 | Changing voice applies from the start of the current sentence within 1.5 s | Must |
| VC-4 | A short preview sample per voice in the menu | Could |

### Speed

| ID | Requirement | MoSCoW |
| --- | --- | --- |
| SP-1 | Range 0.5x to 3.0x (amended from 2.0x), default 1.0x, shown as a number on the player | Must |
| SP-2 | Change applies from the current sentence within 1.5 s and is remembered | Must |

### Content extraction

| ID | Requirement | MoSCoW |
| --- | --- | --- |
| EX-1 | Detect the main content (Readability-style scoring) and map it to live DOM text | Must |
| EX-2 | Skip navigation, headers, footers, sidebars, ads, cookie banners, hidden content, form controls and code blocks | Must |
| EX-3 | Read in visual order: headings, paragraphs, list items (no bullet sounds), blockquotes, figure captions; table cells row by row | Must |
| EX-4 | Sentence chunks sized for natural prosody (very short sentences merged, very long ones split at commas) | Must |
| EX-5 | If no main content is found, offer "Read whole page" or "Select text to read" | Must |
| EX-6 | Same-origin iframes and open shadow DOM content included | Could |
| EX-7 | Content that loads or changes during reading (infinite scroll, live updates) does not break playback; removed sentences are skipped | Should |

### Toolbar icon, popup and floating player

| ID | Requirement | MoSCoW |
| --- | --- | --- |
| UI-1 | Clicking the toolbar icon starts reading immediately (no popup in between); clicking again while playing pauses | Must |
| UI-2 | The floating player appears at the top of the page when a session starts and contains only: previous, play/pause, next, voice and language menu, speed, close | Must |
| UI-3 | The player is draggable along the top edge, collapses to a small pill on narrow windows (under 600 px), and remembers its position | Should |
| UI-4 | Global keyboard shortcut to start/pause (default Alt+Shift+R, changeable by the user) | Must |
| UI-5 | An options page holds the rarely used settings: model variant and download status, auto-scroll toggle, clear downloaded model, reset preferences | Should |
| UI-6 | "Read aloud from here" right-click menu item | Could |

### Preferences and persistence

| ID | Requirement | MoSCoW |
| --- | --- | --- |
| PR-1 | Persist voice per language, speed, language override mode (Auto by default) and auto-scroll setting | Must |
| PR-2 | Preferences sync across the user's devices via Chrome sync; the model never syncs | Should |
| PR-3 | Session position is not persisted across page loads in the MVP | Must (as a decision) |

### Errors and unsupported pages

| ID | Situation | Required behavior | MoSCoW |
| --- | --- | --- | --- |
| ER-1 | Restricted page (`chrome://`, Web Store, built-in PDF viewer) | Toolbar badge shows unavailable; clicking shows "Chrome doesn't allow extensions to read this page" | Must |
| ER-2 | No readable text found | Message with "Read whole page" and "Select text to read" actions | Must |
| ER-3 | Model download fails or is interrupted | Message with retry; partial download resumes; nothing else is blocked | Must |
| ER-4 | Not enough storage for the model | Message stating the space needed (42 MB since the Nov 25 amendment) | Must |
| ER-5 | ~~WebGPU unavailable or GPU fails mid-session~~ (withdrawn: no WebGPU path since the Nov 25 amendment) | ~~Switch to the WASM engine automatically~~ | — |
| ER-6 | Synthesis slower than real time (WASM on weak hardware) | Player shows buffering instead of silent gaps; suggest a lower speed only if it helps | Should |
| ER-7 | Page navigates, reloads or tab closes during playback or generation | Audio stops within 200 ms, all pending generation is cancelled, no errors shown | Must |
| ER-8 | Engine crash or offscreen document closed by Chrome | Recreate it, reload the model from cache and resume from the current sentence, at most once; otherwise show an error with retry | Should |

### Won't have for MVP

PDFs and Google Docs, languages beyond English and Spanish, audio export, a reading-mode view, translation or summaries, cloud voices, a local companion server, cross-device position sync, per-site settings, mobile.

## Interface and interaction

The player is a slim toolbar pinned to the top center of the page (draggable, remembers its position), modeled on the Edge interaction pattern but with our own visual identity. It renders inside a closed Shadow DOM so page CSS can't break it and our CSS can't leak into the page.

### Player layout (left to right)

1. **Previous paragraph** button.
2. **Play/Pause** button: primary, largest target. Shows a spinner while loading or buffering.
3. **Next paragraph** button.
4. **Voice chip**: flag-free text label such as "ES · Dora". Opens a menu with the language selector (Auto, English, Spanish), the curated voice list with a short preview button per voice, and "More voices".
5. **Speed chip**: shows "1.0x". Opens a slider with marks at 0.75, 1.0, 1.25, 1.5, 2.0.
6. **Close** button: stops playback.

No other controls in v1. The first-run model download shows inline in the player as a progress bar with size ("Downloading voice model, 92 of 326 MB"), never as a blocking dialog.

### Visual rules

- Follow the page's color scheme: choose a light or dark player theme by sampling the computed background behind the player, with `prefers-color-scheme` as the tie-breaker.
- Sentence highlight: translucent accent fill. Word highlight: stronger accent fill plus underline, so it remains visible to users who can't distinguish the colors.
- Estimated-timing mode uses the underline only (no word fill) to avoid implying precision.
- Respect `prefers-reduced-motion`: jump-scroll instead of smooth scroll.

### Keyboard and accessibility

| Action | Shortcut | Scope |
| --- | --- | --- |
| Start / pause / resume reading | Alt+Shift+R (user-changeable in chrome://extensions/shortcuts) | Global via `chrome.commands` |
| Play / pause | Space or K | Player focused |
| Previous / next paragraph | Left / Right arrow | Player focused |
| Slower / faster | Down / Up arrow on the speed slider | Slider focused |
| Stop and close | Escape | Player focused |

- All controls are real `<button>` elements with `aria-label`s, visible focus rings, and at least 32 px targets.
- Starting playback by shortcut does not steal focus from the page; Tab from the page's last element doesn't trap users in the player.
- State changes (playing, paused, voice changed, error) are announced through a polite `aria-live` region inside the player.
- Auto-scroll can be turned off in settings, since browsers can't reliably detect a running screen reader and the two may fight over scroll position.

### Player behavior rules

- The player never covers the reading position: if the current sentence sits under the player, auto-scroll moves it below.
- Controls never disable silently. While the model loads, Play shows a spinner; Previous/Next stay usable and move the starting point.
- Changing voice, language or speed restarts from the current sentence, never from the paragraph start.
- Closing the player is the same as Stop. Pausing keeps the player and highlights until Stop, navigation, or 10 minutes of inactivity.
- The toolbar icon badge mirrors state: nothing when idle, a small dot when playing, a pause mark when paused.

### Interaction flows

| Flow | Trigger | What the user sees and hears |
| --- | --- | --- |
| First run | First click on the icon | Player appears with "Download voice model (92 MB, one time)?" and Download/Cancel; progress bar; first sentence plays automatically when done |
| Start reading | Icon, shortcut, or (Could) right-click | Player slides in, the first sentence highlights, audio starts; page scrolls only if the sentence is off screen |
| Seek | Double-click a word | Old audio cuts out at once, the clicked word highlights, a short buffering spinner, audio resumes from that word |
| Navigate | Next/Previous button or arrow keys | Highlight jumps to the new block start immediately; audio follows when ready |
| Change voice or speed | Voice or speed menu | Menu stays open for further changes; audio restarts at the current sentence with the new setting |
| Manual scroll | User scrolls away | Reading continues, auto-scroll pauses, a "Follow reading" button appears in the player |
| End of content | Last sentence finishes | Highlight clears, player shows "Finished" with Read again and Close |
| Unsupported page | Icon click on a blocked or empty page | Restricted pages can't be modified, so the icon opens a small popup with the reason; empty pages show the message in the player with a next step |

### UX decisions that still need validation

- [ ] **Download consent:** ask before downloading 92 to 326 MB, or start automatically? We assume asking, because of the size; validate with 5 users.
- [ ] **Word highlight when timing is estimated:** is a subtle underline better than no word highlight at all? Test with Spanish learners.
- [ ] **Speed change granularity:** is restarting the current sentence on every speed tick acceptable, or should changes apply after the slider is released?
- [ ] **Player placement:** top-center ribbon (Edge-like) versus a bottom-right compact card. We start with top, matching user expectations from Edge.
- [ ] **Icon click while playing:** pause (our choice) or open a menu?
- [ ] **Previous behavior:** the 2-second "go back further" rule mirrors media players; confirm it feels natural for paragraphs.

## Non-functional requirements

The extension must feel instant once the model is warm, never freeze the page, and never send page text off the device.

### Performance budgets

| Metric | Target (WebGPU, mid-range laptop) | Target (WASM fallback) |
| --- | --- | --- |
| Time to first audio, warm model | Under 2 s | Under 6 s |
| Time to first audio, cold start from cache | Under 6 s | Under 12 s |
| Pause latency | Under 100 ms | Under 100 ms |
| Seek or paragraph jump to new audio | Under 1.5 s | Under 5 s |
| Synthesis real-time factor | Under 0.5 | Under 1.0, else show "slow device" notice |
| Main-thread work per highlight update | Under 4 ms | Under 4 ms |
| Extraction on a 10,000-word page | Under 300 ms | Under 300 ms |

All inference and phonemization run in the Worker. Extraction runs in the content script but yields in chunks (`requestIdleCallback`) on very large pages.

### Privacy

- Page text is processed only inside the extension's own contexts. No analytics, no telemetry, no remote logging in v1.
- The only network requests are model and voice downloads from Hugging Face, made once and cached. The privacy policy states this plainly.
- A future companion-service mode must default to `localhost` only.

### Permissions

| Permission | Why it's needed |
| --- | --- |
| `activeTab` | Access the current tab only after the user clicks the icon or uses the shortcut; avoids broad host access |
| `scripting` | Inject the content script and CSS into that tab on demand |
| `offscreen` | Run the model Worker and play audio, which the service worker can't do |
| `storage` | Save voice, speed, language and player position |
| `unlimitedStorage` | Keep the 92 to 326 MB model cache from being evicted under storage pressure |

No `host_permissions` and no `<all_urls>`: Hugging Face serves model files with permissive CORS, so extension pages can fetch them without host access (*verify in spike; if not, add `https://huggingface.co/*` only*). CSP adds `'wasm-unsafe-eval'` for ONNX Runtime.

### Storage

- `chrome.storage.sync`: voice per language, speed, language override, auto-scroll toggle (small, follows the user across devices).
- `chrome.storage.local`: model variant chosen (WebGPU fp32 or WASM q8), download state.
- Cache API: model and voice binaries, versioned by model revision hash so updates replace old files.

### Compatibility

- Chrome 124+ on Windows, macOS, Linux, and ChromeOS. Other Chromium browsers (Edge, Brave) are best effort.
- WebGPU path requires a supported GPU; otherwise WASM path. Devices with under 4 GB RAM get a warning before the download.

### Memory and resources

- Peak extension memory while reading: under 1.2 GB with the WebGPU fp32 model, under 600 MB with WASM q8 (*assumption, to be measured in M0*).
- Content script overhead on the page: under 20 MB and no measurable layout shift (CLS 0 from our code).
- Idle cost is zero: after 5 minutes without playback the model is unloaded and the offscreen document closed.
- The look-ahead buffer holds at most 3 sentences of audio (about 30 s at 24 kHz mono, under 3 MB).

### Reliability and synchronization

- No stale audio: after any seek, navigation, voice, speed or language change, zero samples from the previous position play.
- Word highlight drift, where timings are validated: the highlighted word matches the audible word in at least 95% of sampled words, measured by listening tests on 20 English and 20 Spanish paragraphs.
- Sentence highlight is always exact, because each sentence is its own audio chunk.
- A 60-minute continuous reading session completes without memory growth over 10% or audio glitches.

### Accessibility

- Player meets WCAG 2.2 AA: keyboard operable, visible focus, 4.5:1 text contrast, accessible names on all controls, `aria-live` status updates.
- Highlighting never relies on color alone (underline on the current word).
- Works with page zoom up to 200% without the player overflowing.

### Maintainability and extensibility

- The TTS engine sits behind a small interface (`load`, `synthesize(text, lang, voice, speed)` returning audio and optional word timings, `cancel`) so a companion-service engine or a new Kokoro release can be added without touching UI or extraction.
- Language support is data, not code: each language defines its sentence splitter locale, phonemizer settings, curated voices and normalization rules.
- TypeScript throughout, unit tests for extraction and timing logic, end-to-end tests with the unpacked extension in CI.
- Pinned model revision; updating the model is a deliberate release with listening tests.

## Acceptance criteria

The MVP is complete when every criterion below passes on the reference devices (WebGPU laptop and WASM-only machine) and the 30-page site corpus. Timings are measured with a warm model unless stated.

### Playback and speech

| ID | Type | Scenario | Pass when |
| --- | --- | --- | --- |
| AC-PB-1 | Normal | Click the icon on an English article | First content sentence is audible within 2 s (WebGPU) or 6 s (WASM); the first words are not menu or header text |
| AC-PB-2 | Normal | Same on a Spanish article | Spanish voice used, rated intelligible by a native speaker on all 10 test articles |
| AC-PB-3 | Normal | Pause then resume after 30 s | Audio stops within 100 ms; resume starts within one word of the pause point |
| AC-PB-4 | Normal | Listen to a 3,000-word article | No silence longer than 1 s between sentences on WebGPU |
| AC-PB-5 | Edge | Start with text selected mid-article | Reading starts at the first selected word |
| AC-PB-6 | Edge | Start reading in tab B while tab A plays | Tab A stops within 200 ms and its player shows Stopped |
| AC-PB-7 | Failure | Close the tab or navigate away while sentences are generating | Audio stops within 200 ms; no audio plays later; no console errors from our code |

### Navigation and seek

| ID | Type | Scenario | Pass when |
| --- | --- | --- | --- |
| AC-NV-1 | Normal | Press Next during a paragraph | Highlight moves to the next block within 100 ms; its audio starts within 1.5 s |
| AC-NV-2 | Edge | Press Previous 1 s into a block, then 5 s into a block | First goes to the previous block; second restarts the current block |
| AC-NV-3 | Edge | Press Next 10 times rapidly | Playback lands on the 10th block; only that block's audio is heard |
| AC-SK-1 | Normal | Double-click a word two paragraphs below | Old audio stops within 100 ms; playback starts at that word within 1.5 s |
| AC-SK-2 | Edge | Double-click a link, button or text outside the article | Nothing changes in playback; the page behaves as normal |
| AC-SK-3 | Edge | 20 double-clicks on different words within 10 s | Final audio corresponds to the last click only; zero stale audio |
| AC-SK-4 | Edge | Double-click while paused | Position moves to the word and playback starts |

### Highlighting and scrolling

| ID | Type | Scenario | Pass when |
| --- | --- | --- | --- |
| AC-HL-1 | Normal | Listen to 20 English paragraphs | Highlighted word matches the audible word in at least 95% of sampled words |
| AC-HL-2 | Normal | Same for 20 Spanish paragraphs | Same bar, or the estimated mode is shown and the sentence highlight is always correct |
| AC-HL-3 | Normal | Reading reaches the bottom of the viewport | Page scrolls smoothly so the sentence sits in the middle third; no more than one scroll per sentence |
| AC-HL-4 | Edge | User scrolls away while reading | No auto-scroll until "Follow reading" is clicked, including across paragraphs; reading continues |
| AC-HL-5 | Edge | Dark-themed site and light site | Highlight contrast at least 3:1 against background on both |
| AC-HL-6 | Failure | Page content mutates under the current sentence | Playback continues; the highlight re-attaches or the sentence is skipped; no exception |
| AC-HL-7 | Normal | Any corpus page | No change to page layout (screenshot diff of the page with and without highlights shows only the highlight color) |

### Voice, speed and language

| ID | Type | Scenario | Pass when |
| --- | --- | --- | --- |
| AC-VC-1 | Normal | Change voice mid-sentence | New voice heard from the current sentence start within 1.5 s; choice remembered after browser restart |
| AC-VC-2 | Normal | Open the voice menu on a Spanish page | Only Spanish voices listed |
| AC-SP-1 | Normal | Change speed from 1.0x to 1.5x | New speed heard within 1.5 s; remembered across sessions |
| AC-SP-2 | Edge | Drag the speed slider through 10 values in 2 s | Only the final value is synthesized; no overlapping audio |
| AC-LG-1 | Normal | Open a page with `lang="es"` | Spanish voice used with no user action |
| AC-LG-2 | Edge | Spanish article on a page wrongly marked `lang="en"` | Text detection picks Spanish in at least 9 of 10 test pages |
| AC-LG-3 | Normal | Override to English on a Spanish page | Reading restarts at the current sentence with the English voice |

### Extraction

| ID | Type | Scenario | Pass when |
| --- | --- | --- | --- |
| AC-EX-1 | Normal | Corpus news and blog pages | Navigation, ads, cookie banners and footers are not read on at least 90% of pages |
| AC-EX-2 | Normal | Article with headings and lists | Read in visual order; bullets not spoken; headings followed by a pause |
| AC-EX-3 | Edge | 10,000+ word page | Extraction under 300 ms; first audio within budget |
| AC-EX-4 | Failure | Page with no article (search results, app UI) | "Read whole page" and "Select text to read" offered within 1 s |

### Setup, errors and privacy

| ID | Type | Scenario | Pass when |
| --- | --- | --- | --- |
| AC-ER-1 | Normal | First run on a fresh profile | Download consent, visible progress, first audio when done; no other setup |
| AC-ER-2 | Failure | Network drops at 50% of the model download | Clear error with Retry; retry resumes rather than restarting |
| AC-ER-3 | Failure | Restricted page (`chrome://extensions`) | Icon shows the unavailable message; nothing else happens |
| AC-ER-4 | Failure | WebGPU disabled via flags | Reading works on WASM with the slower-mode notice |
| AC-ER-5 | Normal | Read an article with network disconnected after first download | Works fully offline |
| AC-PR-1 | Normal | Inspect network traffic during a reading session | Zero requests carrying page text; only model files on first run |
| AC-PR-2 | Normal | Review the installed manifest | Permissions exactly match the permissions table |

## Limitations, risks and mitigations

The biggest risk is Spanish quality and timing, because the browser ecosystem only supports English today; the Week 1 spike exists to retire it before UI work begins.

### Known limitations to state honestly in the product

- First use downloads 92 to 326 MB. On slow connections this takes minutes; we show progress and cache permanently.
- Spanish voices are fewer (3, one of them a novelty voice) and ungraded upstream; pronunciation of names, anglicisms and mixed-language sentences will be imperfect.
- Word highlighting is model-estimated from phoneme durations, typically good but not frame-exact. It is never shown as precise when it falls back to estimates.
- Machines without WebGPU may synthesize slower than real time, causing pauses between sentences.
- Restricted pages can't be read: `chrome://` pages, the Chrome Web Store, the built-in PDF viewer, and canvas-rendered apps. The icon shows a clear "This page can't be read" message.

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Spanish phonemes from eSpeak NG don't match what Kokoro's Spanish voices were trained on, producing accented or garbled speech | Medium | High | Week 1 spike comparing browser output to the Python pipeline on 50 Spanish sentences; if bad, port misaki's Spanish rules or evaluate a local companion for Spanish |
| Duration output unavailable or unreliable for Spanish | Medium | Medium | Validation rule (HL-2) with automatic fall back to sentence plus estimated word highlight |
| eSpeak NG is GPLv3, which may affect how the extension can be licensed and distributed | Medium | High | Legal check before public release; keep phonemizer isolated as a separate module; consider a permissively licensed Spanish rule-based G2P (Spanish spelling is close to phonemic) |
| WebGPU driver bugs or out-of-memory on some GPUs | Medium | Medium | Catch device loss, retry once, then switch to WASM for the session and remember it |
| Readability picks the wrong content on unusual layouts | High | Medium | "Read selection" path, "read whole page" fallback, and a site-level heuristics list maintained from test results |
| Highlight `Range`s break when pages mutate (live blogs, SPAs, lazy loading) | High | Medium | MutationObserver re-resolves ranges by text offset; if a sentence's node disappears, skip it and continue |
| Offscreen document closed by Chrome during long silence | Low | Low | Recreate on demand and reload model from cache |
| Large model download fails midway | Medium | Low | Resumable chunked download with integrity hash check before use |

### Verified facts, assumptions and recommendations

Verified facts are cited in the Research section. Everything below is not yet verified and is tested in M0 unless noted.

| ID | Assumption | How we'll verify | If wrong |
| --- | --- | --- | --- |
| A1 | eSpeak NG Spanish phonemes fed to Kokoro with `ef_dora` sound natural | Native-speaker rating of 50 sentences vs the Python pipeline | Port misaki's Spanish rules, or move Spanish to a v2 companion service |
| A2 | Per-phoneme durations can be grouped into per-word timings for both languages | Compare against manual annotation of 20 sentences per language | Ship estimated mode (sentence exact, word approximate) |
| A3 | kokoro-js or the ONNX model exposes a `speed` input usable from the browser | Code inspection plus a test run | Use `playbackRate` with pitch preservation, limited to 0.8x to 1.5x |
| A4 | Transformers.js and ONNX Runtime run in an offscreen document Worker under MV3 CSP with bundled WASM | Unpacked extension prototype | Run inference directly in the offscreen document (main thread of a hidden page) |
| A5 | Hugging Face model files can be fetched from the extension without host permissions | Prototype fetch | Add `https://huggingface.co/*` host permission and justify it |
| A6 | Memory stays under 1.2 GB on WebGPU fp32 | Chrome task manager on reference devices | Default to fp16 or q8 |
| A7 | Users accept a one-time 92 to 326 MB download | 5 user interviews and Web Store reviews after launch | Offer the smaller q8 model as default |

**Recommendations (not facts):** WebGPU fp32 as the default engine, curated voice list, top-center player, no popup in normal use, ask before downloading.

### Dependencies

- Kokoro-82M v1.0 weights and voices (Apache 2.0) hosted on Hugging Face; we pin a revision and depend on Hugging Face availability for first-run downloads.
- Transformers.js / ONNX Runtime Web for inference; kokoro-js as a reference or direct dependency.
- eSpeak NG via the phonemizer package (GPLv3 licensing question, see risks).
- A Readability-style extraction library (Mozilla Readability, Apache 2.0).
- Chrome APIs: offscreen (109+), WebGPU in workers, CSS Custom Highlight API, `Intl.Segmenter`, `chrome.i18n.detectLanguage`.
- A native Spanish speaker for listening tests in M0 and M4.

## MVP scope, roadmap and testing

Work proceeds in five gated milestones; nothing moves forward until the previous gate passes.

### MVP versus later

| Release | Scope |
| --- | --- |
| MVP (v1.0) | All Must and Should requirements: local EN/ES speech, curated voices, speed, word or sentence highlight, auto-scroll, double-click seek, paragraph navigation, language auto-detect and override, floating player, shortcut, options page, error handling |
| v1.1 | Could items: voice previews, right-click "Read aloud from here", iframes and shadow DOM content; tuning from user feedback |
| v2 candidates | Optional local companion service (faster on weak machines, better Spanish timing), more Kokoro languages, reading-mode view, resume position per page |
| Not planned | Cloud voices, audio export, translation or summaries |

### Milestones

1. **M0 Feasibility spike.** Load Kokoro in an offscreen Worker inside an unpacked MV3 extension on WebGPU and WASM; synthesize English and Spanish; extract per-word timings for both. *Gate:* 50 Spanish sentences rated intelligible and natural by a native speaker, timing validation passes on 90% of sentences, RTF measured on 3 devices.
2. **M1 Core playback.** Extractor, playback controller, generation-id cancellation, play/pause/resume/stop, voice and speed, settings storage, minimal player. *Gate:* all Must items in Playback, Voice and Speed pass their acceptance criteria.
3. **M2 Highlighting and seek.** Custom Highlight API rendering, auto-scroll rules, double-click seek, paragraph navigation. *Gate:* HL and SK requirements pass; no stale audio in 100 scripted rapid-seek runs.
4. **M3 Polish.** Final player design, theming, keyboard and screen reader pass, language detection and override, first-run download UX, error states.
5. **M4 Hardening and release.** Site corpus testing, performance budgets, license review, privacy policy, Chrome Web Store listing.

### Test plan

- **Unit:** sentence splitting and merging (EN/ES), text normalization, timing validation, state machine transitions, generation-id filtering.
- **Integration (Playwright with the unpacked extension):** start, pause, resume, stop; speed and voice change mid-sentence; next/previous; double-click seek; rapid repeated seeks; navigation away during synthesis; tab close during playback; starting in a second tab.
- **Site corpus (manual plus scripted), at least 30 pages:** news (BBC, El País, CNN en Español), Wikipedia EN/ES, Medium, Substack, MDN docs, GitHub README, a long-form 10,000+ word article, an SPA (React docs), a page with heavy ads and a cookie banner, a dark-themed site, a page mixing English and Spanish.
- **Unsupported pages:** `chrome://` pages, Chrome Web Store, PDF viewer, an empty page, a page with only images.
- **Devices:** a recent laptop with integrated GPU, a machine with a discrete GPU, and a 4 to 8 GB RAM machine without usable WebGPU.

### Success metrics

The MVP has no telemetry (privacy first), so metrics come from scripted benchmarks, moderated usability tests with 5 to 8 users across the three personas, and Chrome Web Store reviews.

| Area | Metric | Target | Source |
| --- | --- | --- | --- |
| Responsiveness | Median time to first audio, warm model | Under 2 s WebGPU, under 6 s WASM | Benchmark script |
| Responsiveness | Median seek or navigation to new audio | Under 1.5 s WebGPU | Benchmark script |
| Reliability | Stale-audio incidents in 100 rapid-interaction runs | 0 | Automated test |
| Reliability | Pages in the corpus where reading completes start to finish | At least 90% | Corpus run |
| Sync | Word highlight matches the audible word | At least 95% of sampled words | Listening test |
| Quality | Naturalness rating of default voices | 4 of 5 or higher (EN and ES) | Native-speaker panel |
| Usability | Users who start listening without help on first try | At least 90% | Moderated test |
| Usability | Users who successfully seek by double-click without being told how | At least 60% (discoverability check) | Moderated test |
| Usability | Users who rate "easy to follow along" 4 of 5 or higher | At least 80% | Post-test survey |
| Adoption | Web Store rating after 50 reviews | 4.3 or higher | Web Store |

An optional, opt-in, anonymous performance report (time to first audio, engine type, errors) may be considered for v1.1 if the benchmark data proves insufficient.

### Open questions

- [ ] Is eSpeak NG's GPLv3 acceptable for how we plan to distribute, or do we need a permissive Spanish G2P?
- [ ] Should the default English model be fp32 (326 MB, best on WebGPU) or fp16 (163 MB), pending a listening test on WebGPU?
- [ ] Does Kokoro's Spanish sound acceptable to Latin American listeners, and how should we label it?
- [ ] Do we want a "Read from here" right-click menu item in v1 (adds the `contextMenus` permission)?
- [ ] Should the local companion service (option C) be planned for v2, given it would give the best Spanish timing and speed?

### Sources

Consulted 2026-11-21: [Kokoro-82M model card](https://huggingface.co/hexgrad/Kokoro-82M), [Kokoro VOICES.md](https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md), [kokoro-js on npm](https://npmjs.com/package/kokoro-js), [kokoro-js README](https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/README.md), [Kokoro ONNX voices](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/main/voices), [Kokoro timestamped ONNX](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped), [HeadTTS README](https://unpkg.com/@met4citizen/headtts@0.2.0/README.md), [Replicate Kokoro with timestamps](https://replicate.com/siegerts/kokoro-tts-82m/readme), [phonemizer on npm](https://www.jsdelivr.com/package/npm/phonemizer), [Chrome offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen), [Chrome extension CSP](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy), [Transformers.js in MV3](https://medium.com/@vprprudhvi/running-transformers-js-inside-a-chrome-extension-manifest-v3-a-practical-patch-d7ce4d6a0eac), [WebGPU in extension service workers](https://github.com/mlc-ai/web-llm/blob/HEAD/examples/chrome-extension-webgpu-service-worker/).

UX references: [Edge Reading mode and Read aloud (Microsoft support)](https://support.microsoft.com/en-au/edge/use-immersive-reader-in-microsoft-edge), [Edge Read aloud announcement](https://techcommunity.microsoft.com/t5/articles/microsoft-edge-read-aloud-now-with-pdf-support/m-p/1951068), [MakeUseOf Edge Read Aloud guide](https://www.makeuseof.com/how-to-set-up-microsoft-edge-read-aloud/), [Edge Insider feedback on the shortcut](https://techcommunity.microsoft.com/t5/discussions/read-text-aloud-improve-shortcut-for-selection-variable-reading/m-p/1750395), [Edge feedback on hyphenation](https://techcommunity.microsoft.com/t5/articles/microsoft-edge-read-aloud-now-with-pdf-support/m-p/1418076).
