import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { checkEligibility, type EligibilityInput } from '../../src/eligibility.js';
import { urlSha256 } from '../../src/library.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// Postgres error codes.
const CHECK = '23514';
const UNIQUE = '23505';
const FOREIGN_KEY = '23503';
const BAD_ENUM = '22P02';
const BAD_PARAMETER = '22023';
const DENIED = '42501';

const NOON = new Date('2027-03-01T12:00:00Z');
const BEFORE_NOON = new Date('2027-03-01T11:59:59Z');
const LONG_AGO = new Date('2026-01-01T00:00:00Z');
const LATER = new Date('2028-01-01T00:00:00Z');

describe('rights decisions, consents and eligibility() (nuoikenh#81)', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
  });
  afterAll(() => db.drop());

  // Inserts one row as the owner and returns it; column names are trusted test literals.
  const insert = async (table: string, row: Record<string, unknown>, client: pg.Pool | pg.Client = db.pool) => {
    const columns = Object.keys(row);
    const params = columns.map((_, i) => `$${i + 1}`);
    const { rows } = await client.query(`insert into ${table} (${columns.join(', ')}) values (${params.join(', ')}) returning *`, Object.values(row));
    return rows[0] as Record<string, unknown> & { id: string };
  };
  const asset = (over: Record<string, unknown> = {}) => insert('assets', { kind: 'image', storage_key: `a/${randomUUID()}.png`, sha256: randomBytes(32), ...over });
  const source = () => {
    const url = `https://example.com/${randomUUID()}`;
    return insert('sources', { url, url_sha256: urlSha256(url) });
  };
  /** An eligible LICENSED decision for Facebook posts, valid until LATER, unless overridden. */
  const decide = (subjectKind: 'source' | 'asset', subjectId: string, over: Record<string, unknown> = {}, client?: pg.Client) =>
    insert(
      'rights_decisions',
      {
        subject_kind: subjectKind,
        subject_id: subjectId,
        classification: 'LICENSED',
        verdict: 'eligible',
        evidence_ref: 'licence/2027-001.pdf',
        permitted_uses: ['post', 'short'],
        permitted_platforms: '{facebook,threads}',
        effective_from: LONG_AGO,
        valid_until: LATER,
        reviewer_id: randomUUID(),
        ...over,
      },
      client,
    );
  const consent = (over: Record<string, unknown> = {}) =>
    insert('consents', { person_ref: 'voice-actor-7', scope: ['post'], evidence_ref: 'consent/7.pdf', effective_from: LONG_AGO, ...over });
  const check = (input: Partial<EligibilityInput>) => checkEligibility(db.pool, { platform: 'facebook', use: 'post', at: NOON, ...input });
  const reasonsOf = async (input: Partial<EligibilityInput>) => (await check(input)).subjects.map((s) => s.reasons);

  describe('constraints', () => {
    it.each<[string, Record<string, unknown>, string]>([
      ['eligible with a null evidence_ref', { evidence_ref: null }, 'rights_decisions_eligible_needs_evidence'],
      ['a blank evidence_ref', { evidence_ref: ' ' }, 'rights_decisions_evidence_ref_not_blank'],
      ['no valid_until and no reason', { valid_until: null }, 'rights_decisions_expiry_or_reason'],
      ['a valid_until and a reason', { no_expiry_reason: 'reviewed_open_ended' }, 'rights_decisions_expiry_or_reason'],
      ['effective_from after valid_until', { effective_from: LATER, valid_until: NOON }, 'rights_decisions_valid_after_effective'],
      ['effective_from equal to valid_until', { effective_from: NOON, valid_until: NOON }, 'rights_decisions_valid_after_effective'],
      ['an empty permitted use', { permitted_uses: ['post', ''] }, 'rights_decisions_permitted_uses_entries'],
      ['FACT on an asset', { classification: 'FACT' }, 'rights_decisions_fact_only_on_sources'],
    ])('reject a decision with %s', async (_, over, constraint) => {
      const a = await asset();
      await expect(decide('asset', a.id, over)).rejects.toMatchObject({ code: CHECK, constraint });
    });

    it('reject unknown enum values', async () => {
      const a = await asset();
      await expect(decide('asset', a.id, { classification: 'MINE' })).rejects.toMatchObject({ code: BAD_ENUM });
      await expect(decide('asset', a.id, { verdict: 'disputed' })).rejects.toMatchObject({ code: BAD_ENUM });
      await expect(decide('asset', a.id, { permitted_platforms: '{instagram}' })).rejects.toMatchObject({ code: BAD_ENUM });
      await expect(decide('asset', a.id, { subject_kind: 'atom' })).rejects.toMatchObject({ code: CHECK, constraint: 'rights_decisions_subject_kind_known' });
    });

    it('accept an ineligible decision without evidence, and an open-ended one with its reason', async () => {
      const [a, b] = [await asset(), await asset()];
      await expect(decide('asset', a.id, { verdict: 'ineligible', evidence_ref: null, classification: 'UNKNOWN' })).resolves.toBeDefined();
      await expect(decide('asset', b.id, { valid_until: null, no_expiry_reason: 'reviewed_open_ended' })).resolves.toBeDefined();
    });

    it('reject a subject that does not exist, or of the other kind', async () => {
      const a = await asset();
      await expect(decide('asset', randomUUID())).rejects.toMatchObject({ code: FOREIGN_KEY, constraint: 'rights_decisions_subject_exists' });
      await expect(decide('source', a.id, { classification: 'FACT' })).rejects.toMatchObject({ code: FOREIGN_KEY, constraint: 'rights_decisions_subject_exists' });
    });

    it('let a decision supersede only one of the same subject, and only once', async () => {
      const [a, b] = [await asset(), await asset()];
      const first = await decide('asset', a.id);
      await expect(decide('asset', b.id, { supersedes_id: first.id })).rejects.toMatchObject({ code: FOREIGN_KEY, constraint: 'rights_decisions_supersedes_same_subject_fk' });
      await decide('asset', a.id, { supersedes_id: first.id });
      await expect(decide('asset', a.id, { supersedes_id: first.id })).rejects.toMatchObject({ code: UNIQUE, constraint: 'rights_decisions_supersedes_once' });
    });

    it.each<[string, Record<string, unknown>]>([
      ['an empty scope', { scope: [] }],
      ['an empty scope entry', { scope: ['post', ''] }],
      ['a blank person', { person_ref: '\t' }],
      ['a blank evidence_ref', { evidence_ref: ' ' }],
      ['valid_until not after effective_from', { effective_from: NOON, valid_until: NOON }],
    ])('reject a consent with %s', async (_, over) => {
      await expect(consent(over)).rejects.toMatchObject({ code: CHECK });
    });
  });

  describe('through the app login', () => {
    let client: pg.Client;
    beforeAll(async () => {
      client = new pg.Client({ connectionString: db.runtimeUrl });
      await client.connect();
    });
    afterAll(async () => {
      await client?.end();
    });

    it('inserts decisions and consents, but gets 42501 on update and delete', async () => {
      const a = await asset();
      const d = await decide('asset', a.id, {}, client);
      const c = await insert('consents', { person_ref: 'p', scope: ['post'], evidence_ref: 'e', effective_from: LONG_AGO }, client);
      for (const [table, id] of [
        ['rights_decisions', d.id],
        ['consents', c.id],
      ]) {
        await expect(client.query(`update ${table} set created_by = null where id = $1`, [id])).rejects.toMatchObject({ code: DENIED });
        await expect(client.query(`delete from ${table} where id = $1`, [id])).rejects.toMatchObject({ code: DENIED });
      }
      await expect(client.query('update consents set revoked_at = now() where id = $1', [c.id])).rejects.toMatchObject({ code: DENIED });
    });

    it('revokes a consent once through revoke_consent(), logged with who and why', async () => {
      const c = await consent();
      await expect(client.query(`select revoke_consent($1, 'owner', ' ')`, [c.id])).rejects.toMatchObject({ code: CHECK });
      const { rows } = await client.query<{ at: Date }>(`select revoke_consent($1, 'owner', 'withdrawn by email') as at`, [c.id]);
      expect(rows[0]?.at).toBeInstanceOf(Date);
      await expect(client.query(`select revoke_consent($1, 'owner', 'again')`, [c.id])).rejects.toMatchObject({ code: '55000' });
      await expect(client.query(`select revoke_consent($1, 'owner', 'x')`, [randomUUID()])).rejects.toMatchObject({ code: 'P0002' });
      const logged = await db.pool.query(`select actor, details->>'reason' as reason from audit_log where action = 'consent.revoked' and subject_id = $1`, [c.id]);
      expect(logged.rows).toEqual([{ actor: 'owner', reason: 'withdrawn by email' }]);
    });

    it('runs eligibility()', async () => {
      const a = await asset();
      await decide('asset', a.id);
      await expect(checkEligibility(client, { assetIds: [a.id], platform: 'facebook', use: 'post', at: NOON })).resolves.toMatchObject({ eligible: true });
    });
  });

  describe('eligibility(): AC 4, ineligible assets', () => {
    it('is eligible for a licensed asset in scope, until its valid_until', async () => {
      const a = await asset();
      await decide('asset', a.id);
      expect(await check({ assetIds: [a.id] })).toEqual({
        eligible: true,
        limitAt: LATER,
        subjects: [{ subjectKind: 'asset', subjectId: a.id, eligible: true, limitAt: LATER, reasons: [] }],
      });
    });

    it.each<[string, Record<string, unknown>, string[]]>([
      ['UNKNOWN', { classification: 'UNKNOWN' }, ['class_unknown']],
      ['THIRD_PARTY even with evidence and an eligible verdict (approval never clears it)', { classification: 'THIRD_PARTY' }, ['class_third_party']],
      ['without evidence (only an ineligible verdict may lack it)', { verdict: 'ineligible', evidence_ref: null }, ['verdict_ineligible']],
      ['outside the permitted platforms', { permitted_platforms: '{youtube}' }, ['platform_not_permitted']],
      ['outside the permitted uses', { permitted_uses: ['short'] }, ['use_not_permitted']],
      ['with unresolved validity', { valid_until: null, no_expiry_reason: 'unresolved' }, ['validity_unresolved']],
    ])('is ineligible for an asset %s, with the reason', async (_, over, reasons) => {
      const a = await asset();
      await decide('asset', a.id, over);
      const result = await check({ assetIds: [a.id] });
      expect(result.eligible).toBe(false);
      expect(result.subjects[0]?.reasons).toEqual(reasons);
    });

    it('is ineligible for an asset with no decision, or with provenance gaps', async () => {
      const bare = await asset();
      const gapped = await asset({ provenance_gaps: ['no_originator'] });
      await decide('asset', gapped.id);
      expect(await reasonsOf({ assetIds: [bare.id] })).toEqual([['no_decision']]);
      expect(await reasonsOf({ assetIds: [gapped.id] })).toEqual([['provenance_gaps']]);
    });

    it('is ineligible once the rights are revoked by a newer decision', async () => {
      const a = await asset();
      const granted = await decide('asset', a.id);
      await decide('asset', a.id, { verdict: 'ineligible', evidence_ref: 'takedown/88.eml', effective_from: BEFORE_NOON, supersedes_id: granted.id });
      expect(await reasonsOf({ assetIds: [a.id], at: new Date(BEFORE_NOON.getTime() - 1000) })).toEqual([[]]);
      expect(await reasonsOf({ assetIds: [a.id] })).toEqual([['verdict_ineligible']]);
    });

    it('does not let FACT on the source text clear its media', async () => {
      const [s, media] = [await source(), await asset()];
      await decide('source', s.id, { classification: 'FACT' });
      const result = await check({ sourceIds: [s.id], assetIds: [media.id] });
      expect(result.eligible).toBe(false);
      expect(result.subjects.map((x) => [x.subjectKind, x.reasons])).toEqual([
        ['asset', ['no_decision']],
        ['source', []],
      ]);
    });

    it('is eligible on recheck after a new evidenced decision, and the old one stays', async () => {
      const a = await asset();
      const unknown = await decide('asset', a.id, { classification: 'UNKNOWN', verdict: 'ineligible', evidence_ref: null });
      expect((await check({ assetIds: [a.id] })).eligible).toBe(false);
      await decide('asset', a.id, { evidence_ref: 'licence/renewed.pdf', effective_from: BEFORE_NOON, supersedes_id: unknown.id });
      expect((await check({ assetIds: [a.id] })).eligible).toBe(true);
      await expect(db.pool.query('select count(*)::int as n from rights_decisions where subject_id = $1', [a.id])).resolves.toMatchObject({ rows: [{ n: 2 }] });
    });

    it('takes the correction over the decision it supersedes, also with the same effective time', async () => {
      const a = await asset();
      const wrong = await decide('asset', a.id, { classification: 'UNKNOWN' });
      await decide('asset', a.id, { supersedes_id: wrong.id });
      expect(await reasonsOf({ assetIds: [a.id] })).toEqual([[]]);
    });

    it('lets a backdated correction win over the later-effective decision it supersedes', async () => {
      const a = await asset();
      const wrong = await decide('asset', a.id, { effective_from: BEFORE_NOON });
      await decide('asset', a.id, { classification: 'UNKNOWN', verdict: 'ineligible', evidence_ref: null, effective_from: LONG_AGO, supersedes_id: wrong.id });
      expect(await reasonsOf({ assetIds: [a.id] })).toEqual([['verdict_ineligible', 'class_unknown']]);
    });

    it('ignores a decision that is not effective yet', async () => {
      const a = await asset();
      await decide('asset', a.id, { effective_from: LATER, valid_until: new Date('2029-01-01T00:00:00Z') });
      expect(await reasonsOf({ assetIds: [a.id] })).toEqual([['no_decision']]);
    });
  });

  describe('one chain per subject (TL bounce 1): a revocation recorded later always counts', () => {
    const at = (hhmm: string) => new Date(`2027-03-01T${hhmm}:00Z`);

    it('refuses a second decision that does not supersede the newest one (23505)', async () => {
      const a = await asset();
      const first = await decide('asset', a.id);
      await expect(decide('asset', a.id, { verdict: 'ineligible', evidence_ref: null })).rejects.toMatchObject({ code: UNIQUE, constraint: 'rights_decisions_one_root' });
      const second = await decide('asset', a.id, { supersedes_id: first.id });
      await expect(decide('asset', a.id, { supersedes_id: first.id })).rejects.toMatchObject({ code: UNIQUE, constraint: 'rights_decisions_supersedes_once' });
      await expect(decide('asset', a.id, { supersedes_id: second.id })).resolves.toBeDefined();
    });

    it('lets exactly one of two concurrent first decisions in', async () => {
      for (let round = 0; round < 5; round++) {
        const a = await asset();
        const results = await Promise.allSettled(
          [0, 1].map(async () => {
            const client = await db.pool.connect();
            try {
              await client.query('begin');
              await client.query(
                `insert into rights_decisions (subject_kind, subject_id, classification, verdict, evidence_ref, permitted_uses, permitted_platforms, effective_from, valid_until, reviewer_id)
                 values ('asset', $1, 'LICENSED', 'eligible', 'e', '{post}', '{facebook}', $2, $3, $4)`,
                [a.id, LONG_AGO, LATER, randomUUID()],
              );
              await client.query('commit');
            } catch (error) {
              await client.query('rollback');
              throw error;
            } finally {
              client.release();
            }
          }),
        );
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: UNIQUE, constraint: 'rights_decisions_one_root' } });
      }
    });

    it('case (a): a revocation recorded later with an earlier effective time wins over the grant', async () => {
      const a = await asset();
      const grant = await decide('asset', a.id, { effective_from: new Date('2026-12-01T00:00:00Z') });
      await decide('asset', a.id, { verdict: 'ineligible', evidence_ref: 'takedown/1.eml', effective_from: new Date('2026-11-30T00:00:00Z'), supersedes_id: grant.id });
      expect(await reasonsOf({ assetIds: [a.id], at: new Date('2026-12-15T00:00:00Z') })).toEqual([['verdict_ineligible']]);
    });

    it('case (b): grant 10:00, scheduled change 12:00, then a revocation effective 08:00 → ineligible at 11:00', async () => {
      const a = await asset();
      const grant = await decide('asset', a.id, { effective_from: at('10:00') });
      const scheduled = await decide('asset', a.id, { effective_from: at('12:00'), permitted_uses: ['post', 'short', 'story'], supersedes_id: grant.id });
      await decide('asset', a.id, { verdict: 'ineligible', evidence_ref: 'takedown/2.eml', permitted_uses: [], effective_from: at('08:00'), supersedes_id: scheduled.id });
      expect(await reasonsOf({ assetIds: [a.id], at: at('11:00') })).toEqual([['verdict_ineligible', 'use_not_permitted']]);
      expect(await reasonsOf({ assetIds: [a.id], at: at('13:00') })).toEqual([['verdict_ineligible', 'use_not_permitted']]);
      expect(await reasonsOf({ assetIds: [a.id], at: at('07:00') })).toEqual([['no_decision']]);
    });

    it('still uses a scheduled change only from its effective time, and the decision before it until then', async () => {
      const a = await asset();
      const grant = await decide('asset', a.id, { effective_from: at('10:00') });
      await decide('asset', a.id, { verdict: 'ineligible', evidence_ref: null, classification: 'UNKNOWN', effective_from: at('12:00'), supersedes_id: grant.id });
      expect(await reasonsOf({ assetIds: [a.id], at: at('11:00') })).toEqual([[]]);
      expect(await reasonsOf({ assetIds: [a.id], at: at('12:00') })).toEqual([['verdict_ineligible', 'class_unknown']]);
    });
  });

  describe('eligibility(): AC 5, expiry at 12:00Z', () => {
    it('is ineligible at valid_until and eligible one second before; a renewal adds a row and keeps the old one', async () => {
      const a = await asset();
      const old = await decide('asset', a.id, { valid_until: NOON });
      expect(await check({ assetIds: [a.id], at: BEFORE_NOON })).toMatchObject({ eligible: true, limitAt: NOON });
      expect(await reasonsOf({ assetIds: [a.id], at: NOON })).toEqual([['expired']]);

      await decide('asset', a.id, { evidence_ref: 'licence/renewal.pdf', effective_from: NOON, valid_until: LATER, supersedes_id: old.id });
      expect(await check({ assetIds: [a.id], at: NOON })).toMatchObject({ eligible: true, limitAt: LATER });
      expect(await check({ assetIds: [a.id], at: BEFORE_NOON })).toMatchObject({ eligible: true, limitAt: NOON });
      const rows = await db.pool.query<{ valid_until: Date }>('select valid_until from rights_decisions where subject_id = $1 order by valid_until', [a.id]);
      expect(rows.rows.map((r) => r.valid_until)).toEqual([NOON, LATER]);
    });

    it('limits the whole use by the earliest expiry among sources, assets and consents', async () => {
      const [s, a] = [await source(), await asset()];
      await decide('source', s.id, { classification: 'FACT', valid_until: LATER });
      await decide('asset', a.id, { valid_until: new Date('2027-06-01T00:00:00Z') });
      const c = await consent({ valid_until: new Date('2027-04-01T00:00:00Z') });
      expect(await check({ sourceIds: [s.id], assetIds: [a.id], consentIds: [c.id] })).toMatchObject({
        eligible: true,
        limitAt: new Date('2027-04-01T00:00:00Z'),
      });
    });
  });

  describe('eligibility(): consents', () => {
    it.each<[string, Record<string, unknown>, Partial<EligibilityInput>, string[]]>([
      ['valid', {}, {}, []],
      ['expired at the instant', { valid_until: NOON }, {}, ['consent_expired']],
      ['not effective yet', { effective_from: LATER }, {}, ['consent_not_yet_effective']],
      ['outside its scope', { scope: ['short'] }, {}, ['consent_scope']],
    ])('reports a consent that is %s', async (_, over, input, reasons) => {
      const c = await consent(over);
      expect(await reasonsOf({ consentIds: [c.id], ...input })).toEqual([reasons]);
    });

    it('is ineligible from the moment it is revoked', async () => {
      const c = await consent();
      await db.pool.query(`select revoke_consent($1, 'owner', 'withdrawn')`, [c.id]);
      expect(await reasonsOf({ consentIds: [c.id], at: new Date(Date.now() + 60_000) })).toEqual([['consent_revoked']]);
      expect(await reasonsOf({ consentIds: [c.id], at: new Date(Date.now() - 3_600_000) })).toEqual([[]]);
    });
  });

  describe('eligibility(): input', () => {
    it('reports an id that does not exist, and checks each subject once', async () => {
      const a = await asset();
      await decide('asset', a.id);
      const missing = randomUUID();
      const result = await check({ assetIds: [a.id, a.id, missing], consentIds: [missing] });
      const seen = result.subjects.map((s) => `${s.subjectKind} ${s.subjectId === a.id ? 'a' : 'missing'} ${s.reasons.join(',') || 'ok'}`).sort();
      expect(seen).toEqual(['asset a ok', 'asset missing not_found,no_decision', 'consent missing not_found']);
      expect(result.subjects).toHaveLength(3);
      expect(result.eligible).toBe(false);
    });

    it.each<[string, string, unknown[]]>([
      ['nothing to check', `select * from eligibility('{}', '{}', '{}', 'facebook', 'post', now())`, []],
      ['all lists null', `select * from eligibility(null, null, null, 'facebook', 'post', now())`, []],
      ['a null id', `select * from eligibility(array[null]::uuid[], null, null, 'facebook', 'post', now())`, []],
      ['a null platform', `select * from eligibility($1, null, null, null, 'post', now())`, [[randomUUID()]]],
      ['a blank use', `select * from eligibility($1, null, null, 'facebook', ' ', now())`, [[randomUUID()]]],
      ['a null time', `select * from eligibility($1, null, null, 'facebook', 'post', null)`, [[randomUUID()]]],
    ])('refuses %s (22023), so an empty check never reads as eligible', async (_, sql, values) => {
      await expect(db.pool.query(sql, values)).rejects.toMatchObject({ code: BAD_PARAMETER });
    });
  });
});
