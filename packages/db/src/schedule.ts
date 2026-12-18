import type { SqlClient } from './sql.js';

/**
 * The schedule (nuoikenh#85, design #61 §5). `schedule.plan` asks for the channels whose local day
 * has reached 00:05 and has no run yet, then plans each one in a single statement: the run row and
 * the slots go in together, so a retry, a second worker or a DST day cannot plan a day twice.
 */

export type PlanFailureReason = 'invalid_timezone' | 'invalid_posting_plan';

export interface ChannelToPlan {
  id: string;
  platform: 'facebook' | 'threads' | 'youtube';
  timezone: string;
  /** As stored. The job validates it before it plans (the database checks it too, #74). */
  posting_plan: unknown;
  /** False when Postgres does not know the zone; `local_day` is then the UTC day. */
  timezone_known: boolean;
  /** The channel's local day at `now`, `YYYY-MM-DD`. */
  local_day: string;
}

/**
 * Active channels whose local time at `now` is 00:05 or later and that have no run for that local
 * day. Paused, setup and closed channels are never listed, so they get no new slots. A zone Postgres
 * does not know is listed with `timezone_known = false` instead of failing the whole query.
 */
export async function listChannelsToPlan(db: SqlClient, now: Date, runFrom = '00:05'): Promise<ChannelToPlan[]> {
  const { rows } = await db.query<ChannelToPlan>(
    `select c.id, c.platform, c.timezone, c.posting_plan, z.known as timezone_known, to_char(l.local_now, 'YYYY-MM-DD') as local_day
       from channels c
       cross join lateral (select exists (select 1 from pg_timezone_names where name = c.timezone) as known) z
       cross join lateral (
         select case when z.known then $1::timestamptz at time zone c.timezone else $1::timestamptz at time zone 'UTC' end as local_now
       ) l
      where c.status = 'active'
        and l.local_now::time >= $2::time
        and not exists (select 1 from schedule_runs r where r.channel_id = c.id and r.local_day = l.local_now::date)
      order by c.id`,
    [now, runFrom],
  );
  return rows;
}

/** A slot as wall-clock time in the channel's zone (from `planSlots` in @nuoikenh/domain). */
export interface LocalSlot {
  kind: 'post' | 'short';
  local_day: string;
  local_time: string;
}

/**
 * The channel as the slots were planned from: locked `FOR SHARE` and still active with the same plan and
 * zone. A change of plan, status or zone takes the row lock and fires `prune_empty_slots()`, so either the
 * change waits for this statement and then prunes what it wrote, or this statement waits for the change
 * and then finds the plan different and writes nothing. Stale slots never outlive a change (#85).
 */
const LOCKED_AS_PLANNED = `as_planned as (
       select c.id from channels c
        where c.id = $1 and c.status = 'active' and c.timezone = $2 and c.posting_plan = $6::jsonb
        for share
     )`;

/**
 * Plans one channel's local day: inserts the run row and the slots still in the future, both
 * `ON CONFLICT DO NOTHING`, in one statement. `ran` is false when another worker or an earlier try
 * already wrote the run row; the unique slot key then makes every slot a no-op. Postgres turns each
 * local time into `slot_at` in the channel's zone, DST included. If the channel's plan, zone or status
 * changed since it was listed, nothing is written and the next sweep plans it from the new values.
 */
export async function planChannelDay(
  db: SqlClient,
  input: { channelId: string; timezone: string; postingPlan: unknown; localDay: string; slots: LocalSlot[]; now: Date },
): Promise<{ ran: boolean; created: number }> {
  const { rows } = await db.query<{ ran: boolean; created: number }>(
    `with ${LOCKED_AS_PLANNED},
     run as (
       insert into schedule_runs (channel_id, local_day, outcome, ran_at)
       select $1, $3::date, 'planned', $4 where exists (select 1 from as_planned)
       on conflict (channel_id, local_day) do nothing
       returning channel_id
     ),
     wanted as (
       select s.kind, s.local_day, (s.local_day + s.local_time) at time zone $2 as slot_at
         from jsonb_to_recordset($5::jsonb) as s(kind draft_kind, local_day date, local_time time)
     ),
     inserted as (
       insert into schedule_slots (channel_id, kind, slot_at, local_day)
       select $1, w.kind, w.slot_at, w.local_day from wanted w
        where w.slot_at > $4 and exists (select 1 from as_planned)
       on conflict (channel_id, kind, slot_at) do nothing
       returning 1
     )
     select exists (select 1 from run) as ran, (select count(*)::int from inserted) as created`,
    [input.channelId, input.timezone, input.localDay, input.now, JSON.stringify(input.slots), JSON.stringify(input.postingPlan)],
  );
  return rows[0]!;
}

/** A channel queued by `prune_empty_slots()` after its plan, status or timezone changed (design #61 §5). */
export interface ChannelToReplan extends ChannelToPlan {
  status: 'setup' | 'active' | 'paused' | 'closed';
  /** As text, to the microsecond, so the sweep removes exactly the request it served. */
  queued_at: string;
}

/** Every queued channel, whatever its status: the sweep refills active ones and drops the rest. */
export async function listChannelsToReplan(db: SqlClient, now: Date): Promise<ChannelToReplan[]> {
  const { rows } = await db.query<ChannelToReplan>(
    `select c.id, c.status, c.platform, c.timezone, c.posting_plan, z.known as timezone_known,
            to_char(l.local_now, 'YYYY-MM-DD') as local_day, r.queued_at::text as queued_at
       from schedule_replans r
       join channels c on c.id = r.channel_id
       cross join lateral (select exists (select 1 from pg_timezone_names where name = c.timezone) as known) z
       cross join lateral (
         select case when z.known then $1::timestamptz at time zone c.timezone else $1::timestamptz at time zone 'UTC' end as local_now
       ) l
      order by r.queued_at`,
    [now],
  );
  return rows;
}

/**
 * Refills a queued active channel from now to the end of its 7-day window, from its current plan, and
 * removes the request, in one statement. No run row: `schedule_runs` stays one daily run per local day.
 * The request is removed only if no newer change queued it again; slots are written only if the channel
 * is still active with the plan they were made from (see `LOCKED_AS_PLANNED`).
 */
export async function replanChannel(
  db: SqlClient,
  input: { channelId: string; timezone: string; postingPlan: unknown; queuedAt: string; slots: LocalSlot[]; now: Date },
): Promise<{ created: number; cleared: boolean }> {
  const { rows } = await db.query<{ created: number; cleared: boolean }>(
    `with ${LOCKED_AS_PLANNED},
     cleared as (
       delete from schedule_replans where channel_id = $1 and queued_at = $3::timestamptz returning 1
     ),
     wanted as (
       select s.kind, s.local_day, (s.local_day + s.local_time) at time zone $2 as slot_at
         from jsonb_to_recordset($5::jsonb) as s(kind draft_kind, local_day date, local_time time)
     ),
     inserted as (
       insert into schedule_slots (channel_id, kind, slot_at, local_day)
       select $1, w.kind, w.slot_at, w.local_day from wanted w
        where w.slot_at > $4 and exists (select 1 from as_planned)
       on conflict (channel_id, kind, slot_at) do nothing
       returning 1
     )
     select (select count(*)::int from inserted) as created, exists (select 1 from cleared) as cleared`,
    [input.channelId, input.timezone, input.queuedAt, input.now, JSON.stringify(input.slots), JSON.stringify(input.postingPlan)],
  );
  return rows[0]!;
}

/** Removes a request without planning: the channel is not active, or cannot be planned (its daily run logs why). */
export async function dropReplan(db: SqlClient, input: { channelId: string; queuedAt: string }): Promise<void> {
  await db.query(`delete from schedule_replans where channel_id = $1 and queued_at = $2::timestamptz`, [input.channelId, input.queuedAt]);
}

/** Records that a channel could not be planned for its local day, so the day is not retried every sweep. */
export async function recordPlanFailure(
  db: SqlClient,
  input: { channelId: string; localDay: string; reason: PlanFailureReason; now: Date },
): Promise<void> {
  await db.query(
    `insert into schedule_runs (channel_id, local_day, outcome, reason, ran_at) values ($1, $2::date, 'failed', $3, $4)
     on conflict (channel_id, local_day) do nothing`,
    [input.channelId, input.localDay, input.reason, input.now],
  );
}
