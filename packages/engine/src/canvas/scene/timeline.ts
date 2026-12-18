// What happens at frame f: the timeline item, motion clip, view, impacts, travel, caption and shot (nuoikenh#95).
import {XFADE} from './constants';
import type {SceneContext} from './context';
import type {View} from './types';

export const itemAt = (S: SceneContext, f: number) => S.items.find((it) => f >= it.s && f < it.e);

export const sayAt = (S: SceneContext, f: number) => {
  const it = itemAt(S, f);
  return it && it.type === 'say' ? it : undefined;
};

export const clipOf = (S: SceneContext, id: string) => {
  const c = S.motions[id];
  if (!c) throw new Error(`Motion "${id}" is not loaded (public/library/motions/${id}.json)`);
  return c;
};

// The clip a timeline item plays, in the item's view (side variant when there is one).
export const clipFor = (S: SceneContext, it: {type: string; view?: View}) => {
  const side = it.view === 'side' ? S.motions[`${it.type}@side`] : undefined;
  return side ?? clipOf(S, it.type);
};

// View at frame f: the active item's view, else the actor's view, else front.
export const viewAt = (S: SceneContext, f: number): View => itemAt(S, f)?.view ?? S.actorView ?? 'front';

// Which motion clip plays at frame f, and where in its cycle.
export const clipStateAt = (S: SceneContext, f: number) => {
  const it = itemAt(S, f);
  if (!it || it.type === 'say') return undefined;
  const clip = clipFor(S, it);
  const local = f - it.s + S.phase;
  const k = clip.loop === false ? Math.min(0.9999, local / clip.frames) : (((local % clip.frames) + clip.frames) % clip.frames) / clip.frames;
  return {clip, k, cycle: Math.floor(local / clip.frames), start: it.s, item: it};
};

// Frames at which an 'impact' event fires (mallet hits the block), for sparks, sound and chisel marks.
export const impactFrames = (S: SceneContext) => {
  const out: number[] = [];
  for (const it of S.items) {
    if (it.type === 'say') continue;
    const clip = clipFor(S, it);
    for (const ev of clip?.events ?? []) {
      if (ev.type !== 'impact') continue;
      for (let t = it.s + Math.ceil(clip.frames * ev.at); t < it.e; t += clip.frames) out.push(t);
    }
  }
  return out;
};

export const impactAt = (S: SceneContext, f: number) => {
  const st = clipStateAt(S, f);
  const ev = st?.clip.events?.find((e: {type: string}) => e.type === 'impact');
  if (!st || !ev || st.k < ev.at) return undefined;
  return {t: (st.k - ev.at) / (1 - ev.at), f0: st.start + st.cycle * st.clip.frames + Math.ceil(st.clip.frames * ev.at) - S.phase, hits: st.cycle, at: ev.at, k: st.k};
};

export const hitsBefore = (S: SceneContext, f: number) => impactFrames(S).filter((t) => t <= f).length;

// Accumulated root motion (walking / running moves the actor and it stays where it stopped).
export const travelAt = (S: SceneContext, f: number) => {
  let x = 0;
  for (const it of S.items) {
    if (it.type === 'say' || f < it.s) continue;
    const tr = clipFor(S, it).travel ?? 0;
    if (tr) x += tr * (Math.min(f, it.e) - it.s);
  }
  return x;
};

export const captionAt = (S: SceneContext, f: number) => {
  // narration takes priority; outside narration, use the timeline item's caption (e.g. the source line at the end)
  const n = S.narration.find((x) => f >= x.s && f < x.e + 8);
  if (n) return {text: n.text, at: n.s};
  // keep text on screen 10 extra frames after the sentence ends so viewers can finish reading
  let cur: {text: string; at: number} | undefined;
  for (const it of S.items) {
    const text = it.type === 'say' ? it.text : it.caption;
    if (text && f >= it.s && f < it.e + 10) cur = {text, at: it.s};
  }
  return cur;
};

export const envAt = (S: SceneContext, f: number) => {
  const i = Math.max(0, S.envs.findIndex((e) => f >= e.s && f < e.e));
  const cur = S.envs[i] ?? S.envs[S.envs.length - 1];
  const prev = i > 0 ? S.envs[i - 1] : undefined;
  const a = prev ? Math.min(1, (f - cur.s) / XFADE) : 1;
  return {cur, prev: a < 1 ? prev : undefined, alpha: a};
};
