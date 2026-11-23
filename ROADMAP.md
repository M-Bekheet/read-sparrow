# Roadmap

Ideas for after 1.0, roughly in priority order. Nothing here is promised; open an issue if one of
these matters to you.

## Next

- **Voice preview** in Settings and the player (needs a synthesis path without a reading session).
- **"Read from here"** in the right-click menu (adds the `contextMenus` permission).
- **fp16 model for WebGPU** (about 163 MB instead of 326 MB). Needs `shader-f16` detection and a
  listening test against fp32.
- **Sentence-level skipping** with Shift+←/→ (←/→ moves by paragraph today).

## Later

- **Above 2× on WebAssembly** for fast CPUs, with an automatic cap based on the measured speed.
- **More languages** as Kokoro and the G2P support them.
- **Iframes, shadow-DOM content and PDFs.**
- **A permissive English G2P** to replace eSpeak NG, which would allow a more permissive license
  than the GPL.

## Project tooling

- Automated store screenshots with Playwright from a fixture page.
- Shared design tokens between the extension pages and the in-page player (the player keeps its
  own copy today because it lives in a closed Shadow DOM).
- A manual reading corpus (news, Wikipedia, long blog post, Spanish page, page with no article),
  with results recorded per release.
