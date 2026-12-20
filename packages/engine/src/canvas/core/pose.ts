// Poses: the skeleton's fields, the rest pose, mixing and sampling between key poses (nuoikenh#95).
// Pure: no canvas, no state. Which keys a clip resolves to (and their cache) is rig/'s job.
import {EASE, smooth} from './easing';
import {lerp} from './vec';

export type PoseField =
  | 'rootX' | 'rootY' | 'rootTilt' | 'spine' | 'chest' | 'head' | 'clavL' | 'clavR'
  | 'shL' | 'elL' | 'wrL' | 'shR' | 'elR' | 'wrR' | 'mallet'
  | 'fLx' | 'fLy' | 'fRx' | 'fRy' | 'travel';

export type PoseKey = Partial<Record<PoseField, number>>;

// Angles in degrees, positive = clockwise on screen. See references/motions.md for every field.
export type Pose = Record<PoseField, number>;

export const KEYS: PoseField[] = ['rootX', 'rootY', 'rootTilt', 'spine', 'chest', 'head', 'clavL', 'clavR', 'shL', 'elL', 'wrL', 'shR', 'elR', 'wrR', 'mallet', 'fLx', 'fLy', 'fRx', 'fRy', 'travel'];

// Neutral standing pose; every key pose in a clip is written as changes from this.
export const REST: Pose = {rootX: 0, rootY: 0, rootTilt: 0, spine: 0, chest: 0, head: 0, clavL: 0, clavR: 0, shL: 10, elL: -8, wrL: 0, shR: -20, elR: 6, wrR: 32, mallet: -40, fLx: 0, fLy: 0, fRx: 0, fRy: 0, travel: 0};

export const mixPose = (a: Pose, b: Pose, u: number): Pose => {
  const o = {...a};
  for (const k of KEYS) o[k] = lerp(a[k], b[k], u);
  return o;
};

// The pose at cycle position k (0–1) between resolved key poses: each segment eased by its key's ease;
// past the last key, loop back to the first key (when the clip loops), or hold the last one.
export const sampleKeys = (keys: Pose[], times: Array<{t: number; ease?: string}>, loop: boolean, k: number): Pose => {
  const ts = times.map((x) => x.t);
  for (let i = 0; i < ts.length - 1; i++) {
    if (k >= ts[i] && k < ts[i + 1]) {
      const e = EASE[times[i].ease ?? 'inOut'] ?? smooth;
      return mixPose(keys[i], keys[i + 1], e((k - ts[i]) / (ts[i + 1] - ts[i])));
    }
  }
  const last = ts.length - 1;
  if (loop && ts[last] < 1) {
    const e = EASE[times[last].ease ?? 'inOut'] ?? smooth;
    return mixPose(keys[last], keys[0], e((k - ts[last]) / (1 + ts[0] - ts[last])));
  }
  return {...keys[last]};
};
