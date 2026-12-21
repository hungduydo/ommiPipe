import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { engineIdentity } from './hash.js';

/** The Canvas engine package (`packages/engine`), wherever the workspace installed it. */
export function engineDir(): string {
  return dirname(createRequire(import.meta.url).resolve('@nuoikenh/engine/package.json'));
}

/**
 * Bundles the engine once (webpack, with `public/` copied in) and writes its identity next to it. The
 * image does this at build time, so a job never bundles: an unchanged story only stitches.
 */
export async function bundleEngine(outDir: string, engine = engineDir()): Promise<{ serveUrl: string; engine: string }> {
  const { bundle } = await import('@remotion/bundler');
  const serveUrl = await bundle({ entryPoint: join(engine, 'src', 'index.ts'), outDir, rootDir: engine, publicDir: join(engine, 'public'), enableCaching: false });
  const identity = await engineIdentity(engine);
  await writeFile(join(outDir, 'engine.sha256'), `${identity}\n`);
  return { serveUrl, engine: identity };
}

/** The identity a bundle was made from. */
export async function bundleIdentity(bundleDir: string): Promise<string> {
  return (await readFile(join(bundleDir, 'engine.sha256'), 'utf8')).trim();
}
