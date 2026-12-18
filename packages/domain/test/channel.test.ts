import { describe, expect, it } from 'vitest';
import { channelSettingsPatchSchema, nicheCreateSchema, SUPPORTED_LANGUAGES } from '../src/index.js';

const NICHE = '0b6f3f8e-7c1d-4b8a-9f2e-3a4b5c6d7e8f';

describe('channel settings (nuoikenh#84)', () => {
  it('MVP supports English only', () => {
    expect(SUPPORTED_LANGUAGES).toEqual(['en']);
  });

  it('accepts a full patch and a partial one', () => {
    const full = { niche_id: NICHE, language: 'en', timezone: 'Asia/Ho_Chi_Minh', posting_plan: { posts_per_day: 3, shorts_per_week: 7 } };
    expect(channelSettingsPatchSchema.parse(full)).toEqual(full);
    expect(channelSettingsPatchSchema.parse({ posting_plan: { posts_per_day: 0, shorts_per_week: 0 } })).toEqual({ posting_plan: { posts_per_day: 0, shorts_per_week: 0 } });
  });

  it.each([
    ['an empty patch', {}],
    ['a malformed language tag', { language: 'EN_us' }],
    ['a well-formed but unsupported language', { language: 'vi' }],
    ['a region the MVP does not support', { language: 'en-US' }],
    ['an unknown time zone', { timezone: 'Mars/Olympus' }],
    ['an empty time zone', { timezone: '' }],
    ['a niche id that is not a uuid', { niche_id: 'travel' }],
    ['a negative plan', { posting_plan: { posts_per_day: -1, shorts_per_week: 3 } }],
    ['4 posts a day', { posting_plan: { posts_per_day: 4, shorts_per_week: 3 } }],
    ['8 Shorts a week', { posting_plan: { posts_per_day: 1, shorts_per_week: 8 } }],
    ['a fractional plan', { posting_plan: { posts_per_day: 1.5, shorts_per_week: 3 } }],
    ['a plan missing a field', { posting_plan: { posts_per_day: 1 } }],
    ['a plan with an extra field', { posting_plan: { posts_per_day: 1, shorts_per_week: 3, reels: 1 } }],
    ['a field the endpoint does not set', { review_mode: 'auto_publish' }],
    ['a status change', { status: 'active' }],
  ])('rejects %s', (_, patch) => {
    expect(channelSettingsPatchSchema.safeParse(patch).success).toBe(false);
  });

  it('tells a malformed tag from an unsupported language', () => {
    const malformed = channelSettingsPatchSchema.safeParse({ language: 'EN_us' });
    const unsupported = channelSettingsPatchSchema.safeParse({ language: 'vi' });
    expect(malformed.error?.issues[0]?.message).toMatch(/language tag/);
    expect(unsupported.error?.issues[0]?.message).toMatch(/one of: en/);
  });
});

describe('niche name', () => {
  it('is trimmed', () => {
    expect(nicheCreateSchema.parse({ name: '  Home cooking ' })).toEqual({ name: 'Home cooking' });
  });

  it.each([{ name: '' }, { name: '   ' }, {}, { name: 'x'.repeat(121) }, { name: 'ok', notes: 'extra' }])('rejects %j', (body) => {
    expect(nicheCreateSchema.safeParse(body).success).toBe(false);
  });
});
