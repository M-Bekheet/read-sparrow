/**
 * Build-time constants injected by esbuild (`define` in `scripts/build.mjs`).
 */
declare const __FAKE_ENGINE__: boolean;
/**
 * TEST_HOOK=1 build: exposes the e2e observability hook (and synthesis stats) with the real
 * engine. Always false in a normal build, where the hook is dead-code eliminated.
 */
declare const __TEST_HOOK__: boolean;
/**
 * WASM model variant chosen at build time (`WASM_VARIANT=q4 node scripts/build.mjs`). The default
 * is q8; q4 exists so its speed can be measured against the PRD's WASM budget.
 */
declare const __WASM_VARIANT__: 'q8' | 'q4';
/** Target browser of this bundle (`--browser=` in scripts/build.mjs); see src/shared/platform.ts. */
declare const __BROWSER__: 'chrome' | 'firefox';
