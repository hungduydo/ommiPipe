import { describe, expect, it } from 'vitest';
import { addDays, planSlots, POSTING_WINDOWS, SCHEDULE_HORIZON_DAYS, type Platform } from '../src/schedule.js';

const count = (slots: ReturnType<typeof planSlots>, kind: 'post' | 'short') => slots.filter((s) => s.kind === kind).length;
const PLATFORMS = Object.keys(POSTING_WINDOWS) as Platform[];

describe('planSlots (nuoikenh#85)', () => {
  it('the default plan gives 7 posts and 3 Shorts over the next 7 days (design #61 AC 1)', () => {
    const slots = planSlots({ posts_per_day: 1, shorts_per_week: 3 }, 'facebook', '2027-01-04');
    expect(count(slots, 'post')).toBe(7);
    expect(count(slots, 'short')).toBe(3);
    expect(new Set(slots.map((s) => s.local_day))).toEqual(new Set(Array.from({ length: 7 }, (_, i) => addDays('2027-01-04', i))));
  });

  it.each(['facebook', 'threads'] as const)('on %s, every start day and every plan gives posts × 7 and exactly shorts_per_week Shorts', (platform) => {
    for (let start = 0; start < 7; start += 1) {
      const today = addDays('2027-01-04', start);
      for (let posts = 0; posts <= 3; posts += 1) {
        for (let shorts = 0; shorts <= 7; shorts += 1) {
          const slots = planSlots({ posts_per_day: posts, shorts_per_week: shorts }, platform, today);
          expect(count(slots, 'post'), `${today} ${posts}/${shorts}`).toBe(posts * SCHEDULE_HORIZON_DAYS);
          expect(count(slots, 'short'), `${today} ${posts}/${shorts}`).toBe(shorts);
          expect(new Set(slots.map((s) => `${s.kind} ${s.local_day} ${s.local_time}`)).size).toBe(slots.length);
        }
      }
    }
  });

  it('a YouTube channel gets Shorts slots only, whatever posts_per_day says (PO and TL on #85; D31, D34)', () => {
    expect(planSlots({ posts_per_day: 3, shorts_per_week: 3 }, 'youtube', '2027-01-04').map((s) => `${s.kind} ${s.local_day} ${s.local_time}`)).toEqual([
      'short 2027-01-04 17:00',
      'short 2027-01-06 17:00',
      'short 2027-01-08 17:00',
    ]);
    for (let start = 0; start < 7; start += 1) {
      const today = addDays('2027-01-04', start);
      for (let posts = 0; posts <= 3; posts += 1) {
        for (let shorts = 0; shorts <= 7; shorts += 1) {
          const slots = planSlots({ posts_per_day: posts, shorts_per_week: shorts }, 'youtube', today);
          expect([count(slots, 'post'), count(slots, 'short')], `${today} ${posts}/${shorts}`).toEqual([0, shorts]);
        }
      }
    }
    // Out of range is still refused, even though no post slot would be made.
    expect(() => planSlots({ posts_per_day: 4, shorts_per_week: 3 }, 'youtube', '2027-01-04')).toThrow(/out of range/);
  });

  it('is deterministic, and the plan for tomorrow overlaps today’s in 6 days with the same slots', () => {
    const plan = { posts_per_day: 2, shorts_per_week: 3 };
    const today = planSlots(plan, 'threads', '2027-03-10');
    expect(planSlots(plan, 'threads', '2027-03-10')).toEqual(today);
    const tomorrow = planSlots(plan, 'threads', '2027-03-11');
    const key = (s: (typeof today)[number]) => `${s.kind} ${s.local_day} ${s.local_time}`;
    const shared = tomorrow.filter((s) => s.local_day !== '2027-03-17').map(key);
    expect(today.filter((s) => s.local_day !== '2027-03-10').map(key)).toEqual(shared);
  });

  it('raising posts per day adds slots and moves none', () => {
    for (const platform of PLATFORMS) {
      const times = POSTING_WINDOWS[platform].postTimes;
      expect(times[1].every((t) => times[2].includes(t))).toBe(true);
      expect(times[2].every((t) => times[3].includes(t))).toBe(true);
    }
  });

  it('crosses month and year ends by the calendar', () => {
    expect(addDays('2027-12-29', 6)).toBe('2028-01-04');
    expect(addDays('2028-02-27', 2)).toBe('2028-02-29');
    expect(() => addDays('29/12/2027', 1)).toThrow(/not a local day/);
  });

  it('refuses a plan out of range rather than planning nothing', () => {
    expect(() => planSlots({ posts_per_day: 4, shorts_per_week: 3 }, 'facebook', '2027-01-04')).toThrow(/out of range/);
    expect(() => planSlots({ posts_per_day: 1, shorts_per_week: -1 }, 'facebook', '2027-01-04')).toThrow(/out of range/);
  });
});
