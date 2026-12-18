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

export async function createNiche(db: SqlClient, input: { name: string }): Promise<Niche> {
  try {
    const { rows } = await db.query<Niche>(
      `insert into niches (name) values ($1) returning id, name, opened_at as "openedAt"`,
      [input.name],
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
export async function updateChannelSettings(db: SqlClient, id: string, patch: ChannelSettingsPatch): Promise<ChannelSettings | undefined> {
  const values: unknown[] = [id];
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
      `update channels set ${sets.join(', ')} where id = $1 returning ${CHANNEL_COLUMNS}`,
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
