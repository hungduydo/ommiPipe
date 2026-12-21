import { defineConfig } from 'vitest/config';

// `pnpm test:integration`: R2Store against a MinIO container (Testcontainers, needs Docker), the image
// Compose runs in place of R2.
export default defineConfig({
  test: { include: ['test/integration/**/*.test.ts'], testTimeout: 30_000, hookTimeout: 120_000 },
});
