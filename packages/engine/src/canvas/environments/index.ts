// The environment registry (nuoikenh#96). A scene's preset must be one of these ids; validateSpec rejects any other.
// To add an environment: a file here exporting an Environment, then one entry below.
import {boat} from './boat';
import {giza} from './giza';
import {gizaWide} from './giza-wide';
import {quarry} from './quarry';
import {river} from './river';
import type {Environment} from './types';

export type {Environment} from './types';

export const ENVIRONMENTS: Record<string, Environment> = Object.fromEntries([giza, gizaWide, quarry, river, boat].map((e) => [e.id, e]));

export const ENVIRONMENT_IDS: readonly string[] = Object.keys(ENVIRONMENTS);

// Validation has already rejected unknown ids; reaching here with one is a bug.
export const environmentFor = (id: string): Environment => {
  const e = ENVIRONMENTS[id];
  if (!e) throw new Error(`environment "${id}" is not in the registry (${ENVIRONMENT_IDS.join(', ')})`);
  return e;
};
