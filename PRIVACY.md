# Privacy policy

Effective date: 23 November 2026

Kokoro Read Aloud is a Chrome extension that reads web pages aloud with a voice model that runs on
your computer. It is free, open source and has no backend.

## The short version

- The text of the pages you listen to never leaves your computer.
- There are no analytics, no tracking, no accounts and no ads.
- The only network requests the extension makes download the voice model and voices from
  huggingface.co.

## What the extension processes

**Page text.** When you click the toolbar icon (or press the shortcut) on a page, the extension
reads the text of that page in that tab, splits it into sentences and turns it into speech on your
computer. The text is held in memory only while reading and is never stored, logged or sent
anywhere. The extension cannot see pages you have not activated.

**Preferences.** Your voice choices, speed, highlight style and similar settings are saved with
`chrome.storage`. If Chrome sync is on, Chrome syncs these preferences across your signed-in
browsers; the extension developer never receives them. Machine-specific state (backend, model
choice, player position, how many listening sessions finished, for a one-time rating prompt) stays
on this computer.

**The voice model.** The model (92 MB or 326 MB) and the voices you use are downloaded once and
kept in your browser's storage on this computer. You can delete them at any time in the extension's
settings.

## Network requests

The extension contacts one host, `huggingface.co` (and the content delivery network it redirects
to), only to:

1. download the voice model files after you click Download,
2. download a voice file (about 0.5 MB) the first time you use that voice,
3. read the file list of the pinned model revision to verify downloads.

These requests contain no page text and no personal data beyond what any web request carries (such
as your IP address, which Hugging Face receives as the host).

## Links you choose to open

The settings page has links to report a bug on GitHub, open a contact form, visit the developer's
website, buy the developer a coffee, or rate the extension on the Chrome Web Store. They open
normal web pages, governed by those sites' own privacy policies. A bug report link pre-fills only
the extension version, browser version and speech backend; you can edit it before submitting.

## Data sharing and sale

No data is collected, so none is sold, shared or used for advertising, credit decisions or any
purpose other than reading pages aloud on your computer.

## Changes and contact

Changes to this policy are published in the source repository:
https://github.com/M-Bekheet/read-sparrow

Questions: open an issue on GitHub or use the contact form at https://bekheet.vercel.app/contact.
