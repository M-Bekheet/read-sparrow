# Product Hunt launch

## Name

Kokoro Read Aloud

## Tagline (max 60)

Natural text to speech for Chrome that never leaves your device

## Topics

Chrome Extensions, Productivity, Accessibility, Open Source, Artificial Intelligence

## Description (max 260)

A free, open-source Chrome extension that reads articles aloud with Kokoro, a small neural voice
model running on your own computer. Sentence and word highlighting, 31 voices in English and
Spanish, works offline. No account, no tracking, no server.

## Maker's first comment

Hi Product Hunt! I built Kokoro Read Aloud because I listen to a lot of long articles, and the good
voices were all cloud services that send every page you read to a server.

Kokoro-82M is an open text-to-speech model that is small enough to run in a browser. The extension
runs it on WebGPU when your computer has it, and falls back to WebAssembly on the CPU when it
doesn't. The text of the page stays on your machine. The only thing the extension downloads is the
model itself, once, after you agree.

What it does today:
- reads the main article on a page (or just the text you select)
- highlights the sentence and word being read, and scrolls with it
- 31 voices in English and Spanish, speed up to 3×
- a system check that tells you what your computer can handle

It's GPL-licensed and on GitHub. I'd love feedback on voice quality, on pages it reads badly, and
on which language you'd want next.

## Gallery

Reuse the five store screenshots (1280×800), plus a 20–30 s demo video: click the icon on an
article, the consent screen, then reading with highlighting, a voice change and a speed change.

## Launch-day checklist

- Store listing live and the link added to the README
- GitHub repo public, with the README GIF
- Privacy page live on GitHub Pages
- Reply to every comment on launch day
