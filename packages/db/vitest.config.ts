import { defineConfig } from 'vitest/config';

// Unit tests only; the Postgres suites under test/integration run with vitest.integration.config.ts.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], exclude: ['test/integration/**'] },
});
