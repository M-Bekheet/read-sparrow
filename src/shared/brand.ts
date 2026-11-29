/**
 * Product identity and outbound links in one place. Renaming the product means changing
 * `PRODUCT_NAME` here, `short_name` and the store title `name` in static/manifest.json (the Chrome
 * Web Store lists the manifest `name`; scripts/check-listing.mjs keeps it equal to
 * store/listing.md) and the HTML <title>s.
 */

export const PRODUCT_NAME = 'Read Sparrow';
export const REPO_URL = 'https://github.com/M-Bekheet/read-sparrow';
/** The project site. */
export const SITE_URL = 'https://read-sparrow.vercel.app';
/** docs/privacy/index.html on the project site, rendered from PRIVACY.md (`npm run docs`). */
export const PRIVACY_URL = `${SITE_URL}/privacy`;
export const CONTACT_URL = 'https://bekheet.vercel.app/contact';
export const PORTFOLIO_URL = 'https://bekheet.vercel.app';
/**
 * Ko-fi page for donations. The Settings card stays hidden while this is a placeholder
 * (`isDonateUrlSet`), so no build can send money to a page that is not ours.
 */
export const DONATE_URL = 'https://ko-fi.com/bekheet';

/** False while `url` is a placeholder (contains "PLACEHOLDER"). */
export function isDonateUrlSet(url: string): boolean {
  return !url.includes('PLACEHOLDER');
}
export const MODEL_CARD_URL = 'https://huggingface.co/KittenML/kitten-tts-2-nano';
