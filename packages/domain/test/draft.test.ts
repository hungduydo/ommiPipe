import { describe, expect, it } from 'vitest';
import { approveDraftSchema, canonicalJson, rejectDraftSchema, rescheduleDraftSchema, reviseDraftSchema, textLength, textLimitOf } from '../src/index.js';

// nuoikenh#104 (design #63 §3, design #76 §1): the review API's rules that need no database.
describe('textLength and textLimitOf', () => {
  it('counts code points, as the platforms do', () => {
    expect(textLength('abc')).toBe(3);
    expect(textLength('😀😀')).toBe(2);
    expect(textLength('Tiếng Việt')).toBe(10);
    expect(textLength('')).toBe(0);
  });
  it('knows Facebook 63,206 and Threads 500, and nothing else', () => {
    expect(textLimitOf('facebook')).toBe(63_206);
    expect(textLimitOf('threads')).toBe(500);
    expect(textLimitOf('youtube')).toBeNull();
    expect(textLimitOf('toString')).toBeNull();
    expect(textLimitOf('__proto__')).toBeNull();
  });
});

describe('canonicalJson', () => {
  it('sorts keys at every level, so key order never changes the hash', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 0, y: null }], c: 'x' } })).toBe('{"a":{"c":"x","d":[1,{"y":null,"z":0}]},"b":1}');
    expect(canonicalJson({ text: 'hi', credits: ['s'] })).toBe(canonicalJson({ credits: ['s'], text: 'hi' }));
  });
  it('leaves out undefined fields and writes strings as JSON does', () => {
    expect(canonicalJson({ a: undefined, b: 'line\n"quoted"' })).toBe('{"b":"line\\n\\"quoted\\""}');
    expect(canonicalJson([undefined, 1])).toBe('[null,1]');
    expect(canonicalJson('x')).toBe('"x"');
  });
});

describe('request schemas', () => {
  it('a revision is a positive integer', () => {
    expect(approveDraftSchema.safeParse({ revision: 1 }).success).toBe(true);
    for (const revision of [0, -1, 1.5, '1', null, 2 ** 31]) expect(approveDraftSchema.safeParse({ revision }).success, String(revision)).toBe(false);
  });
  it('a reject needs a reason that is not blank, and trims it', () => {
    expect(rejectDraftSchema.parse({ revision: 1, reason: '  why  ' })).toEqual({ revision: 1, reason: 'why' });
    expect(rejectDraftSchema.safeParse({ revision: 1, reason: ' ' }).success).toBe(false);
    expect(rejectDraftSchema.safeParse({ revision: 1 }).success).toBe(false);
  });
  it('an edit needs a body that is not blank and unique media ids, in any case', () => {
    const id = '7d0c3b52-4b1e-4c43-9a8e-2f6a1d9e0b11';
    expect(reviseDraftSchema.parse({ body: '  text ', media_item_ids: [id] })).toEqual({ body: 'text', media_item_ids: [id] });
    expect(reviseDraftSchema.safeParse({ body: '\n', media_item_ids: [] }).success).toBe(false);
    expect(reviseDraftSchema.safeParse({ body: 'x', media_item_ids: [id, id.toUpperCase()] }).success).toBe(false);
    expect(reviseDraftSchema.safeParse({ body: 'x', media_item_ids: ['nope'] }).success).toBe(false);
    expect(reviseDraftSchema.safeParse({ body: 'x' }).success).toBe(false);
  });
  it('a slot is an ISO time with an offset', () => {
    expect(rescheduleDraftSchema.parse({ slot_at: '2031-03-01T20:30:00+07:00' }).slot_at).toEqual(new Date('2031-03-01T13:30:00Z'));
    for (const slot_at of ['tomorrow', '2031-03-01', '2031-03-01T20:30:00', 1_900_000_000_000]) expect(rescheduleDraftSchema.safeParse({ slot_at }).success, String(slot_at)).toBe(false);
  });
  it('refuses unknown fields', () => {
    expect(approveDraftSchema.safeParse({ revision: 1, force: true }).success).toBe(false);
  });
});
