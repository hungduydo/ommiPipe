// The scene JSON (SceneSpec) and the library profiles it refers to (nuoikenh#95).
// Validation moves to zod in nuoikenh#54.
import type {PoseField, PoseKey} from '../core/pose';

export type Gesture = 'none' | 'open' | 'side';

export type Mood = 'sunset' | 'dawn' | 'night' | 'day';

// An environment id from the registry (src/canvas/environments/index.ts); validateSpec checks it.
export type Preset = string;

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
