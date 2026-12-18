// Sky and ground shared by every environment, lit by the current shot (nuoikenh#96).
import {v} from '../core/vec';
import {H, W} from '../scene/constants';
import type {SceneContext} from '../scene/context';

export const drawSky = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  const sky = ctx.createLinearGradient(0, 0, 0, 1100);
  sky.addColorStop(0, S.bg.sky[0]);
  sky.addColorStop(0.45, S.bg.sky[1]);
  sky.addColorStop(0.8, S.bg.sky[2]);
  sky.addColorStop(1, S.bg.sky[3]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);
  // sun and glow
  const sun = v(S.bg.sun[0], S.bg.sun[1]);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const glow = ctx.createRadialGradient(sun.x, sun.y, 20, sun.x, sun.y, 620);
  glow.addColorStop(0, `rgba(${S.light.glow[0]},${S.light.glowA[0]})`);
  glow.addColorStop(0.25, `rgba(${S.light.glow[1]},${S.light.glowA[1]})`);
  glow.addColorStop(1, `rgba(${S.light.glow[2]},0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  // sun rays
  for (let i = 0; i < 9; i++) {
    const a = -Math.PI + (i / 8) * Math.PI * 0.95 + Math.sin(f / 90 + i) * 0.03;
    ctx.beginPath();
    ctx.moveTo(sun.x, sun.y);
    ctx.lineTo(sun.x + Math.cos(a - 0.05) * 1600, sun.y + Math.sin(a - 0.05) * 1600);
    ctx.lineTo(sun.x + Math.cos(a + 0.05) * 1600, sun.y + Math.sin(a + 0.05) * 1600);
    ctx.closePath();
    ctx.fillStyle = `rgba(${S.light.rays},${S.light.raysA * (1 + 0.6 * Math.sin(f / 30 + i))})`;
    ctx.fill();
  }
  ctx.restore();
  ctx.beginPath();
  ctx.arc(sun.x, sun.y, 95, 0, Math.PI * 2);
  ctx.fillStyle = S.light.disc;
  ctx.fill();
};

export const groundFill = (S: SceneContext, ctx: CanvasRenderingContext2D, y0: number) => {
  const sand = ctx.createLinearGradient(0, y0, 0, H);
  sand.addColorStop(0, S.bg.sand[0]);
  sand.addColorStop(1, S.bg.sand[1]);
  ctx.beginPath();
  ctx.moveTo(0, y0);
  for (let x = 0; x <= W; x += 20) ctx.lineTo(x, y0 + Math.sin(x / 300 + 1) * 12);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fillStyle = sand;
  ctx.fill();
};
