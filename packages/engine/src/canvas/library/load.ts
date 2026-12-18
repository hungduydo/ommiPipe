// Loading the shared libraries a scene refers to, from public/library (nuoikenh#96):
// characters/<id>.json  appearance (+ acting notes for script writers; the engine ignores them)
// motions/<id>.json     motion clips shared by every character
// sets/<id>.json        location + lighting + camera + ambience + staging slots
import {staticFile} from 'remotion';
import type {CharacterProfile, MotionClip, SceneSpec, SetProfile} from '../scene/types';

export const loadJson = async <T,>(kind: string, id: string): Promise<T> => {
  const res = await fetch(staticFile(`library/${kind}/${id}.json`));
  if (!res.ok) throw new Error(`${kind.slice(0, -1)} "${id}" not found (public/library/${kind}/${id}.json)`);
  return (await res.json()) as T;
};

// set → scene: the set is the base, anything written in the scene wins
export const resolveSet = async (props: SceneSpec): Promise<SceneSpec> => {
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

export const resolveCharacters = async (props: SceneSpec): Promise<SceneSpec> => {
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

export const resolveMotions = async (props: SceneSpec): Promise<SceneSpec> => {
  const ids = new Set<string>(['idle', 'talk-open', 'talk-side']);
  for (const it of props.timeline) if (it.type !== 'say') ids.add(it.type);
  for (const a of props.cast ?? []) if (a.action) ids.add(a.action);
  const motions: Record<string, MotionClip> = {};
  for (const id of ids) motions[id] = await loadJson<MotionClip>('motions', id);
  return {...props, motions};
};
