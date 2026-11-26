/**
 * Small, original SVG icon set for the player (no third-party or Microsoft assets).
 * Icons are built with `createElementNS` so no innerHTML is involved anywhere in the UI.
 */

export type IconName =
  | 'previous'
  | 'play'
  | 'pause'
  | 'next'
  | 'close'
  | 'download'
  | 'check'
  | 'settings'
  | 'follow'
  | 'minimize'
  | 'expand';

const SVG_NS = 'http://www.w3.org/2000/svg';

const PATHS: Readonly<Record<IconName, { d: string; fill: boolean }>> = {
  // Media-style glyphs in a 24×24 box.
  previous: { d: 'M6 5h2.4v14H6zM20 5v14L9.2 12z', fill: true },
  play: { d: 'M8 5.2v13.6L19 12z', fill: true },
  pause: { d: 'M7 5h3.4v14H7zM13.6 5H17v14h-3.4z', fill: true },
  next: { d: 'M15.6 5H18v14h-2.4zM4 5v14l10.8-7z', fill: true },
  close: { d: 'M6.2 6.2l11.6 11.6M17.8 6.2L6.2 17.8', fill: false },
  download: { d: 'M12 4v10m0 0l-4-4m4 4l4-4M5 19h14', fill: false },
  check: { d: 'M5 12.5l4.2 4.2L19 7', fill: false },
  // Two sliders: "settings" without a gear cliché.
  settings: { d: 'M4 8h9m4 0h3M15 6v4M4 16h3m4 0h9M9 14v4', fill: false },
  // A locate target: "go to where the reading is".
  follow: { d: 'M12 3v3M12 18v3M3 12h3M18 12h3M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10z', fill: false },
  // Two diagonal arrows pointing inward: collapse the bar into the bubble. (A vertical arrow
  // onto a line read as download/upload.)
  minimize: { d: 'M20 4l-6 6M14 5v5h5M4 20l6-6M10 19v-5H5', fill: false },
  // Two diagonal arrows pointing outward to the corners: restore the full player.
  expand: { d: 'M14 10l6-6M15 4h5v5M10 14l-6 6M4 15v5h5', fill: false },
};

export function createIcon(document: Document, name: IconName): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'icon');
  const spec = PATHS[name];
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', spec.d);
  if (spec.fill) {
    path.setAttribute('fill', 'currentColor');
  } else {
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
  }
  svg.appendChild(path);
  return svg;
}
