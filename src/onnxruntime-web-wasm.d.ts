/**
 * Types for `onnxruntime-web/wasm` (the CPU-only build the engine imports). The package's `exports`
 * map has no `types` condition for that entry, so TypeScript cannot find them; the API is
 * onnxruntime-common's, which the build re-exports.
 *
 * Deliberately an ambient declaration, not a tsconfig `paths` mapping: esbuild honours `paths`, which
 * would bundle onnxruntime-common (no backends) instead of the runtime.
 */
declare module 'onnxruntime-web/wasm' {
  export * from 'onnxruntime-common';
}
