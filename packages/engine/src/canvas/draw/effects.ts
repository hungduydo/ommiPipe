// Dust, impact sparks and the vignette (nuoikenh#96).
import {rng} from '../core/rng';
import {add, v} from '../core/vec';
import {rigAt} from '../rig/animate';
import {H, W} from '../scene/constants';
import type {SceneContext} from '../scene/context';
import {impactAt} from '../scene/timeline';

export const drawDust = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  const r = rng(42);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 260; i++) {
    const bx = r() * W;
    const by = 700 + r() * 1200;
    const sp = 0.3 + r() * 1.2;
    const size = 1.5 + r() * 4;
    const x = (bx + f * sp * 1.6) % (W + 40) - 20;
    const y = by + Math.sin(f / 25 + i) * 14 - f * sp * 0.3;
    const a = 0.08 + r() * 0.25;
    ctx.fillStyle = `rgba(${S.light.dust},${a * (S.light.dustA ?? 1)})`;
    ctx.beginPath();
    ctx.arc(x, y, size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
};

export const drawImpact = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  const imp = impactAt(S, f);
  if (!imp) return;
  const {t, hits} = imp; // t: 0 → 1 after the hit
  const r0 = rigAt(S, imp.f0);
  const head = add(r0.hR, v(Math.cos(r0.mallet) * 280, Math.sin(r0.mallet) * 280));
  const hit = v(head.x, Math.max(1246, head.y + 20));
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // flash
  const fl = ctx.createRadialGradient(hit.x, hit.y, 0, hit.x, hit.y, 220);
  fl.addColorStop(0, `rgba(255,240,200,${0.9 * (1 - t) ** 2})`);
  fl.addColorStop(1, 'rgba(255,160,60,0)');
  ctx.fillStyle = fl;
  ctx.fillRect(hit.x - 240, hit.y - 240, 480, 480);
  // sparks with trails
  const r = rng(100 + hits);
  for (let i = 0; i < 34; i++) {
    const a = -Math.PI * (0.1 + r() * 0.8);
    const sp = 260 + r() * 520;
    const p = add(hit, v(Math.cos(a) * sp * t, Math.sin(a) * sp * t + 600 * t * t));
    const tail = add(hit, v(Math.cos(a) * sp * Math.max(0, t - 0.08), Math.sin(a) * sp * Math.max(0, t - 0.08) + 600 * Math.max(0, t - 0.08) ** 2));
    ctx.strokeStyle = `rgba(255,${180 + Math.floor(r() * 60)},90,${1 - t})`;
    ctx.lineWidth = 2 + r() * 3;
    ctx.beginPath();
    ctx.moveTo(tail.x, tail.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }
  ctx.restore();
  // stone chips and dust bursting out
  const r2 = rng(300 + hits);
  for (let i = 0; i < 14; i++) {
    const a = -Math.PI * (0.05 + r2() * 0.9);
    const sp = 120 + r2() * 260;
    const p = add(hit, v(Math.cos(a) * sp * t, Math.sin(a) * sp * t + 500 * t * t));
    ctx.fillStyle = `rgba(245,232,205,${1 - t})`;
    ctx.strokeStyle = `rgba(60,40,25,${1 - t})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.rect(p.x, p.y, 8 + r2() * 12, 6 + r2() * 10);
    ctx.fill();
    ctx.stroke();
  }
  ctx.fillStyle = `rgba(240,220,190,${0.4 * (1 - t)})`;
  ctx.beginPath();
  ctx.ellipse(hit.x, hit.y - 10, 60 + t * 160, 20 + t * 60, 0, 0, Math.PI * 2);
  ctx.fill();
};

export const drawVignette = (ctx: CanvasRenderingContext2D) => {
  const g = ctx.createRadialGradient(W / 2, H * 0.55, H * 0.3, W / 2, H * 0.55, H * 0.75);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(20,5,15,0.55)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
};
