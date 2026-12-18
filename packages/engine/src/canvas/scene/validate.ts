// Checks on the scene JSON: structure first, then what the loaded libraries require (nuoikenh#95).
import {VIEWS, hasBlock} from './defaults';
import type {Prop, SceneSpec} from './types';

// Structural checks on the scene JSON (run before libraries are loaded).
// presets: the environment ids the registry knows (ENVIRONMENT_IDS); scene/ does not import the drawing.
export const validateSpec = (spec: SceneSpec, presets: readonly string[]): string[] => {
  const unknown = (p: string) => `"${p}" is not a known environment (${presets.join(', ')})`;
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
  if (spec?.background?.preset && !presets.includes(spec.background.preset)) err.push(`background.preset ${unknown(spec.background.preset)}`);
  (spec?.shots ?? []).forEach((sh, i, arr) => {
    if (!(sh.end > sh.start)) err.push(`shots[${i}]: end must be greater than start`);
    if (i > 0 && Math.abs(sh.start - arr[i - 1].end) > 0.05) err.push(`shots[${i}] must start where the previous shot ends (${arr[i - 1].end})`);
    if (sh.preset && !presets.includes(sh.preset)) err.push(`shots[${i}].preset ${unknown(sh.preset)}`);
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

// Checks that need the libraries: motion requirements (prop, block) against the actor and the location.
export const checkRequirements = (props: SceneSpec): string[] => {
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
