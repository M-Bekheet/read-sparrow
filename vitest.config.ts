import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Unit tests are pure (shared helpers, engine timings). DOM tests opt in per file with
    // `// @vitest-environment happy-dom`.
    environment: 'node',
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    reporters: ['default'],
  },
});
