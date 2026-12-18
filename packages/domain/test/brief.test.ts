import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { briefIssues, coreBriefSchema } from '../src/index.js';

// nuoikenh#93 AC3 (design #62 §3): every claim cites a source and quotes it.
const A = randomUUID();
const B = randomUUID();
const claim = (source_id: string, quote = 'Repeated sharpening shortened the blade.') => ({
  text: 'The blade was sharpened many times.',
  source_id,
  quote,
  span: { start: 10, end: 10 + quote.length },
});
const brief = () => ({
  claims: [claim(A), claim(B, 'The museum dates it to 1820.')],
  credits: [
    { source_id: A, originator: 'City Museum', url: 'https://museum.example/blade' },
    { source_id: B, originator: 'Archive', url: 'https://archive.example/record/7' },
  ],
});
const fields = (value: unknown) => {
  const result = coreBriefSchema.safeParse(value);
  return result.success ? [] : briefIssues(result.error).map((i) => i.field);
};

describe('the core brief schema (nuoikenh#93)', () => {
  it('passes a complete brief', () => {
    expect(coreBriefSchema.parse(brief())).toEqual(brief());
  });

  it('rejects a claim with no source_id or no quote, naming the claim', () => {
    const noSource = brief();
    delete (noSource.claims[1] as Partial<ReturnType<typeof claim>>).source_id;
    expect(fields(noSource)).toEqual(['claims.1.source_id']);
    const noQuote = brief();
    delete (noQuote.claims[0] as Partial<ReturnType<typeof claim>>).quote;
    expect(fields(noQuote)).toEqual(['claims.0.quote']);
    const blankQuote = brief();
    blankQuote.claims[0]!.quote = '  ';
    expect(fields(blankQuote)).toEqual(['claims.0.quote']);
  });

  it('rejects a source_id that is not a uuid, a bad span, an uncredited source and an unknown key', () => {
    const notUuid = brief();
    notUuid.claims[0]!.source_id = 'source-1';
    expect(fields(notUuid)).toContain('claims.0.source_id');
    const backwards = brief();
    backwards.claims[1]!.span = { start: 20, end: 20 };
    expect(fields(backwards)).toEqual(['claims.1.span']);
    const uncredited = brief();
    uncredited.credits.pop();
    expect(fields(uncredited)).toEqual(['claims.1.source_id']);
    expect(fields({ ...brief(), summary: 'extra' })).toEqual(['(brief)']);
  });

  it('needs at least 2 claims and one credit; a credit needs an http(s) URL and an originator', () => {
    expect(fields({ ...brief(), claims: [claim(A)] })).toEqual(['claims']);
    expect(fields({ ...brief(), credits: [] })).toContain('credits');
    const ftp = brief();
    ftp.credits[0]!.url = 'ftp://museum.example/blade';
    expect(fields(ftp)).toEqual(['credits.0.url']);
    const noOriginator = brief();
    noOriginator.credits[1]!.originator = '';
    expect(fields(noOriginator)).toEqual(['credits.1.originator']);
    expect(fields(null)).toEqual(['(brief)']);
  });
});
