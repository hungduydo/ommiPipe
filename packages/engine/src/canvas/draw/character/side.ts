// Side view (profile facing screen right): torso, kilt and head (nuoikenh#96).
import {rng} from '../../core/rng';
import {D2R, add, dirDeg, mul, rot, v} from '../../core/vec';
import type {V} from '../../core/vec';
import {INK, OUT, capsulePath, rim} from '../palette';
import type {Rig} from '../../rig/rig';
import type {SceneContext} from '../../scene/context';

export const drawTorsoSide = (S: SceneContext, ctx: CanvasRenderingContext2D, r: Rig, skin: CanvasGradient) => {
  const {neck, hip, waist} = r;
  const dc = dirDeg(r.chestAng); // up along the chest
  const pc = dirDeg(r.chestAng + 90); // forward along the chest
  const pw = dirDeg(r.spineAng + 90); // forward along the lower back
  const uw = dirDeg(r.spineAng);
  const pr = rot(v(1, 0), r.rootTilt);
  const ur = rot(v(0, -1), r.rootTilt);
  const P = (base: V, a: V, ka: number, b?: V, kb = 0) => add(add(base, mul(a, ka)), b ? mul(b, kb) : v(0, 0));
  const path = () => {
    ctx.beginPath();
    const s0 = P(neck, pc, 34, dc, -4); // throat
    ctx.moveTo(s0.x, s0.y);
    let c = P(neck, pc, 80, dc, -24);
    let e = P(neck, pc, 94, dc, -112); // front of the chest
    ctx.quadraticCurveTo(c.x, c.y, e.x, e.y);
    c = P(neck, pc, 96, dc, -168);
    e = P(waist, pw, 66, uw, 6); // under the chest into the belly
    ctx.quadraticCurveTo(c.x, c.y, e.x, e.y);
    c = P(hip, pr, 80, ur, 70);
    e = P(hip, pr, 66, ur, 30); // front of the hips
    ctx.quadraticCurveTo(c.x, c.y, e.x, e.y);
    e = P(hip, pr, -82, ur, 30); // seat
    ctx.lineTo(e.x, e.y);
    c = P(waist, pw, -48);
    e = P(neck, pc, -72, dc, -118); // small of the back curving in, up to the shoulder blade
    ctx.quadraticCurveTo(c.x, c.y, e.x, e.y);
    c = P(neck, pc, -80, dc, -24);
    e = P(neck, pc, -36, dc, -2); // back of the neck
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
  ctx.save();
  path();
  ctx.clip();
  // muscle lines: under the chest, belly, shoulder blade
  ctx.strokeStyle = 'rgba(60,25,12,0.45)';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  const seg = (a: V, b: V, c2: V) => {
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(b.x, b.y, c2.x, c2.y);
  };
  ctx.beginPath();
  seg(P(neck, pc, 20, dc, -150), P(neck, pc, 60, dc, -172), P(neck, pc, 94, dc, -150));
  for (let i = 0; i < 3; i++) {
    const a = P(waist, uw, 14 - i * 46);
    seg(P(a, pw, 30), P(a, pw, 48, uw, -8), P(a, pw, 62, uw, -2));
  }
  seg(P(neck, pc, -60, dc, -60), P(neck, pc, -34, dc, -100), P(neck, pc, -50, dc, -150));
  ctx.stroke();
  const rr = rng(11);
  for (let i = 0; i < 18; i++) {
    ctx.fillStyle = `rgba(240,225,200,${0.08 + rr() * 0.12})`;
    ctx.beginPath();
    const d = P(neck, pc, -60 + rr() * 140, dc, -40 - rr() * 260);
    ctx.arc(d.x, d.y, 4 + rr() * 10, 0, Math.PI * 2);
    ctx.fill();
  }
  // usekh collar seen from the side: bands sloping from the back of the neck down to the chest
  const bands = S.ch.collar;
  if (bands.length) {
    const cc = P(neck, dc, 14, pc, -6);
    const a0 = (r.chestAng + 90 - 70) * D2R;
    const a1 = (r.chestAng + 90 + 75) * D2R;
    ctx.lineCap = 'butt';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 16 * bands.length + 10;
    ctx.beginPath();
    ctx.arc(cc.x, cc.y, 40 + 8 * bands.length, a0, a1);
    ctx.stroke();
    bands.forEach((col, i) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = 15;
      ctx.beginPath();
      ctx.arc(cc.x, cc.y, 48 + i * 16, a0 + 0.03, a1 - 0.03);
      ctx.stroke();
    });
    for (let i = 0; i <= 9; i++) {
      const t = a0 + 0.05 + (i / 9) * (a1 - a0 - 0.1);
      ctx.beginPath();
      ctx.arc(cc.x + Math.cos(t) * 132, cc.y + Math.sin(t) * 132, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#e3a92c';
      ctx.fill();
    }
  }
  ctx.restore();
};

export const drawKiltSide = (S: SceneContext, ctx: CanvasRenderingContext2D, r: Rig) => {
  ctx.save();
  ctx.translate(r.hip.x, r.hip.y);
  ctx.rotate(r.rootTilt);
  const sw = r.kiltSway;
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(-86, -44);
    ctx.lineTo(74, -44);
    ctx.lineTo(112 + sw * 0.6, 186);
    ctx.quadraticCurveTo(10 + sw, 206, -104 + sw, 180);
    ctx.closePath();
  };
  path();
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  const g = ctx.createLinearGradient(-110, 0, 110, 0);
  g.addColorStop(0, S.ch.kilt[0]);
  g.addColorStop(1, S.ch.kilt[1]);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.save();
  path();
  ctx.clip();
  ctx.strokeStyle = 'rgba(120,100,70,0.45)';
  ctx.lineWidth = 3;
  for (let i = -4; i <= 5; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 14, -30);
    ctx.lineTo(i * 22 + sw, 220);
    ctx.stroke();
  }
  ctx.restore();
  rim(S, ctx, path, S.light.rimCloth);
  ctx.fillStyle = S.ch.belt;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.rect(-90, -52, 168, 30);
  ctx.fill();
  ctx.stroke();
  // front apron seen edge-on
  ctx.beginPath();
  ctx.moveTo(52, -22);
  ctx.lineTo(76, -22);
  ctx.lineTo(104 + sw * 0.6, 150);
  ctx.lineTo(80 + sw * 0.6, 150);
  ctx.closePath();
  ctx.fillStyle = '#e9dcbf';
  ctx.fill();
  ctx.stroke();
  ctx.restore();
};

export const drawHeadSide = (S: SceneContext, ctx: CanvasRenderingContext2D, r: Rig, f: number, skin: CanvasGradient) => {
  const {head, neck} = r;
  capsulePath(ctx, neck, add(head, rot(v(-18, 64), r.headTilt)), 44, 44);
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  ctx.fillStyle = skin;
  ctx.fill();
  ctx.save();
  ctx.translate(head.x, head.y);
  ctx.rotate(r.headTilt);
  // profile: skull, brow, straight nose, lips, square chin
  const face = () => {
    ctx.beginPath();
    ctx.moveTo(-80, 66);
    ctx.bezierCurveTo(-122, 20, -122, -124, -10, -146);
    ctx.bezierCurveTo(62, -156, 98, -110, 94, -62);
    ctx.quadraticCurveTo(96, -40, 104, -30); // brow ridge
    ctx.quadraticCurveTo(100, -16, 106, -2); // bridge
    ctx.lineTo(130, 32); // nose tip
    ctx.quadraticCurveTo(128, 46, 108, 46);
    ctx.quadraticCurveTo(102, 52, 108, 62); // upper lip
    ctx.quadraticCurveTo(100, 72, 104, 80);
    ctx.quadraticCurveTo(108, 92, 98, 102); // lower lip
    ctx.quadraticCurveTo(106, 120, 88, 134); // chin
    ctx.quadraticCurveTo(40, 144, -10, 112); // jaw line
    ctx.quadraticCurveTo(-44, 92, -80, 66);
    ctx.closePath();
  };
  face();
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  const fg = ctx.createLinearGradient(-110, 0, 130, 0);
  fg.addColorStop(0, '#7a4127');
  fg.addColorStop(0.55, '#b26c41');
  fg.addColorStop(1, '#e2a56c');
  ctx.fillStyle = fg;
  face();
  ctx.fill();
  rim(S, ctx, face);
  // beard along the jaw and chin
  if (S.ch.beard) {
    ctx.save();
    face();
    ctx.clip();
    ctx.beginPath();
    ctx.moveTo(-20, 40);
    ctx.quadraticCurveTo(40, 70, 112, 56);
    ctx.lineTo(120, 150);
    ctx.lineTo(-40, 150);
    ctx.closePath();
    ctx.fillStyle = 'rgba(40,22,14,0.55)';
    ctx.fill();
    const rr = rng(3);
    for (let i = 0; i < 90; i++) {
      ctx.fillStyle = 'rgba(25,12,8,0.5)';
      ctx.fillRect(-10 + rr() * 120, 60 + rr() * 80, 2.5, 4);
    }
    ctx.restore();
    // mustache
    ctx.fillStyle = 'rgba(30,15,10,0.75)';
    ctx.beginPath();
    ctx.moveTo(84, 52);
    ctx.quadraticCurveTo(100, 48, 112, 58);
    ctx.quadraticCurveTo(98, 60, 84, 60);
    ctx.fill();
  }
  ctx.strokeStyle = INK;
  ctx.lineCap = 'round';
  // nostril
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(110, 38, 7, Math.PI * 0.2, Math.PI * 1.1);
  ctx.stroke();
  // eye in profile, with kohl drawn back towards the temple
  const ex = 70;
  const ey = -24;
  if (r.blink) {
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(ex - 22, ey);
    ctx.quadraticCurveTo(ex, ey + 6, ex + 18, ey + 2);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(ex - 20, ey);
    ctx.quadraticCurveTo(ex + 2, ey - 16, ex + 20, ey + 2);
    ctx.quadraticCurveTo(ex + 2, ey + 12, ex - 20, ey);
    ctx.fillStyle = '#fbf6ec';
    ctx.fill();
    ctx.save();
    ctx.clip();
    const ix = ex + 8 + Math.max(-6, Math.min(4, r.look.x * 0.5));
    const iy = ey + r.look.y * 0.6;
    ctx.beginPath();
    ctx.arc(ix, iy, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#4a2a14';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ix + 1, iy, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#0b0705';
    ctx.fill();
    ctx.restore();
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(ex + 22, ey + 2);
    ctx.quadraticCurveTo(ex + 2, ey - 18, ex - 22, ey - 2);
    ctx.lineTo(ex - 46, ey - 4);
    ctx.stroke();
  }
  ctx.lineWidth = 10;
  ctx.beginPath();
  const by = ey - 32 - r.brow * 10;
  ctx.moveTo(ex - 34, by + 4 + (r.brow < 0 ? -4 : 0));
  ctx.quadraticCurveTo(ex, by - 10, ex + 28, by + 6 + (r.brow < 0 ? 8 : 0));
  ctx.stroke();
  // mouth: a gap between the lips, opening with speech
  const m = r.mouth;
  if (m > 0.06) {
    ctx.beginPath();
    ctx.ellipse(100, 74, 10, 3 + m * 11, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#4a1410';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.stroke();
  } else {
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(104, 72);
    ctx.lineTo(86, 74);
    ctx.stroke();
  }
  const ear = () => {
    ctx.beginPath();
    ctx.ellipse(-14, 8, 20, 30, 0.1, 0, Math.PI * 2);
    ctx.lineWidth = OUT;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = '#b06a3e';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(-12, 8, 11, -Math.PI * 0.6, Math.PI * 0.6);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-12, 46, 13, 0, Math.PI * 2);
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#f2b632';
    ctx.stroke();
  };
  if (S.ch.hair === 'short') {
    const hairP = () => {
      ctx.beginPath();
      ctx.moveTo(82, -72);
      ctx.bezierCurveTo(90, -172, -112, -184, -122, -24);
      ctx.quadraticCurveTo(-120, 40, -88, 70);
      ctx.lineTo(-58, 52);
      ctx.quadraticCurveTo(-46, -24, 82, -72);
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
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.moveTo(60 - i * 28, -120 + Math.abs(i - 2) * 6);
      ctx.quadraticCurveTo(-10 - i * 18, -60, -40 - i * 12, 10 + i * 6);
      ctx.stroke();
    }
    ear();
    ctx.restore();
    return;
  }
  // head wrap covering the skull, tail blowing behind
  const wrap = () => {
    ctx.beginPath();
    ctx.moveTo(98, -56);
    ctx.bezierCurveTo(104, -178, -96, -196, -126, -40);
    ctx.quadraticCurveTo(-128, 10, -100, 28);
    ctx.quadraticCurveTo(-36, -36, 98, -56);
    ctx.closePath();
  };
  wrap();
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  const wg = ctx.createLinearGradient(-120, 0, 110, 0);
  wg.addColorStop(0, S.ch.wrap[0]);
  wg.addColorStop(1, S.ch.wrap[1]);
  ctx.fillStyle = wg;
  ctx.fill();
  ctx.strokeStyle = 'rgba(120,100,70,0.5)';
  ctx.lineWidth = 4;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(90 - i * 8, -70 - i * 22);
    ctx.quadraticCurveTo(-10, -96 - i * 22, -110 + i * 6, -34 - i * 26);
    ctx.stroke();
  }
  rim(S, ctx, wrap);
  const tail = (off: number, l: number) => {
    const w1 = Math.sin(f / 6 + off) * 22;
    const w2 = Math.sin(f / 6 + off + 1.4) * 30;
    ctx.beginPath();
    ctx.moveTo(-112, -60);
    ctx.bezierCurveTo(-166, -50 + w1, -186, 20 + w2, -166 - l, 70 + w2);
    ctx.lineTo(-144 - l, 80 + w2);
    ctx.bezierCurveTo(-156, 20 + w1, -146, -30, -106, -36);
    ctx.closePath();
    ctx.lineWidth = OUT;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = S.ch.wrap[0];
    ctx.fill();
  };
  tail(0, 30);
  tail(1.1, 0);
  ear();
  ctx.restore();
};
