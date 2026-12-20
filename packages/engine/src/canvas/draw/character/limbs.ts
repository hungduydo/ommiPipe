// Arms and legs: one continuous outline per limb, front and side (nuoikenh#96).
import {add, len, lerp, lerpV, mul, sub, v} from '../../core/vec';
import type {V} from '../../core/vec';
import {INK, OUT} from '../palette';
import type {SceneContext} from '../../scene/context';

// A single continuous limb outline through the middle joint (rounded at the joint, with muscle bulge),
// instead of two joined tubes. prof = radii [root, upper belly, joint, lower belly, tip].
export const limbPath = (ctx: CanvasRenderingContext2D, A: V, B: V, C: V, prof: [number, number, number, number, number]) => {
  const q1 = lerpV(A, B, 0.8);
  const q2 = lerpV(B, C, 0.2);
  const pts: V[] = [];
  const N = 12;
  for (let i = 0; i <= N; i++) pts.push(lerpV(A, q1, i / N));
  for (let i = 1; i <= 8; i++) {
    const t = i / 8;
    pts.push(add(add(mul(q1, (1 - t) ** 2), mul(B, 2 * (1 - t) * t)), mul(q2, t * t)));
  }
  for (let i = 1; i <= N; i++) pts.push(lerpV(q2, C, i / N));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + len(sub(pts[i], pts[i - 1])));
  const total = cum[cum.length - 1];
  const la = len(sub(B, A));
  const js = la / (la + len(sub(C, B)));
  const [r0, r1, r2, r3, r4] = prof;
  const radius = (s: number) => {
    if (s < js) {
      const u = s / js;
      return lerp(r0, r2, u) + (r1 - (r0 + r2) / 2) * Math.sin(Math.PI * u) ** 1.5;
    }
    const u = (s - js) / (1 - js);
    return lerp(r2, r4, u) + (r3 - (r2 + r4) / 2) * Math.sin(Math.PI * u) ** 1.5;
  };
  const left: V[] = [];
  const right: V[] = [];
  const normals: V[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const t = sub(b, a);
    const l = len(t) || 1;
    const n = v(-t.y / l, t.x / l);
    const r = radius(cum[i] / total);
    normals.push(n);
    left.push(add(pts[i], mul(n, r)));
    right.push(sub(pts[i], mul(n, r)));
  }
  const nE = normals[normals.length - 1];
  const nS = normals[0];
  const aE = Math.atan2(nE.y, nE.x);
  const aS = Math.atan2(nS.y, nS.x);
  ctx.beginPath();
  ctx.moveTo(left[0].x, left[0].y);
  for (const p of left) ctx.lineTo(p.x, p.y);
  ctx.arc(C.x, C.y, r4, aE, aE - Math.PI, true);
  for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
  ctx.arc(A.x, A.y, r0, aS + Math.PI, aS, true);
  ctx.closePath();
};

export const ARM: [number, number, number, number, number] = [44, 48, 32, 34, 25];

export const LEG: [number, number, number, number, number] = [54, 52, 37, 39, 27];

// far limbs in side view are drawn a little darker (S.farShade) so near and far read apart
export const strokeOrFill = (S: SceneContext, ctx: CanvasRenderingContext2D, pass: 'outline' | 'fill', skin: CanvasGradient | string) => {
  if (pass === 'outline') {
    ctx.lineWidth = OUT * 2;
    ctx.strokeStyle = INK;
    ctx.lineJoin = 'round';
    ctx.stroke();
  } else {
    ctx.fillStyle = skin;
    ctx.fill();
    if (S.farShade > 0) {
      ctx.fillStyle = `rgba(40,14,4,${S.farShade})`;
      ctx.fill();
    }
  }
};

export const drawLeg = (S: SceneContext, ctx: CanvasRenderingContext2D, hipP: V, knee: V, ank: V, skin: CanvasGradient, pass: 'outline' | 'fill', side = false) => {
  limbPath(ctx, hipP, knee, ank, LEG);
  strokeOrFill(S, ctx, pass, skin);
  if (side) {
    // profile foot: heel under the ankle, toes pointing forward, sandal sole underneath
    const foot = () => {
      ctx.beginPath();
      ctx.moveTo(ank.x - 34, ank.y + 4);
      ctx.quadraticCurveTo(ank.x - 40, ank.y + 40, ank.x - 20, ank.y + 42);
      ctx.lineTo(ank.x + 78, ank.y + 42);
      ctx.quadraticCurveTo(ank.x + 92, ank.y + 26, ank.x + 60, ank.y + 16);
      ctx.quadraticCurveTo(ank.x + 20, ank.y + 6, ank.x + 18, ank.y - 10);
      ctx.closePath();
    };
    foot();
    strokeOrFill(S, ctx, pass, skin);
    if (pass === 'fill') {
      ctx.fillStyle = '#6b3f22';
      ctx.strokeStyle = '#3b2012';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.roundRect(ank.x - 40, ank.y + 34, 126, 14, 7);
      ctx.fill();
      ctx.stroke();
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(ank.x + 40, ank.y + 36);
      ctx.lineTo(ank.x + 10, ank.y + 4);
      ctx.stroke();
    }
    return;
  }
  // sandals
  ctx.beginPath();
  ctx.ellipse(ank.x, ank.y + 26, 58, 20, 0, 0, Math.PI * 2);
  if (pass === 'outline') {
    strokeOrFill(S, ctx, pass, skin);
  } else {
    ctx.fillStyle = '#6b3f22';
    ctx.fill();
    ctx.strokeStyle = '#3b2012';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(ank.x - 30, ank.y + 18);
    ctx.lineTo(ank.x, ank.y - 6);
    ctx.lineTo(ank.x + 30, ank.y + 18);
    ctx.stroke();
  }
};

export const drawArm = (S: SceneContext, ctx: CanvasRenderingContext2D, s: V, e: V, w: V, h: V, handAng: number, skin: CanvasGradient, pass: 'outline' | 'fill', band: boolean) => {
  limbPath(ctx, s, e, w, ARM);
  strokeOrFill(S, ctx, pass, skin);
  // hand: its own bone, rotating at the wrist
  ctx.beginPath();
  ctx.ellipse(h.x, h.y, 36, 30, handAng, 0, Math.PI * 2);
  strokeOrFill(S, ctx, pass, skin);
  if (pass === 'fill') {
    ctx.strokeStyle = 'rgba(43,22,16,0.8)';
    ctx.lineWidth = 4;
    for (let i = -1; i <= 1; i++) {
      const a = handAng + i * 0.45;
      ctx.beginPath();
      ctx.arc(h.x + Math.cos(a) * 14, h.y + Math.sin(a) * 14, 14, a - 0.9, a + 0.9);
      ctx.stroke();
    }
    if (band) {
      const bandAt = (p: V, q: V, t: number, r: number, col: string) => {
        const c = lerpV(p, q, t);
        const a = Math.atan2(q.y - p.y, q.x - p.x) + Math.PI / 2;
        ctx.strokeStyle = col;
        ctx.lineWidth = 14;
        ctx.beginPath();
        ctx.moveTo(c.x + Math.cos(a) * r, c.y + Math.sin(a) * r);
        ctx.lineTo(c.x - Math.cos(a) * r, c.y - Math.sin(a) * r);
        ctx.stroke();
      };
      bandAt(s, e, 0.3, 47, '#e3a92c');
      bandAt(e, w, 0.85, 27, '#5b3216');
    }
  }
};
