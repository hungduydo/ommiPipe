import { execFile } from 'node:child_process';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { migrationsFolder } from '../src/migrate.js';

const run = promisify(execFile);

describe('src/schema.ts and migrations/', () => {
  it('agree: drizzle-kit generate finds nothing new to migrate', async () => {
    // Generate into a copy, so a drift never writes a file into the repo from a test run.
    const out = await mkdtemp(join(tmpdir(), 'nk-migrations-'));
    try {
      await cp(migrationsFolder, out, { recursive: true });
      const before = (await readdir(out)).sort();
      // drizzle-kit puts "./" in front of --out, so it must be relative, and it exits 0 even on an
      // error, so the test also needs its "no changes" line.
      const { stdout, stderr } = await run('pnpm', ['exec', 'drizzle-kit', 'generate', '--dialect', 'postgresql', '--schema', './src/schema.ts', '--out', relative(process.cwd(), out)]);
      const hint = `schema.ts and migrations/ disagree; run pnpm --filter @nuoikenh/db db:generate\n${stdout}\n${stderr}`;
      expect(stdout, hint).toContain('No schema changes, nothing to migrate');
      expect((await readdir(out)).sort(), hint).toEqual(before);
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  }, 60_000);
});
