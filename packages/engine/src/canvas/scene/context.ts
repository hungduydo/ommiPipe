// The SceneContext: one per CanvasScene instance, built from its spec (nuoikenh#95).
import type {Pose, PoseField} from '../core/pose';
import {GROUND} from './constants';
import {DEFAULTS, MOODS} from './defaults';
import type {Light} from './defaults';
import type {Actor, Cam, Mood, MotionClip, NarrationLine, Preset, Prop, SceneSpec, TimelineItem, View} from './types';

// Everything one CanvasScene instance draws from: the resolved spec, the drawing cursor (the current
// actor, shot lighting and view, switched while a frame is drawn) and the caches. One per instance,
// built by createSceneContext(spec) and passed down as the first argument, so two scenes in one page
// never share state (nuoikenh#95).
export type SceneContext = {
  fps: number;
  frames: number;
  cx: number;
  ch: typeof DEFAULTS.character;
  bg: typeof DEFAULTS.background;
  light: Light;
  blockX: number;
  audio: typeof DEFAULTS.audio;
  items: Array<TimelineItem & {s: number; e: number}>;
  envs: Array<Env & {s: number; e: number}>;
  actors: ActorR[];
  camera?: {from: Cam; to: Cam};
  actorIdx: number;
  phase: number;
  actorView?: View; // the current actor's fixed view (if any)
  view: View; // view of the pose being computed right now
  motions: Record<string, MotionClip>;
  narration: Array<NarrationLine & {s: number; e: number}>;
  // Resolved key poses per actor + clip + view + travel (the contact solve depends on where the actor stands).
  keyCache: Map<string, Pose[]>;
  // Whole-frame poses per actor and frame (overlapping action needs the previous ~20 frames for every frame).
  poseCache: Map<string, Pose>;
  // Side view: far limbs are drawn this much darker while they are drawn (0 = not shaded).
  farShade: number;
};

export type Env = {preset: Preset; bg: typeof DEFAULTS.background; light: Light; block: boolean};

export type ActorR = {
  idx: number;
  cx: number;
  ground: number;
  scale: number;
  flip: boolean;
  prop: Prop;
  ch: typeof DEFAULTS.character;
  items: Array<TimelineItem & {s: number; e: number}>;
  phase: number;
  main: boolean;
  view?: View;
};

// switch the scene context to one actor (pose functions read S.cx / S.ch / S.items)
export const useActor = (S: SceneContext, a: ActorR) => {
  S.cx = a.cx;
  S.ch = a.ch;
  S.items = a.items;
  S.actorIdx = a.idx;
  S.phase = a.phase;
  S.actorView = a.view;
};

export const createSceneContext = (spec: SceneSpec): SceneContext => {
  const fps = spec.fps ?? DEFAULTS.fps;
  const S: SceneContext = {
    fps,
    frames: Math.round(spec.durationSec * fps),
    cx: spec.character?.x ?? DEFAULTS.character.x,
    ch: {...DEFAULTS.character, ...(spec.character ?? {})} as typeof DEFAULTS.character,
    bg: {...MOODS[spec.background?.mood ?? 'sunset'].bg, ...(spec.background ?? {})} as typeof DEFAULTS.background,
    light: MOODS[spec.background?.mood ?? 'sunset'].light,
    blockX: spec.block?.x ?? DEFAULTS.block.x,
    audio: {...DEFAULTS.audio, ...(spec.audio ?? {})},
    items: [...spec.timeline].sort((a, b) => a.start - b.start).map((it) => ({...it, s: Math.round(it.start * fps), e: Math.round(it.end * fps)})),
    envs: [],
    actors: [],
    camera: spec.camera ? {from: spec.camera.from, to: spec.camera.to ?? spec.camera.from} : undefined,
    actorIdx: 0,
    phase: 0,
    view: 'front',
    motions: {...(spec.motions ?? {})},
    narration: (spec.narration ?? []).map((n) => ({...n, s: Math.round(n.start * fps), e: Math.round(n.end * fps)})),
    keyCache: new Map(),
    poseCache: new Map(),
    farShade: 0,
  };
  const mkEnv = (preset: Preset, mood: Mood, sun?: [number, number]): Env => {
    const base = MOODS[mood];
    const bg = {...base.bg, ...(spec.background ?? {})} as typeof DEFAULTS.background;
    // if the shot's mood differs from the global mood, use the shot mood's sky/sand colors
    if (mood !== (spec.background?.mood ?? 'sunset')) Object.assign(bg, base.bg);
    if (sun) bg.sun = sun;
    return {preset, bg, light: base.light, block: spec.block?.show ?? (preset === 'giza' || preset === 'quarry')};
  };
  // side-view variants of the clips, stored as "<id>@side"
  for (const [id, clip] of Object.entries(S.motions)) {
    const sd = clip.side;
    if (!sd || id.endsWith('@side')) continue;
    const keys = sd.keys ?? clip.keys.map((k) => {
      const add = {...(k.add ?? {})};
      for (const [fld, d] of Object.entries(sd.add ?? {})) add[fld as PoseField] = (add[fld as PoseField] ?? 0) + (d as number);
      return {...k, add};
    });
    S.motions[`${id}@side`] = {...clip, id: `${id}@side`, frames: sd.frames ?? clip.frames, travel: sd.travel ?? clip.travel, keys};
  }
  // every timeline item gets its view: item.view, else the actor's view, else the motion's defaultView, else front
  const withView = (items: Array<TimelineItem & {s: number; e: number}>, actorView?: View) =>
    items.map((it) => ({...it, view: it.view ?? actorView ?? (it.type !== 'say' ? S.motions[it.type]?.defaultView : undefined) ?? 'front'}));
  const mainItems = S.items;
  const look = (a: Partial<typeof DEFAULTS.character>) => ({...DEFAULTS.character, ...a}) as typeof DEFAULTS.character;
  // cast: [] = scene with no characters (e.g. wide shot); omitted cast = one character from "character"
  const castIn: Actor[] = spec.cast ? spec.cast : [{...(spec.character ?? {}), x: spec.character?.x ?? DEFAULTS.character.x, main: true, prop: 'mallet'}];
  S.actors = castIn.map((a, idx) => {
    const {ref: _r, slot, x, ground, scale, flip, prop, action, phase, main, view, ...lk} = a;
    const isMain = !!main || castIn.length === 1;
    const total = Math.round(spec.durationSec * fps);
    const sl = slot ? spec.slots?.[slot] : undefined; // staging slot from the set
    const cycle = S.motions[action ?? 'idle']?.frames ?? 48;
    return {
      idx,
      cx: x ?? sl?.x ?? DEFAULTS.character.x,
      ground: ground ?? sl?.ground ?? GROUND,
      scale: scale ?? sl?.scale ?? 1,
      flip: !!flip,
      prop: prop ?? (isMain ? 'mallet' : action === 'row' ? 'oar' : 'none'),
      ch: look(lk as Partial<typeof DEFAULTS.character>),
      items: withView(isMain ? mainItems : [{type: action ?? 'idle', start: 0, end: spec.durationSec, s: 0, e: total} as TimelineItem & {s: number; e: number}], view),
      phase: Math.round((phase ?? 0) * cycle),
      main: isMain,
      view,
    };
  });
  const mainActor = S.actors.find((a) => a.main) ?? S.actors[0];
  if (mainActor) useActor(S, mainActor);
  const defPreset = spec.background?.preset ?? 'giza';
  const defMood = spec.background?.mood ?? 'sunset';
  S.envs = (spec.shots && spec.shots.length ? spec.shots : [{start: 0, end: spec.durationSec}]).map((sh) => ({
    ...mkEnv(sh.preset ?? defPreset, sh.mood ?? defMood, sh.sun),
    s: Math.round(sh.start * fps),
    e: Math.round(sh.end * fps),
  }));
  return S;
};

export const useEnv = (S: SceneContext, e: Env) => {
  S.bg = e.bg;
  S.light = e.light;
};
