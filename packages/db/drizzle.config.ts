import { defineConfig } from 'drizzle-kit';

// Used only to generate migrations (`pnpm --filter @nuoikenh/db db:generate`); it needs no database.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
});
