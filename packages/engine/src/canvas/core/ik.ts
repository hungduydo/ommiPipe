// Two-bone inverse kinematics (nuoikenh#95). Pure: no canvas, no state.
import {add, len, sub, v} from './vec';
import type {V} from './vec';

// 2-bone IK: returns the elbow/knee position. side picks the bend direction.
// pole: direction the elbow/knee should point toward (pole vector, as in rigging tools).
// minBend: minimum joint angle (degrees), so the elbow/knee doesn't over-fold.
export const ik = (root: V, target: V, a: number, b: number, pole: V, minBend = 35): {mid: V; end: V} => {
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
