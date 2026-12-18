import { PGBOSS_SCHEMA } from '@nuoikenh/db';

/**
 * Where pg-boss keeps its queue (nuoikenh#78). Migration 0001_runtime_role creates the `pgboss`
 * schema owned by `app_rw`, the worker's login. pg-boss migrates its own tables in it on start, but
 * must not try to create the schema: that needs CREATE on the database, which `app_rw` does not have.
 */
export const bossStorage = { schema: PGBOSS_SCHEMA, createSchema: false } as const;
