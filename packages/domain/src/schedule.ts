import type { PostingPlan } from './channel.js';

/**
 * The posting windows and the slot plan (nuoikenh#85, design #61 §5). `schedule.plan` turns a
 * channel's posting plan into slots for the next 7 local days. The times are fixed, so every run
 * produces exactly the same slots and `unique (channel_id, kind, slot_at)` makes a rerun a no-op.
 * Times are wall-clock times in the channel's time zone; Postgres converts them (`AT TIME ZONE`).
 */

export const SCHEDULE_HORIZON_DAYS = 7;

/** The local time from which the day's run may start (design #61 §5: 00:05 in the channel's zone). */
export const PLAN_RUN_LOCAL_TIME = '00:05';

export type SlotKind = 'post' | 'short';
export type Platform = 'facebook' | 'threads' | 'youtube';

/** ISO weekday: 1 = Monday … 7 = Sunday. */
type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface PostingWindows {
  /** Post times by `posts_per_day`. They nest: raising the plan adds slots and moves none. */
  postTimes: Readonly<Record<0 | 1 | 2 | 3, readonly string[]>>;
  /** Short days by `shorts_per_week`, spread over the week. Any 7 consecutive days hold exactly that many. */
  shortDays: Readonly<Record<0 | 1 | 2 | 3 | 4 | 5 | 6 | 7, readonly IsoWeekday[]>>;
  shortTime: string;
}

const DEFAULT_WINDOWS: PostingWindows = {
  postTimes: { 0: [], 1: ['12:00'], 2: ['12:00', '18:00'], 3: ['09:00', '12:00', '18:00'] },
  shortDays: { 0: [], 1: [3], 2: [2, 5], 3: [1, 3, 5], 4: [1, 2, 4, 6], 5: [1, 2, 3, 4, 5], 6: [1, 2, 3, 4, 5, 6], 7: [1, 2, 3, 4, 5, 6, 7] },
  shortTime: '17:00',
};

/**
 * The platforms' posting windows (PO and TL rulings on #85, design #61 §5): fixed local times, the same
 * on every platform, except that a YouTube channel gets Shorts slots only, whatever `posts_per_day`
 * says, because it has no text posts in the MVP (D31, D34).
 */
export const POSTING_WINDOWS: Readonly<Record<Platform, PostingWindows>> = {
  facebook: DEFAULT_WINDOWS,
  threads: DEFAULT_WINDOWS,
  youtube: { ...DEFAULT_WINDOWS, postTimes: { 0: [], 1: [], 2: [], 3: [] } },
};

/** A slot as wall-clock time: Postgres turns `local_day + local_time` into `slot_at` in the channel's zone. */
export interface PlannedSlot {
  kind: SlotKind;
  local_day: string;
  local_time: string;
}

const LOCAL_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` plus `days`, by the calendar (no time zone involved). */
export const addDays = (day: string, days: number): string => {
  if (!LOCAL_DAY.test(day)) throw new Error(`not a local day: ${day}`);
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const isoWeekday = (day: string): IsoWeekday => (((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1) as IsoWeekday;

/**
 * The slots for local days `today` … `today + 6`. Slots already in the past are dropped by the
 * caller, which knows the time zone. Pure, so the counts are tested without a database.
 */
export function planSlots(plan: PostingPlan, platform: Platform, today: string): PlannedSlot[] {
  const windows = POSTING_WINDOWS[platform];
  const postTimes = windows.postTimes[plan.posts_per_day as 0 | 1 | 2 | 3];
  const shortDays = windows.shortDays[plan.shorts_per_week as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7];
  if (!postTimes || !shortDays) throw new Error('posting plan out of range');
  const slots: PlannedSlot[] = [];
  for (let offset = 0; offset < SCHEDULE_HORIZON_DAYS; offset += 1) {
    const day = addDays(today, offset);
    for (const time of postTimes) slots.push({ kind: 'post', local_day: day, local_time: time });
    if (shortDays.includes(isoWeekday(day))) slots.push({ kind: 'short', local_day: day, local_time: windows.shortTime });
  }
  return slots;
}
