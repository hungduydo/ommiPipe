// Hands pinned by IK: clip constraints (hip, oar, sheet, pen) and the block-contact solve (nuoikenh#95).
import {ik} from '../core/ik';
import type {Pose} from '../core/pose';
import {add, angOf, dirDeg, mul, norm180, rot, sub, v} from '../core/vec';
import type {V} from '../core/vec';
import {BONE, NOFACE, buildRig} from './rig';
import type {Rig} from './rig';
import type {SceneContext} from '../scene/context';
import type {MotionClip, View} from '../scene/types';

// Hand placed on a point with IK, converted back to FK angles (used by constraints and the contact solve).
export const armTo = (S: SceneContext, p: Pose, side: 'L' | 'R', target: V, pole: V, wr = 0): Pose => {
  const r = buildRig(S, p, NOFACE);
  const sh = side === 'L' ? r.sL : r.sR;
  const {mid, end} = ik(sh, target, BONE.upper, BONE.fore, pole, 25);
  const down = r.chestAng + 180;
  const uW = angOf(sub(mid, sh));
  const fW = angOf(sub(end, mid));
  const m = S.view === 'side' ? -1 : 1; // far arm is mirrored in side view (see buildRig)
  return side === 'L' ? {...p, shL: m * norm180(uW - down), elL: m * norm180(fW - uW), wrL: wr} : {...p, shR: norm180(uW - down), elR: norm180(fW - uW), wrR: wr};
};

// 'block-contact': solve the right arm once so the mallet head lands on the top face of the block.
export const solveContact = (S: SceneContext, base: Pose): Pose => {
  const r = buildRig(S, base, NOFACE);
  const malletW = 80;
  const bottom = v(S.blockX + 150, 1266);
  const grip = sub(bottom, mul(dirDeg(malletW), 296));
  const handW = malletW + 40;
  const wrist = sub(grip, mul(dirDeg(handW), BONE.hand));
  const {mid} = ik(r.sR, wrist, BONE.upper, BONE.fore, v(0.6, 1), 20);
  const uW = angOf(sub(mid, r.sR));
  const fW = angOf(sub(wrist, mid));
  const down = r.chestAng + 180;
  return {...base, shR: norm180(uW - down), elR: norm180(fW - uW), wrR: norm180(handW - fW), mallet: -40};
};

// Where a held papyrus sheet sits: in front of the chest (further forward in profile).
export const sheetAt = (r: Rig, view: View) => add(r.neck, view === 'side' ? v(150, 195) : v(10, 215));

// Named IK targets that constraints can pin a hand to.
export const constraintTarget = (S: SceneContext, r: Rig, c: NonNullable<MotionClip['constraints']>[number], k: number, f: number): V => {
  const off = v(c.offset?.[0] ?? 0, c.offset?.[1] ?? 0);
  if (c.target === 'hip') return add(add(r.hip, rot(v(0, 0), r.rootTilt)), rot(off, r.rootTilt));
  if (c.target === 'oar') {
    const a = k * Math.PI * 2;
    return add(add(r.neck, v((S.view === 'side' ? 140 : 70) + Math.cos(a) * 80, 250 + Math.sin(a) * 45)), off);
  }
  const sheet = sheetAt(r, S.view);
  if (c.target === 'sheet') return add(sheet, off);
  // pen: moves along the lines of writing, next line every 3 s
  const line = Math.floor(f / 90) % 4;
  const x = ((f % 90) / 90) * 110 - 45;
  return add(add(sheet, v(x * 1.3 + Math.sin(f * 0.9) * 4, -6 + line * 29 + Math.sin(f * 1.3) * 3)), off);
};

export const applyConstraints = (S: SceneContext, p: Pose, clip: MotionClip, k: number, f: number): Pose => {
  for (const c of clip.constraints ?? []) {
    const r = buildRig(S, p, NOFACE);
    const pole = c.limb === 'L' ? (c.target === 'hip' ? v(-1, 0.2) : v(-0.4, 1)) : v(0.6, 1);
    p = armTo(S, p, c.limb, constraintTarget(S, r, c, k, f), pole, c.wrist ?? 0);
  }
  return p;
};
