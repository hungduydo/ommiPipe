// Run by tools/test_environments.py (nuoikenh#96): prints, as JSON, what validation says about presets.
import {ENVIRONMENT_IDS, ENVIRONMENTS, environmentFor} from '../../src/canvas/environments/index';
import type {SceneSpec} from '../../src/canvas/scene/types';
import {validateSpec} from '../../src/canvas/scene/validate';

const scene = (preset?: string, shot?: string): SceneSpec =>
  ({
    durationSec: 2,
    timeline: [{type: 'idle', start: 0, end: 2}],
    ...(preset ? {background: {preset}} : {}),
    ...(shot ? {shots: [{start: 0, end: 2, preset: shot}]} : {}),
  }) as SceneSpec;

let thrown = '';
try {
  environmentFor('mars');
} catch (e) {
  thrown = (e as Error).message;
}

console.log(
  JSON.stringify({
    ids: ENVIRONMENT_IDS,
    idsMatchKeys: ENVIRONMENT_IDS.every((id) => ENVIRONMENTS[id].id === id),
    known: Object.fromEntries(ENVIRONMENT_IDS.map((id) => [id, [...validateSpec(scene(id), ENVIRONMENT_IDS), ...validateSpec(scene(undefined, id), ENVIRONMENT_IDS)]])),
    none: validateSpec(scene(), ENVIRONMENT_IDS),
    background: validateSpec(scene('mars'), ENVIRONMENT_IDS),
    shot: validateSpec(scene(undefined, 'mars'), ENVIRONMENT_IDS),
    thrown,
  }),
);
