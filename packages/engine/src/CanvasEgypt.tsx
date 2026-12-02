// Thử nghiệm Canvas: nhân vật thợ đá vẽ hoàn toàn bằng Canvas 2D, mỗi frame vẽ lại từ đầu.
// Canvas cho phép thứ SVG làm nặng: đổ bóng theo nguồn sáng, viền sáng ven, hàng trăm hạt bụi,
// tia lửa có vệt, vệt mờ chuyển động của cây vồ.
import React, {useLayoutEffect, useRef} from 'react';
import {AbsoluteFill, Audio, Sequence, spring, staticFile, useCurrentFrame} from 'remotion';
import {loadFont} from '@remotion/google-fonts/BeVietnamPro';

const {fontFamily} = loadFont('normal', {weights: ['600', '800'], subsets: ['vietnamese', 'latin']});

export const CANVAS_DURATION = 330;
const W = 1080;
const H = 1920;
const GROUND = 1760;
const CX = 450;
const TALK_END = 196;
const SWING = 40;
const IMPACT_K = 0.78;

const LINES = [
  {at: 0, text: 'Ngồi xuống đây, lính mới.'},
  {at: 95, text: 'Đá Tura trắng nhất Ai Cập… và cũng cứng đầu nhất.'},
  {at: TALK_END, text: 'Đập đúng thớ đá, nó sẽ tự tách ra.'},
];

/* ------------------------------ tiện ích ------------------------------ */

type V = {x: number; y: number};
const v = (x: number, y: number): V => ({x, y});
const add = (a: V, b: V) => v(a.x + b.x, a.y + b.y);
const sub = (a: V, b: V) => v(a.x - b.x, a.y - b.y);
const mul = (a: V, s: number) => v(a.x * s, a.y * s);
const len = (a: V) => Math.hypot(a.x, a.y);
const rot = (a: V, t: number) => v(a.x * Math.cos(t) - a.y * Math.sin(t), a.x * Math.sin(t) + a.y * Math.cos(t));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpV = (a: V, b: V, t: number) => v(lerp(a.x, b.x, t), lerp(a.y, b.y, t));
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
const smooth = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};
const easeIn = (t: number) => clamp01(t) ** 3;

// số ngẫu nhiên có hạt giống: mỗi lần render ra đúng một kết quả
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// IK 2 khúc: trả về vị trí khuỷu/gối. side chọn phía gập.
// pole: hướng mà khuỷu/gối nên chĩa về (pole vector, như trong các công cụ rig).
// minBend: góc khớp nhỏ nhất (độ), để khuỷu/gối không gập quá mức.
const ik = (root: V, target: V, a: number, b: number, pole: V, minBend = 35): {mid: V; end: V} => {
  const d0 = sub(target, root);
  const minD = Math.sqrt(a * a + b * b - 2 * a * b * Math.cos((minBend * Math.PI) / 180));
  const d = Math.max(minD, Math.min(len(d0), a + b - 0.5));
  const base = Math.atan2(d0.y, d0.x);
  const cosA = (a * a + d * d - b * b) / (2 * a * d);
  const alpha = Math.acos(Math.max(-1, Math.min(1, cosA)));
  const m1 = add(root, v(Math.cos(base + alpha) * a, Math.sin(base + alpha) * a));
  const m2 = add(root, v(Math.cos(base - alpha) * a, Math.sin(base - alpha) * a));
  const dot = (m: V) => (m.x - root.x) * pole.x + (m.y - root.y) * pole.y;
  const mid = dot(m1) >= dot(m2) ? m1 : m2;
  const end = add(root, v(Math.cos(base) * d, Math.sin(base) * d));
  return {mid, end};
};

// Lò xo tất định: mô phỏng lại từ (f - window) tới f, nên frame nào render cũng ra cùng kết quả.
// Dùng cho độ trễ, đà và nảy lại (follow-through, overlapping action).
const follow = (target: (t: number) => number, f: number, k = 0.3, damp = 0.6, window = 30) => {
  let x = target(f - window);
  let vel = 0;
  for (let t = f - window + 1; t <= f; t++) {
    vel = vel * damp + (target(t) - x) * k;
    x += vel;
  }
  return x;
};

// Nội suy theo cung tròn quanh khớp (vai), không theo đường thẳng (nguyên tắc "arcs").
// dir = 1: góc tăng dần; -1: góc giảm dần. bulge: duỗi tay ra thêm ở giữa cú vung.
const arcLerp = (pivot: V, A: V, B: V, t: number, dir: 1 | -1, bulge = 0) => {
  const a0 = Math.atan2(A.y - pivot.y, A.x - pivot.x);
  let a1 = Math.atan2(B.y - pivot.y, B.x - pivot.x);
  if (dir > 0) while (a1 < a0) a1 += Math.PI * 2;
  else while (a1 > a0) a1 -= Math.PI * 2;
  const r = lerp(len(sub(A, pivot)), len(sub(B, pivot)), t) + Math.sin(Math.PI * t) * bulge;
  const ang = lerp(a0, a1, t);
  return add(pivot, v(Math.cos(ang) * r, Math.sin(ang) * r));
};

/* ------------------------------ bảng màu ------------------------------ */

const INK = '#2b1610';
const OUT = 7;
const skinGrad = (ctx: CanvasRenderingContext2D) => {
  const g = ctx.createLinearGradient(CX - 260, 0, CX + 300, 0);
  g.addColorStop(0, '#6e3a22');
  g.addColorStop(0.45, '#a9643c');
  g.addColorStop(1, '#d99a62');
  return g;
};

// vẽ viền sáng ven phía nguồn sáng (bên phải) cho một hình
const rim = (ctx: CanvasRenderingContext2D, path: () => void, color = 'rgba(255,200,130,0.75)', w = 9) => {
  ctx.save();
  path();
  ctx.clip();
  ctx.translate(-8, 3);
  path();
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  ctx.stroke();
  ctx.restore();
};

// khúc chi thon dần từ A (bán kính r1) tới B (bán kính r2)
const capsulePath = (ctx: CanvasRenderingContext2D, A: V, B: V, r1: number, r2: number) => {
  const ang = Math.atan2(B.y - A.y, B.x - A.x);
  ctx.beginPath();
  ctx.arc(A.x, A.y, r1, ang + Math.PI / 2, ang - Math.PI / 2);
  ctx.arc(B.x, B.y, r2, ang - Math.PI / 2, ang + Math.PI / 2);
  ctx.closePath();
};

/* ------------------------------ khung xương (FK + IK) ------------------------------ */
// Dựng theo hướng dẫn rig 2D (drawphics.com/how-to-rig-a-2d-character):
// - xương gốc ở hông, dựng dần ra ngoài: hông → lưng dưới → ngực → cổ → đầu;
//   ngực → xương đòn → cánh tay → cẳng tay → bàn tay → cây vồ (mỗi xương là con của xương trước)
// - FK cho tay và cột sống: tạo dáng bằng góc, nội suy theo góc nên tay tự đi theo cung
// - IK cho chân để bàn chân bám đất; IK chỉ dùng thêm cho tay trái khi chống hông (bàn tay "ghim" vào hông)
// - điểm xoay đặt đúng khớp giải phẫu; góc dương = quay theo chiều kim đồng hồ trên màn hình

const D2R = Math.PI / 180;
const dirDeg = (deg: number) => v(Math.cos(deg * D2R), Math.sin(deg * D2R));
const angOf = (a: V) => Math.atan2(a.y, a.x) / D2R;
const norm180 = (d: number) => {
  let x = d % 360;
  if (x > 180) x -= 360;
  if (x <= -180) x += 360;
  return x;
};

const BONE = {spineLow: 170, chest: 165, neck: 150, clavDrop: 40, clav: 128, upper: 215, fore: 190, hand: 34};

type Pose = {
  rootX: number;
  rootY: number;
  rootTilt: number;
  spine: number; // lưng dưới so với phương thẳng đứng
  chest: number; // ngực so với lưng dưới
  head: number; // đầu so với ngực
  clavL: number; // nâng vai (dương = vai nhô lên)
  clavR: number;
  shL: number; // cánh tay so với hướng "xuống" của ngực
  elL: number; // cẳng tay so với cánh tay
  wrL: number; // bàn tay so với cẳng tay
  shR: number;
  elR: number;
  wrR: number;
  mallet: number; // cán vồ so với bàn tay
};
const KEYS = Object.keys({rootX: 0, rootY: 0, rootTilt: 0, spine: 0, chest: 0, head: 0, clavL: 0, clavR: 0, shL: 0, elL: 0, wrL: 0, shR: 0, elR: 0, wrR: 0, mallet: 0}) as Array<keyof Pose>;
const mixPose = (a: Pose, b: Pose, u: number): Pose => {
  const o = {...a};
  for (const k of KEYS) o[k] = lerp(a[k], b[k], u);
  return o;
};

type Rig = {
  hip: V;
  waist: V;
  neck: V;
  head: V;
  headTilt: number;
  rootTilt: number;
  spineAng: number;
  chestAng: number;
  sL: V;
  eL: V;
  wL: V;
  hL: V;
  handAngL: number;
  sR: V;
  eR: V;
  wR: V;
  hR: V; // tâm nắm tay phải = điểm cầm vồ
  handAngR: number;
  mallet: number; // radian, hướng cán vồ trên màn hình
  hipL: V;
  kneeL: V;
  ankL: V;
  hipR: V;
  kneeR: V;
  ankR: V;
  mouth: number;
  blink: boolean;
  look: V;
  brow: number;
  kiltSway: number;
};

type Face = {mouth: number; blink: boolean; look: V; brow: number; kiltSway: number};

const buildRig = (p: Pose, face: Face): Rig => {
  const hip = v(CX + p.rootX, GROUND - 545 + p.rootY);
  const spineAng = -90 + p.spine;
  const waist = add(hip, mul(dirDeg(spineAng), BONE.spineLow));
  const chestAng = spineAng + p.chest;
  const neck = add(waist, mul(dirDeg(chestAng), BONE.chest));
  const headAng = chestAng + p.head;
  const head = add(neck, mul(dirDeg(headAng), BONE.neck));
  const clavBase = add(neck, mul(dirDeg(chestAng), -BONE.clavDrop));
  const sL = add(clavBase, mul(dirDeg(chestAng - 90 + p.clavL), BONE.clav));
  const sR = add(clavBase, mul(dirDeg(chestAng + 90 - p.clavR), BONE.clav));
  const down = chestAng + 180;
  const uL = down + p.shL;
  const fL = uL + p.elL;
  const hdL = fL + p.wrL;
  const uR = down + p.shR;
  const fR = uR + p.elR;
  const hdR = fR + p.wrR;
  const eL = add(sL, mul(dirDeg(uL), BONE.upper));
  const wL = add(eL, mul(dirDeg(fL), BONE.fore));
  const hL = add(wL, mul(dirDeg(hdL), BONE.hand));
  const eR = add(sR, mul(dirDeg(uR), BONE.upper));
  const wR = add(eR, mul(dirDeg(fR), BONE.fore));
  const hR = add(wR, mul(dirDeg(hdR), BONE.hand));
  const tilt = p.rootTilt * D2R;
  const hipL = add(hip, rot(v(-62, 12), tilt));
  const hipR = add(hip, rot(v(62, 12), tilt));
  const ankL = v(CX - 72, GROUND - 42);
  const ankR = v(CX + 72, GROUND - 42);
  const legL = ik(hipL, ankL, 254, 252, v(-1, 0), 30);
  const legR = ik(hipR, ankR, 254, 252, v(1, 0), 30);
  return {
    hip,
    waist,
    neck,
    head,
    headTilt: (headAng + 90) * D2R,
    rootTilt: tilt,
    spineAng,
    chestAng,
    sL,
    eL,
    wL,
    hL,
    handAngL: hdL * D2R,
    sR,
    eR,
    wR,
    hR,
    handAngR: hdR * D2R,
    mallet: (hdR + p.mallet) * D2R,
    hipL,
    kneeL: legL.mid,
    ankL: legL.end,
    hipR,
    kneeR: legR.mid,
    ankR: legR.end,
    ...face,
  };
};

const NOFACE: Face = {mouth: 0, blink: false, look: v(0, 0), brow: 0, kiltSway: 0};

/* ---- các tư thế khóa (key pose) ---- */

const REST: Pose = {rootX: 0, rootY: 0, rootTilt: 0, spine: 0, chest: 0, head: 0, clavL: 0, clavR: 0, shL: 10, elL: -8, wrL: 0, shR: -20, elR: 6, wrR: 32, mallet: -40};

// Tư thế chạm: giải ngược một lần để đầu vồ đặt đúng lên mặt khối đá, rồi dùng như một key FK.
const CONTACT: Pose = (() => {
  const base: Pose = {...REST, rootX: 20, rootY: 16, rootTilt: -4, spine: 6, chest: 9, head: 6, clavR: -4};
  const r = buildRig(base, NOFACE);
  const malletW = 80;
  const bottom = v(885, 1266);
  const grip = sub(bottom, mul(dirDeg(malletW), 296));
  const handW = malletW + 40;
  const wrist = sub(grip, mul(dirDeg(handW), BONE.hand));
  const {mid} = ik(r.sR, wrist, BONE.upper, BONE.fore, v(0.6, 1), 20);
  const uW = angOf(sub(mid, r.sR));
  const fW = angOf(sub(wrist, mid));
  const down = r.chestAng + 180;
  return {...base, shR: norm180(uW - down), elR: norm180(fW - uW), wrR: norm180(handW - fW), mallet: -40};
})();

const LOW: Pose = {...REST, rootY: 8, rootX: 10, spine: 1, chest: 1, shR: -55, elR: 10, wrR: -10};
const TOP: Pose = {...REST, rootY: -10, rootX: -4, spine: -3, chest: -5, head: -4, clavR: 14, shR: -148, elR: -42, wrR: -40};
const WIND: Pose = {...REST, rootY: -14, rootX: -6, spine: -5, chest: -8, head: -6, clavR: 20, shR: -158, elR: -58, wrR: -58};
const DRAG: Pose = {...REST, rootY: 6, rootX: 6, spine: 2, chest: 3, head: 0, clavR: 8, shR: -112, elR: -40, wrR: -78};
const FOLLOW: Pose = {...CONTACT, rootY: 14, spine: 7, chest: 10, head: 9, wrR: CONTACT.wrR + 8, elR: CONTACT.elR - 4};
const SETTLE: Pose = {...CONTACT, rootY: 10, rootX: 16, spine: 4, chest: 5, head: 3, shR: CONTACT.shR + 6, elR: CONTACT.elR + 6, wrR: CONTACT.wrR - 6};

type Ease = (t: number) => number;
const easeOut: Ease = (t) => 1 - (1 - clamp01(t)) ** 2;
const easeInQ: Ease = (t) => clamp01(t) ** 2;
const easeInOut: Ease = smooth;

// Một nhát vồ: lắng lại → nhấc → nâng cao → lấy đà → kéo (cổ tay đi sau) → chạm → dư chấn
const SWING_KEYS = (first: boolean): Array<[number, Pose, Ease]> => [
  [0, first ? REST : SETTLE, easeOut],
  [0.12, LOW, easeInOut],
  [0.48, TOP, easeOut],
  [0.62, WIND, easeInQ],
  [0.71, DRAG, easeInQ],
  [IMPACT_K, CONTACT, easeOut],
  [0.86, FOLLOW, easeInOut],
  [1, SETTLE, easeInOut],
];

const sampleKeys = (keys: Array<[number, Pose, Ease]>, k: number): Pose => {
  for (let i = 0; i < keys.length - 1; i++) {
    const [t0, p0, e] = keys[i];
    const [t1, p1] = keys[i + 1];
    if (k >= t0 && k < t1) return mixPose(p0, p1, e((k - t0) / (t1 - t0)));
  }
  return keys[keys.length - 1][1];
};

const swingState = (f: number) => {
  const local = f - TALK_END;
  const k = (local % SWING) / SWING;
  return {k, hits: Math.floor(local / SWING)};
};

// Tay trái chống hông: dùng IK (bàn tay ghim vào hông), đổi kết quả ra góc FK để trộn với cử chỉ.
const leftOnHip = (p: Pose): Pose => {
  const r = buildRig(p, NOFACE);
  const target = add(r.hip, rot(v(-112, -30), r.rootTilt));
  const {mid, end} = ik(r.sL, target, BONE.upper, BONE.fore, v(-1, 0.2), 25);
  const down = r.chestAng + 180;
  const uW = angOf(sub(mid, r.sL));
  const fW = angOf(sub(end, mid));
  return {...p, shL: norm180(uW - down), elL: norm180(fW - uW), wrL: 70};
};

const poseAt = (f: number): Pose => {
  let p: Pose;
  if (f < TALK_END) {
    // nói chuyện: thân đung đưa nhẹ, gật đầu, tay trái mở ra rồi đưa sang bên, nhấn theo nhịp chữ
    const beat = f < TALK_END - 12 ? Math.max(0, Math.sin(f * 0.58)) : 0;
    const w1 = follow((t) => (t >= 12 && t < 92 ? 1 : 0), f, 0.16, 0.62);
    const w2 = follow((t) => (t >= 100 && t < TALK_END - 10 ? 1 : 0), f, 0.16, 0.62);
    p = {
      ...REST,
      spine: Math.sin(f / 40) * 2,
      chest: Math.sin(f / 31) * 2 - 2 * w1,
      head: Math.sin(f / 10) * 3 + Math.sin(f / 23) * 2,
      shL: lerp(lerp(10, 18, w1), 38, w2),
      elL: lerp(lerp(-8, 100 + beat * 12, w1), 88 + beat * 10, w2),
      wrL: lerp(0, -20 + beat * 10, Math.max(w1, w2)),
      clavL: 4 * w2,
    };
  } else {
    const {k, hits} = swingState(f);
    p = sampleKeys(SWING_KEYS(hits === 0), k);
  }
  // tay trái chuyển sang chống hông khi bắt đầu làm việc
  const w3 = follow((t) => (t >= TALK_END - 6 ? 1 : 0), f, 0.16, 0.62);
  if (w3 > 0.001) {
    const hipPose = leftOnHip(p);
    p = {...p, shL: lerp(p.shL, hipPose.shL, w3), elL: lerp(p.elL, hipPose.elL, w3), wrL: lerp(p.wrL, hipPose.wrL, w3)};
  }
  return p;
};

const rigAt = (f: number): Rig => {
  const talking = f < TALK_END;
  const p = poseAt(f);
  // độ trễ: đầu đi sau ngực, váy đi sau hông (overlapping action)
  const chestSlow = follow((t) => poseAt(Math.floor(t)).chest + poseAt(Math.floor(t)).spine, f, 0.12, 0.7, 20);
  const rootXSlow = follow((t) => poseAt(Math.floor(t)).rootX, f, 0.08, 0.78, 20);
  p.head += (chestSlow - (p.chest + p.spine)) * 0.9;
  const syll = Math.abs(Math.sin(f * 0.58)) * (0.55 + 0.45 * Math.sin(f * 0.19));
  const speaking = talking && f > 8 && f < TALK_END - 12 && !(f > 80 && f < 98);
  const st = swingState(f);
  const impactNow = !talking && st.k >= IMPACT_K && st.k < IMPACT_K + 0.08;
  return buildRig(p, {
    mouth: speaking ? syll : impactNow ? 0.7 : 0,
    blink: f % 91 < 4,
    look: talking ? v(0, 0) : v(10, 6),
    brow: talking ? Math.max(0, Math.sin(f / 13)) : -1,
    kiltSway: (rootXSlow - p.rootX) * 1.6 - p.spine * 3,
  });
};

/* ------------------------------ nền ------------------------------ */

const drawBackground = (ctx: CanvasRenderingContext2D, f: number) => {
  const sky = ctx.createLinearGradient(0, 0, 0, 1100);
  sky.addColorStop(0, '#3b1d4a');
  sky.addColorStop(0.45, '#c2484b');
  sky.addColorStop(0.8, '#f59b4a');
  sky.addColorStop(1, '#ffd18a');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);
  // mặt trời và quầng sáng
  const sun = v(820, 930);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const glow = ctx.createRadialGradient(sun.x, sun.y, 20, sun.x, sun.y, 620);
  glow.addColorStop(0, 'rgba(255,230,160,0.9)');
  glow.addColorStop(0.25, 'rgba(255,170,80,0.35)');
  glow.addColorStop(1, 'rgba(255,120,60,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  // tia nắng
  for (let i = 0; i < 9; i++) {
    const a = -Math.PI + (i / 8) * Math.PI * 0.95 + Math.sin(f / 90 + i) * 0.03;
    ctx.beginPath();
    ctx.moveTo(sun.x, sun.y);
    ctx.lineTo(sun.x + Math.cos(a - 0.05) * 1600, sun.y + Math.sin(a - 0.05) * 1600);
    ctx.lineTo(sun.x + Math.cos(a + 0.05) * 1600, sun.y + Math.sin(a + 0.05) * 1600);
    ctx.closePath();
    ctx.fillStyle = `rgba(255,200,120,${0.05 + 0.03 * Math.sin(f / 30 + i)})`;
    ctx.fill();
  }
  ctx.restore();
  ctx.beginPath();
  ctx.arc(sun.x, sun.y, 95, 0, Math.PI * 2);
  ctx.fillStyle = '#fff2c8';
  ctx.fill();
  // kim tự tháp xa, có sương
  const pyr = (x: number, base: number, hgt: number, a: number) => {
    ctx.beginPath();
    ctx.moveTo(x - hgt * 0.95, base);
    ctx.lineTo(x, base - hgt);
    ctx.lineTo(x + hgt * 0.95, base);
    ctx.closePath();
    ctx.fillStyle = `rgba(120,60,60,${a})`;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, base - hgt);
    ctx.lineTo(x + hgt * 0.95, base);
    ctx.lineTo(x + hgt * 0.25, base);
    ctx.closePath();
    ctx.fillStyle = `rgba(255,190,120,${a * 0.35})`;
    ctx.fill();
  };
  pyr(180, 1080, 260, 0.55);
  pyr(560, 1090, 360, 0.7);
  pyr(990, 1085, 200, 0.5);
  // cồn cát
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
  dune(1080, 18, '#b8683f', 0.5);
  dune(1200, 26, '#d48a4f', 2.1);
  const sand = ctx.createLinearGradient(0, 1320, 0, H);
  sand.addColorStop(0, '#e6a865');
  sand.addColorStop(1, '#c47a42');
  ctx.beginPath();
  ctx.moveTo(0, 1330);
  for (let x = 0; x <= W; x += 20) ctx.lineTo(x, 1330 + Math.sin(x / 300 + 1) * 14);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fillStyle = sand;
  ctx.fill();
};

const drawBlock = (ctx: CanvasRenderingContext2D, hits: number) => {
  const x = 735;
  const y = 1290;
  const w = 330;
  const h = 470;
  // bóng đổ trên cát (nắng chiếu từ phải sang)
  ctx.fillStyle = 'rgba(80,30,20,0.35)';
  ctx.beginPath();
  ctx.ellipse(x + w * 0.3, y + h, w * 0.75, 30, 0, 0, Math.PI * 2);
  ctx.fill();
  const g = ctx.createLinearGradient(x, 0, x + w, 0);
  g.addColorStop(0, '#b99c78');
  g.addColorStop(1, '#f4e6cc');
  ctx.fillStyle = g;
  ctx.strokeStyle = INK;
  ctx.lineWidth = OUT;
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.fill();
  ctx.stroke();
  // mặt trên
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + 40, y - 46);
  ctx.lineTo(x + w + 40, y - 46);
  ctx.lineTo(x + w, y);
  ctx.closePath();
  ctx.fillStyle = '#fbf1de';
  ctx.fill();
  ctx.stroke();
  // vân đá
  const r = rng(7);
  ctx.strokeStyle = 'rgba(110,80,50,0.25)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 14; i++) {
    const sx = x + 20 + r() * (w - 40);
    const sy = y + 30 + r() * (h - 60);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + (r() - 0.5) * 60, sy + r() * 40);
    ctx.stroke();
  }
  // vết đục sâu dần
  const n = Math.min(hits + 1, 6);
  ctx.strokeStyle = 'rgba(90,60,40,0.8)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(x + 60, y - 22);
  for (let i = 1; i <= n; i++) ctx.lineTo(x + 60 + i * 38, y - 22 + (i % 2 ? 6 : -4));
  ctx.stroke();
};

/* ------------------------------ nhân vật ------------------------------ */

// Đường viền một chi liền mạch đi qua khớp giữa (bo cong ở khớp, có bắp cơ),
// thay cho hai ống ghép lại. prof = bán kính [gốc, bụng khúc trên, khớp, bụng khúc dưới, đầu mút].
const limbPath = (ctx: CanvasRenderingContext2D, A: V, B: V, C: V, prof: [number, number, number, number, number]) => {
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

const ARM: [number, number, number, number, number] = [44, 48, 32, 34, 25];
const LEG: [number, number, number, number, number] = [54, 52, 37, 39, 27];

const strokeOrFill = (ctx: CanvasRenderingContext2D, pass: 'outline' | 'fill', skin: CanvasGradient | string) => {
  if (pass === 'outline') {
    ctx.lineWidth = OUT * 2;
    ctx.strokeStyle = INK;
    ctx.lineJoin = 'round';
    ctx.stroke();
  } else {
    ctx.fillStyle = skin;
    ctx.fill();
  }
};

const drawLeg = (ctx: CanvasRenderingContext2D, hipP: V, knee: V, ank: V, skin: CanvasGradient, pass: 'outline' | 'fill') => {
  limbPath(ctx, hipP, knee, ank, LEG);
  strokeOrFill(ctx, pass, skin);
  // dép
  ctx.beginPath();
  ctx.ellipse(ank.x, ank.y + 26, 58, 20, 0, 0, Math.PI * 2);
  if (pass === 'outline') {
    strokeOrFill(ctx, pass, skin);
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

const drawArm = (ctx: CanvasRenderingContext2D, s: V, e: V, w: V, h: V, handAng: number, skin: CanvasGradient, pass: 'outline' | 'fill', band: boolean) => {
  limbPath(ctx, s, e, w, ARM);
  strokeOrFill(ctx, pass, skin);
  // bàn tay: xương riêng xoay ở cổ tay
  ctx.beginPath();
  ctx.ellipse(h.x, h.y, 36, 30, handAng, 0, Math.PI * 2);
  strokeOrFill(ctx, pass, skin);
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

const drawTorso = (ctx: CanvasRenderingContext2D, r: Rig, skin: CanvasGradient) => {
  const {neck, sL, sR, hip, waist} = r;
  const dc = dirDeg(r.chestAng); // hướng "lên" của ngực
  const pc = dirDeg(r.chestAng + 90); // sang phải theo ngực
  const pw = dirDeg(r.spineAng + 90); // sang phải theo lưng dưới
  const pr = rot(v(1, 0), r.rootTilt); // sang phải theo hông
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
  rim(ctx, path);
  // cơ ngực theo khung ngực, cơ bụng theo khung lưng dưới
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
  // vòng cổ usekh nhiều màu (đặc trưng Ai Cập)
  const bands = ['#1f4e8c', '#e3a92c', '#2aa198', '#c0392b', '#e3a92c'];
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

const drawKilt = (ctx: CanvasRenderingContext2D, r: Rig) => {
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
  g.addColorStop(0, '#cbbd9e');
  g.addColorStop(1, '#fff8e8');
  ctx.fillStyle = g;
  ctx.fill();
  // nếp gấp tỏa ra từ thắt lưng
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
  rim(ctx, path, 'rgba(255,220,170,0.8)');
  // thắt lưng đỏ, vạt trước
  ctx.fillStyle = '#9c2f22';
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

const drawHead = (ctx: CanvasRenderingContext2D, r: Rig, f: number, skin: CanvasGradient) => {
  const {head, neck} = r;
  // cổ
  capsulePath(ctx, neck, add(head, rot(v(0, 60), r.headTilt)), 46, 46);
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  ctx.fillStyle = skin;
  ctx.fill();
  ctx.save();
  ctx.translate(head.x, head.y);
  ctx.rotate(r.headTilt);
  // tai + khuyên vàng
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
  // khuôn mặt: oval + cằm vuông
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
  rim(ctx, face);
  // râu: mảng tối + chấm râu lún phún
  ctx.save();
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
  // mũi
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-4, -8);
  ctx.quadraticCurveTo(-18, 30, -10, 42);
  ctx.quadraticCurveTo(4, 50, 16, 40);
  ctx.stroke();
  // mắt kẻ viền kiểu Ai Cập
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
      // viền kohl kéo dài ra đuôi mắt
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(ex - 28, ey);
      ctx.quadraticCurveTo(ex, ey - 22, ex + 28, ey);
      ctx.lineTo(ex + s * 18 + 22 * s, ey - 4);
      ctx.stroke();
    }
    // lông mày
    ctx.lineWidth = 10;
    ctx.beginPath();
    const by = ey - 34 - r.brow * 10;
    ctx.moveTo(ex - 30, by + (s < 0 ? 8 : 0) - (r.brow < 0 ? s * -6 : 0));
    ctx.quadraticCurveTo(ex, by - 10, ex + 30, by + (s > 0 ? 8 : 0) - (r.brow < 0 ? s * 6 : 0));
    ctx.stroke();
  }
  // ria + miệng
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
  // khăn quấn đầu + đuôi khăn bay trong gió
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
  wg.addColorStop(0, '#b9ab8c');
  wg.addColorStop(1, '#fbf3e0');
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
  rim(ctx, wrap);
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
    ctx.fillStyle = '#d8cbab';
    ctx.fill();
  };
  tail(0, 30);
  tail(1.1, 0);
  ctx.restore();
};

const drawMallet = (ctx: CanvasRenderingContext2D, hand: V, ang: number, alpha = 1) => {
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

const drawCharacter = (ctx: CanvasRenderingContext2D, f: number) => {
  const r = rigAt(f);
  const skin = skinGrad(ctx);
  // bóng đổ dưới chân
  ctx.fillStyle = 'rgba(70,25,15,0.35)';
  ctx.beginPath();
  ctx.ellipse(CX - 60, GROUND + 4, 260, 34, 0, 0, Math.PI * 2);
  ctx.fill();
  // tay trái phía sau thân
  drawArm(ctx, r.sL, r.eL, r.wL, r.hL, r.handAngL, skin, 'outline', true);
  drawArm(ctx, r.sL, r.eL, r.wL, r.hL, r.handAngL, skin, 'fill', true);
  // chân: vẽ viền cả hai trước rồi tô, để không lộ mối nối
  drawLeg(ctx, r.hipL, r.kneeL, r.ankL, skin, 'outline');
  drawLeg(ctx, r.hipR, r.kneeR, r.ankR, skin, 'outline');
  drawLeg(ctx, r.hipL, r.kneeL, r.ankL, skin, 'fill');
  drawLeg(ctx, r.hipR, r.kneeR, r.ankR, skin, 'fill');
  drawTorso(ctx, r, skin);
  drawKilt(ctx, r);
  // thứ tự lớp: khi vồ giơ ra sau đầu thì vẽ tay phải + vồ trước đầu (nằm phía sau)
  const behindHead = r.hR.y < r.head.y + 60;
  const drawRightArm = () => {
    if (f >= TALK_END) {
      const {k} = swingState(f);
      if (k > 0.66 && k < IMPACT_K + 0.04) {
        for (let i = 3; i >= 1; i--) {
          const p = rigAt(f - i * 0.6);
          drawMallet(ctx, p.hR, p.mallet, 0.12 * (4 - i));
        }
      }
    }
    drawMallet(ctx, r.hR, r.mallet);
    drawArm(ctx, r.sR, r.eR, r.wR, r.hR, r.handAngR, skin, 'outline', true);
    drawArm(ctx, r.sR, r.eR, r.wR, r.hR, r.handAngR, skin, 'fill', true);
  };
  if (behindHead) drawRightArm();
  drawHead(ctx, r, f, skin);
  if (!behindHead) drawRightArm();
  return r;
};
/* ------------------------------ hiệu ứng ------------------------------ */

const drawDust = (ctx: CanvasRenderingContext2D, f: number) => {
  const r = rng(42);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 260; i++) {
    const bx = r() * W;
    const by = 700 + r() * 1200;
    const sp = 0.3 + r() * 1.2;
    const size = 1.5 + r() * 4;
    const x = (bx + f * sp * 1.6) % (W + 40) - 20;
    const y = by + Math.sin(f / 25 + i) * 14 - f * sp * 0.3;
    const a = 0.08 + r() * 0.25;
    ctx.fillStyle = `rgba(255,214,160,${a})`;
    ctx.beginPath();
    ctx.arc(x, y, size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
};

const drawImpact = (ctx: CanvasRenderingContext2D, f: number) => {
  if (f < TALK_END) return;
  const {k, hits} = swingState(f);
  if (k < IMPACT_K) return;
  const t = (k - IMPACT_K) / (1 - IMPACT_K); // 0 → 1 sau cú đập
  const f0 = TALK_END + hits * SWING + Math.ceil(SWING * IMPACT_K);
  const r0 = rigAt(f0);
  const head = add(r0.hR, v(Math.cos(r0.mallet) * 280, Math.sin(r0.mallet) * 280));
  const hit = v(head.x, Math.max(1246, head.y + 20));
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // chớp sáng
  const fl = ctx.createRadialGradient(hit.x, hit.y, 0, hit.x, hit.y, 220);
  fl.addColorStop(0, `rgba(255,240,200,${0.9 * (1 - t) ** 2})`);
  fl.addColorStop(1, 'rgba(255,160,60,0)');
  ctx.fillStyle = fl;
  ctx.fillRect(hit.x - 240, hit.y - 240, 480, 480);
  // tia lửa có vệt
  const r = rng(100 + hits);
  for (let i = 0; i < 34; i++) {
    const a = -Math.PI * (0.1 + r() * 0.8);
    const sp = 260 + r() * 520;
    const p = add(hit, v(Math.cos(a) * sp * t, Math.sin(a) * sp * t + 600 * t * t));
    const tail = add(hit, v(Math.cos(a) * sp * Math.max(0, t - 0.08), Math.sin(a) * sp * Math.max(0, t - 0.08) + 600 * Math.max(0, t - 0.08) ** 2));
    ctx.strokeStyle = `rgba(255,${180 + Math.floor(r() * 60)},90,${1 - t})`;
    ctx.lineWidth = 2 + r() * 3;
    ctx.beginPath();
    ctx.moveTo(tail.x, tail.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }
  ctx.restore();
  // vụn đá và bụi bung ra
  const r2 = rng(300 + hits);
  for (let i = 0; i < 14; i++) {
    const a = -Math.PI * (0.05 + r2() * 0.9);
    const sp = 120 + r2() * 260;
    const p = add(hit, v(Math.cos(a) * sp * t, Math.sin(a) * sp * t + 500 * t * t));
    ctx.fillStyle = `rgba(245,232,205,${1 - t})`;
    ctx.strokeStyle = `rgba(60,40,25,${1 - t})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.rect(p.x, p.y, 8 + r2() * 12, 6 + r2() * 10);
    ctx.fill();
    ctx.stroke();
  }
  ctx.fillStyle = `rgba(240,220,190,${0.4 * (1 - t)})`;
  ctx.beginPath();
  ctx.ellipse(hit.x, hit.y - 10, 60 + t * 160, 20 + t * 60, 0, 0, Math.PI * 2);
  ctx.fill();
};

const drawVignette = (ctx: CanvasRenderingContext2D) => {
  const g = ctx.createRadialGradient(W / 2, H * 0.55, H * 0.3, W / 2, H * 0.55, H * 0.75);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(20,5,15,0.55)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
};

const drawFrame = (ctx: CanvasRenderingContext2D, f: number) => {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  // máy quay: đẩy chậm vào + rung khi đập
  const zoom = 1 + f / CANVAS_DURATION * 0.06;
  let sx = 0;
  let sy = 0;
  if (f >= TALK_END) {
    const {k} = swingState(f);
    if (k >= IMPACT_K && k < IMPACT_K + 0.1) {
      sx = Math.sin(f * 11) * 9;
      sy = Math.cos(f * 13) * 6;
    }
  }
  ctx.translate(W / 2 + sx, H * 0.6 + sy);
  ctx.scale(zoom, zoom);
  ctx.translate(-W / 2, -H * 0.6);
  drawBackground(ctx, f);
  drawBlock(ctx, f >= TALK_END ? swingState(f).hits + (swingState(f).k >= IMPACT_K ? 1 : 0) : 0);
  drawCharacter(ctx, f);
  drawImpact(ctx, f);
  drawDust(ctx, f);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  drawVignette(ctx);
};

/* ------------------------------ React ------------------------------ */

const Caption: React.FC<{f: number}> = ({f}) => {
  const cur = [...LINES].reverse().find((l) => f >= l.at)!;
  const s = spring({frame: f - cur.at - 3, fps: 30, config: {damping: 14}});
  return (
    <div style={{position: 'absolute', left: 50, right: 50, top: 120, textAlign: 'center', opacity: s, transform: `translateY(${(1 - s) * -30}px)`}}>
      <span
        style={{
          background: 'rgba(20,8,10,.72)',
          color: '#fff',
          fontSize: 54,
          fontWeight: 800,
          lineHeight: 1.45,
          padding: '8px 22px',
          borderRadius: 16,
          WebkitBoxDecorationBreak: 'clone',
          boxDecorationBreak: 'clone',
        }}
      >
        {cur.text}
      </span>
    </div>
  );
};

export const CanvasEgypt: React.FC = () => {
  const f = useCurrentFrame();
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (ctx) drawFrame(ctx, f);
  }, [f]);
  const impacts: number[] = [];
  for (let t = TALK_END + Math.ceil(SWING * IMPACT_K); t < CANVAS_DURATION; t += SWING) impacts.push(t);
  return (
    <AbsoluteFill style={{fontFamily, background: '#000'}}>
      <canvas ref={ref} width={W} height={H} style={{width: W, height: H}} />
      <Caption f={f} />
      <Audio src={staticFile('wind.wav')} volume={0.5} />
      {impacts.map((t) => (
        <Sequence key={t} from={t} durationInFrames={6}>
          <Audio src={staticFile('chisel.wav')} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
