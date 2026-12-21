import type { ChannelSettingsPatch, PostingPlan } from '@nuoikenh/domain';
import type { SqlClient } from './sql.js';

/**
 * Niches and channel settings (nuoikenh#84, design #61 §4). Validate with the zod schemas of
 * `@nuoikenh/domain` first; these functions turn the database's refusals into typed errors. A niche
 * or status change records its period through the `channel_periods_follow` trigger, in the same
 * statement as the change.
 */

export interface Niche {
  id: string;
  name: string;
  openedAt: Date;
}

export interface ChannelSettings {
  id: string;
  nicheId: string;
  platform: string;
  externalAccountId: string;
  displayName: string;
  language: string;
  timezone: string;
  reviewMode: string;
  postingPlan: PostingPlan;
  status: string;
  nurturedFrom: string | null;
}

export interface NichePeriod {
  nicheId: string;
  fromDate: string;
  toDate: string | null;
}

export class DuplicateNicheError extends Error {
  constructor(public readonly nicheName: string) {
    super(`a niche named "${nicheName}" already exists (names ignore case)`);
    this.name = 'DuplicateNicheError';
  }
}

export class UnknownNicheError extends Error {
  constructor(public readonly nicheId: string) {
    super(`niche ${nicheId} does not exist`);
    this.name = 'UnknownNicheError';
  }
}

const pgError = (error: unknown) => (error ?? {}) as { code?: string; constraint?: string };

/**
 * Who made a change through the api (nuoikenh#87, ADR-021): the owner's Directus user id, taken from
 * `X-Actor` only after the service token was checked. Every api write records it in `audit_log`, in
 * the same statement as the change.
 */
export interface Actor {
  kind: 'owner';
  id: string;
}

export async function createNiche(db: SqlClient, input: { name: string }, actor: Actor): Promise<Niche> {
  try {
    const { rows } = await db.query<Niche>(
      `with niche as (insert into niches (name) values ($1) returning id, name, opened_at),
       audit as (
         insert into audit_log (actor_kind, actor, action, subject_type, subject_id, details)
         select 'owner', $2, 'niche.create', 'niche', id::text, jsonb_build_object('name', name) from niche
       )
       select id, name, opened_at as "openedAt" from niche`,
      [input.name, actor.id],
    );
    return rows[0]!;
  } catch (error) {
    if (pgError(error).code === '23505' && pgError(error).constraint === 'niches_name_lower_unique') {
      throw new DuplicateNicheError(input.name);
    }
    throw error;
  }
}

const CHANNEL_COLUMNS = `id, niche_id as "nicheId", platform, external_account_id as "externalAccountId",
  display_name as "displayName", language, timezone, review_mode as "reviewMode", posting_plan as "postingPlan",
  status, to_char(nurtured_from, 'YYYY-MM-DD') as "nurturedFrom"`;

export async function getChannel(db: SqlClient, id: string): Promise<ChannelSettings | undefined> {
  const { rows } = await db.query<ChannelSettings>(`select ${CHANNEL_COLUMNS} from channels where id = $1`, [id]);
  return rows[0];
}

/** The columns `PATCH /channels/:id` may set, and how each value is passed. */
const PATCH_COLUMNS = [
  ['niche_id', (p: ChannelSettingsPatch) => p.niche_id, ''],
  ['language', (p: ChannelSettingsPatch) => p.language, ''],
  ['timezone', (p: ChannelSettingsPatch) => p.timezone, ''],
  ['posting_plan', (p: ChannelSettingsPatch) => (p.posting_plan === undefined ? undefined : JSON.stringify(p.posting_plan)), '::jsonb'],
] as const;

/**
 * Changes only this channel's settings, in one statement. Returns undefined for an unknown channel;
 * throws `UnknownNicheError` for an unknown niche. Nothing is written in either case.
 */
export async function updateChannelSettings(
  db: SqlClient,
  id: string,
  patch: ChannelSettingsPatch,
  actor: Actor,
): Promise<ChannelSettings | undefined> {
  const values: unknown[] = [id, actor.id, JSON.stringify(patch)];
  const sets: string[] = [];
  for (const [column, read, cast] of PATCH_COLUMNS) {
    const value = read(patch);
    if (value === undefined) continue;
    values.push(value);
    sets.push(`${column} = $${values.length}${cast}`);
  }
  if (sets.length === 0) return getChannel(db, id);
  try {
    const { rows } = await db.query<ChannelSettings>(
      `with changed as (update channels set ${sets.join(', ')} where id = $1 returning *),
       audit as (
         insert into audit_log (actor_kind, actor, action, subject_type, subject_id, channel_id, details)
         select 'owner', $2, 'channel.settings', 'channel', id::text, id, $3::jsonb from changed
       )
       select ${CHANNEL_COLUMNS} from changed`,
      values,
    );
    return rows[0];
  } catch (error) {
    if (pgError(error).code === '23503' && pgError(error).constraint === 'channels_niche_id_niches_id_fk') {
      throw new UnknownNicheError(patch.niche_id ?? '');
    }
    throw error;
  }
}

/** A channel's niche history, oldest first. */
export async function listNichePeriods(db: SqlClient, channelId: string): Promise<NichePeriod[]> {
  const { rows } = await db.query<NichePeriod>(
    `select niche_id as "nicheId", to_char(from_date, 'YYYY-MM-DD') as "fromDate", to_char(to_date, 'YYYY-MM-DD') as "toDate"
       from channel_niche_periods where channel_id = $1 order by created_at, from_date`,
    [channelId],
  );
  return rows;
}

/**
 * The channel for a platform account that has just been connected (nuoikenh#86, design #61 §1). A
 * new account becomes a channel in `setup` with the design defaults: English, `review_first`, 1 post
 * a day and 3 Shorts a week. An account that is already a channel is returned as it is, unchanged
 * (AC 2): connecting again never moves it to another niche or creates a second channel.
 */
export async function connectChannel(
  db: SqlClient,
  input: { platform: string; externalAccountId: string; displayName: string; nicheId: string; timezone: string },
): Promise<{ channel: ChannelSettings; created: boolean }> {
  try {
    const inserted = await db.query<ChannelSettings>(
      `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status)
       values ($1, $2, $3, $4, 'en', $5, 'setup')
       on conflict (platform, external_account_id) do nothing
       returning ${CHANNEL_COLUMNS}`,
      [input.nicheId, input.platform, input.externalAccountId, input.displayName, input.timezone],
    );
    if (inserted.rows[0]) return { channel: inserted.rows[0], created: true };
  } catch (error) {
    if (pgError(error).code === '23503' && pgError(error).constraint === 'channels_niche_id_niches_id_fk') {
      throw new UnknownNicheError(input.nicheId);
    }
    throw error;
  }
  const { rows } = await db.query<ChannelSettings>(
    `select ${CHANNEL_COLUMNS} from channels where platform = $1 and external_account_id = $2`,
    [input.platform, input.externalAccountId],
  );
  return { channel: rows[0]!, created: false };
}

/** Records a `state` nonce as used. False when it was used before: the callback is a replay. */
export async function useOAuthState(db: SqlClient, input: { nonce: string; platform: string }): Promise<boolean> {
  const { rows } = await db.query(
    `insert into oauth_state_uses (nonce, platform) values ($1, $2) on conflict (nonce) do nothing returning nonce`,
    [input.nonce, input.platform],
  );
  return rows.length === 1;
}

/** Whether Postgres knows this time zone (the `channels_timezone_known` trigger refuses others). */
export async function isKnownTimezone(db: SqlClient, timezone: string): Promise<boolean> {
  const { rows } = await db.query(`select 1 from pg_timezone_names where name = $1`, [timezone]);
  return rows.length > 0;
}

/**
 * Records a connected account (nuoikenh#86, #87): one audit row per channel, naming the actor who
 * started the connect flow (carried in the signed OAuth state).
 */
export async function recordChannelConnected(
  db: SqlClient,
  input: { channelId: string; platform: string; created: boolean },
  actor: Actor,
): Promise<void> {
  await db.query(
    `insert into audit_log (actor_kind, actor, action, subject_type, subject_id, channel_id, details)
     values ('owner', $1, 'channel.connect', 'channel', $2::text, $2::uuid, jsonb_build_object('platform', $3::text, 'created', $4::boolean))`,
    [actor.id, input.channelId, input.platform, input.created],
  );
}

/** The non-secret token columns activation reads (nuoikenh#91). */
export interface ActivationTokenRow {
  scopes: string[];
  lastCheckOk: boolean | null;
  expiresAt: Date | null;
}

/** The channel's token as activation sees it; undefined when the channel has no token row. */
export async function getActivationToken(db: SqlClient, channelId: string): Promise<ActivationTokenRow | undefined> {
  const { rows } = await db.query<ActivationTokenRow>(
    `select scopes, last_check_ok as "lastCheckOk", expires_at as "expiresAt" from channel_tokens where channel_id = $1`,
    [channelId],
  );
  return rows[0];
}

/**
 * Activates a channel (nuoikenh#91, design #61 §1): `setup` → `active`, `nurtured_from` = the day of
 * `now` in the channel's zone, and one `channel.activate` audit row, in one statement. The update holds
 * only while the checks the caller ran still hold: the channel is still in `setup` on one of `platforms`
 * with one of `languages`, and its token is usable (not failed, not expired) and holds every scope in
 * `scopes`. Returns undefined when nothing changed, so the caller looks again rather than activating a
 * channel whose token was revoked in between.
 *
 * The status change fires `prune_empty_slots()` (#85), which queues a re-plan, so the next
 * `schedule.plan` sweep creates the slots of the 7-day window. Nothing here creates slots or jobs.
 */
export async function activateChannel(
  db: SqlClient,
  input: { channelId: string; now: Date; platforms: readonly string[]; languages: readonly string[]; scopes: readonly string[] },
  actor: Actor,
): Promise<ChannelSettings | undefined> {
  const { rows } = await db.query<ChannelSettings>(
    `with changed as (
       update channels c
          set status = 'active', nurtured_from = ($2::timestamptz at time zone c.timezone)::date
        where c.id = $1
          and c.status = 'setup'
          and c.platform::text = any($3::text[])
          and c.language = any($4::text[])
          and exists (
            select 1 from channel_tokens t
             where t.channel_id = c.id
               and t.last_check_ok is not false
               and (t.expires_at is null or t.expires_at > $2::timestamptz)
               and t.scopes @> $5::text[]
          )
       returning c.*
     ),
     audit as (
       insert into audit_log (actor_kind, actor, action, subject_type, subject_id, channel_id, details)
       select 'owner', $6, 'channel.activate', 'channel', id::text, id,
              jsonb_build_object('platform', platform, 'nurtured_from', nurtured_from)
         from changed
     )
     select ${CHANNEL_COLUMNS} from changed`,
    [input.channelId, input.now, [...input.platforms], [...input.languages], [...input.scopes], actor.id],
  );
  return rows[0];
}
