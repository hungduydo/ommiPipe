// One frame: camera, environment behind and in front, the block, every actor far to near, tint, dust, vignette (nuoikenh#96).
import {smooth} from '../core/easing';
import {lerp} from '../core/vec';
import {drawBlock} from './block';
import {drawCharacter} from './character/index';
import {drawDust, drawImpact, drawVignette} from './effects';
import {environmentFor} from '../environments/index';
import {GROUND, H, TURN, W} from '../scene/constants';
import {useActor, useEnv} from '../scene/context';
import type {Env, SceneContext} from '../scene/context';
import {envAt, hitsBefore, impactAt, itemAt, travelAt, viewAt} from '../scene/timeline';

export const drawBackground = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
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
export const drawForeground = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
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

export const drawFrame = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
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
