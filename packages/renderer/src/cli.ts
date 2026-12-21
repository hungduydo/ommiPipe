#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { RenderJobError, parseRenderVideoInput } from './contract.js';
import { bundleEngine } from './bundle.js';
import { storyFromSceneDir } from './story.js';
import { FileStore } from './store.js';
import { remotionSceneRenderer, renderVideo } from './video.js';

const USAGE = `nuoikenh-render (nuoikenh#99)

  bundle <outDir>                        bundle the engine once (the image does this at build time)
  story <sceneDir> --media-item <uuid> --library <nicheId>@<version>:<sha256> [--out <file>]
                                         a render.video payload from a tools/story.py scene directory
  render-video <payload.json> --store <dir>
                                         run the job; prints its output as JSON
  stills <payload.json> <outDir> <shot>:<frame>...
                                         golden-check stills of the payload's scenes, from the job's bundle

Environment: RENDER_BUNDLE_DIR, RENDER_CACHE_DIR, RENDER_WORK_DIR, RENDER_CPUS (the cap: Remotion's
concurrency, default all CPUs), FFMPEG, FFPROBE.
Exit status: 0 done, 2 payload refused (no retry; stderr names the field), 1 any other failure.`;

const env = (name: string, fallback?: string) => {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const cpus = () => Number(process.env.RENDER_CPUS ?? availableParallelism());
const log = (msg: string, extra?: Record<string, unknown>) => console.error(JSON.stringify({ msg, ...extra }));

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: { store: { type: 'string' }, out: { type: 'string' }, 'media-item': { type: 'string' }, library: { type: 'string', multiple: true } },
  });
  switch (command) {
    case 'bundle': {
      const out = positionals[0] ?? env('RENDER_BUNDLE_DIR');
      const { engine } = await bundleEngine(out);
      log('engine bundled', { out, engine });
      return 0;
    }
    case 'story': {
      const [dir] = positionals;
      if (!dir || !values['media-item'] || !values.library?.length) throw new Error(USAGE);
      const libraries = values.library.map((pin) => {
        const m = /^([^@]+)@(\d+):([0-9a-f]{64})$/.exec(pin);
        if (!m) throw new Error(`--library ${pin}: want <nicheId>@<version>:<sha256>`);
        return { nicheId: m[1]!, version: Number(m[2]), sha256: m[3]! };
      });
      const payload = { mediaItemId: values['media-item'], template: 'canvas-short-1080x1920', story: await storyFromSceneDir(dir), libraries };
      parseRenderVideoInput(payload);
      const text = `${JSON.stringify(payload, null, 2)}\n`;
      if (values.out) await writeFile(values.out, text);
      else process.stdout.write(text);
      return 0;
    }
    case 'render-video': {
      const [file] = positionals;
      if (!file || !values.store) throw new Error(USAGE);
      const bundleDir = env('RENDER_BUNDLE_DIR');
      const scenes = await remotionSceneRenderer(bundleDir, cpus());
      try {
        const out = await renderVideo(JSON.parse(await readFile(file, 'utf8')), {
          bundleDir,
          cacheDir: env('RENDER_CACHE_DIR'),
          workDir: env('RENDER_WORK_DIR'),
          store: new FileStore(values.store),
          renderScene: scenes.render,
          log,
        });
        process.stdout.write(`${JSON.stringify(out)}\n`);
      } finally {
        await scenes.close();
      }
      return 0;
    }
    case 'stills': {
      const [file, outDir, ...picks] = positionals;
      if (!file || !outDir || !picks.length) throw new Error(USAGE);
      const { story } = parseRenderVideoInput(JSON.parse(await readFile(file, 'utf8')));
      const bundleDir = env('RENDER_BUNDLE_DIR');
      const { renderStill, selectComposition } = await import('@remotion/renderer');
      await mkdir(outDir, { recursive: true });
      for (const pick of picks) {
        const [id, frame] = pick.split(':');
        const index = story.shots.findIndex((s) => s.id === id);
        if (index < 0 || !frame) throw new Error(`no shot "${id}" in the story`);
        const inputProps = story.shots[index]!.scene as Record<string, unknown>;
        const composition = await selectComposition({ serveUrl: bundleDir, id: 'CanvasScene', inputProps, logLevel: 'error' });
        // Named as the engine's tools/golden.py names a case: <scene file>-<frame>.png at scale 0.5.
        const output = join(outDir, `${String(index + 1).padStart(2, '0')}-${id}-${frame.padStart(4, '0')}.png`);
        await renderStill({ composition, serveUrl: bundleDir, output, frame: Number(frame), scale: 0.5, inputProps, imageFormat: 'png', logLevel: 'error' });
        log('still', { output });
      }
      return 0;
    }
    default:
      console.error(USAGE);
      return command ? 1 : 0;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    if (error instanceof RenderJobError) {
      console.error(JSON.stringify({ error: 'invalid_payload', retry: false, field: error.field, message: error.message }));
      process.exit(2);
    }
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
