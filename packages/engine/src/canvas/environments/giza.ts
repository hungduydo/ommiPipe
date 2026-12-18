// Giza: the pyramids across the sand (the default environment) (nuoikenh#96).
import {H, W} from '../scene/constants';
import type {SceneContext} from '../scene/context';
import {drawSky} from './sky';
import type {Environment} from './types';

export const drawGiza = (S: SceneContext, ctx: CanvasRenderingContext2D) => {
  // distant pyramids, with haze
  const pyr = (x: number, base: number, hgt: number, a: number) => {
    ctx.beginPath();
    ctx.moveTo(x - hgt * 0.95, base);
    ctx.lineTo(x, base - hgt);
    ctx.lineTo(x + hgt * 0.95, base);
    ctx.closePath();
    ctx.fillStyle = `rgba(${S.light.pyramid},${a})`;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, base - hgt);
    ctx.lineTo(x + hgt * 0.95, base);
    ctx.lineTo(x + hgt * 0.25, base);
    ctx.closePath();
    ctx.fillStyle = `rgba(${S.light.pyramidLit},${a * 0.35})`;
    ctx.fill();
  };
  pyr(180, 1080, 260, 0.55);
  pyr(560, 1090, 360, 0.7);
  pyr(990, 1085, 200, 0.5);
  // dunes
  const dune = (y: number, amp: number, col: string, ph: number) => {
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= W; x += 20) ctx.lineTo(x, y + Math.sin(x / 260 + ph) * amp);
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.fillStyle = col;
    ctx.fill();
  };
  dune(1080, 18, S.light.dunes[0], 0.5);
  dune(1200, 26, S.light.dunes[1], 2.1);
  const sand = ctx.createLinearGradient(0, 1320, 0, H);
  sand.addColorStop(0, S.bg.sand[0]);
  sand.addColorStop(1, S.bg.sand[1]);
  ctx.beginPath();
  ctx.moveTo(0, 1330);
  for (let x = 0; x <= W; x += 20) ctx.lineTo(x, 1330 + Math.sin(x / 300 + 1) * 14);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fillStyle = sand;
  ctx.fill();
};

export const giza: Environment = {
  id: 'giza',
  drawBack: (ctx, f, S) => {
    drawSky(S, ctx, f);
    drawGiza(S, ctx);
  },
};
