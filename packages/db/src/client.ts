import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import * as schema from './schema.js';

export type Db = NodePgDatabase<typeof schema>;

/** Drizzle over the process's one pool (see createPool). */
export const createDb = (pool: pg.Pool): Db => drizzle(pool, { schema });
