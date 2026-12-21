import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileStore, RenderJobError, renderVideo, sceneHash, type RenderVideoDeps, type Scene } from '../src/index.js';
import { ep01Payload, LIBRARY_DIR } from './fixtures.js';

// The job's orchestration with a stand-in scene renderer, ffmpeg and ffprobe. The real render, stitch
// and probe run in the render image (tools/render-docker.sh, the `render` CI job).
const BIN = fileURLToPath(new URL('./bin/', import.meta.url));
const ENGINE = 'e'.repeat(64);

let root: string;
let rendered: Scene[];
let deps: RenderVideoDeps;
let ffmpegLog: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'render-video-'));
  const bundleDir = join(root, 'bundle');
  await mkdir(join(bundleDir, 'public'), { recursive: true });
  await symlink(LIBRARY_DIR, join(bundleDir, 'public', 'library'));
  await writeFile(join(bundleDir, 'engine.sha256'), `${ENGINE}\n`);
  ffmpegLog = join(root, 'ffmpeg.log');
  process.env.FAKE_FFMPEG_LOG = ffmpegLog;
  rendered = [];
  let clock = 0;
  deps = {
    bundleDir,
    cacheDir: join(root, 'cache'),
    workDir: join(root, 'work'),
    store: new FileStore(join(root, 'store')),
    renderScene: async (scene, out) => {
      rendered.push(scene);
      await writeFile(out, `scene ${scene.durationSec}`);
    },
    ffmpeg: join(BIN, 'fake-ffmpeg.mjs'),
    ffprobe: join(BIN, 'fake-ffprobe.mjs'),
    now: () => (clock += 10),
  };
});
afterEach(async () => {
  for (const name of ['FAKE_FFMPEG_LOG', 'FAKE_PROBE', 'FAKE_DURATION', 'FAKE_LATE_MOOV', 'FAKE_FFMPEG_BUILD', 'FAKE_PARAMS', 'FAKE_FRAME_SKEW']) delete process.env[name];
  await rm(root, { recursive: true, force: true });
});

/** The ffmpeg calls since the log was last cleared (each an argument list). */
const ffmpegCalls = async () => (existsSync(ffmpegLog) ? (await readFile(ffmpegLog, 'utf8')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) : []);
const inputsOf = (args: string[]) => args.filter((_, i) => args[i - 1] === '-i');

// Each render spawns the stand-in ffmpeg and ffprobe about 20 times (pieces, probes, mux); under a full
// turbo run that exceeds vitest's 5 s default, so the suite allows 30 s.
describe('renderVideo (nuoikenh#99)', { timeout: 30_000 }, () => {
  it('renders every scene once, stitches, and stores the Short with its hash, spec and scene hashes', async () => {
    const payload = await ep01Payload();
    const out = await renderVideo(payload, deps);
    expect(rendered).toHaveLength(4);
    expect(out).toMatchObject({
      r2Key: `drafts/media/${payload.mediaItemId}/short.mp4`,
      width: 1080,
      height: 1920,
      codec: 'h264',
      audioRate: 48000,
      faststart: true,
      durationSec: 62.185,
      rendered: 4,
    });
    expect(out.sceneHashes).toEqual(payload.story.shots.map((s) => sceneHash(s.scene, ENGINE, payload.libraries)));
    const stored = await readFile(join(root, 'store', out.r2Key));
    expect(out.sha256).toBe(createHash('sha256').update(stored).digest('hex'));
    expect(out.bytes).toBe(stored.length);
    // The stitch encodes the seven pieces (four middles, three fades), then joins them with the cached
    // scene files' sound, in shot order.
    const calls = await ffmpegCalls();
    expect(calls).toHaveLength(8);
    expect(out.piecesEncoded).toBe(7);
    expect(inputsOf(calls.at(-1)!).slice(1)).toEqual(out.sceneHashes.map((h) => join(deps.cacheDir, 'scenes', `${h}.mp4`)));
    // The job's scratch space is gone; the cache holds the four scenes and the seven pieces, nothing half-written.
    expect(await readdir(deps.workDir)).toEqual([]);
    expect((await readdir(join(deps.cacheDir, 'scenes'))).sort()).toEqual(out.sceneHashes.map((h) => `${h}.mp4`).sort());
    expect((await readdir(join(deps.cacheDir, 'pieces'))).filter((f) => /^[0-9a-f]{64}\.mp4$/.test(f))).toHaveLength(7);
    expect(await readdir(join(deps.cacheDir, 'pieces'))).toHaveLength(7);
  });

  it('AC: an unchanged story re-renders with the stitch only, and the scene hashes are the same', async () => {
    const payload = await ep01Payload();
    const first = await renderVideo(payload, deps);
    rendered = [];
    await rm(ffmpegLog);
    const again = await renderVideo({ ...payload, mediaItemId: crypto.randomUUID() }, deps);
    expect(rendered).toEqual([]);
    expect(again.rendered).toBe(0);
    expect(again.sceneHashes).toEqual(first.sceneHashes);
    // The stitch encodes no video: one ffmpeg call mixes the sound and copies the cached pieces.
    expect(again.piecesEncoded).toBe(0);
    const calls = await ffmpegCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.join(' ')).toContain('-c:v copy');
  });

  it('a new ffmpeg build re-encodes every piece', async () => {
    const payload = await ep01Payload();
    await renderVideo(payload, deps);
    process.env.FAKE_FFMPEG_BUILD = 'fake-2';
    expect((await renderVideo(payload, deps)).piecesEncoded).toBe(7);
  });

  it('a piece with the wrong frame count fails the job and stays out of the cache', async () => {
    process.env.FAKE_FRAME_SKEW = '1';
    await expect(renderVideo(await ep01Payload(), deps)).rejects.toThrow(/middle of shot 0 has 511 frames, want 510/);
    expect(await readdir(join(deps.cacheDir, 'pieces'))).toEqual([]);
    expect(existsSync(join(root, 'store'))).toBe(false);
  });

  it('pieces whose H.264 parameter sets differ are never joined', async () => {
    const payload = await ep01Payload();
    await renderVideo(payload, deps);
    process.env.FAKE_PARAMS = 'other-encoder';
    const shots = payload.story.shots.map((s, i) => (i === 2 ? { ...s, scene: { ...s.scene, note: 'changed' } } : s));
    await expect(renderVideo({ ...payload, mediaItemId: crypto.randomUUID(), story: { ...payload.story, shots } }, deps)).rejects.toThrow(/2 different H.264 parameter sets/);
    expect((await readdir(join(root, 'store', 'drafts', 'media')))).toEqual([payload.mediaItemId]);
  });

  it('a changed scene re-renders that scene only', async () => {
    const payload = await ep01Payload();
    await renderVideo(payload, deps);
    rendered = [];
    const shots = payload.story.shots.map((s, i) => (i === 2 ? { ...s, scene: { ...s.scene, note: 'changed' } } : s));
    const out = await renderVideo({ ...payload, story: { ...payload.story, shots } }, deps);
    expect(rendered).toHaveLength(1);
    expect(out.rendered).toBe(1);
    // Its middle and the fades into and out of it; the other pieces come from the cache.
    expect(out.piecesEncoded).toBe(3);
  });

  it('a scene render that fails leaves nothing in the cache, and the job fails (retryable)', async () => {
    const payload = await ep01Payload();
    let calls = 0;
    deps.renderScene = async (_scene, out) => {
      calls += 1;
      await writeFile(out, 'half');
      if (calls === 2) throw new Error('chrome crashed');
    };
    const error = await renderVideo(payload, deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RenderJobError);
    expect(await readdir(join(deps.cacheDir, 'scenes'))).toHaveLength(1);
    expect(existsSync(join(root, 'store'))).toBe(false);
  });

  it('AC: an invalid payload fails before any render, without retry, naming the field', async () => {
    const payload = await ep01Payload();
    for (const [bad, field] of [
      [{ ...payload, story: undefined }, 'story'],
      [{ ...payload, template: 'carousel' }, 'template'],
      [{ ...payload, libraries: [{ ...payload.libraries[0], sha256: 'not-a-hash' }] }, 'libraries.0.sha256'],
      [{ ...payload, story: { ...payload.story, shots: payload.story.shots.map((s, i) => (i === 3 ? { ...s, scene: { ...s.scene, set: 'atlantis' } } : s)) } }, 'story.shots.3.scene.set'],
    ] as const) {
      const error = await renderVideo(bad, deps).catch((e: unknown) => e);
      expect(error, field).toBeInstanceOf(RenderJobError);
      expect((error as RenderJobError).field).toBe(field);
    }
    expect(rendered).toEqual([]);
  });

  it('a voice-over line takes its audio from the store; a missing one names the line', async () => {
    const payload = await ep01Payload();
    await mkdir(join(root, 'store', 'voice'), { recursive: true });
    await writeFile(join(root, 'store', 'voice', 'l0.wav'), 'wav');
    const narration = payload.story.narration.map((n, j) => (j === 0 ? { ...n, audioKey: 'voice/l0.wav' } : n));
    await renderVideo({ ...payload, story: { ...payload.story, narration } }, deps);
    const args = (await ffmpegCalls()).at(-1)!;
    expect(inputsOf(args)).toHaveLength(6);
    expect(args[args.indexOf('-filter_complex') + 1]).toContain(`adelay=${Math.round(narration[0]!.start * 1000)}|`);

    const missing = payload.story.narration.map((n, j) => (j === 4 ? { ...n, audioKey: 'voice/none.wav' } : n));
    const error = await renderVideo({ ...payload, story: { ...payload.story, narration: missing } }, deps).catch((e: unknown) => e);
    expect((error as RenderJobError).field).toBe('story.narration.4.audioKey');
  });

  it('a stitched file that misses the #51 spec is not stored', async () => {
    const payload = await ep01Payload();
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ FAKE_LATE_MOOV: '1' }, /moov after mdat/],
      [{ FAKE_DURATION: '58' }, /duration 58s/],
      [{ FAKE_PROBE: JSON.stringify({ format: { duration: '62.185' }, streams: [{ codec_type: 'video', codec_name: 'hevc', width: 1080, height: 1920 }, { codec_type: 'audio', codec_name: 'aac', sample_rate: '44100' }] }) }, /video codec hevc, audio rate 44100/],
      [{ FAKE_PROBE: JSON.stringify({ format: { duration: '62.185' }, streams: [{ codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080 }] }) }, /size 1920×1080, audio codec none/],
    ];
    for (const [env, message] of cases) {
      Object.assign(process.env, env);
      await expect(renderVideo(payload, deps)).rejects.toThrow(message);
      for (const name of Object.keys(env)) delete process.env[name];
    }
    expect(existsSync(join(root, 'store', 'drafts'))).toBe(false);
  });
});
