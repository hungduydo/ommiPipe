// The skeleton: bones, FK for spine and arms, IK for the legs (nuoikenh#95).
// Built following a 2D rigging guide (drawphics.com/how-to-rig-a-2d-character):
// - root bone at the hips, built outward: hips → lower back → chest → neck → head;
//   chest → clavicle → upper arm → forearm → hand → mallet (each bone is a child of the previous one)
// - FK for arms and spine: pose by angles, interpolate angles so the arm naturally follows an arc
// - IK for legs so feet stay planted; IK is only also used for the left arm on the hip (hand "pinned" to the hip)
// - pivots sit at the anatomical joints; positive angle = clockwise on screen
import {ik} from '../core/ik';
import type {Pose} from '../core/pose';
import {D2R, add, dirDeg, mul, rot, v} from '../core/vec';
import type {V} from '../core/vec';
import {GROUND} from '../scene/constants';
import type {SceneContext} from '../scene/context';
import type {View} from '../scene/types';

export const SIDE_STANCE = 22; // side view: far foot this far ahead of the hips, near foot this far behind

export const BONE = {spineLow: 170, chest: 165, neck: 150, clavDrop: 40, clav: 128, upper: 215, fore: 190, hand: 34};

export type Rig = {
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
  hR: V; // center of right fist = mallet grip point
  handAngR: number;
  mallet: number; // radians, mallet handle direction on screen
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

export type Face = {mouth: number; blink: boolean; look: V; brow: number; kiltSway: number};

// Side view (profile facing screen right): the character's right side is nearest the camera.
// Both shoulders and both hips sit almost on top of each other; the left (far) arm is mirrored so that
// for BOTH arms the same sign means "forward": shL positive = forward, shR negative = forward
// (front-view clips such as wave/point/jump therefore still read correctly in profile).
export const buildRig = (S: SceneContext, p: Pose, face: Face, view: View = S.view): Rig => {
  const side = view === 'side';
  const hip = v(S.cx + p.travel + p.rootX, GROUND - 545 + p.rootY);
  const spineAng = -90 + p.spine;
  const waist = add(hip, mul(dirDeg(spineAng), BONE.spineLow));
  const chestAng = spineAng + p.chest;
  const neck = add(waist, mul(dirDeg(chestAng), BONE.chest));
  const headAng = chestAng + p.head;
  const head = add(neck, mul(dirDeg(headAng), BONE.neck));
  const clavBase = add(neck, mul(dirDeg(chestAng), -BONE.clavDrop));
  const fwd = dirDeg(chestAng + 90);
  const upC = dirDeg(chestAng);
  const sL = side
    ? add(add(clavBase, mul(fwd, 10)), mul(upC, 6 + p.clavL * 1.5))
    : add(clavBase, mul(dirDeg(chestAng - 90 + p.clavL), BONE.clav));
  const sR = side
    ? add(add(clavBase, mul(fwd, -6)), mul(upC, -4 + p.clavR * 1.5))
    : add(clavBase, mul(dirDeg(chestAng + 90 - p.clavR), BONE.clav));
  const down = chestAng + 180;
  const mir = side ? -1 : 1; // far arm mirrored in side view
  const uL = down + mir * p.shL;
  const fL = uL + mir * p.elL;
  const hdL = fL + mir * p.wrL;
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
  const hipL = add(hip, rot(side ? v(4, 8) : v(-62, 12), tilt));
  const hipR = add(hip, rot(side ? v(-4, 14) : v(62, 12), tilt));
  // feet: planted at the stance position unless the motion moves them (fLx/fLy = offset / lift).
  // Front: feet apart (±72). Side: far foot slightly ahead, near foot slightly behind; knees bend forward.
  const ankL = v(S.cx + p.travel + (side ? SIDE_STANCE : -72) + p.fLx, GROUND - 42 - p.fLy);
  const ankR = v(S.cx + p.travel + (side ? -SIDE_STANCE : 72) + p.fRx, GROUND - 42 - p.fRy);
  const legL = ik(hipL, ankL, 254, 252, side ? v(1, 0) : v(-1, 0), 30);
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

export const NOFACE: Face = {mouth: 0, blink: false, look: v(0, 0), brow: 0, kiltSway: 0};
