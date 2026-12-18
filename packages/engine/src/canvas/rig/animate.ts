// The current actor's pose and rig at frame f: clips sampled, constraints applied, talk gestures,
// blends between actions and overlapping action. Cached on the SceneContext (nuoikenh#95).
import {follow, smooth} from '../core/easing';
import {REST, mixPose, sampleKeys} from '../core/pose';
import type {Pose, PoseField} from '../core/pose';
import {lerp, v} from '../core/vec';
import type {V} from '../core/vec';
import {applyConstraints, solveContact} from './constraints';
import {buildRig} from './rig';
import type {Rig} from './rig';
import {BLEND} from '../scene/constants';
import type {SceneContext} from '../scene/context';
import {clipFor, clipStateAt, impactAt, itemAt, sayAt, travelAt, viewAt} from '../scene/timeline';
import type {Gesture, MotionClip} from '../scene/types';

export const resolvedKeys = (S: SceneContext, clip: MotionClip, travel: number): Pose[] => {
  const ck = `${S.actorIdx}:${clip.id}:${S.view}:${Math.round(travel)}`;
  const hit = S.keyCache.get(ck);
  if (hit) return hit;
  let contact: Pose | undefined;
  const getContact = () => {
    if (!contact) {
      const ck2 = clip.keys.find((k) => k.solve === 'block-contact');
      contact = solveContact(S, {...REST, ...(ck2?.pose ?? {}), travel} as Pose);
    }
    return contact;
  };
  const out = clip.keys.map((k) => {
    let p: Pose;
    if (k.solve === 'block-contact') p = getContact();
    else if (k.relative === 'contact') p = {...getContact(), ...(k.pose ?? {})} as Pose;
    else p = {...REST, ...(k.pose ?? {})} as Pose;
    for (const [fld, d] of Object.entries(k.add ?? {})) p[fld as PoseField] += d as number;
    p.travel = travel;
    return p;
  });
  S.keyCache.set(ck, out);
  return out;
};

export const sampleClip = (S: SceneContext, clip: MotionClip, k: number, travel: number): Pose =>
  sampleKeys(resolvedKeys(S, clip, travel), clip.keys, clip.loop !== false, k);

// talk gesture weight (open/side) following the spoken lines
export const gestureOn = (S: SceneContext, t: number, g: Gesture) => {
  const it = sayAt(S, Math.floor(t));
  return it && (it.gesture ?? 'open') === g && t >= it.s + 12 && t < it.e - 8 ? 1 : 0;
};

// A whole-frame pose depends only on (actor, frame, spec), so it is cached on the context:
// overlapping action in rigAt needs the poses of the previous ~20 frames for every frame.
export const poseAt = (S: SceneContext, f: number): Pose => {
  if (Number.isInteger(f)) {
    const key = `${S.actorIdx}:${f}`;
    const hit = S.poseCache.get(key);
    if (hit) return {...hit};
    const p = computePose(S, f);
    if (S.poseCache.size > 20000) S.poseCache.clear();
    S.poseCache.set(key, p);
    return {...p};
  }
  return computePose(S, f);
};

export const actionPose = (S: SceneContext, f: number): Pose => {
  const prevView = S.view;
  S.view = viewAt(S, f);
  try {
    return actionPoseIn(S, f);
  } finally {
    S.view = prevView;
  }
};

export const actionPoseIn = (S: SceneContext, f: number): Pose => {
  const travel = travelAt(S, f);
  const st = clipStateAt(S, f);
  if (st) return applyConstraints(S, sampleClip(S, st.clip, st.k, travel), st.clip, st.k, f);
  // speaking (or nothing): idle clip + talk gesture overlays, with beats on syllables
  const idle = clipFor(S, {type: 'idle', view: S.view});
  const ik0 = ((f % idle.frames) + idle.frames) % idle.frames / idle.frames;
  const p = sampleClip(S, idle, ik0, travel);
  const say = sayAt(S, f);
  const beat = say && f < say.e - 12 ? Math.max(0, Math.sin(f * 0.58)) : 0;
  if (say) p.head += Math.sin(f / 10) * 3 + Math.sin(f / 23) * 2;
  for (const g of ['open', 'side'] as Gesture[]) {
    const clip = S.motions[`talk-${g}${S.view === 'side' && S.motions[`talk-${g}@side`] ? '@side' : ''}`];
    if (!clip) continue;
    const w = follow((t) => gestureOn(S, t, g), f, 0.16, 0.62);
    if (w < 0.001) continue;
    const gp = sampleClip(S, clip, 0, travel);
    for (const field of clip.overlay ?? []) p[field] = lerp(p[field], gp[field] + beat * (clip.beat?.[field] ?? 0), w);
  }
  return p;
};

export const computePose = (S: SceneContext, f: number): Pose => {
  const p = actionPose(S, f);
  // blend out of the previous action over the first BLEND frames of an item
  const it = itemAt(S, f);
  if (it && f - it.s < BLEND && it.s > 0) {
    const prev = poseAt(S, it.s - 1);
    return mixPose(prev, p, smooth((f - it.s + 1) / (BLEND + 1)));
  }
  return p;
};

export const lookOf = (it: ReturnType<typeof itemAt>): V => {
  const l = it?.look;
  return l === 'block' ? v(10, 6) : l === 'left' ? v(-10, 0) : l === 'right' ? v(10, -1) : v(0, 0);
};

export const rigAt = (S: SceneContext, f: number): Rig => {
  const st = clipStateAt(S, f);
  const p = poseAt(S, f);
  // overlapping action: the head trails the chest, the kilt trails the hips
  const chestSlow = follow((t) => poseAt(S, Math.floor(t)).chest + poseAt(S, Math.floor(t)).spine, f, 0.12, 0.7, 20);
  const rootXSlow = follow((t) => poseAt(S, Math.floor(t)).rootX + poseAt(S, Math.floor(t)).travel, f, 0.08, 0.78, 20);
  p.head += (chestSlow - (p.chest + p.spine)) * 0.9;
  const say = sayAt(S, f);
  const syll = Math.abs(Math.sin(f * 0.58)) * (0.55 + 0.45 * Math.sin(f * 0.19));
  const speaking = !!say && f > say.s + 8 && f < say.e - 12;
  const imp = impactAt(S, f);
  const impactNow = !!imp && imp.k < imp.at + 0.08;
  const clipLook = st?.clip.look;
  const sway = (rootXSlow - (p.rootX + p.travel)) * 1.6 - p.spine * 3;
  return buildRig(S, p, {
    mouth: speaking ? syll : impactNow ? 0.7 : 0,
    blink: f % 91 < 4,
    look: clipLook ? v(clipLook[0], clipLook[1]) : lookOf(itemAt(S, f)),
    brow: st?.clip.brow ?? (say ? Math.max(0, Math.sin(f / 13)) : 0),
    kiltSway: Math.max(-45, Math.min(45, sway)), // cloth trails the hips (clamped so a run does not tear it off)
  }, viewAt(S, f));
};
