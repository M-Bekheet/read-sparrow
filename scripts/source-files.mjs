/**
 * Which git-tracked files go into the AMO source zip (scripts/package.mjs). Everything except model
 * data (the copy of the voice model lives on the orphan `models` branch, so `models/` should never
 * be tracked on `main`; this guard keeps it that way): those four binaries (42 MB) are runtime *data* downloaded by
 * the extension after the user agrees, never part of the add-on package, and the pinned SHA-256 of
 * each is in src/engine/download.ts. Leaving them out keeps the reviewer's archive to the code that
 * builds the package (see AMO_SOURCE.md).
 */

export const SOURCE_ZIP_EXCLUDED_DIRS = ['models/'];

export function sourceZipFiles(tracked) {
  return tracked.filter((file) => !SOURCE_ZIP_EXCLUDED_DIRS.some((dir) => file.startsWith(dir)));
}

/** Model data must never end up in an extension package or the source zip. */
export function isModelData(file) {
  return /\.(onnx|npz)$/i.test(file);
}
