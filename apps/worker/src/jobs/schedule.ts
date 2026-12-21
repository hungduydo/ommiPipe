import {
  dropReplan,
  listChannelsToPlan,
  listChannelsToReplan,
  planChannelDay,
  recordPlanFailure,
  replanChannel,
  type ChannelToPlan,
  type PlanFailureReason,
} from '@nuoikenh/db';
import { PLAN_RUN_LOCAL_TIME, planSlots, postingPlanSchema } from '@nuoikenh/domain';
import type { CronJob, JobContext } from './types.js';

/**
 * `schedule.plan` (nuoikenh#85, design #61 §5): at 00:05 in each channel's time zone, slots for the
 * next 7 local days from the channel's posting plan.
 *
 * pg-boss cron runs in UTC, and channels live in many zones, so the job sweeps every 5 minutes and
 * plans each active channel whose local day has reached 00:05 and has no `schedule_runs` row yet.
 * The run row and the slots go in one statement with `ON CONFLICT DO NOTHING`, so a retry, a second
 * worker or a DST change never plans a local day twice, and the unique slot key never duplicates one.
 *
 * A channel that cannot be planned (a zone Postgres doesn't know, a posting plan out of range) gets a
 * `failed` run row with the reason and a warning; the other channels go on. An unexpected error is
 * logged, the other channels go on, and the run then throws so pg-boss retries it; channels already
 * planned are not listed again.
 *
 * Re-planning (TL and PO on #85, design #61 §5): a change of a channel's plan, status or timezone removes its
 * empty future slots at once (the `channels_prune_slots` trigger) and queues it in `schedule_replans`.
 * Each sweep then refills every queued active channel from now to the end of its 7-day window from
 * the current plan, and drops the request of a channel that is not active. A YouTube channel gets
 * Shorts slots only (`planSlots`).
 */

export interface PlanSummary {
  planned: number;
  slotsCreated: number;
  failed: Array<{ channelId: string; reason: PlanFailureReason }>;
  /** Queued channels refilled, and the slots that added. */
  replanned: number;
  replanSlotsCreated: number;
  errors: number;
}

const failureOf = (channel: ChannelToPlan): PlanFailureReason | undefined => {
  if (!channel.timezone_known) return 'invalid_timezone';
  if (!postingPlanSchema.safeParse(channel.posting_plan).success) return 'invalid_posting_plan';
  return undefined;
};

export async function planSchedules({ db, log, now }: JobContext): Promise<PlanSummary> {
  const at = now();
  const summary: PlanSummary = { planned: 0, slotsCreated: 0, failed: [], replanned: 0, replanSlotsCreated: 0, errors: 0 };
  for (const channel of await listChannelsToPlan(db, at, PLAN_RUN_LOCAL_TIME)) {
    try {
      const reason = failureOf(channel);
      if (reason) {
        await recordPlanFailure(db, { channelId: channel.id, localDay: channel.local_day, reason, now: at });
        summary.failed.push({ channelId: channel.id, reason });
        log('warn', 'channel not planned', { job: 'schedule.plan', channelId: channel.id, localDay: channel.local_day, reason });
        continue;
      }
      const plan = postingPlanSchema.parse(channel.posting_plan);
      const slots = planSlots(plan, channel.platform, channel.local_day);
      const result = await planChannelDay(db, {
        channelId: channel.id,
        timezone: channel.timezone,
        postingPlan: channel.posting_plan,
        localDay: channel.local_day,
        slots,
        now: at,
      });
      if (result.ran) {
        summary.planned += 1;
        summary.slotsCreated += result.created;
      }
    } catch (error) {
      summary.errors += 1;
      log('error', 'channel planning failed', {
        job: 'schedule.plan',
        channelId: channel.id,
        localDay: channel.local_day,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }
  for (const channel of await listChannelsToReplan(db, at)) {
    try {
      const reason = failureOf(channel);
      if (channel.status !== 'active' || reason) {
        // Nothing to refill. A channel that cannot be planned gets its failed run, and one warning, from the daily pass.
        await dropReplan(db, { channelId: channel.id, queuedAt: channel.queued_at });
        continue;
      }
      const slots = planSlots(postingPlanSchema.parse(channel.posting_plan), channel.platform, channel.local_day);
      const result = await replanChannel(db, {
        channelId: channel.id,
        timezone: channel.timezone,
        postingPlan: channel.posting_plan,
        queuedAt: channel.queued_at,
        slots,
        now: at,
      });
      if (result.cleared) summary.replanned += 1;
      summary.replanSlotsCreated += result.created;
    } catch (error) {
      summary.errors += 1;
      log('error', 'channel re-planning failed', {
        job: 'schedule.plan',
        channelId: channel.id,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }
  log('info', 'schedule planned', { job: 'schedule.plan', now: at.toISOString(), ...summary, failed: summary.failed.length });
  if (summary.errors > 0) throw new Error(`schedule.plan: ${summary.errors} channel(s) failed unexpectedly; pg-boss retries the run`);
  return summary;
}

export const schedulePlanJob: CronJob = {
  name: 'schedule.plan',
  cron: '*/5 * * * *',
  run: planSchedules,
};
