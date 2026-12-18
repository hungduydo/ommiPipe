// The river bank: water, reeds and the far shore (nuoikenh#96).
import {clamp01} from '../core/easing';
import {lerp} from '../core/vec';
import {INK} from '../draw/palette';
import {groundFill} from './sky';
import {W} from '../scene/constants';
import type {SceneContext} from '../scene/context';
import {envAt} from '../scene/timeline';
import {drawSky} from './sky';
import type {Environment} from './types';

// Nile riverbank: far bank with palms and a small pyramid, glittering water, a stone barge drifting across.
export const drawRiver = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  ctx.fillStyle = `rgba(${S.light.pyramid},0.55)`;
  ctx.beginPath();
  ctx.moveTo(760, 1010);
  ctx.lineTo(830, 940);
  ctx.lineTo(900, 1010);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = S.light.dunes[0];
  ctx.fillRect(0, 1000, W, 70);
  const palm = (x: number, y: number, s2: number) => {
    ctx.strokeStyle = '#4a3420';
    ctx.lineWidth = 8 * s2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + 10 * s2, y - 60 * s2, x, y - 120 * s2);
    ctx.stroke();
    ctx.fillStyle = '#2f5a2a';
    for (const a of [-0.9, -0.3, 0.3, 0.9, 1.6, -1.6]) {
      ctx.beginPath();
      ctx.ellipse(x + Math.cos(a - Math.PI / 2) * 40 * s2, y - 120 * s2 + Math.sin(a - Math.PI / 2) * 14 * s2, 46 * s2, 10 * s2, a, 0, Math.PI * 2);
      ctx.fill();
    }
  };
  [60, 190, 330, 520, 640, 980].forEach((x, i) => palm(x, 1010, 0.6 + (i % 3) * 0.12));
  const water = ctx.createLinearGradient(0, 1050, 0, 1440);
  water.addColorStop(0, '#3f7f9a');
  water.addColorStop(1, '#1f4f66');
  ctx.fillStyle = water;
  ctx.fillRect(0, 1050, W, 400);
  // sun reflection streak
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = `rgba(${S.light.glow[0]},0.18)`;
  for (let y = 1060; y < 1440; y += 14) {
    const w2 = 30 + Math.sin(y * 0.3 + f * 0.2) * 20 + (y - 1060) * 0.12;
    ctx.fillRect(S.bg.sun[0] - w2 / 2, y, w2, 5);
  }
  ctx.restore();
  // drifting ripples
  ctx.fillStyle = 'rgba(210,235,245,0.35)';
  for (let i = 0; i < 26; i++) {
    const x = ((i * 173 - f * 1.4) % 1300 + 1300) % 1300 - 110;
    const y = 1070 + ((i * 71) % 360);
    ctx.fillRect(x, y, 60 + (i % 3) * 30, 4);
  }
  // stone barge drifts left to right over the whole shot
  const env = envAt(S, f).cur;
  const t = clamp01((f - env.s) / Math.max(1, env.e - env.s));
  const bx = lerp(-260, 1080, t);
  const by = 1250 + Math.sin(f / 12) * 5;
  ctx.save();
  ctx.translate(bx, by);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.fillStyle = '#e9dcc0';
  ctx.beginPath();
  ctx.moveTo(150, -10);
  ctx.lineTo(150, -260);
  ctx.lineTo(300, -40);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#efe5d1';
  ctx.fillRect(60, -90, 130, 80);
  ctx.strokeRect(60, -90, 130, 80);
  for (const rx of [10, 230]) {
    ctx.fillStyle = '#5a3420';
    ctx.beginPath();
    ctx.arc(rx, -40, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(rx - 9, -30, 18, 26);
    ctx.strokeStyle = '#4a2c18';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(rx, -18);
    ctx.lineTo(rx - 40 + Math.sin(f / 8) * 20, 50);
    ctx.stroke();
  }
  ctx.fillStyle = '#7a4b2a';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(-30, 0);
  ctx.lineTo(300, 0);
  ctx.quadraticCurveTo(280, 45, 230, 50);
  ctx.lineTo(20, 50);
  ctx.quadraticCurveTo(-20, 45, -30, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  // near bank where the character stands + reeds
  groundFill(S, ctx, 1430);
  ctx.strokeStyle = '#4f7d33';
  ctx.lineWidth = 7;
  for (let i = 0; i < 16; i++) {
    const x = 860 + i * 16;
    ctx.beginPath();
    ctx.moveTo(x, 1500);
    ctx.quadraticCurveTo(x + 6, 1440, x + 14 + Math.sin(f / 10 + i) * 8, 1390);
    ctx.stroke();
  }
};

export const river: Environment = {
  id: 'river',
  drawBack: (ctx, f, S) => {
    drawSky(S, ctx, f);
    drawRiver(S, ctx, f);
  },
};
