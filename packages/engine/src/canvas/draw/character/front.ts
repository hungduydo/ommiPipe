// Front view: torso, kilt and head (nuoikenh#96).
import {rng} from '../../core/rng';
import {D2R, add, dirDeg, mul, rot, v} from '../../core/vec';
import type {V} from '../../core/vec';
import {INK, OUT, capsulePath, rim} from '../palette';
import type {Rig} from '../../rig/rig';
import type {SceneContext} from '../../scene/context';

export const drawTorso = (S: SceneContext, ctx: CanvasRenderingContext2D, r: Rig, skin: CanvasGradient) => {
  const {neck, sL, sR, hip, waist} = r;
  const dc = dirDeg(r.chestAng); // chest "up" direction
  const pc = dirDeg(r.chestAng + 90); // rightward along the chest
  const pw = dirDeg(r.spineAng + 90); // rightward along the lower back
  const pr = rot(v(1, 0), r.rootTilt); // rightward along the hips
  const ur = rot(v(0, -1), r.rootTilt);
  const P = (base: V, a: V, ka: number, b?: V, kb = 0) => add(add(base, mul(a, ka)), b ? mul(b, kb) : v(0, 0));
  const path = () => {
    ctx.beginPath();
    const s0 = P(neck, pc, -50, dc, -4);
    ctx.moveTo(s0.x, s0.y);
    let c = P(sL, dc, 40, pc, 10);
    let e = P(sL, pc, -34, dc, -6);
    ctx.quadraticCurveTo(c.x, c.y, e.x, e.y);
    c = P(waist, pw, -116);
    e = P(hip, pr, -92, ur, 30);
    ctx.quadraticCurveTo(c.x, c.y, e.x, e.y);
    e = P(hip, pr, 92, ur, 30);
    ctx.lineTo(e.x, e.y);
    c = P(waist, pw, 116);
    e = P(sR, pc, 34, dc, -6);
    ctx.quadraticCurveTo(c.x, c.y, e.x, e.y);
    c = P(sR, dc, 40, pc, -10);
    e = P(neck, pc, 50, dc, -4);
    ctx.quadraticCurveTo(c.x, c.y, e.x, e.y);
    ctx.closePath();
  };
  path();
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fillStyle = skin;
  ctx.fill();
  rim(S, ctx, path);
  // pecs follow the chest frame, abs follow the lower-back frame
  ctx.save();
  path();
  ctx.clip();
  ctx.strokeStyle = 'rgba(60,25,12,0.45)';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  const chestC = P(neck, dc, -150);
  const seg = (a: V, b: V, c2: V) => {
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(b.x, b.y, c2.x, c2.y);
  };
  ctx.beginPath();
  seg(P(chestC, pc, -105, dc, 10), P(chestC, pc, -55, dc, -40), P(chestC, pc, -6, dc, -4));
  seg(P(chestC, pc, 105, dc, 10), P(chestC, pc, 55, dc, -40), P(chestC, pc, 6, dc, -4));
  const uw = dirDeg(r.spineAng);
  const absTop = P(waist, uw, 10);
  ctx.moveTo(absTop.x, absTop.y);
  const absBot = P(hip, ur, 60);
  ctx.lineTo(absBot.x, absBot.y);
  for (let i = 0; i < 3; i++) {
    const a = P(waist, uw, 10 - i * 48);
    seg(P(a, pw, -45), P(a, pw, -22, uw, -10), P(a, pw, -4, uw, -4));
    seg(P(a, pw, 45), P(a, pw, 22, uw, -10), P(a, pw, 4, uw, -4));
  }
  ctx.stroke();
  const rr = rng(11);
  for (let i = 0; i < 26; i++) {
    ctx.fillStyle = `rgba(240,225,200,${0.08 + rr() * 0.12})`;
    ctx.beginPath();
    const d = P(chestC, pc, -120 + rr() * 240, dc, 40 - rr() * 300);
    ctx.arc(d.x, d.y, 4 + rr() * 10, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  // multicolored usekh collar (distinctly Egyptian)
  const bands = S.ch.collar;
  if (!bands.length) return;
  const cc = add(neck, mul(dirDeg(r.chestAng), 18));
  const cr = (r.chestAng + 90) * D2R;
  ctx.lineCap = 'butt';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 16 * bands.length + 10;
  ctx.beginPath();
  ctx.arc(cc.x, cc.y, 40 + 8 * bands.length, Math.PI * 0.12 + cr, Math.PI * 0.88 + cr);
  ctx.stroke();
  bands.forEach((col, i) => {
    ctx.strokeStyle = col;
    ctx.lineWidth = 15;
    ctx.beginPath();
    ctx.arc(cc.x, cc.y, 48 + i * 16, Math.PI * 0.14 + cr, Math.PI * 0.86 + cr);
    ctx.stroke();
  });
  for (let i = 0; i <= 16; i++) {
    const t = Math.PI * 0.16 + (i / 16) * Math.PI * 0.68 + cr;
    ctx.beginPath();
    ctx.arc(cc.x + Math.cos(t) * 132, cc.y + Math.sin(t) * 132, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#e3a92c';
    ctx.fill();
  }
};

export const drawKilt = (S: SceneContext, ctx: CanvasRenderingContext2D, r: Rig) => {
  ctx.save();
  ctx.translate(r.hip.x, r.hip.y);
  ctx.rotate(r.rootTilt);
  const hip = v(0, 0);
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(hip.x - 98, hip.y - 44);
    ctx.lineTo(hip.x + 98, hip.y - 44);
    ctx.lineTo(hip.x + 150 + r.kiltSway, hip.y + 190);
    ctx.quadraticCurveTo(hip.x + r.kiltSway, hip.y + 215, hip.x - 150 + r.kiltSway, hip.y + 190);
    ctx.closePath();
  };
  path();
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  const g = ctx.createLinearGradient(-150, 0, 150, 0);
  g.addColorStop(0, S.ch.kilt[0]);
  g.addColorStop(1, S.ch.kilt[1]);
  ctx.fillStyle = g;
  ctx.fill();
  // pleats fanning out from the belt
  ctx.save();
  path();
  ctx.clip();
  ctx.strokeStyle = 'rgba(120,100,70,0.45)';
  ctx.lineWidth = 3;
  for (let i = -6; i <= 6; i++) {
    ctx.beginPath();
    ctx.moveTo(hip.x + i * 12, hip.y - 30);
    ctx.lineTo(hip.x + i * 26 + r.kiltSway, hip.y + 220);
    ctx.stroke();
  }
  ctx.restore();
  rim(S, ctx, path, S.light.rimCloth);
  // red belt, front flap
  ctx.fillStyle = S.ch.belt;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.rect(hip.x - 102, hip.y - 52, 204, 30);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(hip.x - 34, hip.y - 22);
  ctx.lineTo(hip.x + 34, hip.y - 22);
  ctx.lineTo(hip.x + 26, hip.y + 150);
  ctx.lineTo(hip.x - 26, hip.y + 150);
  ctx.closePath();
  ctx.fillStyle = '#e9dcbf';
  ctx.fill();
  ctx.stroke();
  ctx.restore();
};

export const drawHead = (S: SceneContext, ctx: CanvasRenderingContext2D, r: Rig, f: number, skin: CanvasGradient) => {
  const {head, neck} = r;
  // neck
  capsulePath(ctx, neck, add(head, rot(v(0, 60), r.headTilt)), 46, 46);
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  ctx.fillStyle = skin;
  ctx.fill();
  ctx.save();
  ctx.translate(head.x, head.y);
  ctx.rotate(r.headTilt);
  // ear + gold earring
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(s * 100, 8, 18, 28, 0, 0, Math.PI * 2);
    ctx.lineWidth = OUT;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = s < 0 ? '#8a4a2a' : '#c98552';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(s * 102, 46, 13, 0, Math.PI * 2);
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#f2b632';
    ctx.stroke();
  }
  // face: oval + square jaw
  const face = () => {
    ctx.beginPath();
    ctx.moveTo(-98, -30);
    ctx.bezierCurveTo(-104, -150, 104, -150, 98, -30);
    ctx.bezierCurveTo(96, 60, 70, 128, 0, 138);
    ctx.bezierCurveTo(-70, 128, -96, 60, -98, -30);
    ctx.closePath();
  };
  face();
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  ctx.save();
  ctx.translate(-head.x, -head.y);
  ctx.fillStyle = skin;
  ctx.restore();
  const fg = ctx.createLinearGradient(-110, 0, 110, 0);
  fg.addColorStop(0, '#7a4127');
  fg.addColorStop(0.5, '#b26c41');
  fg.addColorStop(1, '#e2a56c');
  ctx.fillStyle = fg;
  face();
  ctx.fill();
  rim(S, ctx, face);
  // beard: dark patch + stubble dots
  ctx.save();
  if (!S.ch.beard) ctx.globalAlpha = 0;
  face();
  ctx.clip();
  ctx.beginPath();
  ctx.moveTo(-96, 20);
  ctx.bezierCurveTo(-80, 150, 80, 150, 96, 20);
  ctx.bezierCurveTo(60, 70, 30, 46, 0, 50);
  ctx.bezierCurveTo(-30, 46, -60, 70, -96, 20);
  ctx.fillStyle = 'rgba(40,22,14,0.55)';
  ctx.fill();
  const rr = rng(3);
  for (let i = 0; i < 160; i++) {
    const x = -90 + rr() * 180;
    const y = 30 + rr() * 110;
    ctx.fillStyle = 'rgba(25,12,8,0.5)';
    ctx.fillRect(x, y, 2.5, 4);
  }
  ctx.restore();
  // nose
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-4, -8);
  ctx.quadraticCurveTo(-18, 30, -10, 42);
  ctx.quadraticCurveTo(4, 50, 16, 40);
  ctx.stroke();
  // Egyptian-style lined eyes
  for (const s of [-1, 1]) {
    const ex = s * 42;
    const ey = -24;
    if (r.blink) {
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(ex - 24, ey);
      ctx.quadraticCurveTo(ex, ey + 8, ex + 24, ey);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(ex - 26, ey);
      ctx.quadraticCurveTo(ex, ey - 20, ex + 26, ey);
      ctx.quadraticCurveTo(ex, ey + 15, ex - 26, ey);
      ctx.fillStyle = '#fbf6ec';
      ctx.fill();
      ctx.save();
      ctx.clip();
      const ix = ex + r.look.x;
      const iy = ey + r.look.y;
      ctx.beginPath();
      ctx.arc(ix, iy, 11, 0, Math.PI * 2);
      ctx.fillStyle = '#4a2a14';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(ix, iy, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = '#0b0705';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(ix + 4, iy - 4, 3, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.restore();
      // kohl line extended past the outer eye corner
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(ex - 28, ey);
      ctx.quadraticCurveTo(ex, ey - 22, ex + 28, ey);
      ctx.lineTo(ex + s * 18 + 22 * s, ey - 4);
      ctx.stroke();
    }
    // eyebrows
    ctx.lineWidth = 10;
    ctx.beginPath();
    const by = ey - 34 - r.brow * 10;
    ctx.moveTo(ex - 30, by + (s < 0 ? 8 : 0) - (r.brow < 0 ? s * -6 : 0));
    ctx.quadraticCurveTo(ex, by - 10, ex + 30, by + (s > 0 ? 8 : 0) - (r.brow < 0 ? s * 6 : 0));
    ctx.stroke();
  }
  // mustache + mouth
  const m = r.mouth;
  ctx.fillStyle = 'rgba(30,15,10,0.75)';
  ctx.beginPath();
  ctx.moveTo(-42, 70);
  ctx.quadraticCurveTo(0, 50, 42, 70);
  ctx.quadraticCurveTo(0, 62, -42, 70);
  ctx.fill();
  if (m > 0.06) {
    ctx.beginPath();
    ctx.ellipse(0, 86, 26, 5 + m * 22, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#4a1410';
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = '#f7f0e2';
    ctx.fillRect(-24, 78 - m * 16, 48, 10);
    ctx.beginPath();
    ctx.ellipse(0, 98 + m * 12, 16, 9, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#c4473f';
    ctx.fill();
    ctx.restore();
  } else {
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(-24, 84);
    ctx.quadraticCurveTo(0, 92, 24, 82);
    ctx.stroke();
  }
  if (S.ch.hair === 'short') {
    // short hair (official's wig style): black hair mass hugging the head, no wrap tail
    const hairP = () => {
      ctx.beginPath();
      ctx.moveTo(-104, 10);
      ctx.bezierCurveTo(-120, -170, 120, -170, 104, 10);
      ctx.lineTo(96, 12);
      ctx.bezierCurveTo(90, -60, 40, -88, 0, -86);
      ctx.bezierCurveTo(-40, -88, -90, -60, -96, 12);
      ctx.closePath();
    };
    hairP();
    ctx.lineWidth = OUT * 2;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = S.ch.hairColor;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 3;
    for (let i = -4; i <= 4; i++) {
      ctx.beginPath();
      ctx.moveTo(i * 20, -118 + Math.abs(i) * 6);
      ctx.lineTo(i * 26, -40);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }
  // head wrap + wrap tail blowing in the wind
  const wrap = () => {
    ctx.beginPath();
    ctx.moveTo(-108, -40);
    ctx.bezierCurveTo(-118, -178, 118, -178, 108, -40);
    ctx.quadraticCurveTo(0, -78, -108, -40);
    ctx.closePath();
  };
  wrap();
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  const wg = ctx.createLinearGradient(-110, 0, 110, 0);
  wg.addColorStop(0, S.ch.wrap[0]);
  wg.addColorStop(1, S.ch.wrap[1]);
  ctx.fillStyle = wg;
  ctx.fill();
  ctx.strokeStyle = 'rgba(120,100,70,0.5)';
  ctx.lineWidth = 4;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(-100 + i * 10, -60 - i * 22);
    ctx.quadraticCurveTo(0, -90 - i * 22, 100 - i * 10, -60 - i * 22);
    ctx.stroke();
  }
  rim(S, ctx, wrap);
  const tail = (off: number, l: number) => {
    const w1 = Math.sin(f / 6 + off) * 22;
    const w2 = Math.sin(f / 6 + off + 1.4) * 30;
    ctx.beginPath();
    ctx.moveTo(-96, -70);
    ctx.bezierCurveTo(-150, -60 + w1, -170, 10 + w2, -150 - l, 60 + w2);
    ctx.lineTo(-128 - l, 70 + w2);
    ctx.bezierCurveTo(-140, 10 + w1, -130, -40, -90, -46);
    ctx.closePath();
    ctx.lineWidth = OUT;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = S.ch.wrap[0];
    ctx.fill();
  };
  tail(0, 30);
  tail(1.1, 0);
  ctx.restore();
};
