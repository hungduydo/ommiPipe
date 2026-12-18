// Engine that builds a 2D Canvas character video from a JSON file (SceneSpec).
// Skeleton follows standard 2D rigging: root at the hips, FK for arms/spine, IK for legs and the hand-on-hip arm.
// Each frame is redrawn from scratch; everything is a function of the frame number, so renders are always deterministic.
import React, {useLayoutEffect, useMemo, useRef} from 'react';
import {AbsoluteFill, Audio, CalculateMetadataFunction, Sequence, spring, staticFile, useCurrentFrame} from 'remotion';
import {fontFamily} from './font';
import {smooth} from './core/easing';
import {lerp} from './core/vec';
import {drawBlock} from './draw/block';
import {drawCharacter} from './draw/character/index';
import {drawDust, drawImpact, drawVignette} from './draw/effects';
import {GROUND, H, TURN, W} from './scene/constants';
import {createSceneContext, useActor, useEnv} from './scene/context';
import type {Env, SceneContext} from './scene/context';
import {DEFAULTS} from './scene/defaults';
import {captionAt, envAt, hitsBefore, impactAt, impactFrames, itemAt, travelAt, viewAt} from './scene/timeline';
import type {CharacterProfile, MotionClip, SceneSpec, SetProfile} from './scene/types';
import {checkRequirements, validateSpec} from './scene/validate';
import {ENVIRONMENT_IDS, environmentFor} from './environments/index';

// The engine's public names, as before the split (nuoikenh#95): import them from here.
export type {Action, Actor, Cam, CharacterProfile, Gesture, Look, Look2, MotionClip, Mood, NarrationLine, Preset, Prop, SceneSpec, SetProfile, Shot, TimelineItem, View} from './scene/types';
export type {PoseField, PoseKey} from './core/pose';
export type {SceneContext} from './scene/context';
export {createSceneContext} from './scene/context';
export {validateSpec} from './scene/validate';

/* ------------------------------ background ------------------------------ */

const drawBackground = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  const paint = (e: Env, alpha: number) => {
    useEnv(S, e);
    ctx.save();
    ctx.globalAlpha = alpha;
    environmentFor(e.preset).drawBack(ctx, f, S);
    ctx.restore();
  };
  const {cur, prev, alpha} = envAt(S, f);
  if (prev) paint(prev, 1);
  paint(cur, alpha);
};

// In front of the actors: the environment's drawFront, if it has one, crossfaded like the back.
const drawForeground = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  const {cur, prev, alpha} = envAt(S, f);
  if (!environmentFor(cur.preset).drawFront && !(prev && environmentFor(prev.preset).drawFront)) return;
  const paint = (e: Env, a: number) => {
    const front = environmentFor(e.preset).drawFront;
    if (!front) return;
    useEnv(S, e);
    ctx.save();
    ctx.globalAlpha = a;
    front(ctx, f, S);
    ctx.restore();
  };
  if (prev) paint(prev, 1);
  paint(cur, alpha);
  useEnv(S, cur);
};

const drawFrame = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const mainA = S.actors.find((a) => a.main) ?? S.actors[0];
  if (mainA) useActor(S, mainA);
  // camera: follow the scene camera (if any), otherwise slow push-in; shake on impact
  const tcam = smooth(f / Math.max(1, S.frames - 1));
  const cam = S.camera
    ? {zoom: lerp(S.camera.from.zoom, S.camera.to.zoom, tcam), x: lerp(S.camera.from.x, S.camera.to.x, tcam), y: lerp(S.camera.from.y, S.camera.to.y, tcam)}
    : {zoom: 1 + (f / S.frames) * 0.06, x: W / 2, y: H * 0.6};
  let sx = 0;
  let sy = 0;
  const sway = environmentFor(envAt(S, f).cur.preset).sway?.(f);
  if (sway) {
    sx += sway.x;
    sy += sway.y;
  }
  const imp = impactAt(S, f);
  if (imp) {
    if (imp.k < imp.at + 0.1) {
      sx = Math.sin(f * 11) * 9;
      sy = Math.cos(f * 13) * 6;
    }
  }
  // keep the frame from revealing background edges: camera center is clamped by zoom level
  const halfW = W / 2 / cam.zoom;
  const halfH = (H * 0.6) / cam.zoom;
  const camX = Math.max(halfW, Math.min(W - halfW, cam.x));
  const camY = Math.max(halfH, Math.min(H - (H * 0.4) / cam.zoom, cam.y));
  ctx.translate(W / 2 + sx, H * 0.6 + sy);
  ctx.scale(cam.zoom, cam.zoom);
  ctx.translate(-camX, -camY);
  drawBackground(S, ctx, f);
  const ev = envAt(S, f);
  const blockA = (ev.cur.block ? ev.alpha : 0) + (ev.prev?.block ? 1 - ev.alpha : 0);
  if (blockA > 0.01) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, blockA);
    drawBlock(S, ctx, hitsBefore(S, f));
    ctx.restore();
  }
  useEnv(S, ev.cur); // character takes the current shot's lighting
  // far actors (feet higher on screen) are drawn first
  for (const a of [...S.actors].sort((p, q) => p.ground - q.ground)) {
    useActor(S, a);
    // turning between front and side: narrow the figure for a few frames so the switch reads as a turn
    const it = itemAt(S, f);
    const turnT = it && it.s > 0 && viewAt(S, it.s - 1) !== viewAt(S, f) ? (f - it.s) / TURN : 1;
    const turn = turnT < 1 ? 0.72 + 0.28 * smooth(turnT) : 1;
    ctx.save();
    if (turn < 1) {
      const px = a.cx + travelAt(S, f) * a.scale * (a.flip ? -1 : 1); // hips on screen
      ctx.translate(px, a.ground);
      ctx.scale(turn, 1);
      ctx.translate(-px, -a.ground);
    }
    ctx.translate(a.cx, a.ground);
    ctx.scale(a.flip ? -a.scale : a.scale, a.scale);
    ctx.translate(-a.cx, -GROUND);
    drawCharacter(S, ctx, f);
    if (a.prop === 'mallet') drawImpact(S, ctx, f);
    ctx.restore();
  }
  drawForeground(S, ctx, f);
  if (mainA) useActor(S, mainA);
  if (S.light.tint) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = S.light.tint;
    ctx.fillRect(-100, -100, W + 200, H + 200);
    ctx.restore();
  }
  drawDust(S, ctx, f);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  drawVignette(ctx);
};

/* ------------------------------ React ------------------------------ */

const Caption: React.FC<{S: SceneContext; f: number}> = ({S, f}) => {
  const cur = captionAt(S, f);
  if (!cur) return null;
  const s = spring({frame: f - cur.at - 3, fps: S.fps, config: {damping: 14}});
  return (
    <div style={{position: 'absolute', left: 50, right: 50, top: 120, textAlign: 'center', opacity: s, transform: `translateY(${(1 - s) * -30}px)`}}>
      <span
        style={{
          background: 'rgba(20,8,10,.72)',
          color: '#fff',
          fontSize: 54,
          fontWeight: 800,
          lineHeight: 1.45,
          padding: '8px 22px',
          borderRadius: 16,
          WebkitBoxDecorationBreak: 'clone',
          boxDecorationBreak: 'clone',
        }}
      >
        {cur.text}
      </span>
    </div>
  );
};

export const CanvasScene: React.FC<SceneSpec> = (spec) => {
  // Same key as the old module-level configure(): an equal spec keeps its context and caches across frames.
  const key = JSON.stringify(spec);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const S = useMemo(() => createSceneContext(spec), [key]);
  const f = useCurrentFrame();
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (ctx) drawFrame(S, ctx, f);
  }, [f, S]);
  const impacts = impactFrames(S);
  return (
    <AbsoluteFill style={{fontFamily, background: '#000'}}>
      <canvas ref={ref} width={W} height={H} style={{width: W, height: H}} />
      <Caption S={S} f={f} />
      {S.audio.ambience ? <Audio src={staticFile(S.audio.ambience)} volume={S.narration.length ? 0.25 : 0.5} loop /> : null}
      {S.narration.map((n) =>
        n.audio ? (
          <Sequence key={`n${n.s}`} from={n.s} durationInFrames={Math.max(1, n.e - n.s + 15)}>
            <Audio src={staticFile(n.audio)} />
          </Sequence>
        ) : null,
      )}
      {S.audio.impact
        ? impacts.map((t) => (
            <Sequence key={t} from={t} durationInFrames={6}>
              <Audio src={staticFile(S.audio.impact!)} />
            </Sequence>
          ))
        : null}
    </AbsoluteFill>
  );
};

// Video length comes from the JSON; invalid JSON stops the render and prints a clear error.
/* ------------------------------ libraries ------------------------------ */
// public/library/characters/<id>.json  appearance (+ acting notes for script writers; the engine ignores them)
// public/library/motions/<id>.json     motion clips shared by every character
// public/library/sets/<id>.json        location + lighting + camera + ambience + staging slots

const loadJson = async <T,>(kind: string, id: string): Promise<T> => {
  const res = await fetch(staticFile(`library/${kind}/${id}.json`));
  if (!res.ok) throw new Error(`${kind.slice(0, -1)} "${id}" not found (public/library/${kind}/${id}.json)`);
  return (await res.json()) as T;
};

// set → scene: the set is the base, anything written in the scene wins
const resolveSet = async (props: SceneSpec): Promise<SceneSpec> => {
  if (!props.set) return props;
  const set = await loadJson<SetProfile>('sets', props.set);
  return {
    ...props,
    background: {...set.background, ...(props.background ?? {})},
    camera: props.camera ?? set.camera,
    block: {...(set.block ?? {}), ...(props.block ?? {})},
    audio: {...(set.audio ?? {}), ...(props.audio ?? {})},
    slots: {...(set.slots ?? {}), ...(props.slots ?? {})},
  };
};

const resolveCharacters = async (props: SceneSpec): Promise<SceneSpec> => {
  let out = props;
  const app = async (ref: string) => {
    const prof = await loadJson<CharacterProfile>('characters', ref);
    if (!prof.appearance) throw new Error(`character "${ref}" has no "appearance"`);
    return prof.appearance;
  };
  if (props.character?.ref) out = {...out, character: {...(await app(props.character.ref)), ...props.character}};
  if (props.cast) out = {...out, cast: await Promise.all(props.cast.map(async (a) => (a.ref ? {...(await app(a.ref)), ...a} : a)))};
  return out;
};

const resolveMotions = async (props: SceneSpec): Promise<SceneSpec> => {
  const ids = new Set<string>(['idle', 'talk-open', 'talk-side']);
  for (const it of props.timeline) if (it.type !== 'say') ids.add(it.type);
  for (const a of props.cast ?? []) if (a.action) ids.add(a.action);
  const motions: Record<string, MotionClip> = {};
  for (const id of ids) motions[id] = await loadJson<MotionClip>('motions', id);
  return {...props, motions};
};

// Video length comes from the JSON; an invalid JSON stops the render with a readable list of errors.
export const calculateSceneMetadata: CalculateMetadataFunction<SceneSpec> = async ({props}) => {
  const withSet = await resolveSet(props);
  const errors = validateSpec(withSet, ENVIRONMENT_IDS);
  if (errors.length) throw new Error('Invalid scene JSON:\n- ' + errors.join('\n- '));
  const resolved = await resolveMotions(await resolveCharacters(withSet));
  const req = checkRequirements(resolved);
  if (req.length) throw new Error('Invalid scene JSON:\n- ' + req.join('\n- '));
  const fps = props.fps ?? DEFAULTS.fps;
  return {durationInFrames: Math.round(props.durationSec * fps), fps, props: resolved};
};
