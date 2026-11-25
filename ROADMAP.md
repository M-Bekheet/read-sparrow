# Roadmap

Ideas for after 1.0, roughly in priority order. Nothing here is promised; open an issue if one of
these matters to you.

## Next

- **Voice preview** in Settings and the player (needs a synthesis path without a reading session).
- **"Read from here"** in the right-click menu (adds the `contextMenus` permission).
- **Sentence-level skipping** with Shift+←/→ (←/→ moves by paragraph today).

## Later

- **More languages** as Kitten and the G2P support them.
- **System voices as an option or fallback** (nice to have): the browser's `speechSynthesis` with
  on-device voices only (`localService`), chosen in Settings or offered when the model can't be
  downloaded or run. Never the default, since those voices already work without the extension.
- **British English voices**, if a Kitten release adds them.
- **Iframes and shadow-DOM content.**
- **PDF reader:** password-protected PDFs, reading while later pages are still being prepared, OCR
  for scanned PDFs (only if a local, lightweight option exists).
- **Firefox on slower CPUs:** WASM runs on one thread there because Firefox does not give
  extensions cross-origin isolation yet (bug 1673477).
- **A permissive English G2P** to replace eSpeak NG, which would allow a more permissive license
  than the GPL.

## Project tooling

- Automated store screenshots with Playwright from a fixture page.
- Shared design tokens between the extension pages and the in-page player (the player keeps its
  own copy today because it lives in a closed Shadow DOM).
- A manual reading corpus (news, Wikipedia, long blog post, Spanish page, page with no article),
  with results recorded per release.
