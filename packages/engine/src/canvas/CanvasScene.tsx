// Engine that builds a 2D Canvas character video from a JSON file (SceneSpec).
// Skeleton follows standard 2D rigging: root at the hips, FK for arms/spine, IK for legs and the hand-on-hip arm.
// Each frame is redrawn from scratch; everything is a function of the frame number, so renders are always deterministic.
import React, {useLayoutEffect, useMemo, useRef} from 'react';
import {AbsoluteFill, Audio, CalculateMetadataFunction, Sequence, spring, staticFile, useCurrentFrame} from 'remotion';
import {fontFamily} from './font';

/* ------------------------------ scene spec (JSON) ------------------------------ */

export type Gesture = 'none' | 'open' | 'side';
export type Mood = 'sunset' | 'dawn' | 'night' | 'day';
export type Preset = 'giza' | 'giza-wide' | 'quarry' | 'river' | 'boat';
// giza: close-up work site (with stone block) · giza-wide: wide shot of the pyramid under construction · quarry: Tura quarry
// river: riverbank watching a boat drift across · boat: standing on the deck of a stone barge
export type Prop = 'mallet' | 'papyrus' | 'oar' | 'none';
// Motion clips live in public/library/motions/<id>.json and are applied to any character
// (every character shares the same skeleton). 'idle', 'hammer', 'walk', ... are clip ids.
export type Action = string;
// Camera angle on a character: 'front' faces the viewer (talking, working at the block);
// 'side' is a profile facing screen right (flip = facing left), used for walking, running, jumping forward.
export type View = 'front' | 'side';
export type Look2 = {skin?: [string, string, string]; wrap?: [string, string]; kilt?: [string, string]; belt?: string; collar?: string[]; beard?: boolean; hair?: 'wrap' | 'short'; hairColor?: string};
// One performer in a scene. The main actor follows the timeline; extras loop one motion for the whole scene.
export type Actor = Look2 & {
  ref?: string; // character profile id (public/library/characters/<id>.json)
  slot?: string; // staging slot from the set (x / ground / scale)
  x?: number;
  ground?: number; // y of the feet (default 1760)
  scale?: number; // 1 = full-size close shot
  flip?: boolean;
  prop?: Prop;
  action?: Action; // motion id for extras
  phase?: number; // 0–1 cycle offset so extras do not move in sync
  main?: boolean;
  view?: View; // fixed view for this actor; omit to follow each motion's defaultView
};
export type Cam = {zoom: number; x: number; y: number};
export type Look = 'viewer' | 'block' | 'left' | 'right';
// 'say' = the main actor speaks (lip sync + talk gesture). Any other type is a motion clip id.
export type TimelineItem = {type: string; start: number; end: number; text?: string; gesture?: Gesture; caption?: string; look?: Look; view?: View};

// Narration (off-screen voice-over): has subtitles and an audio file; the character does not lip-sync.
export type NarrationLine = {start: number; end: number; text: string; audio?: string};
// A "shot": a time span with its own set + lighting; shot changes use a 0.5 s crossfade.
export type Shot = {start: number; end: number; preset?: Preset; mood?: Mood; sun?: [number, number]};

export type SceneSpec = {
  durationSec: number;
  fps?: number;
  character?: {
    ref?: string; // character id in public/characters/<id>.json (reused across videos)
    x?: number; // horizontal hip position in the 1080 frame
    skin?: [string, string, string]; // dark → mid → light (shaded for sunlight from the right)
    wrap?: [string, string]; // head wrap
    kilt?: [string, string];
    belt?: string;
    collar?: string[]; // collar rings, inner to outer
    beard?: boolean;
    hair?: 'wrap' | 'short';
    hairColor?: string;
  };
  background?: {
    preset?: Preset; // set: giza (default), quarry, river
    mood?: Mood; // lighting preset: sunset (default), dawn, day, night
    sky?: [string, string, string, string]; // from zenith down to the horizon
    sun?: [number, number];
    sand?: [string, string];
  };
  block?: {x?: number; show?: boolean};
  audio?: {ambience?: string; impact?: string};
  timeline: TimelineItem[];
  shots?: Shot[];
  narration?: NarrationLine[];
  cast?: Actor[]; // several performers; omit to use `character` + `timeline` (single actor)
  camera?: {from: Cam; to?: Cam}; // camera move across the scene (zoom >= 1)
  set?: string; // set id (public/library/sets/<id>.json): location, lighting, camera, ambience, staging slots
  // filled in by calculateSceneMetadata from the libraries; not written by hand
  motions?: Record<string, MotionClip>;
  slots?: Record<string, {x: number; ground?: number; scale?: number}>;
};

export type PoseKey = Partial<Record<PoseField, number>>;
export type MotionClip = {
  id: string;
  description?: string;
  frames: number; // cycle length in frames (30 fps)
  loop?: boolean;
  travel?: number; // root motion in px per frame (positive = screen right; mirrored by actor.flip)
  keys: Array<{t: number; pose?: PoseKey; add?: PoseKey; ease?: 'linear' | 'in' | 'out' | 'inOut'; solve?: 'block-contact'; relative?: 'contact'}>;
  constraints?: Array<{limb: 'L' | 'R'; target: 'hip' | 'oar' | 'sheet' | 'pen'; offset?: [number, number]; wrist?: number}>;
  events?: Array<{at: number; type: 'impact'}>;
  trail?: [number, number]; // cycle window that draws a motion trail on the held prop
  overlay?: PoseField[]; // talk gestures: only these fields are blended over the base pose
  beat?: PoseKey; // talk gestures: added in time with syllables
  look?: [number, number];
  brow?: number;
  requires?: {prop?: Prop; block?: boolean};
  defaultView?: View; // view used when neither the timeline item nor the actor sets one (walk/run: 'side')
  // Side-view variant: own keys (and cycle/travel), or 'add' offsets applied to every front key.
  side?: {frames?: number; travel?: number; keys?: MotionClip['keys']; add?: PoseKey};
};

const DEFAULTS = {
  fps: 30,
  character: {
    x: 450,
    skin: ['#6e3a22', '#a9643c', '#d99a62'] as [string, string, string],
    wrap: ['#b9ab8c', '#fbf3e0'] as [string, string],
    kilt: ['#cbbd9e', '#fff8e8'] as [string, string],
    belt: '#9c2f22',
    collar: ['#1f4e8c', '#e3a92c', '#2aa198', '#c0392b', '#e3a92c'],
    beard: true,
    hair: 'wrap' as 'wrap' | 'short',
    hairColor: '#1b1410',
  },
  background: {
    sky: ['#3b1d4a', '#c2484b', '#f59b4a', '#ffd18a'] as [string, string, string, string],
    sun: [820, 930] as [number, number],
    sand: ['#e6a865', '#c47a42'] as [string, string],
  },
  block: {x: 735},
  // No default sounds: an unset (or empty) ambience/impact renders silence. Cleared sound effects come with nuoikenh#35.
  audio: {} as NonNullable<SceneSpec['audio']>,
};

// Each mood is a matched lighting palette: glow, sun rays, dunes, pyramids,
// character rim light, dust and a full-scene color overlay. sky/sun/sand in the JSON can still override it.
type Light = {
  glow: [string, string, string]; // 'r,g,b' from center outward
  glowA: [number, number];
  rays: string;
  raysA: number;
  disc: string;
  pyramid: string;
  pyramidLit: string;
  dunes: [string, string];
  rim: string;
  rimCloth: string;
  dust: string;
  tint?: string; // multiply overlay for the whole scene, used for night
  dustA?: number; // dust intensity (default 1)
};
const MOODS: Record<Mood, {bg: typeof DEFAULTS.background; light: Light}> = {
  sunset: {
    bg: DEFAULTS.background,
    light: {
      glow: ['255,230,160', '255,170,80', '255,120,60'],
      glowA: [0.9, 0.35],
      rays: '255,200,120',
      raysA: 0.05,
      disc: '#fff2c8',
      pyramid: '120,60,60',
      pyramidLit: '255,190,120',
      dunes: ['#b8683f', '#d48a4f'],
      rim: 'rgba(255,200,130,0.75)',
      rimCloth: 'rgba(255,220,170,0.8)',
      dust: '255,214,160',
    },
  },
  dawn: {
    bg: {sky: ['#1d2b53', '#5b6fa8', '#f0a46b', '#ffe3b0'], sun: [800, 990], sand: ['#d9b07a', '#b08050']},
    light: {
      glow: ['255,236,200', '255,190,140', '255,150,120'],
      glowA: [0.8, 0.3],
      rays: '255,215,170',
      raysA: 0.04,
      disc: '#fff6e0',
      pyramid: '110,80,100',
      pyramidLit: '255,205,160',
      dunes: ['#a9785a', '#c99a6c'],
      rim: 'rgba(255,215,170,0.7)',
      rimCloth: 'rgba(255,230,200,0.75)',
      dust: '255,225,190',
    },
  },
  day: {
    bg: {sky: ['#2f6db5', '#5d9ad6', '#a3cdee', '#eaf4fb'], sun: [900, 330], sand: ['#e7c890', '#c9a36a']},
    light: {
      glow: ['255,250,235', '255,240,200', '255,230,180'],
      glowA: [0.55, 0.15],
      rays: '255,250,230',
      raysA: 0.02,
      disc: '#fffbea',
      pyramid: '150,120,90',
      pyramidLit: '255,240,210',
      dunes: ['#d9b77f', '#e6c88f'],
      rim: 'rgba(255,245,220,0.6)',
      rimCloth: 'rgba(255,250,235,0.6)',
      dust: '255,245,220',
      dustA: 0.3,
    },
  },
  night: {
    bg: {sky: ['#05081c', '#141d45', '#2c3a6e', '#5d6f9e'], sun: [800, 760], sand: ['#5a5870', '#34334a']},
    light: {
      glow: ['225,235,255', '150,170,230', '80,100,180'],
      glowA: [0.55, 0.18],
      rays: '180,200,255',
      raysA: 0.022,
      disc: '#eef2ff',
      pyramid: '25,30,60',
      pyramidLit: '150,170,230',
      dunes: ['#2c3450', '#3d4766'],
      rim: 'rgba(175,205,255,0.65)',
      rimCloth: 'rgba(195,215,255,0.6)',
      dust: '190,205,255',
      tint: 'rgba(70,85,170,0.35)',
    },
  },
};

const PRESETS = ['giza', 'giza-wide', 'quarry', 'river', 'boat'];
const VIEWS: View[] = ['front', 'side'];
const hasBlock = (preset: string | undefined, spec: SceneSpec) => spec.block?.show ?? (preset === undefined || preset === 'giza' || preset === 'quarry');

// Structural checks on the scene JSON (run before libraries are loaded).
export const validateSpec = (spec: SceneSpec): string[] => {
  const err: string[] = [];
  if (!spec || typeof spec.durationSec !== 'number' || spec.durationSec <= 0) err.push('durationSec must be a number of seconds > 0');
  if (!Array.isArray(spec?.timeline) || spec.timeline.length === 0) err.push('timeline needs at least one item');
  const items = [...(spec?.timeline ?? [])].sort((a, b) => a.start - b.start);
  items.forEach((it, i) => {
    if (!it.type) err.push(`timeline[${i}] has no type (use "say" or a motion id)`);
    if (!(it.end > it.start)) err.push(`timeline[${i}] (${it.type}): end must be greater than start`);
    if (it.end > spec.durationSec + 1e-6) err.push(`timeline[${i}] (${it.type}) ends after durationSec`);
    if (i > 0 && it.start < items[i - 1].end - 1e-6) err.push(`timeline[${i}] (${it.type}) overlaps the previous item (${items[i - 1].type})`);
    if (it.type === 'say' && !it.text) err.push(`timeline[${i}] "say" needs text`);
    if (it.view && !VIEWS.includes(it.view)) err.push(`timeline[${i}].view must be "front" or "side" (got "${it.view}")`);
  });
  if (spec?.background?.mood && !['sunset', 'dawn', 'night', 'day'].includes(spec.background.mood)) err.push(`background.mood is not valid: ${spec.background.mood}`);
  if (spec?.background?.preset && !PRESETS.includes(spec.background.preset)) err.push(`background.preset is not valid: ${spec.background.preset}`);
  (spec?.shots ?? []).forEach((sh, i, arr) => {
    if (!(sh.end > sh.start)) err.push(`shots[${i}]: end must be greater than start`);
    if (i > 0 && Math.abs(sh.start - arr[i - 1].end) > 0.05) err.push(`shots[${i}] must start where the previous shot ends (${arr[i - 1].end})`);
    if (sh.preset && !PRESETS.includes(sh.preset)) err.push(`shots[${i}].preset is not valid: ${sh.preset}`);
  });
  if (spec?.cast) {
    if (spec.cast.filter((a) => a.main).length > 1) err.push('cast: only one actor can be main');
    spec.cast.forEach((a, i) => {
      if (typeof a.x !== 'number' && !a.slot) err.push(`cast[${i}] needs x or a set slot`);
      if (a.view && !VIEWS.includes(a.view)) err.push(`cast[${i}].view must be "front" or "side" (got "${a.view}")`);
    });
  }
  if (spec?.camera && (spec.camera.from.zoom < 1 || (spec.camera.to && spec.camera.to.zoom < 1))) err.push('camera.zoom must be >= 1 (backgrounds are drawn to the frame size)');
  (spec?.narration ?? []).forEach((n, i) => {
    if (!n.text) err.push(`narration[${i}] needs text`);
    if (!(n.end > n.start)) err.push(`narration[${i}]: end must be greater than start`);
    if (n.end > spec.durationSec + 1e-6) err.push(`narration[${i}] ends after durationSec`);
  });
  return err;
};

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
type Env = {preset: Preset; bg: typeof DEFAULTS.background; light: Light; block: boolean};
type ActorR = {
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
const useActor = (S: SceneContext, a: ActorR) => {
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

const W = 1080;
const H = 1920;
const GROUND = 1760;
const BLEND = 8; // frames to blend from the previous action into the next one
const TURN = 6; // frames of the turn when an actor switches between front and side view

const itemAt = (S: SceneContext, f: number) => S.items.find((it) => f >= it.s && f < it.e);
const sayAt = (S: SceneContext, f: number) => {
  const it = itemAt(S, f);
  return it && it.type === 'say' ? it : undefined;
};
const clipOf = (S: SceneContext, id: string) => {
  const c = S.motions[id];
  if (!c) throw new Error(`Motion "${id}" is not loaded (public/library/motions/${id}.json)`);
  return c;
};
// The clip a timeline item plays, in the item's view (side variant when there is one).
const clipFor = (S: SceneContext, it: {type: string; view?: View}) => {
  const side = it.view === 'side' ? S.motions[`${it.type}@side`] : undefined;
  return side ?? clipOf(S, it.type);
};
// View at frame f: the active item's view, else the actor's view, else front.
const viewAt = (S: SceneContext, f: number): View => itemAt(S, f)?.view ?? S.actorView ?? 'front';
// Which motion clip plays at frame f, and where in its cycle.
const clipStateAt = (S: SceneContext, f: number) => {
  const it = itemAt(S, f);
  if (!it || it.type === 'say') return undefined;
  const clip = clipFor(S, it);
  const local = f - it.s + S.phase;
  const k = clip.loop === false ? Math.min(0.9999, local / clip.frames) : (((local % clip.frames) + clip.frames) % clip.frames) / clip.frames;
  return {clip, k, cycle: Math.floor(local / clip.frames), start: it.s, item: it};
};
// Frames at which an 'impact' event fires (mallet hits the block), for sparks, sound and chisel marks.
const impactFrames = (S: SceneContext) => {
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
const impactAt = (S: SceneContext, f: number) => {
  const st = clipStateAt(S, f);
  const ev = st?.clip.events?.find((e: {type: string}) => e.type === 'impact');
  if (!st || !ev || st.k < ev.at) return undefined;
  return {t: (st.k - ev.at) / (1 - ev.at), f0: st.start + st.cycle * st.clip.frames + Math.ceil(st.clip.frames * ev.at) - S.phase, hits: st.cycle, at: ev.at, k: st.k};
};
const hitsBefore = (S: SceneContext, f: number) => impactFrames(S).filter((t) => t <= f).length;
// Accumulated root motion (walking / running moves the actor and it stays where it stopped).
const travelAt = (S: SceneContext, f: number) => {
  let x = 0;
  for (const it of S.items) {
    if (it.type === 'say' || f < it.s) continue;
    const tr = clipFor(S, it).travel ?? 0;
    if (tr) x += tr * (Math.min(f, it.e) - it.s);
  }
  return x;
};
const captionAt = (S: SceneContext, f: number) => {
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

const XFADE = 15; // crossfade frames on shot change
const envAt = (S: SceneContext, f: number) => {
  const i = Math.max(0, S.envs.findIndex((e) => f >= e.s && f < e.e));
  const cur = S.envs[i] ?? S.envs[S.envs.length - 1];
  const prev = i > 0 ? S.envs[i - 1] : undefined;
  const a = prev ? Math.min(1, (f - cur.s) / XFADE) : 1;
  return {cur, prev: a < 1 ? prev : undefined, alpha: a};
};
const useEnv = (S: SceneContext, e: Env) => {
  S.bg = e.bg;
  S.light = e.light;
};

/* ------------------------------ utilities ------------------------------ */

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

// seeded random number: every render gives exactly the same result
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// 2-bone IK: returns the elbow/knee position. side picks the bend direction.
// pole: direction the elbow/knee should point toward (pole vector, as in rigging tools).
// minBend: minimum joint angle (degrees), so the elbow/knee doesn't over-fold.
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

// Deterministic spring: re-simulates from (f - window) to f, so any frame renders the same result.
// Used for lag, momentum and settle (follow-through, overlapping action).
const follow = (target: (t: number) => number, f: number, k = 0.3, damp = 0.6, window = 30) => {
  let x = target(f - window);
  let vel = 0;
  for (let t = f - window + 1; t <= f; t++) {
    vel = vel * damp + (target(t) - x) * k;
    x += vel;
  }
  return x;
};

// Interpolate along an arc around the joint (shoulder), not a straight line (the "arcs" principle).
// dir = 1: angle increases; -1: angle decreases. bulge: extend the arm further mid-swing.
const arcLerp = (pivot: V, A: V, B: V, t: number, dir: 1 | -1, bulge = 0) => {
  const a0 = Math.atan2(A.y - pivot.y, A.x - pivot.x);
  let a1 = Math.atan2(B.y - pivot.y, B.x - pivot.x);
  if (dir > 0) while (a1 < a0) a1 += Math.PI * 2;
  else while (a1 > a0) a1 -= Math.PI * 2;
  const r = lerp(len(sub(A, pivot)), len(sub(B, pivot)), t) + Math.sin(Math.PI * t) * bulge;
  const ang = lerp(a0, a1, t);
  return add(pivot, v(Math.cos(ang) * r, Math.sin(ang) * r));
};

/* ------------------------------ palette ------------------------------ */

const INK = '#2b1610';
const OUT = 7;
const skinGrad = (S: SceneContext, ctx: CanvasRenderingContext2D) => {
  const g = ctx.createLinearGradient(S.cx - 260, 0, S.cx + 300, 0);
  g.addColorStop(0, S.ch.skin[0]);
  g.addColorStop(0.45, S.ch.skin[1]);
  g.addColorStop(1, S.ch.skin[2]);
  return g;
};

// draw a rim light along the light-facing (right) side of a shape
const rim = (S: SceneContext, ctx: CanvasRenderingContext2D, path: () => void, color = S.light.rim, w = 9) => {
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

// limb segment tapering from A (radius r1) to B (radius r2)
const capsulePath = (ctx: CanvasRenderingContext2D, A: V, B: V, r1: number, r2: number) => {
  const ang = Math.atan2(B.y - A.y, B.x - A.x);
  ctx.beginPath();
  ctx.arc(A.x, A.y, r1, ang + Math.PI / 2, ang - Math.PI / 2);
  ctx.arc(B.x, B.y, r2, ang - Math.PI / 2, ang + Math.PI / 2);
  ctx.closePath();
};

/* ------------------------------ skeleton (FK + IK) ------------------------------ */
// Built following a 2D rigging guide (drawphics.com/how-to-rig-a-2d-character):
// - root bone at the hips, built outward: hips → lower back → chest → neck → head;
//   chest → clavicle → upper arm → forearm → hand → mallet (each bone is a child of the previous one)
// - FK for arms and spine: pose by angles, interpolate angles so the arm naturally follows an arc
// - IK for legs so feet stay planted; IK is only also used for the left arm on the hip (hand "pinned" to the hip)
// - pivots sit at the anatomical joints; positive angle = clockwise on screen

const D2R = Math.PI / 180;
const dirDeg = (deg: number) => v(Math.cos(deg * D2R), Math.sin(deg * D2R));
const angOf = (a: V) => Math.atan2(a.y, a.x) / D2R;
const norm180 = (d: number) => {
  let x = d % 360;
  if (x > 180) x -= 360;
  if (x <= -180) x += 360;
  return x;
};

const SIDE_STANCE = 22; // side view: far foot this far ahead of the hips, near foot this far behind
const BONE = {spineLow: 170, chest: 165, neck: 150, clavDrop: 40, clav: 128, upper: 215, fore: 190, hand: 34};

export type PoseField =
  | 'rootX' | 'rootY' | 'rootTilt' | 'spine' | 'chest' | 'head' | 'clavL' | 'clavR'
  | 'shL' | 'elL' | 'wrL' | 'shR' | 'elR' | 'wrR' | 'mallet'
  | 'fLx' | 'fLy' | 'fRx' | 'fRy' | 'travel';
// Angles in degrees, positive = clockwise on screen. See references/motions.md for every field.
type Pose = Record<PoseField, number>;
const KEYS: PoseField[] = ['rootX', 'rootY', 'rootTilt', 'spine', 'chest', 'head', 'clavL', 'clavR', 'shL', 'elL', 'wrL', 'shR', 'elR', 'wrR', 'mallet', 'fLx', 'fLy', 'fRx', 'fRy', 'travel'];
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

type Face = {mouth: number; blink: boolean; look: V; brow: number; kiltSway: number};

// Side view (profile facing screen right): the character's right side is nearest the camera.
// Both shoulders and both hips sit almost on top of each other; the left (far) arm is mirrored so that
// for BOTH arms the same sign means "forward": shL positive = forward, shR negative = forward
// (front-view clips such as wave/point/jump therefore still read correctly in profile).
const buildRig = (S: SceneContext, p: Pose, face: Face, view: View = S.view): Rig => {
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

const NOFACE: Face = {mouth: 0, blink: false, look: v(0, 0), brow: 0, kiltSway: 0};

/* ---- motion clips: data-driven key poses ---- */

// Neutral standing pose; every key pose in a clip is written as changes from this.
const REST: Pose = {rootX: 0, rootY: 0, rootTilt: 0, spine: 0, chest: 0, head: 0, clavL: 0, clavR: 0, shL: 10, elL: -8, wrL: 0, shR: -20, elR: 6, wrR: 32, mallet: -40, fLx: 0, fLy: 0, fRx: 0, fRy: 0, travel: 0};

const EASE: Record<string, (t: number) => number> = {
  linear: (t) => clamp01(t),
  in: (t) => clamp01(t) ** 2,
  out: (t) => 1 - (1 - clamp01(t)) ** 2,
  inOut: smooth,
};

// Hand placed on a point with IK, converted back to FK angles (used by constraints and the contact solve).
const armTo = (S: SceneContext, p: Pose, side: 'L' | 'R', target: V, pole: V, wr = 0): Pose => {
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
const solveContact = (S: SceneContext, base: Pose): Pose => {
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

const resolvedKeys = (S: SceneContext, clip: MotionClip, travel: number): Pose[] => {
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

const sampleClip = (S: SceneContext, clip: MotionClip, k: number, travel: number): Pose => {
  const keys = resolvedKeys(S, clip, travel);
  const ts = clip.keys.map((x) => x.t);
  for (let i = 0; i < ts.length - 1; i++) {
    if (k >= ts[i] && k < ts[i + 1]) {
      const e = EASE[clip.keys[i].ease ?? 'inOut'] ?? smooth;
      return mixPose(keys[i], keys[i + 1], e((k - ts[i]) / (ts[i + 1] - ts[i])));
    }
  }
  // past the last key: loop back to the first key, or hold the last one
  const last = ts.length - 1;
  if (clip.loop !== false && ts[last] < 1) {
    const e = EASE[clip.keys[last].ease ?? 'inOut'] ?? smooth;
    return mixPose(keys[last], keys[0], e((k - ts[last]) / (1 + ts[0] - ts[last])));
  }
  return {...keys[last]};
};

// Where a held papyrus sheet sits: in front of the chest (further forward in profile).
const sheetAt = (r: Rig, view: View) => add(r.neck, view === 'side' ? v(150, 195) : v(10, 215));
// Named IK targets that constraints can pin a hand to.
const constraintTarget = (S: SceneContext, r: Rig, c: NonNullable<MotionClip['constraints']>[number], k: number, f: number): V => {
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

const applyConstraints = (S: SceneContext, p: Pose, clip: MotionClip, k: number, f: number): Pose => {
  for (const c of clip.constraints ?? []) {
    const r = buildRig(S, p, NOFACE);
    const pole = c.limb === 'L' ? (c.target === 'hip' ? v(-1, 0.2) : v(-0.4, 1)) : v(0.6, 1);
    p = armTo(S, p, c.limb, constraintTarget(S, r, c, k, f), pole, c.wrist ?? 0);
  }
  return p;
};

// talk gesture weight (open/side) following the spoken lines
const gestureOn = (S: SceneContext, t: number, g: Gesture) => {
  const it = sayAt(S, Math.floor(t));
  return it && (it.gesture ?? 'open') === g && t >= it.s + 12 && t < it.e - 8 ? 1 : 0;
};

// A whole-frame pose depends only on (actor, frame, spec), so it is cached on the context:
// overlapping action in rigAt needs the poses of the previous ~20 frames for every frame.
const poseAt = (S: SceneContext, f: number): Pose => {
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

const actionPose = (S: SceneContext, f: number): Pose => {
  const prevView = S.view;
  S.view = viewAt(S, f);
  try {
    return actionPoseIn(S, f);
  } finally {
    S.view = prevView;
  }
};
const actionPoseIn = (S: SceneContext, f: number): Pose => {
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

const computePose = (S: SceneContext, f: number): Pose => {
  const p = actionPose(S, f);
  // blend out of the previous action over the first BLEND frames of an item
  const it = itemAt(S, f);
  if (it && f - it.s < BLEND && it.s > 0) {
    const prev = poseAt(S, it.s - 1);
    return mixPose(prev, p, smooth((f - it.s + 1) / (BLEND + 1)));
  }
  return p;
};

const lookOf = (it: ReturnType<typeof itemAt>): V => {
  const l = it?.look;
  return l === 'block' ? v(10, 6) : l === 'left' ? v(-10, 0) : l === 'right' ? v(10, -1) : v(0, 0);
};

const rigAt = (S: SceneContext, f: number): Rig => {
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

/* ------------------------------ background ------------------------------ */

const drawSky = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  const sky = ctx.createLinearGradient(0, 0, 0, 1100);
  sky.addColorStop(0, S.bg.sky[0]);
  sky.addColorStop(0.45, S.bg.sky[1]);
  sky.addColorStop(0.8, S.bg.sky[2]);
  sky.addColorStop(1, S.bg.sky[3]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);
  // sun and glow
  const sun = v(S.bg.sun[0], S.bg.sun[1]);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const glow = ctx.createRadialGradient(sun.x, sun.y, 20, sun.x, sun.y, 620);
  glow.addColorStop(0, `rgba(${S.light.glow[0]},${S.light.glowA[0]})`);
  glow.addColorStop(0.25, `rgba(${S.light.glow[1]},${S.light.glowA[1]})`);
  glow.addColorStop(1, `rgba(${S.light.glow[2]},0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  // sun rays
  for (let i = 0; i < 9; i++) {
    const a = -Math.PI + (i / 8) * Math.PI * 0.95 + Math.sin(f / 90 + i) * 0.03;
    ctx.beginPath();
    ctx.moveTo(sun.x, sun.y);
    ctx.lineTo(sun.x + Math.cos(a - 0.05) * 1600, sun.y + Math.sin(a - 0.05) * 1600);
    ctx.lineTo(sun.x + Math.cos(a + 0.05) * 1600, sun.y + Math.sin(a + 0.05) * 1600);
    ctx.closePath();
    ctx.fillStyle = `rgba(${S.light.rays},${S.light.raysA * (1 + 0.6 * Math.sin(f / 30 + i))})`;
    ctx.fill();
  }
  ctx.restore();
  ctx.beginPath();
  ctx.arc(sun.x, sun.y, 95, 0, Math.PI * 2);
  ctx.fillStyle = S.light.disc;
  ctx.fill();
};

const drawGiza = (S: SceneContext, ctx: CanvasRenderingContext2D) => {
  // distant pyramids, with haze
  const pyr = (x: number, base: number, hgt: number, a: number) => {
    ctx.beginPath();
    ctx.moveTo(x - hgt * 0.95, base);
    ctx.lineTo(x, base - hgt);
    ctx.lineTo(x + hgt * 0.95, base);
    ctx.closePath();
    ctx.fillStyle = `rgba(${S.light.pyramid},${a})`;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, base - hgt);
    ctx.lineTo(x + hgt * 0.95, base);
    ctx.lineTo(x + hgt * 0.25, base);
    ctx.closePath();
    ctx.fillStyle = `rgba(${S.light.pyramidLit},${a * 0.35})`;
    ctx.fill();
  };
  pyr(180, 1080, 260, 0.55);
  pyr(560, 1090, 360, 0.7);
  pyr(990, 1085, 200, 0.5);
  // dunes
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
  dune(1080, 18, S.light.dunes[0], 0.5);
  dune(1200, 26, S.light.dunes[1], 2.1);
  const sand = ctx.createLinearGradient(0, 1320, 0, H);
  sand.addColorStop(0, S.bg.sand[0]);
  sand.addColorStop(1, S.bg.sand[1]);
  ctx.beginPath();
  ctx.moveTo(0, 1330);
  for (let x = 0; x <= W; x += 20) ctx.lineTo(x, 1330 + Math.sin(x / 300 + 1) * 14);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fillStyle = sand;
  ctx.fill();
};

const groundFill = (S: SceneContext, ctx: CanvasRenderingContext2D, y0: number) => {
  const sand = ctx.createLinearGradient(0, y0, 0, H);
  sand.addColorStop(0, S.bg.sand[0]);
  sand.addColorStop(1, S.bg.sand[1]);
  ctx.beginPath();
  ctx.moveTo(0, y0);
  for (let x = 0; x <= W; x += 20) ctx.lineTo(x, y0 + Math.sin(x / 300 + 1) * 12);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fillStyle = sand;
  ctx.fill();
};

// Tura limestone quarry: white rock face cut into steps, block seams, quarried blocks scattered around.
const drawQuarry = (S: SceneContext, ctx: CanvasRenderingContext2D) => {
  const lime = ctx.createLinearGradient(0, 0, W, 0);
  lime.addColorStop(0, '#b9ac93');
  lime.addColorStop(1, '#f3ead8');
  // rock-face steps: each step is a band of rock with a rough top edge
  const steps = [
    {y: 560, h: 260, x0: -40, x1: 1120},
    {y: 760, h: 220, x0: -40, x1: 900},
    {y: 930, h: 220, x0: 160, x1: 1120},
    {y: 1090, h: 200, x0: -40, x1: 760},
  ];
  const r = rng(21);
  for (const st of steps) {
    ctx.beginPath();
    ctx.moveTo(st.x0, st.y + st.h);
    ctx.lineTo(st.x0, st.y + 10);
    for (let x = st.x0; x <= st.x1; x += 60) ctx.lineTo(x, st.y + (r() - 0.5) * 16);
    ctx.lineTo(st.x1, st.y + st.h);
    ctx.closePath();
    ctx.fillStyle = lime;
    ctx.fill();
    ctx.strokeStyle = 'rgba(90,70,50,0.55)';
    ctx.lineWidth = 4;
    ctx.stroke();
    // block seams (where the masons cut)
    ctx.strokeStyle = 'rgba(110,90,65,0.35)';
    ctx.lineWidth = 3;
    for (let y = st.y + 70; y < st.y + st.h; y += 70) {
      ctx.beginPath();
      ctx.moveTo(st.x0, y);
      ctx.lineTo(st.x1, y);
      ctx.stroke();
      for (let x = st.x0 + ((y / 70) % 2) * 60; x < st.x1; x += 140) {
        ctx.beginPath();
        ctx.moveTo(x, y - 70);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
    }
    // shadow under the step edge
    ctx.fillStyle = `rgba(${S.light.pyramid},0.35)`;
    ctx.fillRect(st.x0, st.y + st.h - 18, st.x1 - st.x0, 18);
  }
  // haze tinted by the sunlight
  ctx.fillStyle = `rgba(${S.light.pyramidLit},0.12)`;
  ctx.fillRect(0, 500, W, 800);
  groundFill(S, ctx, 1290);
  // quarried blocks waiting to be shipped
  const blk = (x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = '#efe5d1';
    ctx.strokeStyle = 'rgba(70,50,35,0.8)';
    ctx.lineWidth = 4;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = 'rgba(80,60,40,0.18)';
    ctx.fillRect(x, y, w * 0.35, h);
  };
  blk(60, 1250, 150, 100);
  blk(230, 1270, 120, 80);
  blk(40, 1170, 120, 80);
};

// Nile riverbank: far bank with palms and a small pyramid, glittering water, a stone barge drifting across.
const drawRiver = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  ctx.fillStyle = `rgba(${S.light.pyramid},0.55)`;
  ctx.beginPath();
  ctx.moveTo(760, 1010);
  ctx.lineTo(830, 940);
  ctx.lineTo(900, 1010);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = S.light.dunes[0];
  ctx.fillRect(0, 1000, W, 70);
  const palm = (x: number, y: number, s2: number) => {
    ctx.strokeStyle = '#4a3420';
    ctx.lineWidth = 8 * s2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + 10 * s2, y - 60 * s2, x, y - 120 * s2);
    ctx.stroke();
    ctx.fillStyle = '#2f5a2a';
    for (const a of [-0.9, -0.3, 0.3, 0.9, 1.6, -1.6]) {
      ctx.beginPath();
      ctx.ellipse(x + Math.cos(a - Math.PI / 2) * 40 * s2, y - 120 * s2 + Math.sin(a - Math.PI / 2) * 14 * s2, 46 * s2, 10 * s2, a, 0, Math.PI * 2);
      ctx.fill();
    }
  };
  [60, 190, 330, 520, 640, 980].forEach((x, i) => palm(x, 1010, 0.6 + (i % 3) * 0.12));
  const water = ctx.createLinearGradient(0, 1050, 0, 1440);
  water.addColorStop(0, '#3f7f9a');
  water.addColorStop(1, '#1f4f66');
  ctx.fillStyle = water;
  ctx.fillRect(0, 1050, W, 400);
  // sun reflection streak
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = `rgba(${S.light.glow[0]},0.18)`;
  for (let y = 1060; y < 1440; y += 14) {
    const w2 = 30 + Math.sin(y * 0.3 + f * 0.2) * 20 + (y - 1060) * 0.12;
    ctx.fillRect(S.bg.sun[0] - w2 / 2, y, w2, 5);
  }
  ctx.restore();
  // drifting ripples
  ctx.fillStyle = 'rgba(210,235,245,0.35)';
  for (let i = 0; i < 26; i++) {
    const x = ((i * 173 - f * 1.4) % 1300 + 1300) % 1300 - 110;
    const y = 1070 + ((i * 71) % 360);
    ctx.fillRect(x, y, 60 + (i % 3) * 30, 4);
  }
  // stone barge drifts left to right over the whole shot
  const env = envAt(S, f).cur;
  const t = clamp01((f - env.s) / Math.max(1, env.e - env.s));
  const bx = lerp(-260, 1080, t);
  const by = 1250 + Math.sin(f / 12) * 5;
  ctx.save();
  ctx.translate(bx, by);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.fillStyle = '#e9dcc0';
  ctx.beginPath();
  ctx.moveTo(150, -10);
  ctx.lineTo(150, -260);
  ctx.lineTo(300, -40);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#efe5d1';
  ctx.fillRect(60, -90, 130, 80);
  ctx.strokeRect(60, -90, 130, 80);
  for (const rx of [10, 230]) {
    ctx.fillStyle = '#5a3420';
    ctx.beginPath();
    ctx.arc(rx, -40, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(rx - 9, -30, 18, 26);
    ctx.strokeStyle = '#4a2c18';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(rx, -18);
    ctx.lineTo(rx - 40 + Math.sin(f / 8) * 20, 50);
    ctx.stroke();
  }
  ctx.fillStyle = '#7a4b2a';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(-30, 0);
  ctx.lineTo(300, 0);
  ctx.quadraticCurveTo(280, 45, 230, 50);
  ctx.lineTo(20, 50);
  ctx.quadraticCurveTo(-20, 45, -30, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  // near bank where the character stands + reeds
  groundFill(S, ctx, 1430);
  ctx.strokeStyle = '#4f7d33';
  ctx.lineWidth = 7;
  for (let i = 0; i < 16; i++) {
    const x = 860 + i * 16;
    ctx.beginPath();
    ctx.moveTo(x, 1500);
    ctx.quadraticCurveTo(x + 6, 1440, x + 14 + Math.sin(f / 10 + i) * 8, 1390);
    ctx.stroke();
  }
};

// On the deck of a stone barge: river and far bank behind, large hull side in the foreground, mast on the left,
// limestone block lashed to the deck. The actor stands on the deck (ground ≈ 1640).
const drawBoat = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  // far bank scrolls slowly left (the boat is moving)
  const drift = -f * 0.8;
  ctx.fillStyle = S.light.dunes[0];
  ctx.fillRect(0, 930, W, 80);
  ctx.fillStyle = `rgba(${S.light.pyramid},0.5)`;
  for (const [px, ph] of [[300, 70], [700, 110]] as Array<[number, number]>) {
    const x = ((px + drift * 0.4) % 1300 + 1300) % 1300 - 110;
    ctx.beginPath();
    ctx.moveTo(x - ph, 940);
    ctx.lineTo(x, 940 - ph);
    ctx.lineTo(x + ph, 940);
    ctx.closePath();
    ctx.fill();
  }
  for (let i = 0; i < 9; i++) {
    const x = ((i * 150 + drift) % 1350 + 1350) % 1350 - 130;
    ctx.strokeStyle = '#3e2c1a';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(x, 960);
    ctx.quadraticCurveTo(x + 8, 900, x, 860);
    ctx.stroke();
    ctx.fillStyle = '#2f5a2a';
    for (const a of [-1, -0.35, 0.35, 1]) {
      ctx.beginPath();
      ctx.ellipse(x + Math.sin(a) * 30, 860 + Math.abs(a) * 8, 34, 8, a, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const water = ctx.createLinearGradient(0, 990, 0, 1650);
  water.addColorStop(0, '#4a8aa5');
  water.addColorStop(1, '#1c4a60');
  ctx.fillStyle = water;
  ctx.fillRect(0, 990, W, 700);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = `rgba(${S.light.glow[0]},0.16)`;
  for (let y = 1000; y < 1600; y += 16) {
    const w2 = 26 + Math.sin(y * 0.25 + f * 0.25) * 18 + (y - 1000) * 0.08;
    ctx.fillRect(S.bg.sun[0] - w2 / 2, y, w2, 5);
  }
  ctx.restore();
  ctx.fillStyle = 'rgba(210,235,245,0.32)';
  for (let i = 0; i < 30; i++) {
    const x = ((i * 191 - f * 3) % 1400 + 1400) % 1400 - 160;
    const y = 1010 + ((i * 53) % 560);
    ctx.fillRect(x, y, 70 + (i % 3) * 40, 4);
  }
  // mast + part of the sail
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.fillStyle = '#6b4226';
  ctx.beginPath();
  ctx.rect(96, 120, 34, 1500);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#efe4c9';
  ctx.beginPath();
  ctx.moveTo(130, 180);
  ctx.quadraticCurveTo(520 + Math.sin(f / 20) * 12, 420, 430, 1180);
  ctx.lineTo(130, 1180);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(120,95,60,0.35)';
  ctx.lineWidth = 3;
  for (let y = 260; y < 1180; y += 90) {
    ctx.beginPath();
    ctx.moveTo(130, y);
    ctx.lineTo(130 + Math.min(330, (y - 160) * 0.45), y);
    ctx.stroke();
  }
  // cargo stone block lashed on deck (right side)
  ctx.fillStyle = '#efe5d1';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.fillRect(820, 1420, 240, 200);
  ctx.strokeRect(820, 1420, 240, 200);
  ctx.fillStyle = 'rgba(80,60,40,0.18)';
  ctx.fillRect(820, 1420, 80, 200);
  ctx.strokeStyle = '#8a6a3a';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(800, 1500);
  ctx.lineTo(1080, 1470);
  ctx.moveTo(800, 1580);
  ctx.lineTo(1080, 1560);
  ctx.stroke();
  // hull side and deck floor
  const hull = ctx.createLinearGradient(0, 1600, 0, H);
  hull.addColorStop(0, '#8a5a32');
  hull.addColorStop(1, '#4e2f18');
  ctx.fillStyle = hull;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(-40, 1610);
  ctx.quadraticCurveTo(540, 1580, 1120, 1610);
  ctx.lineTo(1120, H + 40);
  ctx.lineTo(-40, H + 40);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(30,15,5,0.45)';
  ctx.lineWidth = 4;
  for (let y = 1680; y < H; y += 60) {
    ctx.beginPath();
    ctx.moveTo(-40, y);
    ctx.quadraticCurveTo(540, y - 22, 1120, y);
    ctx.stroke();
  }
};

// Wide shot of the Giza work site: pyramid under construction fills the center, a haul ramp,
// small teams hauling stone sledges up the ramp. No close-up stone block.
const drawGizaWide = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  // finished pyramid in the distance
  ctx.fillStyle = `rgba(${S.light.pyramid},0.55)`;
  ctx.beginPath();
  ctx.moveTo(760, 1040);
  ctx.lineTo(930, 860);
  ctx.lineTo(1100, 1040);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = S.light.dunes[0];
  ctx.fillRect(0, 1030, W, 60);
  // pyramid under construction: truncated, stepped body
  const base = 1300;
  const topY = 640;
  const g = ctx.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, '#b08a5a');
  g.addColorStop(1, '#f2d9a8');
  ctx.fillStyle = g;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(-160, base);
  ctx.lineTo(400, topY);
  ctx.lineTo(680, topY);
  ctx.lineTo(1240, base);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = `rgba(${S.light.pyramid},0.35)`;
  ctx.beginPath();
  ctx.moveTo(-160, base);
  ctx.lineTo(400, topY);
  ctx.lineTo(470, topY);
  ctx.lineTo(120, base);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(90,60,30,0.35)';
  ctx.lineWidth = 3;
  for (let y = topY + 40; y < base; y += 40) {
    const k = (y - topY) / (base - topY);
    ctx.beginPath();
    ctx.moveTo(400 - k * 560, y);
    ctx.lineTo(680 + k * 560, y);
    ctx.stroke();
  }
  // haul ramp running diagonally up the pyramid body
  ctx.fillStyle = '#9c7444';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(-60, 1330);
  ctx.lineTo(120, 1330);
  ctx.lineTo(560, 760);
  ctx.lineTo(500, 760);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // teams hauling stone sledges up the ramp
  for (let gi = 0; gi < 3; gi++) {
    const t = ((f / 600 + gi / 3) % 1 + 1) % 1;
    const x = lerp(60, 480, t);
    const y = lerp(1300, 800, t);
    ctx.fillStyle = '#efe5d1';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    ctx.fillRect(x - 26, y - 34, 40, 30);
    ctx.strokeRect(x - 26, y - 34, 40, 30);
    ctx.strokeStyle = '#5b3b1e';
    ctx.beginPath();
    ctx.moveTo(x + 14, y - 20);
    ctx.lineTo(x + 80, y - 100);
    ctx.stroke();
    for (let m = 0; m < 4; m++) {
      const mx = x + 28 + m * 15;
      const my = y - 40 - m * 18;
      const step = Math.sin(f / 5 + m + gi) * 3;
      ctx.fillStyle = '#5a2e1a';
      ctx.beginPath();
      ctx.arc(mx, my - 22, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(mx - 3, my - 17, 6, 12);
      ctx.fillStyle = '#efe7d4';
      ctx.fillRect(mx - 4, my - 7, 8, 5);
      ctx.strokeStyle = '#5a2e1a';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(mx - 2, my - 2);
      ctx.lineTo(mx - 4 + step, my + 8);
      ctx.moveTo(mx + 2, my - 2);
      ctx.lineTo(mx + 4 - step, my + 8);
      ctx.stroke();
    }
  }
  groundFill(S, ctx, 1320);
  // blocks waiting at the foot of the ramp
  ctx.fillStyle = '#efe5d1';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 4;
  for (const [bx, by] of [[760, 1380], [860, 1400], [800, 1340]] as Array<[number, number]>) {
    ctx.fillRect(bx, by, 90, 60);
    ctx.strokeRect(bx, by, 90, 60);
  }
};

const drawBackground = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  const paint = (e: Env, alpha: number) => {
    useEnv(S, e);
    ctx.save();
    ctx.globalAlpha = alpha;
    drawSky(S, ctx, f);
    if (e.preset === 'quarry') drawQuarry(S, ctx);
    else if (e.preset === 'river') drawRiver(S, ctx, f);
    else if (e.preset === 'boat') drawBoat(S, ctx, f);
    else if (e.preset === 'giza-wide') drawGizaWide(S, ctx, f);
    else drawGiza(S, ctx);
    ctx.restore();
  };
  const {cur, prev, alpha} = envAt(S, f);
  if (prev) paint(prev, 1);
  paint(cur, alpha);
};

const drawBlock = (S: SceneContext, ctx: CanvasRenderingContext2D, hits: number) => {
  const x = S.blockX;
  const y = 1290;
  const w = 330;
  const h = 470;
  // shadow on the sand (sunlight from the right)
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
  // top face
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + 40, y - 46);
  ctx.lineTo(x + w + 40, y - 46);
  ctx.lineTo(x + w, y);
  ctx.closePath();
  ctx.fillStyle = '#fbf1de';
  ctx.fill();
  ctx.stroke();
  // stone grain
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
  // chisel mark deepening over time
  const n = Math.min(hits + 1, 6);
  ctx.strokeStyle = 'rgba(90,60,40,0.8)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(x + 60, y - 22);
  for (let i = 1; i <= n; i++) ctx.lineTo(x + 60 + i * 38, y - 22 + (i % 2 ? 6 : -4));
  ctx.stroke();
};

/* ------------------------------ character ------------------------------ */

// A single continuous limb outline through the middle joint (rounded at the joint, with muscle bulge),
// instead of two joined tubes. prof = radii [root, upper belly, joint, lower belly, tip].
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

// far limbs in side view are drawn a little darker (S.farShade) so near and far read apart
const strokeOrFill = (S: SceneContext, ctx: CanvasRenderingContext2D, pass: 'outline' | 'fill', skin: CanvasGradient | string) => {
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

const drawLeg = (S: SceneContext, ctx: CanvasRenderingContext2D, hipP: V, knee: V, ank: V, skin: CanvasGradient, pass: 'outline' | 'fill', side = false) => {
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

const drawArm = (S: SceneContext, ctx: CanvasRenderingContext2D, s: V, e: V, w: V, h: V, handAng: number, skin: CanvasGradient, pass: 'outline' | 'fill', band: boolean) => {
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

const drawTorso = (S: SceneContext, ctx: CanvasRenderingContext2D, r: Rig, skin: CanvasGradient) => {
  const {neck, sL, sR, hip, waist} = r;
  const dc = dirDeg(r.chestAng); // chest "up" direction
  const pc = dirDeg(r.chestAng + 90); // rightward along the chest
  const pw = dirDeg(r.spineAng + 90); // rightward along the lower back
  const pr = rot(v(1, 0), r.rootTilt); // rightward along the hips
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
  rim(S, ctx, path);
  // pecs follow the chest frame, abs follow the lower-back frame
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
  // multicolored usekh collar (distinctly Egyptian)
  const bands = S.ch.collar;
  if (!bands.length) return;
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

const drawKilt = (S: SceneContext, ctx: CanvasRenderingContext2D, r: Rig) => {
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
  g.addColorStop(0, S.ch.kilt[0]);
  g.addColorStop(1, S.ch.kilt[1]);
  ctx.fillStyle = g;
  ctx.fill();
  // pleats fanning out from the belt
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
  rim(S, ctx, path, S.light.rimCloth);
  // red belt, front flap
  ctx.fillStyle = S.ch.belt;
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

const drawHead = (S: SceneContext, ctx: CanvasRenderingContext2D, r: Rig, f: number, skin: CanvasGradient) => {
  const {head, neck} = r;
  // neck
  capsulePath(ctx, neck, add(head, rot(v(0, 60), r.headTilt)), 46, 46);
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  ctx.fillStyle = skin;
  ctx.fill();
  ctx.save();
  ctx.translate(head.x, head.y);
  ctx.rotate(r.headTilt);
  // ear + gold earring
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
  // face: oval + square jaw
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
  rim(S, ctx, face);
  // beard: dark patch + stubble dots
  ctx.save();
  if (!S.ch.beard) ctx.globalAlpha = 0;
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
  // nose
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-4, -8);
  ctx.quadraticCurveTo(-18, 30, -10, 42);
  ctx.quadraticCurveTo(4, 50, 16, 40);
  ctx.stroke();
  // Egyptian-style lined eyes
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
      // kohl line extended past the outer eye corner
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(ex - 28, ey);
      ctx.quadraticCurveTo(ex, ey - 22, ex + 28, ey);
      ctx.lineTo(ex + s * 18 + 22 * s, ey - 4);
      ctx.stroke();
    }
    // eyebrows
    ctx.lineWidth = 10;
    ctx.beginPath();
    const by = ey - 34 - r.brow * 10;
    ctx.moveTo(ex - 30, by + (s < 0 ? 8 : 0) - (r.brow < 0 ? s * -6 : 0));
    ctx.quadraticCurveTo(ex, by - 10, ex + 30, by + (s > 0 ? 8 : 0) - (r.brow < 0 ? s * 6 : 0));
    ctx.stroke();
  }
  // mustache + mouth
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
  if (S.ch.hair === 'short') {
    // short hair (official's wig style): black hair mass hugging the head, no wrap tail
    const hairP = () => {
      ctx.beginPath();
      ctx.moveTo(-104, 10);
      ctx.bezierCurveTo(-120, -170, 120, -170, 104, 10);
      ctx.lineTo(96, 12);
      ctx.bezierCurveTo(90, -60, 40, -88, 0, -86);
      ctx.bezierCurveTo(-40, -88, -90, -60, -96, 12);
      ctx.closePath();
    };
    hairP();
    ctx.lineWidth = OUT * 2;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = S.ch.hairColor;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 3;
    for (let i = -4; i <= 4; i++) {
      ctx.beginPath();
      ctx.moveTo(i * 20, -118 + Math.abs(i) * 6);
      ctx.lineTo(i * 26, -40);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }
  // head wrap + wrap tail blowing in the wind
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
  wg.addColorStop(0, S.ch.wrap[0]);
  wg.addColorStop(1, S.ch.wrap[1]);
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
  rim(S, ctx, wrap);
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
    ctx.fillStyle = S.ch.wrap[0];
    ctx.fill();
  };
  tail(0, 30);
  tail(1.1, 0);
  ctx.restore();
};

/* ---- side view (profile facing screen right) ---- */

const drawTorsoSide = (S: SceneContext, ctx: CanvasRenderingContext2D, r: Rig, skin: CanvasGradient) => {
  const {neck, hip, waist} = r;
  const dc = dirDeg(r.chestAng); // up along the chest
  const pc = dirDeg(r.chestAng + 90); // forward along the chest
  const pw = dirDeg(r.spineAng + 90); // forward along the lower back
  const uw = dirDeg(r.spineAng);
  const pr = rot(v(1, 0), r.rootTilt);
  const ur = rot(v(0, -1), r.rootTilt);
  const P = (base: V, a: V, ka: number, b?: V, kb = 0) => add(add(base, mul(a, ka)), b ? mul(b, kb) : v(0, 0));
  const path = () => {
    ctx.beginPath();
    const s0 = P(neck, pc, 34, dc, -4); // throat
    ctx.moveTo(s0.x, s0.y);
    let c = P(neck, pc, 80, dc, -24);
    let e = P(neck, pc, 94, dc, -112); // front of the chest
    ctx.quadraticCurveTo(c.x, c.y, e.x, e.y);
    c = P(neck, pc, 96, dc, -168);
    e = P(waist, pw, 66, uw, 6); // under the chest into the belly
    ctx.quadraticCurveTo(c.x, c.y, e.x, e.y);
    c = P(hip, pr, 80, ur, 70);
    e = P(hip, pr, 66, ur, 30); // front of the hips
    ctx.quadraticCurveTo(c.x, c.y, e.x, e.y);
    e = P(hip, pr, -82, ur, 30); // seat
    ctx.lineTo(e.x, e.y);
    c = P(waist, pw, -48);
    e = P(neck, pc, -72, dc, -118); // small of the back curving in, up to the shoulder blade
    ctx.quadraticCurveTo(c.x, c.y, e.x, e.y);
    c = P(neck, pc, -80, dc, -24);
    e = P(neck, pc, -36, dc, -2); // back of the neck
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
  rim(S, ctx, path);
  ctx.save();
  path();
  ctx.clip();
  // muscle lines: under the chest, belly, shoulder blade
  ctx.strokeStyle = 'rgba(60,25,12,0.45)';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  const seg = (a: V, b: V, c2: V) => {
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(b.x, b.y, c2.x, c2.y);
  };
  ctx.beginPath();
  seg(P(neck, pc, 20, dc, -150), P(neck, pc, 60, dc, -172), P(neck, pc, 94, dc, -150));
  for (let i = 0; i < 3; i++) {
    const a = P(waist, uw, 14 - i * 46);
    seg(P(a, pw, 30), P(a, pw, 48, uw, -8), P(a, pw, 62, uw, -2));
  }
  seg(P(neck, pc, -60, dc, -60), P(neck, pc, -34, dc, -100), P(neck, pc, -50, dc, -150));
  ctx.stroke();
  const rr = rng(11);
  for (let i = 0; i < 18; i++) {
    ctx.fillStyle = `rgba(240,225,200,${0.08 + rr() * 0.12})`;
    ctx.beginPath();
    const d = P(neck, pc, -60 + rr() * 140, dc, -40 - rr() * 260);
    ctx.arc(d.x, d.y, 4 + rr() * 10, 0, Math.PI * 2);
    ctx.fill();
  }
  // usekh collar seen from the side: bands sloping from the back of the neck down to the chest
  const bands = S.ch.collar;
  if (bands.length) {
    const cc = P(neck, dc, 14, pc, -6);
    const a0 = (r.chestAng + 90 - 70) * D2R;
    const a1 = (r.chestAng + 90 + 75) * D2R;
    ctx.lineCap = 'butt';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 16 * bands.length + 10;
    ctx.beginPath();
    ctx.arc(cc.x, cc.y, 40 + 8 * bands.length, a0, a1);
    ctx.stroke();
    bands.forEach((col, i) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = 15;
      ctx.beginPath();
      ctx.arc(cc.x, cc.y, 48 + i * 16, a0 + 0.03, a1 - 0.03);
      ctx.stroke();
    });
    for (let i = 0; i <= 9; i++) {
      const t = a0 + 0.05 + (i / 9) * (a1 - a0 - 0.1);
      ctx.beginPath();
      ctx.arc(cc.x + Math.cos(t) * 132, cc.y + Math.sin(t) * 132, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#e3a92c';
      ctx.fill();
    }
  }
  ctx.restore();
};

const drawKiltSide = (S: SceneContext, ctx: CanvasRenderingContext2D, r: Rig) => {
  ctx.save();
  ctx.translate(r.hip.x, r.hip.y);
  ctx.rotate(r.rootTilt);
  const sw = r.kiltSway;
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(-86, -44);
    ctx.lineTo(74, -44);
    ctx.lineTo(112 + sw * 0.6, 186);
    ctx.quadraticCurveTo(10 + sw, 206, -104 + sw, 180);
    ctx.closePath();
  };
  path();
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  const g = ctx.createLinearGradient(-110, 0, 110, 0);
  g.addColorStop(0, S.ch.kilt[0]);
  g.addColorStop(1, S.ch.kilt[1]);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.save();
  path();
  ctx.clip();
  ctx.strokeStyle = 'rgba(120,100,70,0.45)';
  ctx.lineWidth = 3;
  for (let i = -4; i <= 5; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 14, -30);
    ctx.lineTo(i * 22 + sw, 220);
    ctx.stroke();
  }
  ctx.restore();
  rim(S, ctx, path, S.light.rimCloth);
  ctx.fillStyle = S.ch.belt;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.rect(-90, -52, 168, 30);
  ctx.fill();
  ctx.stroke();
  // front apron seen edge-on
  ctx.beginPath();
  ctx.moveTo(52, -22);
  ctx.lineTo(76, -22);
  ctx.lineTo(104 + sw * 0.6, 150);
  ctx.lineTo(80 + sw * 0.6, 150);
  ctx.closePath();
  ctx.fillStyle = '#e9dcbf';
  ctx.fill();
  ctx.stroke();
  ctx.restore();
};

const drawHeadSide = (S: SceneContext, ctx: CanvasRenderingContext2D, r: Rig, f: number, skin: CanvasGradient) => {
  const {head, neck} = r;
  capsulePath(ctx, neck, add(head, rot(v(-18, 64), r.headTilt)), 44, 44);
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  ctx.fillStyle = skin;
  ctx.fill();
  ctx.save();
  ctx.translate(head.x, head.y);
  ctx.rotate(r.headTilt);
  // profile: skull, brow, straight nose, lips, square chin
  const face = () => {
    ctx.beginPath();
    ctx.moveTo(-80, 66);
    ctx.bezierCurveTo(-122, 20, -122, -124, -10, -146);
    ctx.bezierCurveTo(62, -156, 98, -110, 94, -62);
    ctx.quadraticCurveTo(96, -40, 104, -30); // brow ridge
    ctx.quadraticCurveTo(100, -16, 106, -2); // bridge
    ctx.lineTo(130, 32); // nose tip
    ctx.quadraticCurveTo(128, 46, 108, 46);
    ctx.quadraticCurveTo(102, 52, 108, 62); // upper lip
    ctx.quadraticCurveTo(100, 72, 104, 80);
    ctx.quadraticCurveTo(108, 92, 98, 102); // lower lip
    ctx.quadraticCurveTo(106, 120, 88, 134); // chin
    ctx.quadraticCurveTo(40, 144, -10, 112); // jaw line
    ctx.quadraticCurveTo(-44, 92, -80, 66);
    ctx.closePath();
  };
  face();
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  const fg = ctx.createLinearGradient(-110, 0, 130, 0);
  fg.addColorStop(0, '#7a4127');
  fg.addColorStop(0.55, '#b26c41');
  fg.addColorStop(1, '#e2a56c');
  ctx.fillStyle = fg;
  face();
  ctx.fill();
  rim(S, ctx, face);
  // beard along the jaw and chin
  if (S.ch.beard) {
    ctx.save();
    face();
    ctx.clip();
    ctx.beginPath();
    ctx.moveTo(-20, 40);
    ctx.quadraticCurveTo(40, 70, 112, 56);
    ctx.lineTo(120, 150);
    ctx.lineTo(-40, 150);
    ctx.closePath();
    ctx.fillStyle = 'rgba(40,22,14,0.55)';
    ctx.fill();
    const rr = rng(3);
    for (let i = 0; i < 90; i++) {
      ctx.fillStyle = 'rgba(25,12,8,0.5)';
      ctx.fillRect(-10 + rr() * 120, 60 + rr() * 80, 2.5, 4);
    }
    ctx.restore();
    // mustache
    ctx.fillStyle = 'rgba(30,15,10,0.75)';
    ctx.beginPath();
    ctx.moveTo(84, 52);
    ctx.quadraticCurveTo(100, 48, 112, 58);
    ctx.quadraticCurveTo(98, 60, 84, 60);
    ctx.fill();
  }
  ctx.strokeStyle = INK;
  ctx.lineCap = 'round';
  // nostril
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(110, 38, 7, Math.PI * 0.2, Math.PI * 1.1);
  ctx.stroke();
  // eye in profile, with kohl drawn back towards the temple
  const ex = 70;
  const ey = -24;
  if (r.blink) {
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(ex - 22, ey);
    ctx.quadraticCurveTo(ex, ey + 6, ex + 18, ey + 2);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(ex - 20, ey);
    ctx.quadraticCurveTo(ex + 2, ey - 16, ex + 20, ey + 2);
    ctx.quadraticCurveTo(ex + 2, ey + 12, ex - 20, ey);
    ctx.fillStyle = '#fbf6ec';
    ctx.fill();
    ctx.save();
    ctx.clip();
    const ix = ex + 8 + Math.max(-6, Math.min(4, r.look.x * 0.5));
    const iy = ey + r.look.y * 0.6;
    ctx.beginPath();
    ctx.arc(ix, iy, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#4a2a14';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ix + 1, iy, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#0b0705';
    ctx.fill();
    ctx.restore();
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(ex + 22, ey + 2);
    ctx.quadraticCurveTo(ex + 2, ey - 18, ex - 22, ey - 2);
    ctx.lineTo(ex - 46, ey - 4);
    ctx.stroke();
  }
  ctx.lineWidth = 10;
  ctx.beginPath();
  const by = ey - 32 - r.brow * 10;
  ctx.moveTo(ex - 34, by + 4 + (r.brow < 0 ? -4 : 0));
  ctx.quadraticCurveTo(ex, by - 10, ex + 28, by + 6 + (r.brow < 0 ? 8 : 0));
  ctx.stroke();
  // mouth: a gap between the lips, opening with speech
  const m = r.mouth;
  if (m > 0.06) {
    ctx.beginPath();
    ctx.ellipse(100, 74, 10, 3 + m * 11, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#4a1410';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.stroke();
  } else {
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(104, 72);
    ctx.lineTo(86, 74);
    ctx.stroke();
  }
  const ear = () => {
    ctx.beginPath();
    ctx.ellipse(-14, 8, 20, 30, 0.1, 0, Math.PI * 2);
    ctx.lineWidth = OUT;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = '#b06a3e';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(-12, 8, 11, -Math.PI * 0.6, Math.PI * 0.6);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-12, 46, 13, 0, Math.PI * 2);
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#f2b632';
    ctx.stroke();
  };
  if (S.ch.hair === 'short') {
    const hairP = () => {
      ctx.beginPath();
      ctx.moveTo(82, -72);
      ctx.bezierCurveTo(90, -172, -112, -184, -122, -24);
      ctx.quadraticCurveTo(-120, 40, -88, 70);
      ctx.lineTo(-58, 52);
      ctx.quadraticCurveTo(-46, -24, 82, -72);
      ctx.closePath();
    };
    hairP();
    ctx.lineWidth = OUT * 2;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = S.ch.hairColor;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 3;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.moveTo(60 - i * 28, -120 + Math.abs(i - 2) * 6);
      ctx.quadraticCurveTo(-10 - i * 18, -60, -40 - i * 12, 10 + i * 6);
      ctx.stroke();
    }
    ear();
    ctx.restore();
    return;
  }
  // head wrap covering the skull, tail blowing behind
  const wrap = () => {
    ctx.beginPath();
    ctx.moveTo(98, -56);
    ctx.bezierCurveTo(104, -178, -96, -196, -126, -40);
    ctx.quadraticCurveTo(-128, 10, -100, 28);
    ctx.quadraticCurveTo(-36, -36, 98, -56);
    ctx.closePath();
  };
  wrap();
  ctx.lineWidth = OUT * 2;
  ctx.strokeStyle = INK;
  ctx.stroke();
  const wg = ctx.createLinearGradient(-120, 0, 110, 0);
  wg.addColorStop(0, S.ch.wrap[0]);
  wg.addColorStop(1, S.ch.wrap[1]);
  ctx.fillStyle = wg;
  ctx.fill();
  ctx.strokeStyle = 'rgba(120,100,70,0.5)';
  ctx.lineWidth = 4;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(90 - i * 8, -70 - i * 22);
    ctx.quadraticCurveTo(-10, -96 - i * 22, -110 + i * 6, -34 - i * 26);
    ctx.stroke();
  }
  rim(S, ctx, wrap);
  const tail = (off: number, l: number) => {
    const w1 = Math.sin(f / 6 + off) * 22;
    const w2 = Math.sin(f / 6 + off + 1.4) * 30;
    ctx.beginPath();
    ctx.moveTo(-112, -60);
    ctx.bezierCurveTo(-166, -50 + w1, -186, 20 + w2, -166 - l, 70 + w2);
    ctx.lineTo(-144 - l, 80 + w2);
    ctx.bezierCurveTo(-156, 20 + w1, -146, -30, -106, -36);
    ctx.closePath();
    ctx.lineWidth = OUT;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = S.ch.wrap[0];
    ctx.fill();
  };
  tail(0, 30);
  tail(1.1, 0);
  ear();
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

// papyrus scroll: sheet spread between two rollers, with lines of text being written progressively
const drawPapyrus = (ctx: CanvasRenderingContext2D, r: Rig, f: number, view: View = 'front') => {
  const c = sheetAt(r, view);
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.rotate(-0.06);
  ctx.scale(1.3, 1.3);
  ctx.fillStyle = '#e9d9a8';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.rect(-95, -62, 190, 110);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(80,50,20,0.25)';
  ctx.lineWidth = 2;
  for (let x = -85; x < 95; x += 12) {
    ctx.beginPath();
    ctx.moveTo(x, -60);
    ctx.lineTo(x, 46);
    ctx.stroke();
  }
  // handwriting: lines appear progressively as writing proceeds
  const done = f / 90;
  ctx.strokeStyle = 'rgba(30,20,10,0.85)';
  ctx.lineWidth = 3;
  const rr = rng(5);
  for (let line = 0; line < 4; line++) {
    const fill = Math.max(0, Math.min(1, done - Math.floor(done / 4) * 4 - line));
    if (fill <= 0) continue;
    let x = -80;
    while (x < -80 + 160 * fill) {
      const w2 = 6 + rr() * 10;
      ctx.beginPath();
      ctx.moveTo(x, -38 + line * 22);
      ctx.lineTo(x + w2 * 0.5, -46 + line * 22 + rr() * 6);
      ctx.lineTo(x + w2, -38 + line * 22);
      ctx.stroke();
      x += w2 + 4;
    }
  }
  for (const sx of [-1, 1]) {
    ctx.fillStyle = '#d6c08a';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.roundRect(sx * 95 - 14, -72, 28, 130, 12);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
  // reed pen in the right hand
  ctx.strokeStyle = '#7a5a2a';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(r.hR.x, r.hR.y);
  ctx.lineTo(r.hR.x + 40, r.hR.y - 70);
  ctx.stroke();
};

// oar: shaft in both hands, resting on the right oarlock, blade pointing down into the water
const drawOar = (ctx: CanvasRenderingContext2D, r: Rig) => {
  const grip = lerpV(r.hL, r.hR, 0.5);
  const lock = add(r.hip, v(150, 40));
  const d = sub(lock, grip);
  const l = len(d) || 1;
  const dir = mul(d, 1 / l);
  const blade = add(lock, mul(dir, 520));
  ctx.strokeStyle = INK;
  ctx.lineWidth = 22;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(grip.x - dir.x * 60, grip.y - dir.y * 60);
  ctx.lineTo(blade.x, blade.y);
  ctx.stroke();
  ctx.strokeStyle = '#8a5a32';
  ctx.lineWidth = 12;
  ctx.stroke();
  ctx.save();
  ctx.translate(blade.x, blade.y);
  ctx.rotate(Math.atan2(dir.y, dir.x));
  ctx.fillStyle = '#7a4b2a';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.ellipse(40, 0, 70, 24, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  ctx.lineCap = 'butt';
};

const drawCharacter = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  const r = rigAt(S, f);
  const skin = skinGrad(S, ctx);
  const view = viewAt(S, f);
  // shadow under the feet
  ctx.fillStyle = 'rgba(70,25,15,0.35)';
  ctx.beginPath();
  if (view === 'side') ctx.ellipse(r.hip.x + 10, GROUND + 4, 210, 30, 0, 0, Math.PI * 2);
  else ctx.ellipse(r.hip.x - 60, GROUND + 4, 260, 34, 0, 0, Math.PI * 2); // follows root motion
  ctx.fill();
  if (view === 'side') return drawCharacterSide(S, ctx, f, r, skin);
  const act = itemAt(S, f)?.type;
  const leftFront = act === 'write' || act === 'row'; // left hand holds an item in front of the body
  const drawLeftArm = () => {
    drawArm(S, ctx, r.sL, r.eL, r.wL, r.hL, r.handAngL, skin, 'outline', true);
    drawArm(S, ctx, r.sL, r.eL, r.wL, r.hL, r.handAngL, skin, 'fill', true);
  };
  if (!leftFront) drawLeftArm();
  // legs: stroke both outlines first, then fill, so the seam doesn't show
  drawLeg(S, ctx, r.hipL, r.kneeL, r.ankL, skin, 'outline');
  drawLeg(S, ctx, r.hipR, r.kneeR, r.ankR, skin, 'outline');
  drawLeg(S, ctx, r.hipL, r.kneeL, r.ankL, skin, 'fill');
  drawLeg(S, ctx, r.hipR, r.kneeR, r.ankR, skin, 'fill');
  drawTorso(S, ctx, r, skin);
  drawKilt(S, ctx, r);
  const prop = S.actors[S.actorIdx]?.prop ?? 'mallet';
  if (prop === 'papyrus') {
    if (act === 'write') drawPapyrus(ctx, r, f);
    else drawScroll(ctx, r);
  }
  if (prop === 'oar') drawOar(ctx, r);
  if (leftFront) drawLeftArm();
  // layer order: when the mallet is raised behind the head, draw right arm + mallet before the head (so it sits behind)
  const behindHead = r.hR.y < r.head.y + 60;
  const drawRightArm = () => drawRightArmAndProp(S, ctx, f, r, skin, prop);
  if (behindHead) drawRightArm();
  drawHead(S, ctx, r, f, skin);
  if (!behindHead) drawRightArm();
  return r;
};

// not writing: scroll rolled up, held in the left hand
const drawScroll = (ctx: CanvasRenderingContext2D, r: Rig) => {
  ctx.save();
  ctx.translate(r.hL.x, r.hL.y);
  ctx.rotate(r.handAngL + Math.PI / 2);
  ctx.fillStyle = '#e2cf98';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.roundRect(-22, -95, 44, 190, 18);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(90,60,25,0.5)';
  ctx.lineWidth = 3;
  for (const y of [-60, 0, 60]) {
    ctx.beginPath();
    ctx.moveTo(-20, y);
    ctx.lineTo(20, y);
    ctx.stroke();
  }
  ctx.restore();
};

// right arm with the mallet (and its motion trail during the swing)
const drawRightArmAndProp = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number, r: Rig, skin: CanvasGradient, prop: Prop) => {
  const hs = prop === 'mallet' ? clipStateAt(S, f) : undefined;
  const tr = hs?.clip.trail;
  if (hs && tr) {
    const k = hs.k;
    if (k > tr[0] && k < tr[1]) {
      for (let i = 3; i >= 1; i--) {
        const p = rigAt(S, f - i * 0.6);
        drawMallet(ctx, p.hR, p.mallet, 0.12 * (4 - i));
      }
    }
  }
  if (prop === 'mallet') drawMallet(ctx, r.hR, r.mallet);
  drawArm(S, ctx, r.sR, r.eR, r.wR, r.hR, r.handAngR, skin, 'outline', true);
  drawArm(S, ctx, r.sR, r.eR, r.wR, r.hR, r.handAngR, skin, 'fill', true);
};

// Side view layer order, back to front: far (left) arm, far leg, near leg, torso, kilt, held items, head,
// near (right) arm with its prop. Far limbs are shaded darker.
const drawCharacterSide = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number, r: Rig, skin: CanvasGradient) => {
  const act = itemAt(S, f)?.type;
  const prop = S.actors[S.actorIdx]?.prop ?? 'mallet';
  S.farShade = 0.22;
  drawArm(S, ctx, r.sL, r.eL, r.wL, r.hL, r.handAngL, skin, 'outline', true);
  drawArm(S, ctx, r.sL, r.eL, r.wL, r.hL, r.handAngL, skin, 'fill', true);
  drawLeg(S, ctx, r.hipL, r.kneeL, r.ankL, skin, 'outline', true);
  drawLeg(S, ctx, r.hipL, r.kneeL, r.ankL, skin, 'fill', true);
  S.farShade = 0;
  drawLeg(S, ctx, r.hipR, r.kneeR, r.ankR, skin, 'outline', true);
  drawLeg(S, ctx, r.hipR, r.kneeR, r.ankR, skin, 'fill', true);
  drawTorsoSide(S, ctx, r, skin);
  drawKiltSide(S, ctx, r);
  if (prop === 'papyrus') {
    if (act === 'write') drawPapyrus(ctx, r, f, 'side');
    else drawScroll(ctx, r);
  }
  if (prop === 'oar') drawOar(ctx, r);
  drawHeadSide(S, ctx, r, f, skin);
  drawRightArmAndProp(S, ctx, f, r, skin, prop);
  return r;
};
/* ------------------------------ effects ------------------------------ */

const drawDust = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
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
    ctx.fillStyle = `rgba(${S.light.dust},${a * (S.light.dustA ?? 1)})`;
    ctx.beginPath();
    ctx.arc(x, y, size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
};

const drawImpact = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  const imp = impactAt(S, f);
  if (!imp) return;
  const {t, hits} = imp; // t: 0 → 1 after the hit
  const r0 = rigAt(S, imp.f0);
  const head = add(r0.hR, v(Math.cos(r0.mallet) * 280, Math.sin(r0.mallet) * 280));
  const hit = v(head.x, Math.max(1246, head.y + 20));
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // flash
  const fl = ctx.createRadialGradient(hit.x, hit.y, 0, hit.x, hit.y, 220);
  fl.addColorStop(0, `rgba(255,240,200,${0.9 * (1 - t) ** 2})`);
  fl.addColorStop(1, 'rgba(255,160,60,0)');
  ctx.fillStyle = fl;
  ctx.fillRect(hit.x - 240, hit.y - 240, 480, 480);
  // sparks with trails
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
  // stone chips and dust bursting out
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

const drawFrame = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const mainA = S.actors.find((a) => a.main) ?? S.actors[0];
  if (mainA) useActor(S, mainA);
  // camera: follow the scene camera (if any), otherwise slow push-in; shake on impact
  const tcam = smooth(f / Math.max(1, S.frames - 1));
  const cam = S.camera
    ? {zoom: lerp(S.camera.from.zoom, S.camera.to.zoom, tcam), x: lerp(S.camera.from.x, S.camera.to.x, tcam), y: lerp(S.camera.from.y, S.camera.to.y, tcam)}
    : {zoom: 1 + (f / S.frames) * 0.06, x: W / 2, y: H * 0.6};
  let sx = 0;
  let sy = 0;
  if (envAt(S, f).cur.preset === 'boat') {
    sx += Math.sin(f / 31) * 4;
    sy += Math.sin(f / 23) * 6;
  }
  const imp = impactAt(S, f);
  if (imp) {
    if (imp.k < imp.at + 0.1) {
      sx = Math.sin(f * 11) * 9;
      sy = Math.cos(f * 13) * 6;
    }
  }
  // keep the frame from revealing background edges: camera center is clamped by zoom level
  const halfW = W / 2 / cam.zoom;
  const halfH = (H * 0.6) / cam.zoom;
  const camX = Math.max(halfW, Math.min(W - halfW, cam.x));
  const camY = Math.max(halfH, Math.min(H - (H * 0.4) / cam.zoom, cam.y));
  ctx.translate(W / 2 + sx, H * 0.6 + sy);
  ctx.scale(cam.zoom, cam.zoom);
  ctx.translate(-camX, -camY);
  drawBackground(S, ctx, f);
  const ev = envAt(S, f);
  const blockA = (ev.cur.block ? ev.alpha : 0) + (ev.prev?.block ? 1 - ev.alpha : 0);
  if (blockA > 0.01) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, blockA);
    drawBlock(S, ctx, hitsBefore(S, f));
    ctx.restore();
  }
  useEnv(S, ev.cur); // character takes the current shot's lighting
  // far actors (feet higher on screen) are drawn first
  for (const a of [...S.actors].sort((p, q) => p.ground - q.ground)) {
    useActor(S, a);
    // turning between front and side: narrow the figure for a few frames so the switch reads as a turn
    const it = itemAt(S, f);
    const turnT = it && it.s > 0 && viewAt(S, it.s - 1) !== viewAt(S, f) ? (f - it.s) / TURN : 1;
    const turn = turnT < 1 ? 0.72 + 0.28 * smooth(turnT) : 1;
    ctx.save();
    if (turn < 1) {
      const px = a.cx + travelAt(S, f) * a.scale * (a.flip ? -1 : 1); // hips on screen
      ctx.translate(px, a.ground);
      ctx.scale(turn, 1);
      ctx.translate(-px, -a.ground);
    }
    ctx.translate(a.cx, a.ground);
    ctx.scale(a.flip ? -a.scale : a.scale, a.scale);
    ctx.translate(-a.cx, -GROUND);
    drawCharacter(S, ctx, f);
    if (a.prop === 'mallet') drawImpact(S, ctx, f);
    ctx.restore();
  }
  if (mainA) useActor(S, mainA);
  if (S.light.tint) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = S.light.tint;
    ctx.fillRect(-100, -100, W + 200, H + 200);
    ctx.restore();
  }
  drawDust(S, ctx, f);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  drawVignette(ctx);
};

/* ------------------------------ React ------------------------------ */

const Caption: React.FC<{S: SceneContext; f: number}> = ({S, f}) => {
  const cur = captionAt(S, f);
  if (!cur) return null;
  const s = spring({frame: f - cur.at - 3, fps: S.fps, config: {damping: 14}});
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

export const CanvasScene: React.FC<SceneSpec> = (spec) => {
  // Same key as the old module-level configure(): an equal spec keeps its context and caches across frames.
  const key = JSON.stringify(spec);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const S = useMemo(() => createSceneContext(spec), [key]);
  const f = useCurrentFrame();
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (ctx) drawFrame(S, ctx, f);
  }, [f, S]);
  const impacts = impactFrames(S);
  return (
    <AbsoluteFill style={{fontFamily, background: '#000'}}>
      <canvas ref={ref} width={W} height={H} style={{width: W, height: H}} />
      <Caption S={S} f={f} />
      {S.audio.ambience ? <Audio src={staticFile(S.audio.ambience)} volume={S.narration.length ? 0.25 : 0.5} loop /> : null}
      {S.narration.map((n) =>
        n.audio ? (
          <Sequence key={`n${n.s}`} from={n.s} durationInFrames={Math.max(1, n.e - n.s + 15)}>
            <Audio src={staticFile(n.audio)} />
          </Sequence>
        ) : null,
      )}
      {S.audio.impact
        ? impacts.map((t) => (
            <Sequence key={t} from={t} durationInFrames={6}>
              <Audio src={staticFile(S.audio.impact!)} />
            </Sequence>
          ))
        : null}
    </AbsoluteFill>
  );
};

// Video length comes from the JSON; invalid JSON stops the render and prints a clear error.
/* ------------------------------ libraries ------------------------------ */
// public/library/characters/<id>.json  appearance (+ acting notes for script writers; the engine ignores them)
// public/library/motions/<id>.json     motion clips shared by every character
// public/library/sets/<id>.json        location + lighting + camera + ambience + staging slots

export type CharacterProfile = {
  id: string;
  name: string;
  role?: string;
  appearance: Look2;
  [extra: string]: unknown;
};
export type SetProfile = {
  id: string;
  description?: string;
  background: NonNullable<SceneSpec['background']>;
  camera?: SceneSpec['camera'];
  block?: SceneSpec['block'];
  audio?: SceneSpec['audio'];
  slots?: SceneSpec['slots'];
};

const loadJson = async <T,>(kind: string, id: string): Promise<T> => {
  const res = await fetch(staticFile(`library/${kind}/${id}.json`));
  if (!res.ok) throw new Error(`${kind.slice(0, -1)} "${id}" not found (public/library/${kind}/${id}.json)`);
  return (await res.json()) as T;
};

// set → scene: the set is the base, anything written in the scene wins
const resolveSet = async (props: SceneSpec): Promise<SceneSpec> => {
  if (!props.set) return props;
  const set = await loadJson<SetProfile>('sets', props.set);
  return {
    ...props,
    background: {...set.background, ...(props.background ?? {})},
    camera: props.camera ?? set.camera,
    block: {...(set.block ?? {}), ...(props.block ?? {})},
    audio: {...(set.audio ?? {}), ...(props.audio ?? {})},
    slots: {...(set.slots ?? {}), ...(props.slots ?? {})},
  };
};

const resolveCharacters = async (props: SceneSpec): Promise<SceneSpec> => {
  let out = props;
  const app = async (ref: string) => {
    const prof = await loadJson<CharacterProfile>('characters', ref);
    if (!prof.appearance) throw new Error(`character "${ref}" has no "appearance"`);
    return prof.appearance;
  };
  if (props.character?.ref) out = {...out, character: {...(await app(props.character.ref)), ...props.character}};
  if (props.cast) out = {...out, cast: await Promise.all(props.cast.map(async (a) => (a.ref ? {...(await app(a.ref)), ...a} : a)))};
  return out;
};

const resolveMotions = async (props: SceneSpec): Promise<SceneSpec> => {
  const ids = new Set<string>(['idle', 'talk-open', 'talk-side']);
  for (const it of props.timeline) if (it.type !== 'say') ids.add(it.type);
  for (const a of props.cast ?? []) if (a.action) ids.add(a.action);
  const motions: Record<string, MotionClip> = {};
  for (const id of ids) motions[id] = await loadJson<MotionClip>('motions', id);
  return {...props, motions};
};

// Checks that need the libraries: motion requirements (prop, block) against the actor and the location.
const checkRequirements = (props: SceneSpec): string[] => {
  const err: string[] = [];
  const main = props.cast ? props.cast.find((a) => a.main) ?? (props.cast.length === 1 ? props.cast[0] : undefined) : {prop: 'mallet' as Prop};
  const mainProp = main ? main.prop ?? (props.cast ? 'mallet' : 'mallet') : undefined;
  props.timeline.forEach((it, i) => {
    if (it.type === 'say') return;
    const req = props.motions?.[it.type]?.requires;
    if (!req) return;
    if (!main) err.push(`timeline[${i}] "${it.type}" needs a main actor, but the cast is empty`);
    if (req.prop && mainProp !== req.prop) err.push(`timeline[${i}] "${it.type}" needs the main actor to hold "${req.prop}" (has "${mainProp}")`);
    if (req.block) {
      const sh = (props.shots ?? []).find((x) => it.start >= x.start - 1e-6 && it.start < x.end);
      const preset = sh?.preset ?? props.background?.preset;
      if (!hasBlock(preset, props)) err.push(`timeline[${i}] "${it.type}" needs a stone block, but "${preset}" has none`);
    }
  });
  (props.cast ?? []).forEach((a, i) => {
    const req = a.action ? props.motions?.[a.action]?.requires : undefined;
    if (!a.main && req?.block) err.push(`cast[${i}]: extras cannot use "${a.action}" (needs the block; only the main actor can)`);
    if (!a.main && req?.prop && (a.prop ?? (a.action === 'row' ? 'oar' : 'none')) !== req.prop) err.push(`cast[${i}]: "${a.action}" needs prop "${req.prop}"`);
  });
  return err;
};

// Video length comes from the JSON; an invalid JSON stops the render with a readable list of errors.
export const calculateSceneMetadata: CalculateMetadataFunction<SceneSpec> = async ({props}) => {
  const withSet = await resolveSet(props);
  const errors = validateSpec(withSet);
  if (errors.length) throw new Error('Invalid scene JSON:\n- ' + errors.join('\n- '));
  const resolved = await resolveMotions(await resolveCharacters(withSet));
  const req = checkRequirements(resolved);
  if (req.length) throw new Error('Invalid scene JSON:\n- ' + req.join('\n- '));
  const fps = props.fps ?? DEFAULTS.fps;
  return {durationInFrames: Math.round(props.durationSec * fps), fps, props: resolved};
};
