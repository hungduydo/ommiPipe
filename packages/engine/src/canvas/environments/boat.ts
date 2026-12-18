// On a boat on the river; the camera sways with the water (nuoikenh#96).
import {INK} from '../draw/palette';
import {H, W} from '../scene/constants';
import type {SceneContext} from '../scene/context';
import {drawSky} from './sky';
import type {Environment} from './types';

// On the deck of a stone barge: river and far bank behind, large hull side in the foreground, mast on the left,
// limestone block lashed to the deck. The actor stands on the deck (ground ≈ 1640).
export const drawBoat = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  // far bank scrolls slowly left (the boat is moving)
  const drift = -f * 0.8;
  ctx.fillStyle = S.light.dunes[0];
  ctx.fillRect(0, 930, W, 80);
  ctx.fillStyle = `rgba(${S.light.pyramid},0.5)`;
  for (const [px, ph] of [[300, 70], [700, 110]] as Array<[number, number]>) {
    const x = ((px + drift * 0.4) % 1300 + 1300) % 1300 - 110;
    ctx.beginPath();
    ctx.moveTo(x - ph, 940);
    ctx.lineTo(x, 940 - ph);
    ctx.lineTo(x + ph, 940);
    ctx.closePath();
    ctx.fill();
  }
  for (let i = 0; i < 9; i++) {
    const x = ((i * 150 + drift) % 1350 + 1350) % 1350 - 130;
    ctx.strokeStyle = '#3e2c1a';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(x, 960);
    ctx.quadraticCurveTo(x + 8, 900, x, 860);
    ctx.stroke();
    ctx.fillStyle = '#2f5a2a';
    for (const a of [-1, -0.35, 0.35, 1]) {
      ctx.beginPath();
      ctx.ellipse(x + Math.sin(a) * 30, 860 + Math.abs(a) * 8, 34, 8, a, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const water = ctx.createLinearGradient(0, 990, 0, 1650);
  water.addColorStop(0, '#4a8aa5');
  water.addColorStop(1, '#1c4a60');
  ctx.fillStyle = water;
  ctx.fillRect(0, 990, W, 700);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = `rgba(${S.light.glow[0]},0.16)`;
  for (let y = 1000; y < 1600; y += 16) {
    const w2 = 26 + Math.sin(y * 0.25 + f * 0.25) * 18 + (y - 1000) * 0.08;
    ctx.fillRect(S.bg.sun[0] - w2 / 2, y, w2, 5);
  }
  ctx.restore();
  ctx.fillStyle = 'rgba(210,235,245,0.32)';
  for (let i = 0; i < 30; i++) {
    const x = ((i * 191 - f * 3) % 1400 + 1400) % 1400 - 160;
    const y = 1010 + ((i * 53) % 560);
    ctx.fillRect(x, y, 70 + (i % 3) * 40, 4);
  }
  // mast + part of the sail
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.fillStyle = '#6b4226';
  ctx.beginPath();
  ctx.rect(96, 120, 34, 1500);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#efe4c9';
  ctx.beginPath();
  ctx.moveTo(130, 180);
  ctx.quadraticCurveTo(520 + Math.sin(f / 20) * 12, 420, 430, 1180);
  ctx.lineTo(130, 1180);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(120,95,60,0.35)';
  ctx.lineWidth = 3;
  for (let y = 260; y < 1180; y += 90) {
    ctx.beginPath();
    ctx.moveTo(130, y);
    ctx.lineTo(130 + Math.min(330, (y - 160) * 0.45), y);
    ctx.stroke();
  }
  // cargo stone block lashed on deck (right side)
  ctx.fillStyle = '#efe5d1';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.fillRect(820, 1420, 240, 200);
  ctx.strokeRect(820, 1420, 240, 200);
  ctx.fillStyle = 'rgba(80,60,40,0.18)';
  ctx.fillRect(820, 1420, 80, 200);
  ctx.strokeStyle = '#8a6a3a';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(800, 1500);
  ctx.lineTo(1080, 1470);
  ctx.moveTo(800, 1580);
  ctx.lineTo(1080, 1560);
  ctx.stroke();
  // hull side and deck floor
  const hull = ctx.createLinearGradient(0, 1600, 0, H);
  hull.addColorStop(0, '#8a5a32');
  hull.addColorStop(1, '#4e2f18');
  ctx.fillStyle = hull;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(-40, 1610);
  ctx.quadraticCurveTo(540, 1580, 1120, 1610);
  ctx.lineTo(1120, H + 40);
  ctx.lineTo(-40, H + 40);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(30,15,5,0.45)';
  ctx.lineWidth = 4;
  for (let y = 1680; y < H; y += 60) {
    ctx.beginPath();
    ctx.moveTo(-40, y);
    ctx.quadraticCurveTo(540, y - 22, 1120, y);
    ctx.stroke();
  }
};

export const boat: Environment = {
  id: 'boat',
  drawBack: (ctx, f, S) => {
    drawSky(S, ctx, f);
    drawBoat(S, ctx, f);
  },
  sway: (f) => ({x: Math.sin(f / 31) * 4, y: Math.sin(f / 23) * 6}),
};
