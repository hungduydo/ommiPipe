// The quarry: cut rock walls and stone blocks (nuoikenh#96).
import {rng} from '../core/rng';
import {groundFill} from './sky';
import {W} from '../scene/constants';
import type {SceneContext} from '../scene/context';
import {drawSky} from './sky';
import type {Environment} from './types';

// Tura limestone quarry: white rock face cut into steps, block seams, quarried blocks scattered around.
export const drawQuarry = (S: SceneContext, ctx: CanvasRenderingContext2D) => {
  const lime = ctx.createLinearGradient(0, 0, W, 0);
  lime.addColorStop(0, '#b9ac93');
  lime.addColorStop(1, '#f3ead8');
  // rock-face steps: each step is a band of rock with a rough top edge
  const steps = [
    {y: 560, h: 260, x0: -40, x1: 1120},
    {y: 760, h: 220, x0: -40, x1: 900},
    {y: 930, h: 220, x0: 160, x1: 1120},
    {y: 1090, h: 200, x0: -40, x1: 760},
  ];
  const r = rng(21);
  for (const st of steps) {
    ctx.beginPath();
    ctx.moveTo(st.x0, st.y + st.h);
    ctx.lineTo(st.x0, st.y + 10);
    for (let x = st.x0; x <= st.x1; x += 60) ctx.lineTo(x, st.y + (r() - 0.5) * 16);
    ctx.lineTo(st.x1, st.y + st.h);
    ctx.closePath();
    ctx.fillStyle = lime;
    ctx.fill();
    ctx.strokeStyle = 'rgba(90,70,50,0.55)';
    ctx.lineWidth = 4;
    ctx.stroke();
    // block seams (where the masons cut)
    ctx.strokeStyle = 'rgba(110,90,65,0.35)';
    ctx.lineWidth = 3;
    for (let y = st.y + 70; y < st.y + st.h; y += 70) {
      ctx.beginPath();
      ctx.moveTo(st.x0, y);
      ctx.lineTo(st.x1, y);
      ctx.stroke();
      for (let x = st.x0 + ((y / 70) % 2) * 60; x < st.x1; x += 140) {
        ctx.beginPath();
        ctx.moveTo(x, y - 70);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
    }
    // shadow under the step edge
    ctx.fillStyle = `rgba(${S.light.pyramid},0.35)`;
    ctx.fillRect(st.x0, st.y + st.h - 18, st.x1 - st.x0, 18);
  }
  // haze tinted by the sunlight
  ctx.fillStyle = `rgba(${S.light.pyramidLit},0.12)`;
  ctx.fillRect(0, 500, W, 800);
  groundFill(S, ctx, 1290);
  // quarried blocks waiting to be shipped
  const blk = (x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = '#efe5d1';
    ctx.strokeStyle = 'rgba(70,50,35,0.8)';
    ctx.lineWidth = 4;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = 'rgba(80,60,40,0.18)';
    ctx.fillRect(x, y, w * 0.35, h);
  };
  blk(60, 1250, 150, 100);
  blk(230, 1270, 120, 80);
  blk(40, 1170, 120, 80);
};

export const quarry: Environment = {
  id: 'quarry',
  drawBack: (ctx, f, S) => {
    drawSky(S, ctx, f);
    drawQuarry(S, ctx);
  },
};
