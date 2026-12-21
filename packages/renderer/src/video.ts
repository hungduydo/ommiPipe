import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { RenderJobError, parseRenderVideoInput, renderVideoOutputSchema, SHORT_SPEC, type RenderVideoOutput, type Scene } from './contract.js';
import { sceneHash, sha256File } from './hash.js';
import { assertLibraryHas } from './library.js';
import { isFaststart, probe } from './probe.js';
import { stitchShort } from './stitch.js';
import { videoKey, type ObjectStore } from './store.js';

/** Renders one scene of the engine to an H.264 file. The default uses Remotion; tests may pass another. */
export type SceneRenderer = (scene: Scene, out: string) => Promise<void>;

export interface RenderVideoDeps {
  /** The engine bundle made by `bundle` (with `engine.sha256` and `public/library`). */
  bundleDir: string;
  /** The scene cache `<cacheDir>/scenes/<hash>.mp4` and the stitch's piece cache `<cacheDir>/pieces/`. A volume, so it outlives the container. */
  cacheDir: string;
  /** Scratch space for one job; cleared after it. */
  workDir: string;
  store: ObjectStore;
  /** Renders a scene; called only for scenes the cache does not have. */
  renderScene: SceneRenderer;
  ffmpeg?: string;
  ffprobe?: string;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
  now?: () => number;
}

/** The scene renderer on Remotion: the engine's CanvasScene with the scene as its props, one browser per job. */
export async function remotionSceneRenderer(bundleDir: string, concurrency: number): Promise<{ render: SceneRenderer; close: () => Promise<void> }> {
  const { openBrowser, renderMedia, selectComposition } = await import('@remotion/renderer');
  let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
  const render: SceneRenderer = async (scene, out) => {
    browser ??= await openBrowser('chrome', { logLevel: 'error' });
    const inputProps = scene as Record<string, unknown>;
    const composition = await selectComposition({ serveUrl: bundleDir, id: 'CanvasScene', inputProps, puppeteerInstance: browser, logLevel: 'error' });
    if (composition.width !== SHORT_SPEC.width || composition.height !== SHORT_SPEC.height || composition.fps !== SHORT_SPEC.fps) {
      throw new Error(`CanvasScene is ${composition.width}×${composition.height} at ${composition.fps} fps, not the Short spec`);
    }
    await renderMedia({
      composition,
      serveUrl: bundleDir,
      codec: 'h264',
      outputLocation: out,
      inputProps,
      concurrency,
      // A scene with no sound keeps a silent track, so the stitch's acrossfade has an input.
      enforceAudioTrack: true,
      puppeteerInstance: browser,
      logLevel: 'error',
    });
  };
  return { render, close: async () => void (await browser?.close({ silent: true })) };
}

/**
 * The `render.video` job (nuoikenh#99): checks the payload, renders the scenes the cache does not have,
 * stitches the Short, checks it against the #51 spec, and puts it in the store.
 * A RenderJobError means the payload can never render: the caller fails the job without retry.
 */
export async function renderVideo(payload: unknown, deps: RenderVideoDeps): Promise<RenderVideoOutput> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => undefined);
  const started = now();
  const input = parseRenderVideoInput(payload);
  const { story } = input;
  assertLibraryHas(story, join(deps.bundleDir, 'public', 'library'));
  const engine = (await readFile(join(deps.bundleDir, 'engine.sha256'), 'utf8')).trim();

  const work = join(deps.workDir, `${input.mediaItemId}-${randomUUID()}`);
  const sceneDir = join(deps.cacheDir, 'scenes');
  await mkdir(work, { recursive: true });
  await mkdir(sceneDir, { recursive: true });
  try {
    const hashes = story.shots.map((shot) => sceneHash(shot.scene, engine, input.libraries));
    const files = hashes.map((h) => join(sceneDir, `${h}.mp4`));
    let rendered = 0;
    for (const [i, shot] of story.shots.entries()) {
      if (existsSync(files[i]!)) continue;
      const t0 = now();
      // Into the cache by rename only when complete, so a killed job never leaves half a scene behind.
      const part = join(sceneDir, `.${hashes[i]}.${randomUUID()}.mp4`);
      try {
        await deps.renderScene(shot.scene, part);
        await rename(part, files[i]!);
      } finally {
        await rm(part, { force: true });
      }
      rendered += 1;
      log('scene rendered', { shot: shot.id, hash: hashes[i], ms: now() - t0 });
    }

    const voice: Array<{ file: string; start: number }> = [];
    for (const [j, line] of story.narration.entries()) {
      if (!line.audioKey) continue;
      const file = join(work, `vo-${j}`);
      try {
        await deps.store.get(line.audioKey, file);
      } catch {
        throw new RenderJobError(`story.narration.${j}.audioKey`, `"${line.audioKey}" is not in the store`);
      }
      voice.push({ file, start: line.start });
    }

    const out = join(work, 'short.mp4');
    const t1 = now();
    const stitch = await stitchShort(story, files, hashes, voice, out, {
      ffmpeg: deps.ffmpeg ?? 'ffmpeg',
      ffprobe: deps.ffprobe,
      pieceDir: join(deps.cacheDir, 'pieces'),
      workDir: work,
    });
    const stitchMs = now() - t1;

    const info = await probe(out, deps.ffprobe);
    const faststart = await isFaststart(out);
    const problems = [
      info.video?.codec !== SHORT_SPEC.videoCodec && `video codec ${info.video?.codec ?? 'none'}`,
      (info.video?.width !== SHORT_SPEC.width || info.video?.height !== SHORT_SPEC.height) && `size ${info.video?.width}×${info.video?.height}`,
      info.audio?.codec !== SHORT_SPEC.audioCodec && `audio codec ${info.audio?.codec ?? 'none'}`,
      info.audio?.sampleRate !== SHORT_SPEC.audioRate && `audio rate ${info.audio?.sampleRate}`,
      !faststart && 'moov after mdat',
      Math.abs(info.durationSec - story.total) > 0.1 && `duration ${info.durationSec}s for ${story.total}s`,
    ].filter(Boolean);
    if (problems.length) throw new Error(`the stitched Short misses the #51 spec: ${problems.join(', ')}`);

    const sha256 = await sha256File(out);
    const key = videoKey(input.mediaItemId);
    await deps.store.put(key, out, 'video/mp4', sha256);
    const result = renderVideoOutputSchema.parse({
      r2Key: key,
      sha256,
      bytes: (await stat(out)).size,
      durationSec: Math.round(info.durationSec * 1000) / 1000,
      width: info.video!.width,
      height: info.video!.height,
      codec: info.video!.codec,
      audioRate: info.audio!.sampleRate,
      faststart,
      sceneHashes: hashes,
      rendered,
      ms: now() - started,
      stitchMs,
      piecesEncoded: stitch.encoded,
    });
    log('render.video done', { mediaItemId: input.mediaItemId, r2Key: key, rendered, reused: hashes.length - rendered, ms: result.ms, stitchMs, piecesEncoded: stitch.encoded, pieces: stitch.pieces });
    return result;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
