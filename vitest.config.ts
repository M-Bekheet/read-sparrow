import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Build-time constant from scripts/build.mjs; unit tests never use the e2e hook.
  define: { __TEST_HOOK__: 'false', __WASM_VARIANT__: '"q8"', __BROWSER__: '"chrome"' },
  test: {
    // Unit tests are pure (shared helpers, engine timings). DOM tests opt in per file with
    // `// @vitest-environment happy-dom`.
    environment: 'node',
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    reporters: ['default'],
  },
});
