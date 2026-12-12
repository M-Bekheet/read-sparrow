/**
 * Progressive reading of large PDFs: PDFs with more than `PROGRESSIVE_THRESHOLD` pages start
 * reading once the first `INITIAL_BATCH_PAGES` are built; the rest are built in batches of
 * `BACKGROUND_BATCH_PAGES` and appended to the live session. Shorter PDFs build everything first.
 */
export const PROGRESSIVE_THRESHOLD = 12;
export const INITIAL_BATCH_PAGES = 8;
export const BACKGROUND_BATCH_PAGES = 4;

export function isProgressive(numPages: number): boolean {
  return numPages > PROGRESSIVE_THRESHOLD;
}
