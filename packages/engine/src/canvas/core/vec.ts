// 2D vector math and angles for the Canvas engine. Pure: no canvas, no state (nuoikenh#95).
// Angles in degrees unless named otherwise; positive = clockwise on screen (y points down).
export type V = {x: number; y: number};

export const v = (x: number, y: number): V => ({x, y});

export const add = (a: V, b: V) => v(a.x + b.x, a.y + b.y);

export const sub = (a: V, b: V) => v(a.x - b.x, a.y - b.y);

export const mul = (a: V, s: number) => v(a.x * s, a.y * s);

export const len = (a: V) => Math.hypot(a.x, a.y);

export const rot = (a: V, t: number) => v(a.x * Math.cos(t) - a.y * Math.sin(t), a.x * Math.sin(t) + a.y * Math.cos(t));

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export const lerpV = (a: V, b: V, t: number) => v(lerp(a.x, b.x, t), lerp(a.y, b.y, t));

export const D2R = Math.PI / 180;

export const dirDeg = (deg: number) => v(Math.cos(deg * D2R), Math.sin(deg * D2R));

export const angOf = (a: V) => Math.atan2(a.y, a.x) / D2R;

export const norm180 = (d: number) => {
  let x = d % 360;
  if (x > 180) x -= 360;
  if (x <= -180) x += 360;
  return x;
};

// Interpolate along an arc around the joint (shoulder), not a straight line (the "arcs" principle).
// dir = 1: angle increases; -1: angle decreases. bulge: extend the arm further mid-swing.
export const arcLerp = (pivot: V, A: V, B: V, t: number, dir: 1 | -1, bulge = 0) => {
  const a0 = Math.atan2(A.y - pivot.y, A.x - pivot.x);
  let a1 = Math.atan2(B.y - pivot.y, B.x - pivot.x);
  if (dir > 0) while (a1 < a0) a1 += Math.PI * 2;
  else while (a1 > a0) a1 -= Math.PI * 2;
  const r = lerp(len(sub(A, pivot)), len(sub(B, pivot)), t) + Math.sin(Math.PI * t) * bulge;
  const ang = lerp(a0, a1, t);
  return add(pivot, v(Math.cos(ang) * r, Math.sin(ang) * r));
};
