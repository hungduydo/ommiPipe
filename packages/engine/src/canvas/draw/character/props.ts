// Hand props: mallet, papyrus, oar and the scroll held while reading (nuoikenh#96).
import {rng} from '../../core/rng';
import {add, len, lerpV, mul, sub, v} from '../../core/vec';
import type {V} from '../../core/vec';
import {INK, OUT} from '../palette';
import {sheetAt} from '../../rig/constraints';
import type {Rig} from '../../rig/rig';
import type {View} from '../../scene/types';

export const drawMallet = (ctx: CanvasRenderingContext2D, hand: V, ang: number, alpha = 1) => {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(hand.x, hand.y);
  ctx.rotate(ang);
  ctx.lineWidth = OUT;
  ctx.strokeStyle = INK;
  ctx.fillStyle = '#8a5a32';
  ctx.beginPath();
  ctx.roundRect(-30, -11, 260, 22, 10);
  ctx.fill();
  ctx.stroke();
  const hg = ctx.createLinearGradient(0, -50, 0, 50);
  hg.addColorStop(0, '#a26a3c');
  hg.addColorStop(1, '#5e3a1e');
  ctx.fillStyle = hg;
  ctx.beginPath();
  ctx.roundRect(200, -52, 96, 104, 16);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(40,20,10,0.45)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(212, -38 + i * 24);
    ctx.quadraticCurveTo(248, -30 + i * 24, 284, -40 + i * 24);
    ctx.stroke();
  }
  ctx.restore();
};

// papyrus scroll: sheet spread between two rollers, with lines of text being written progressively
export const drawPapyrus = (ctx: CanvasRenderingContext2D, r: Rig, f: number, view: View = 'front') => {
  const c = sheetAt(r, view);
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.rotate(-0.06);
  ctx.scale(1.3, 1.3);
  ctx.fillStyle = '#e9d9a8';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.rect(-95, -62, 190, 110);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(80,50,20,0.25)';
  ctx.lineWidth = 2;
  for (let x = -85; x < 95; x += 12) {
    ctx.beginPath();
    ctx.moveTo(x, -60);
    ctx.lineTo(x, 46);
    ctx.stroke();
  }
  // handwriting: lines appear progressively as writing proceeds
  const done = f / 90;
  ctx.strokeStyle = 'rgba(30,20,10,0.85)';
  ctx.lineWidth = 3;
  const rr = rng(5);
  for (let line = 0; line < 4; line++) {
    const fill = Math.max(0, Math.min(1, done - Math.floor(done / 4) * 4 - line));
    if (fill <= 0) continue;
    let x = -80;
    while (x < -80 + 160 * fill) {
      const w2 = 6 + rr() * 10;
      ctx.beginPath();
      ctx.moveTo(x, -38 + line * 22);
      ctx.lineTo(x + w2 * 0.5, -46 + line * 22 + rr() * 6);
      ctx.lineTo(x + w2, -38 + line * 22);
      ctx.stroke();
      x += w2 + 4;
    }
  }
  for (const sx of [-1, 1]) {
    ctx.fillStyle = '#d6c08a';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.roundRect(sx * 95 - 14, -72, 28, 130, 12);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
  // reed pen in the right hand
  ctx.strokeStyle = '#7a5a2a';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(r.hR.x, r.hR.y);
  ctx.lineTo(r.hR.x + 40, r.hR.y - 70);
  ctx.stroke();
};

// oar: shaft in both hands, resting on the right oarlock, blade pointing down into the water
export const drawOar = (ctx: CanvasRenderingContext2D, r: Rig) => {
  const grip = lerpV(r.hL, r.hR, 0.5);
  const lock = add(r.hip, v(150, 40));
  const d = sub(lock, grip);
  const l = len(d) || 1;
  const dir = mul(d, 1 / l);
  const blade = add(lock, mul(dir, 520));
  ctx.strokeStyle = INK;
  ctx.lineWidth = 22;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(grip.x - dir.x * 60, grip.y - dir.y * 60);
  ctx.lineTo(blade.x, blade.y);
  ctx.stroke();
  ctx.strokeStyle = '#8a5a32';
  ctx.lineWidth = 12;
  ctx.stroke();
  ctx.save();
  ctx.translate(blade.x, blade.y);
  ctx.rotate(Math.atan2(dir.y, dir.x));
  ctx.fillStyle = '#7a4b2a';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.ellipse(40, 0, 70, 24, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  ctx.lineCap = 'butt';
};

// not writing: scroll rolled up, held in the left hand
export const drawScroll = (ctx: CanvasRenderingContext2D, r: Rig) => {
  ctx.save();
  ctx.translate(r.hL.x, r.hL.y);
  ctx.rotate(r.handAngL + Math.PI / 2);
  ctx.fillStyle = '#e2cf98';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.roundRect(-22, -95, 44, 190, 18);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(90,60,25,0.5)';
  ctx.lineWidth = 3;
  for (const y of [-60, 0, 60]) {
    ctx.beginPath();
    ctx.moveTo(-20, y);
    ctx.lineTo(20, y);
    ctx.stroke();
  }
  ctx.restore();
};
