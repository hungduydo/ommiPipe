import type pg from 'pg';
import { DIRECTUS_ROLE } from './login.js';
import type { SqlClient } from './sql.js';

/**
 * Directus's own tables and the `directus_rw` login (nuoikenh#89, TL design). `migrate` runs both on every
 * run, after the migrations.
 */

/**
 * Moves every `directus_*` table, view and stand-alone sequence in public that `directus_rw` does not own yet
 * over to it, in one transaction: the install made before #89, when Directus logged in as the owner. A
 * table's own sequences (serial and identity columns) and indexes move with it. Only `directus_*` objects,
 * never `REASSIGN OWNED`, which would move our own tables too. Running it again changes nothing. Returns
 * the names moved.
 */
export async function adoptDirectusTables(pool: pg.Pool): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const moved: string[] = [];
    // Tables and views first: that also moves the sequences they own.
    const relations = await client.query<{ name: string; kind: string }>(
      `select c.relname as name, c.relkind as kind from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relname like 'directus\\_%' and c.relkind in ('r', 'p', 'v', 'm', 'f')
          and c.relowner <> $1::regrole
        order by c.relname`,
      [DIRECTUS_ROLE],
    );
    for (const { name, kind } of relations.rows) {
      const what = kind === 'v' ? 'view' : kind === 'm' ? 'materialized view' : kind === 'f' ? 'foreign table' : 'table';
      await client.query(`alter ${what} public.${quoteIdent(name)} owner to ${DIRECTUS_ROLE}`);
      moved.push(name);
    }
    // Then sequences no table owns (a table-owned one can't be moved on its own, and has moved already).
    const sequences = await client.query<{ name: string }>(
      `select c.relname as name from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relname like 'directus\\_%' and c.relkind = 'S'
          and c.relowner <> $1::regrole
          and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype in ('a', 'i'))
        order by c.relname`,
      [DIRECTUS_ROLE],
    );
    for (const { name } of sequences.rows) {
      await client.query(`alter sequence public.${quoteIdent(name)} owner to ${DIRECTUS_ROLE}`);
      moved.push(name);
    }
    await client.query('commit');
    return moved;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Everything in public that `directus_rw` owns and that is not a `directus_*` object (TL on #89). Its only
 * extra right is CREATE on public, for its own tables. A function, operator or type of its own there could
 * be picked up by one of ours instead of the built-in (the CVE-2018-1058 pattern); our SECURITY DEFINER
 * functions pin pg_catalog first and pg_temp last, and this check closes the rest. An index or sequence
 * counts by the table it belongs to. Empty is the only good answer.
 */
export async function foreignDirectusObjects(db: SqlClient): Promise<string[]> {
  const { rows } = await db.query<{ object: string }>(
    `with me as (select $1::regrole as role)
     select 'relation ' || c.relname as object from pg_class c, me
      where c.relnamespace = 'public'::regnamespace and c.relowner = me.role
        and c.relkind not in ('i', 'I', 'S', 't') and c.relname not like 'directus\\_%'
     union all
     select 'index or sequence ' || c.relname from pg_class c, me
      where c.relnamespace = 'public'::regnamespace and c.relowner = me.role and c.relkind in ('i', 'I', 'S')
        and coalesce(
              (select t.relname from pg_index x join pg_class t on t.oid = x.indrelid where x.indexrelid = c.oid),
              (select t.relname from pg_depend d join pg_class t on t.oid = d.refobjid
                where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype in ('a', 'i') limit 1),
              c.relname) not like 'directus\\_%'
     union all
     select 'function ' || p.oid::regprocedure::text from pg_proc p, me
      where p.pronamespace = 'public'::regnamespace and p.proowner = me.role and p.proname not like 'directus\\_%'
     union all
     select 'operator ' || o.oid::regoperator::text from pg_operator o, me
      where o.oprnamespace = 'public'::regnamespace and o.oprowner = me.role
     union all
     select 'type ' || t.typname from pg_type t, me
      where t.typnamespace = 'public'::regnamespace and t.typowner = me.role and t.typrelid = 0 and t.typelem = 0
        and t.typname not like 'directus\\_%'
     union all
     select 'collation ' || l.collname from pg_collation l, me
      where l.collnamespace = 'public'::regnamespace and l.collowner = me.role
     order by 1`,
    [DIRECTUS_ROLE],
  );
  return rows.map((r) => r.object);
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
