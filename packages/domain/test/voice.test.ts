import { describe, expect, it } from 'vitest';
import { parsePolicyValue, PolicyValueError } from '../src/policy.js';
import {
  aiIsmListSchema,
  conflictingPhrases,
  VOICE_PROFILE_EXAMPLE,
  VOICE_PROFILE_MAX_BYTES,
  voiceProfileDraftSchema,
  voiceProfileIssues,
  voiceProfileSchema,
} from '../src/voice.js';

const fields = (value: unknown) => {
  const result = voiceProfileSchema.safeParse(value);
  return result.success ? [] : voiceProfileIssues(result.error).map((i) => i.field);
};

describe('voice profile schema (nuoikenh#92, design #19 §3)', () => {
  it('the BA worked example passes full validation', () => {
    expect(voiceProfileSchema.parse(VOICE_PROFILE_EXAMPLE)).toEqual(VOICE_PROFILE_EXAMPLE);
  });

  it('BA row 3: an empty profile fails approval and the issues name the missing speaker', () => {
    const issues = fields({});
    expect(issues).toContain('speaker');
    expect(issues).toEqual(expect.arrayContaining(['audience', 'address', 'rhythm', 'emoji', 'hashtags', 'examples']));
  });

  it('BA row 3: "tool" in both preferred and avoid fails approval and the message names "tool", without case', () => {
    const result = voiceProfileSchema.safeParse({ ...VOICE_PROFILE_EXAMPLE, avoid: ['Tool', 'timeless'] });
    expect(result.success).toBe(false);
    expect(voiceProfileIssues(result.error!)).toEqual([{ field: 'preferred', message: 'in both preferred and avoid: tool' }]);
    expect(conflictingPhrases(['tool', 'record'], ['RECORD'])).toEqual(['record']);
  });

  it('a partial draft passes draft validation, including one with a conflict still to resolve', () => {
    expect(voiceProfileDraftSchema.safeParse({}).success).toBe(true);
    expect(voiceProfileDraftSchema.safeParse({ speaker: 'museum guide' }).success).toBe(true);
    expect(voiceProfileDraftSchema.safeParse({ preferred: ['tool'], avoid: ['tool'] }).success).toBe(true);
  });

  it.each([
    ['a non-string list item', { preferred: ['tool', 42] }, 'preferred.1'],
    ['hashtags.max above 5', { hashtags: { max: 6 } }, 'hashtags.max'],
    ['a negative hashtags.max', { hashtags: { max: -1 } }, 'hashtags.max'],
    ['a fractional hashtags.max', { hashtags: { max: 1.5 } }, 'hashtags.max'],
    ['a blank list item', { avoid: ['   '] }, 'avoid.0'],
    ['an address outside the list', { address: 'thou' }, 'address'],
    ['a misspelt field', { speakr: 'guide' }, '(profile)'],
    ['a speaker under 3 characters', { speaker: 'ab' }, 'speaker'],
    ['more than 50 preferred phrases', { preferred: Array.from({ length: 51 }, (_, i) => `p${i}`) }, 'preferred'],
  ])('refuses %s, in a draft and on approval', (_, patch, field) => {
    const draft = voiceProfileDraftSchema.safeParse(patch);
    expect(draft.success).toBe(false);
    expect(voiceProfileIssues(draft.error!).map((i) => i.field)).toContain(field);
    expect(fields({ ...VOICE_PROFILE_EXAMPLE, ...patch })).toContain(field);
  });

  it(`refuses a profile above ${VOICE_PROFILE_MAX_BYTES} bytes, in a draft and on approval`, () => {
    const big = { ...VOICE_PROFILE_EXAMPLE, examples: { good: ['x'.repeat(VOICE_PROFILE_MAX_BYTES)], poor: [] } };
    expect(voiceProfileDraftSchema.safeParse(big).success).toBe(false);
    expect(fields(big)).toEqual(['(profile)']);
    const justUnder = { examples: { good: ['x'.repeat(VOICE_PROFILE_MAX_BYTES - 100)] } };
    expect(voiceProfileDraftSchema.safeParse(justUnder).success).toBe(true);
  });
});

describe('ai_ism.en list (nuoikenh#92)', () => {
  const entry = { pattern: 'delve into', category: 'vague_phrasing', action: 'examine' };

  it('accepts entries with a pattern, a known category and an action, through the policy schema name', () => {
    expect(parsePolicyValue('ai_ism.en', 'ai_ism_list', [entry])).toEqual([entry]);
  });

  it.each([
    ['an empty pattern', [{ ...entry, pattern: '' }]],
    ['a blank pattern', [{ ...entry, pattern: '   ' }]],
    ['an unknown category', [{ ...entry, category: 'clichés' }]],
    ['an empty action', [{ ...entry, action: '' }]],
    ['an extra field', [{ ...entry, severity: 'high' }]],
    ['the same pattern twice, without case', [entry, { ...entry, pattern: 'Delve Into' }]],
    ['an empty list', []],
    ['not a list', { pattern: 'x' }],
  ])('refuses %s', (_, value) => {
    expect(aiIsmListSchema.safeParse(value).success).toBe(false);
    expect(() => parsePolicyValue('ai_ism.en', 'ai_ism_list', value)).toThrow(PolicyValueError);
  });
});
