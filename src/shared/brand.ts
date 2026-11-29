/**
 * Product identity and outbound links in one place. Renaming the product means changing
 * `PRODUCT_NAME` here, `short_name` and the store title `name` in static/manifest.json (the Chrome
 * Web Store lists the manifest `name`; scripts/check-listing.mjs keeps it equal to
 * store/listing.md) and the HTML <title>s.
 */

export const PRODUCT_NAME = 'Read Sparrow';
export const REPO_URL = 'https://github.com/M-Bekheet/read-sparrow';
/** GitHub Pages root of the repository: docs/index.html, rendered from PRIVACY.md (`npm run docs`). */
export const PRIVACY_URL = 'https://m-bekheet.github.io/read-sparrow/';
export const CONTACT_URL = 'https://bekheet.vercel.app/contact';
export const PORTFOLIO_URL = 'https://bekheet.vercel.app';
export const COFFEE_URL = 'https://buymeacoffee.com/read-sparrow';
export const MODEL_CARD_URL = 'https://huggingface.co/KittenML/kitten-tts-2-nano';
