# Privacy policy

Effective date: 29 November 2026

Read Sparrow is a browser extension for Chrome and Firefox that reads web pages and PDFs aloud with
a voice model that runs on your computer. It is free, open source and has no backend.

## The short version

- The text of the pages and PDFs you listen to never leaves your computer.
- There are no analytics, no tracking, no accounts and no ads.
- The only network requests the extension makes download the voice model and voices (from
  huggingface.co, or from the project's GitHub repository if that fails) and, when you use the PDF
  reader, the PDF you are reading from its own website.

## What the extension processes

**Page text.** When you click the toolbar icon (or press the shortcut, or choose "Read from here"
in the right-click menu) on a page, the extension
reads the text of that page in that tab, splits it into sentences and turns it into speech on your
computer. The text is held in memory only while reading and is never stored, logged or sent
anywhere. The extension reads a page only when you activate it there. (In Chrome you can
optionally allow it to download PDFs from all websites; it uses that permission only to download a
PDF you ask it to read.)

**PDFs.** When you click the toolbar icon on a PDF, the PDF opens in the extension's PDF reader,
which shows its pages as they look in the file, extracts the text on your computer and reads it the
same way, highlighting on the page. In Chrome the PDF is copied out
of the tab you activated; if that is not possible (a very large PDF, for example), the reader
downloads it from the website after you allow that site (or all sites, if you allowed that during
setup). For a PDF on your computer, Chrome asks once for permission to open local files. In Firefox
the reader downloads the PDF from the website you are viewing, after you allow that one site. PDF
files you choose or drop into the reader are read from your disk. The PDF and its text are kept in memory only while the reader tab is open (a copy handed
from the tab to the reader is stored in the extension's local storage for a few seconds and then
deleted) and are never sent anywhere.

**Preferences.** Your voice choices, speed, highlight style and similar settings are saved with
the browser's extension storage. If browser sync is on, your browser (Chrome or Firefox) syncs
these preferences across your signed-in browsers; the extension developer never receives them. Machine-specific state (player
position, how many listening sessions finished, for a one-time rating prompt) stays
on this computer.

**The voice model.** The model you choose and its voices (Nano, 42 MB; or Mini, 95 MB; both cover English and Spanish) are downloaded once and
kept in your browser's storage on this computer. You can delete them at any time in the extension's
settings.

## Network requests

The voice model files (the model you chose and all its voices) are downloaded after you click Download, from
one of two hosts:

1. `huggingface.co` (and the content delivery network it redirects to, a host under `hf.co`): the models'
   official locations (`KittenML/kitten-tts-2-nano`, or `KittenML/kitten-tts-2-mini` if you pick Mini), at a fixed version. This is the first choice.
2. `raw.githubusercontent.com`: an identical copy of the same files on the `models` branch of the extension's own GitHub
   repository. It is contacted only if the download from Hugging Face fails (for example, if
   Hugging Face is unreachable from your network).

Each file is checked against a size and SHA-256 fingerprint built into the extension before it is
used; a file that does not match is deleted and never loaded, whichever host sent it.

These requests contain no page text and no personal data beyond what any web request carries (such
as your IP address and browser version, which the host receives: Hugging Face, or GitHub for the
backup copy).

In the PDF reader, the extension also downloads the PDF you asked it to read from the website that
serves it, exactly as your browser already did to show it, with your browser's normal cookies for
that site. This happens only after you allow that site (in Chrome, only when the PDF could not be
copied from the tab); you can withdraw the permission in the browser's extension settings at any
time.

## Links you choose to open

The settings page has links to report a bug on GitHub, open a contact form, visit the developer's
website, or support the project on Ko-fi (shown only after you have listened successfully). After a few listening sessions the player may once suggest
rating the extension on the store it came from (Chrome Web Store or Firefox Add-ons). These links open normal web pages, governed by those sites' own privacy policies. A bug report link pre-fills only
the extension version, browser version and speech backend; you can edit it before submitting.

## Data sharing and sale

No data is collected, so none is sold, shared or used for advertising, credit decisions or any
purpose other than reading pages and PDFs aloud on your computer. In Firefox's terms, the add-on
declares that it collects no data (`data_collection_permissions: none`).

## Changes and contact

Changes to this policy are published in the source repository:
https://github.com/M-Bekheet/read-sparrow

Questions: open an issue on GitHub or use the contact form at https://bekheet.vercel.app/contact.
