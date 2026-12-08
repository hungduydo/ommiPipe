import { defineConfig } from 'vitest/config';

// `pnpm test:integration`: one Postgres container per run (Testcontainers, needs Docker).
export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    globalSetup: ['./test/integration/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
