import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { urlSha256 } from '../../src/library.js';
import { ASSET_KINDS } from '../../src/schema.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// Postgres error codes: not_null_violation, check_violation, unique_violation,
// invalid_text_representation (bad enum).
const NOT_NULL = '23502';
const CHECK = '23514';
const UNIQUE = '23505';
const BAD_ENUM = '22P02';

const sha = () => randomBytes(32);

describe('the shared library (nuoikenh#73)', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
  });
  afterAll(() => db.drop());

  // Inserts one row built from `row`; column names are trusted test literals.
  const insert = (table: 'sources' | 'assets', row: Record<string, unknown>) => {
    const columns = Object.keys(row);
    const params = columns.map((_, i) => `$${i + 1}`);
    return db.pool.query(`insert into ${table} (${columns.join(', ')}) values (${params.join(', ')}) returning *`, Object.values(row));
  };
  const asset = (over: Record<string, unknown> = {}) => ({ kind: 'image', storage_key: `assets/${randomBytes(4).toString('hex')}.png`, sha256: sha(), ...over });
  const source = (over: Record<string, unknown> = {}) => {
    const url = `https://example.com/${randomBytes(4).toString('hex')}`;
    return { url, url_sha256: urlSha256(url), ...over };
  };

  describe('sources', () => {
    it('accepts the hash from urlSha256(), also for a url outside ASCII', async () => {
      for (const url of ['https://example.com/a?b=1', 'https://vi.example.com/tin-tức/đà-nẵng']) {
        const { rows } = await insert('sources', { url, url_sha256: urlSha256(url), originator: 'Example News' });
        expect(rows[0].url_sha256).toEqual(urlSha256(url));
        expect(rows[0].provenance_gaps).toEqual([]);
      }
    });

    it('rejects a second source with the same url hash', async () => {
      const row = source();
      await insert('sources', row);
      await expect(insert('sources', row)).rejects.toMatchObject({ code: UNIQUE, constraint: 'sources_url_sha256_unique' });
    });

    it('allows several sources with no url (for example a book), each with a null hash', async () => {
      await insert('sources', { url: null, originator: 'A printed book', provenance_gaps: ['no_url'] });
      const { rows } = await insert('sources', { url: null, originator: 'Another printed book' });
      expect(rows[0].url_sha256).toBeNull();
    });

    it.each<[string, Record<string, unknown>]>([
      ['a hash that does not match the url', { url_sha256: sha() }],
      ['a url without its hash', { url_sha256: null }],
      ['a hash without a url', { url: null }],
      ['the hash of the url in other letter case', { url: 'https://example.com/Case', url_sha256: urlSha256('https://example.com/case') }],
    ])('rejects %s', async (_, over) => {
      await expect(insert('sources', source(over))).rejects.toMatchObject({ code: CHECK, constraint: 'sources_url_sha256_matches_url' });
    });

    it.each<[string, Record<string, unknown>, string]>([
      ['an empty url', { url: '', url_sha256: urlSha256('') }, CHECK],
      ['a blank url', { url: '   ', url_sha256: urlSha256('   ') }, CHECK],
      ['a content hash of 31 bytes', { content_sha256: randomBytes(31) }, CHECK],
      ['a content hash of 33 bytes', { content_sha256: randomBytes(33) }, CHECK],
      ['an empty originator', { originator: '' }, CHECK],
      ['an empty provenance gap', { provenance_gaps: [''] }, CHECK],
      ['a null provenance gap', { provenance_gaps: [null] }, CHECK],
      ['null provenance gaps', { provenance_gaps: null }, NOT_NULL],
    ])('rejects %s', async (_, over, code) => {
      await expect(insert('sources', source(over))).rejects.toMatchObject({ code });
    });
  });

  describe('assets', () => {
    it('accepts each kind of data-model §10', async () => {
      for (const kind of ASSET_KINDS) await expect(insert('assets', asset({ kind }))).resolves.toMatchObject({ rowCount: 1 });
    });

    it('rejects a second asset with the same sha256', async () => {
      const digest = sha();
      await insert('assets', asset({ sha256: digest }));
      await expect(insert('assets', asset({ sha256: digest, kind: 'video' }))).rejects.toMatchObject({ code: UNIQUE, constraint: 'assets_sha256_unique' });
    });

    it.each<[string, Record<string, unknown>, string]>([
      ['a null kind', { kind: null }, NOT_NULL],
      ['an unknown kind', { kind: 'gif' }, CHECK],
      ['a kind in the wrong case', { kind: 'Image' }, CHECK],
      ['a null storage key', { storage_key: null }, NOT_NULL],
      ['an empty storage key', { storage_key: '' }, CHECK],
      ['a blank storage key', { storage_key: ' \t' }, CHECK],
      ['a null sha256', { sha256: null }, NOT_NULL],
      ['an empty sha256', { sha256: Buffer.alloc(0) }, CHECK],
      ['a sha256 of 31 bytes', { sha256: randomBytes(31) }, CHECK],
      ['a sha256 as 64 hex characters', { sha256: Buffer.from(sha().toString('hex')) }, CHECK],
      ['an empty originator', { originator: '' }, CHECK],
      ['an empty provenance gap', { provenance_gaps: ['ok', ''] }, CHECK],
    ])('rejects %s', async (_, over, code) => {
      await expect(insert('assets', asset(over))).rejects.toMatchObject({ code });
    });
  });

  describe('enums for later slices', () => {
    it('hold the values of data-model §3, with platform narrowed to the MVP (D31)', async () => {
      const { rows } = await db.pool.query<{ name: string; labels: string[] }>(
        `select t.typname as name, array_agg(e.enumlabel::text order by e.enumsortorder) as labels
           from pg_type t join pg_enum e on e.enumtypid = t.oid
          where t.typnamespace = 'public'::regnamespace
            and t.typname <> all (array['actor_kind', 'cost_kind', 'draft_kind', 'draft_status', 'review_mode'])
          group by t.typname order by 1`,
      );
      expect(rows).toEqual([
        { name: 'attempt_outcome', labels: ['pending', 'succeeded', 'failed', 'uncertain'] },
        { name: 'no_expiry_reason', labels: ['reviewed_open_ended', 'unresolved'] },
        { name: 'platform', labels: ['facebook', 'threads', 'youtube'] },
        { name: 'pub_event_kind', labels: ['confirmed', 'deletion_confirmed', 'observed_forbidden', 'observed_timeout', 'reconciled', 'rights_hold'] },
        { name: 'rights_class', labels: ['OWNED', 'LICENSED', 'FACT', 'THIRD_PARTY', 'UNKNOWN'] },
        { name: 'rights_verdict', labels: ['eligible', 'ineligible'] },
      ]);
    });

    it.each([
      ['platform', 'x'],
      ['platform', 'instagram'],
      ['rights_class', 'owned'],
      ['rights_verdict', 'disputed'],
    ])('rejects %s value %s', async (type, value) => {
      await expect(db.pool.query(`select $1::${type}`, [value])).rejects.toMatchObject({ code: BAD_ENUM });
    });
  });
});
