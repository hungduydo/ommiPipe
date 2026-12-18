// Giza, wide: the plateau from further back (nuoikenh#96).
import {lerp} from '../core/vec';
import {INK} from '../draw/palette';
import {groundFill} from './sky';
import {W} from '../scene/constants';
import type {SceneContext} from '../scene/context';
import {drawSky} from './sky';
import type {Environment} from './types';

// Wide shot of the Giza work site: pyramid under construction fills the center, a haul ramp,
// small teams hauling stone sledges up the ramp. No close-up stone block.
export const drawGizaWide = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  // finished pyramid in the distance
  ctx.fillStyle = `rgba(${S.light.pyramid},0.55)`;
  ctx.beginPath();
  ctx.moveTo(760, 1040);
  ctx.lineTo(930, 860);
  ctx.lineTo(1100, 1040);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = S.light.dunes[0];
  ctx.fillRect(0, 1030, W, 60);
  // pyramid under construction: truncated, stepped body
  const base = 1300;
  const topY = 640;
  const g = ctx.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, '#b08a5a');
  g.addColorStop(1, '#f2d9a8');
  ctx.fillStyle = g;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(-160, base);
  ctx.lineTo(400, topY);
  ctx.lineTo(680, topY);
  ctx.lineTo(1240, base);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = `rgba(${S.light.pyramid},0.35)`;
  ctx.beginPath();
  ctx.moveTo(-160, base);
  ctx.lineTo(400, topY);
  ctx.lineTo(470, topY);
  ctx.lineTo(120, base);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(90,60,30,0.35)';
  ctx.lineWidth = 3;
  for (let y = topY + 40; y < base; y += 40) {
    const k = (y - topY) / (base - topY);
    ctx.beginPath();
    ctx.moveTo(400 - k * 560, y);
    ctx.lineTo(680 + k * 560, y);
    ctx.stroke();
  }
  // haul ramp running diagonally up the pyramid body
  ctx.fillStyle = '#9c7444';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(-60, 1330);
  ctx.lineTo(120, 1330);
  ctx.lineTo(560, 760);
  ctx.lineTo(500, 760);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // teams hauling stone sledges up the ramp
  for (let gi = 0; gi < 3; gi++) {
    const t = ((f / 600 + gi / 3) % 1 + 1) % 1;
    const x = lerp(60, 480, t);
    const y = lerp(1300, 800, t);
    ctx.fillStyle = '#efe5d1';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    ctx.fillRect(x - 26, y - 34, 40, 30);
    ctx.strokeRect(x - 26, y - 34, 40, 30);
    ctx.strokeStyle = '#5b3b1e';
    ctx.beginPath();
    ctx.moveTo(x + 14, y - 20);
    ctx.lineTo(x + 80, y - 100);
    ctx.stroke();
    for (let m = 0; m < 4; m++) {
      const mx = x + 28 + m * 15;
      const my = y - 40 - m * 18;
      const step = Math.sin(f / 5 + m + gi) * 3;
      ctx.fillStyle = '#5a2e1a';
      ctx.beginPath();
      ctx.arc(mx, my - 22, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(mx - 3, my - 17, 6, 12);
      ctx.fillStyle = '#efe7d4';
      ctx.fillRect(mx - 4, my - 7, 8, 5);
      ctx.strokeStyle = '#5a2e1a';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(mx - 2, my - 2);
      ctx.lineTo(mx - 4 + step, my + 8);
      ctx.moveTo(mx + 2, my - 2);
      ctx.lineTo(mx + 4 - step, my + 8);
      ctx.stroke();
    }
  }
  groundFill(S, ctx, 1320);
  // blocks waiting at the foot of the ramp
  ctx.fillStyle = '#efe5d1';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 4;
  for (const [bx, by] of [[760, 1380], [860, 1400], [800, 1340]] as Array<[number, number]>) {
    ctx.fillRect(bx, by, 90, 60);
    ctx.strokeRect(bx, by, 90, 60);
  }
};

export const gizaWide: Environment = {
  id: 'giza-wide',
  drawBack: (ctx, f, S) => {
    drawSky(S, ctx, f);
    drawGizaWide(S, ctx, f);
  },
};
