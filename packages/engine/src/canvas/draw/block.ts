// The stone block being carved, its chisel mark deepening with each hit (nuoikenh#96).
import {rng} from '../core/rng';
import {INK, OUT} from './palette';
import type {SceneContext} from '../scene/context';

export const drawBlock = (S: SceneContext, ctx: CanvasRenderingContext2D, hits: number) => {
  const x = S.blockX;
  const y = 1290;
  const w = 330;
  const h = 470;
  // shadow on the sand (sunlight from the right)
  ctx.fillStyle = 'rgba(80,30,20,0.35)';
  ctx.beginPath();
  ctx.ellipse(x + w * 0.3, y + h, w * 0.75, 30, 0, 0, Math.PI * 2);
  ctx.fill();
  const g = ctx.createLinearGradient(x, 0, x + w, 0);
  g.addColorStop(0, '#b99c78');
  g.addColorStop(1, '#f4e6cc');
  ctx.fillStyle = g;
  ctx.strokeStyle = INK;
  ctx.lineWidth = OUT;
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.fill();
  ctx.stroke();
  // top face
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + 40, y - 46);
  ctx.lineTo(x + w + 40, y - 46);
  ctx.lineTo(x + w, y);
  ctx.closePath();
  ctx.fillStyle = '#fbf1de';
  ctx.fill();
  ctx.stroke();
  // stone grain
  const r = rng(7);
  ctx.strokeStyle = 'rgba(110,80,50,0.25)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 14; i++) {
    const sx = x + 20 + r() * (w - 40);
    const sy = y + 30 + r() * (h - 60);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + (r() - 0.5) * 60, sy + r() * 40);
    ctx.stroke();
  }
  // chisel mark deepening over time
  const n = Math.min(hits + 1, 6);
  ctx.strokeStyle = 'rgba(90,60,40,0.8)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(x + 60, y - 22);
  for (let i = 1; i <= n; i++) ctx.lineTo(x + 60 + i * 38, y - 22 + (i % 2 ? 6 : -4));
  ctx.stroke();
};
