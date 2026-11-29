import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM build helper without type declarations
import { checkListing } from '../scripts/check-listing.mjs';

describe('store and launch copy', () => {
  it('fits every character limit and matches the manifest', () => {
    const failed = (checkListing() as { name: string; ok: boolean }[]).filter((row) => !row.ok).map((row) => row.name);
    expect(failed).toEqual([]);
  });
});
