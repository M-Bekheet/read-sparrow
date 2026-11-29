# Store images: how they were made

Everything in this folder is produced by one command, from files in this repository:

```sh
npm run store-assets     # npm run build:real && node scripts/store-assets.mjs
```

| File | Size | What it shows |
| --- | --- | --- |
| `screenshot-1-article.png` | 1280×800 | An English article mid-read: sentence highlight, word underline, the player at the top. |
| `screenshot-2-pdf.png` | 1280×800 | A two-column paper in the PDF reader, reading in the second column. |
| `screenshot-3-spanish-dark.png` | 1280×800 | A Spanish article in dark mode, read by the Spanish voice. |
| `screenshot-4-voices.png` | 1280×800 | The player's voice menu open, speed set to 2×. |
| `screenshot-5-offline.png` | 1280×800 | Reading a confidential memo with the browser offline. |
| `tile-small-440x280.png` | 440×280 | Small promo tile: the logo on the brand green, no text. |
| `marquee-1400x560.png` | 1400×560 | Marquee: the logo on the brand green, no text. |

The captions are the ones in `store/listing.md`. The promo video plan is in `VIDEO.md`.

## The screenshots are the real extension

- **Browser and build.** Playwright's Chromium, headless, with the `--test-hook` build
  (`dist-test`): the production bundle with the real Kitten TTS engine, plus the e2e activation
  message. Automation cannot click the toolbar button, so the script sends that message, which
  runs the same `activateTab` path as a click. For the same reason, the copy of the build that
  the script loads gets `<all_urls>`, because automation cannot grant `activeTab`. The shipped
  manifest has no host permissions. Nothing about the UI differs from the store build.
- **Real voice, real timing.** The pages are read by the real voice, and each highlight is where
  playback was when the picture was taken. The script waits for a given word of a given sentence,
  then captures. Audio is muted (`--mute-audio`); it still plays and drives the highlight.
- **Real interactions.** Shot 2 jumps to the second column with a double-click on a word, then a
  click on the empty background clears the selection that double-click made. Shot 4 sets 2× in
  the speed menu with the keyboard, then opens the voice menu with a click. The player lives in a
  closed shadow root, which automation can only reach through the DevTools protocol. The script
  uses it to find where to click and to check the result: the speed chip reads 2.0x, the voice
  menu is open and the speed menu is closed.
- **No prompts.** The voice files are downloaded once, from the Settings page, into a seed
  profile. They are served from `models/` by a local stand-in for raw.githubusercontent.com, the
  extension's backup source; no host name resolves except that one and the local page server.
  Each shot then runs in a fresh copy of that profile. So the download prompt, the System check
  and the rating prompt never appear.
- **Offline (shot 5).** The DevTools Network panel cannot be captured with automation, so this
  shot shows reading continuing offline instead. The browser starts with every host name
  unresolvable, the voice host included. The page loads from the local server, then Playwright
  switches the browser offline, and only after that does reading start. The voice comes from the
  Cache API. The script fails if the voice host receives any request during this shot.
- **Frame, not edits.** Each capture is 1160×660 pixels: a 928×528 viewport at device scale
  1.25, like a HiDPI laptop screen. It is placed unscaled on a 1280×800 frame of the brand green
  (`#163b34`), with the caption in the band above it. The script compares the framed pixels with
  the capture and fails if they differ anywhere outside the rounded top corners. Nothing in the UI
  is drawn, moved or retouched.
- **Captions** are 50 px semibold, so they stay readable when the store shows the images at
  640×400.

## Demo content (`src/`)

All original, written for these images. No third-party text, images or fonts; the pages use system
fonts and load nothing remote.

- `article.html`: an essay on an invented magazine site ("Slow Hours"), with a site menu that the
  reader skips.
- `articulo.html`: a Spanish article that follows the system's dark mode.
- `guide.html`: a short houseplant guide.
- `memo.html`: a confidential internal memo for an invented company: the kind of text people would
  rather not send to a cloud voice.
- `paper.tex` → `paper.pdf`: a two-column technical note about the extension's time-stretching. Its
  numbers are the project's own measurements, as recorded in `AGENTS.md`. Regenerate with
  `cd store/assets/src && pdflatex paper.tex && rm -f paper.aux paper.log`. Run `pdflatex` twice
  if you change the references.

## Tile and marquee

Both come from `assets/brand/read-sparrow.jpeg`. The script finds the mark (bird and book) by its
difference from the logo's ground color, looking only inside the logo's rounded square (as measured
in `scripts/icons.mjs`) so the white margin at its corners is left out, and cuts it out with soft
edges. It then centres the mark,
scaled down, on a plain canvas of the same ground color (`#163b34`, `--brand-ground` in
`static/ui.css`). There is no text.

## Firefox (AMO)

AMO accepts the same 1280×800 images. They were taken in Chromium but show the page only, no
browser toolbar, and the player, the highlights and the PDF reader look the same in Firefox.

## Requirements

`npm run build:real` (the npm script runs it), `models/` (committed) and `openssl` for the local
HTTPS stand-in.
