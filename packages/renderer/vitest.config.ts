import { defineConfig } from 'vitest/config';

// Unit tests only; the MinIO suite under test/integration runs with vitest.integration.config.ts.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], exclude: ['test/integration/**'] },
});
