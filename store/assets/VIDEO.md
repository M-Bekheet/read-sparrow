# Promo video: 30 seconds

For the Chrome Web Store "promo video" field (a YouTube link) and the AMO listing. One take per
shot, real screen recording of the released extension, cut together. The sound track is the
extension's own voice reading each page (no voice-over), with quiet music under it if wanted.

## Rules

- Record the real extension in a normal Chrome window. Don't draw, fake or retouch any UI.
- Download the voice before recording. Never show the download prompt or the System check.
- Use the demo pages in `store/assets/src/` (original text, no third-party content):
  `cd store/assets/src && python3 -m http.server 8000`, then open `http://localhost:8000/<page>`.
- Window 1280×800 (or 1920×1200), 30 fps, browser zoom 125%, bookmarks bar hidden, no other
  extensions pinned. The captions are the same lines as the screenshots, so the listing reads as
  one story.

## Shot list

| Time | Shot | On screen | Caption (lower third) | Sound |
| --- | --- | --- | --- | --- |
| 0:00–0:03 | Opening | The marquee image (`marquee-1400x560.png`) fades in. | none | Music starts. |
| 0:03–0:09 | Article | `article.html`. The cursor clicks the sparrow icon in the toolbar; the player appears at the top and the sentence highlight and word underline start moving through the first paragraph. | Hear any article. Follow every word. | The voice reads the opening lines. |
| 0:09–0:13 | Start anywhere | Same page, further down. Right-click a paragraph, choose "Read from here"; the highlight jumps there. Then double-click a word in the next paragraph; reading moves to it. | Start anywhere. | The voice continues from each new spot. |
| 0:13–0:18 | PDF | Open `paper.pdf` and click the sparrow icon: the reader opens with the paper's own look. The highlight runs down the first column and continues at the top of the second. | PDFs too, even two-column papers. | The voice reads across the column break. |
| 0:18–0:22 | Spanish, dark | System appearance set to dark. `articulo.html` in dark mode; the Spanish voice reads with the highlight. | English and Spanish, light and dark. | Spanish voice (Sofia). |
| 0:22–0:26 | Voices and speed | `guide.html` while reading. Open the voice menu, pick another English voice; open the speed menu and drag to 2×. | 14 voices, up to 3×. | The new voice, then the same voice at 2×. |
| 0:26–0:30 | Offline and close | Turn Wi-Fi off in the macOS menu bar (keep the menu bar in frame), click play on `memo.html`: reading continues. Cut to the logo on brand green. | Nothing leaves your computer. | The voice reads one line; music ends. |

## Script (captions, in order)

1. Hear any article. Follow every word.
2. Start anywhere.
3. PDFs too, even two-column papers.
4. English and Spanish, light and dark.
5. 14 voices, up to 3×.
6. Nothing leaves your computer.

End card (logo only, or with the store title "Read Sparrow: Offline Text to Speech" in the brand's
text color on the green). The last shot is the only one that needs care: the claim is shown by
turning the network off on camera, so the menu bar's Wi-Fi icon must be visible in the frame.

## After recording

- Export H.264 MP4, 1080p if recorded at 1920×1200, otherwise 1280×720 letterboxed.
- Upload to YouTube as Public or Unlisted (an external step; not done from this repository), then
  paste the link into the Chrome Web Store listing.
