# Product Hunt launch

Character limits are checked by `node scripts/check-listing.mjs` (and `npm test`).

## Name

Read Sparrow

## Tagline (max 60)

<!-- tagline -->
Read pages and PDFs aloud with a voice that runs offline
<!-- /tagline -->

## Topics

Chrome Extensions, Productivity, Accessibility, Open Source, Artificial Intelligence

## Description (max 260)

<!-- description -->
Click the sparrow on any article or PDF in Chrome or Firefox and listen. A small neural voice runs on your computer: after a one-time download it works offline, and the text stays on your device. Word highlighting, 14 voices in English and Spanish, up to 3x.
<!-- /description -->

## Maker's first comment

Hi Product Hunt! I built Read Sparrow because I listen to a lot of long articles, and the good
voices were all cloud services that send every page you read to a server.

Kitten TTS 2 nano is an open text-to-speech model small enough to run inside a browser extension,
on the CPU, no GPU needed. The voice is a one-time 42 MB download, after you agree; from then on
reading works offline and the text of the page stays on your machine.

What it does today, in Chrome and Firefox:
- reads the main article on a page (or just the text you select)
- highlights the sentence and word being read, and scrolls with it
- 14 natural voices: 10 US English, 4 Spanish; speed up to 3× without the chipmunk effect
- PDFs, including two-column papers, read in the right order

It's free, GPL-licensed and on GitHub. I'd love feedback on voice quality, on pages it reads
badly, and on which language you'd want next.

## Gallery

Reuse the five store screenshots (1280×800, `store/assets/`) and the 30-second demo video
(`store/assets/VIDEO.md`).

## Launch-day checklist

- Store listings live and the links added to the README
- GitHub repo public, with the README GIF and the model copy in `models/` on `main`
- Privacy page live on GitHub Pages
- Reply to every comment on launch day
