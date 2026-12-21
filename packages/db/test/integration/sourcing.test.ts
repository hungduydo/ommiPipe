import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { urlSha256 } from '../../src/library.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// nuoikenh#93 (slice A of design #62 §3). Rows are written through app_rw, the api and worker login, so
// the grants are what is tested; the owner pool only sets up and inspects.
const CHECK = '23514';
const UNIQUE = '23505';
const FOREIGN_KEY = '23503';
const DENIED = '42501';

const vector = (seed: number) => `[${Array.from({ length: 1024 }, (_, i) => Math.sin(seed + i).toFixed(6)).join(',')}]`;

describe('sourcing tables (nuoikenh#93)', () => {
  let db: TestDatabase;
  let app: pg.Pool;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    app = new pg.Pool({ connectionString: db.runtimeUrl, max: 2 });
  });
  afterAll(async () => {
    await app.end();
    await db.drop();
  });

  const insert = async (table: string, row: Record<string, unknown>, client: pg.Pool = app) => {
    const columns = Object.keys(row);
    const { rows } = await client.query(
      `insert into ${table} (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')}) returning *`,
      Object.values(row),
    );
    return rows[0] as Record<string, unknown> & { id: string };
  };
  const niche = async () => (await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
  const registry = async (over: Record<string, unknown> = {}) =>
    insert('source_registry', { niche_id: await niche(), language: 'en', kind: 'rss', locator: `https://feeds.example/${randomUUID()}.xml`, source_type: 'news', added_by: 'system', ...over });
  const candidate = (registryId: string, over: Record<string, unknown> = {}) => {
    const url = (over.url as string | undefined) ?? `https://news.example/${randomUUID()}`;
    return insert('source_candidates', { registry_id: registryId, url, url_sha256: urlSha256(url), status: 'eligible', ...over });
  };
  const topic = (nicheId: string, over: Record<string, unknown> = {}) =>
    insert('topics', { niche_id: nicheId, language: 'en', topic_date: '2027-01-05', title: `topic ${randomUUID()}`, candidate_ids: [randomUUID()], status: 'selected', ...over });

  describe('AC1: candidates', () => {
    it('the same URL twice is refused by the unique index', async () => {
      const r = await registry();
      const url = `https://news.example/same-${randomUUID()}`;
      await candidate(r.id, { url });
      await expect(candidate(r.id, { url })).rejects.toMatchObject({ code: UNIQUE, constraint: 'source_candidates_url_sha256_unique' });
      const other = await registry();
      await expect(candidate(other.id, { url })).rejects.toMatchObject({ code: UNIQUE });
    });

    it('a rejected candidate needs a reason, an eligible one may not have one, and the reason must be known', async () => {
      const r = await registry();
      const reason = { code: CHECK, constraint: 'source_candidates_reason_iff_rejected' };
      await expect(candidate(r.id, { status: 'rejected' })).rejects.toMatchObject(reason);
      await expect(candidate(r.id, { status: 'eligible', reject_reason: 'stale' })).rejects.toMatchObject(reason);
      await expect(candidate(r.id, { status: 'rejected', reject_reason: 'boring' })).rejects.toMatchObject({ code: CHECK, constraint: 'source_candidates_reject_reason_known' });
      await expect(candidate(r.id, { status: 'maybe' })).rejects.toMatchObject({ code: CHECK, constraint: 'source_candidates_status_known' });
      for (const why of ['wrong_language', 'stale', 'fetch_failed', 'unverifiable', 'off_niche', 'duplicate']) {
        await expect(candidate(r.id, { status: 'rejected', reject_reason: why })).resolves.toMatchObject({ reject_reason: why });
      }
    });

    it('url_sha256 must be the hash of the URL; the other fields are checked', async () => {
      const r = await registry();
      await expect(candidate(r.id, { url: 'https://news.example/a', url_sha256: urlSha256('https://news.example/b') })).rejects.toMatchObject({
        code: CHECK,
        constraint: 'source_candidates_url_sha256_matches_url',
      });
      await expect(candidate(r.id, { lang_confidence: 1.2 })).rejects.toMatchObject({ code: CHECK, constraint: 'source_candidates_lang_confidence_range' });
      await expect(candidate(r.id, { detected_language: 'English' })).rejects.toMatchObject({ code: CHECK, constraint: 'source_candidates_detected_language_tag' });
      await expect(candidate(r.id, { content_sha256: Buffer.alloc(16) })).rejects.toMatchObject({ code: CHECK, constraint: 'source_candidates_content_sha256_length' });
      await expect(candidate(r.id, { registry_id: randomUUID() })).rejects.toMatchObject({ code: FOREIGN_KEY });
      await expect(candidate(r.id, { embedding: '[1,2,3]' })).rejects.toThrow(/expected 1024 dimensions/);
    });

    it('stores a 1024-dimension embedding and finds the nearest by cosine through the HNSW index', async () => {
      const r = await registry();
      const near = await candidate(r.id, { embedding: vector(1), detected_language: 'en', lang_confidence: 0.97, published_at: new Date() });
      await candidate(r.id, { embedding: vector(500) });
      const { rows } = await app.query(`select id from source_candidates where embedding is not null order by embedding <=> $1::vector limit 1`, [vector(1.001)]);
      expect(rows[0].id).toBe(near.id);
      const index = await db.pool.query(`select indexdef from pg_indexes where indexname = 'source_candidates_embedding_hnsw'`);
      expect(index.rows[0].indexdef).toMatch(/USING hnsw \(embedding vector_cosine_ops\)/);
    });

    it('nothing on a candidate points at assets: a URL grants no media rights (D1)', async () => {
      const { rows } = await db.pool.query(
        `select conname from pg_constraint where contype = 'f' and confrelid = 'assets'::regclass
            and conrelid in ('source_registry'::regclass, 'source_candidates'::regclass, 'topics'::regclass, 'coverage_gaps'::regclass)`,
      );
      expect(rows).toEqual([]);
    });
  });

  describe('AC2: topics', () => {
    it('one selected topic per niche, language and day; a skipped one is accepted; the title is unique per day', async () => {
      const n = await niche();
      await topic(n);
      await expect(topic(n)).rejects.toMatchObject({ code: UNIQUE, constraint: 'topics_one_selected_per_day' });
      await expect(topic(n, { status: 'skipped' })).resolves.toMatchObject({ status: 'skipped' });
      await expect(topic(n, { topic_date: '2027-01-06' })).resolves.toMatchObject({ status: 'selected' });
      await expect(topic(await niche())).resolves.toMatchObject({ status: 'selected' });
      const title = `same ${randomUUID()}`;
      await topic(n, { title, status: 'skipped' });
      await expect(topic(n, { title, status: 'skipped' })).rejects.toMatchObject({ code: UNIQUE, constraint: 'topics_niche_language_date_title_unique' });
    });

    it('a selected topic can be skipped, and then another one selected for the day', async () => {
      const n = await niche();
      const first = await topic(n);
      await app.query(`update topics set status = 'skipped' where id = $1`, [first.id]);
      await expect(topic(n)).resolves.toMatchObject({ status: 'selected' });
    });

    it('needs at least one candidate, a known status and a title', async () => {
      const n = await niche();
      await expect(topic(n, { candidate_ids: [] })).rejects.toMatchObject({ code: CHECK, constraint: 'topics_candidate_ids_present' });
      await expect(topic(n, { candidate_ids: [null] })).rejects.toMatchObject({ code: CHECK, constraint: 'topics_candidate_ids_present' });
      await expect(topic(n, { status: 'chosen' })).rejects.toMatchObject({ code: CHECK, constraint: 'topics_status_known' });
      await expect(topic(n, { title: ' ' })).rejects.toMatchObject({ code: CHECK, constraint: 'topics_title_not_blank' });
      await expect(topic(n, { centroid: vector(2), status: 'skipped' })).resolves.toBeDefined();
    });
  });

  describe('AC4: niche and language', () => {
    it('an unknown niche is refused by the foreign key, in every table that names one', async () => {
      const unknown = randomUUID();
      await expect(registry({ niche_id: unknown })).rejects.toMatchObject({ code: FOREIGN_KEY });
      await expect(topic(unknown)).rejects.toMatchObject({ code: FOREIGN_KEY });
      await expect(insert('coverage_gaps', { niche_id: unknown, language: 'en', day: '2027-01-05', reason: 'no_candidates' })).rejects.toMatchObject({ code: FOREIGN_KEY });
    });

    it('a language outside the supported list (MVP: en) is refused in every table', async () => {
      const n = await niche();
      await expect(registry({ niche_id: n, language: 'fr' })).rejects.toMatchObject({ code: CHECK, constraint: 'source_registry_language_supported' });
      await expect(topic(n, { language: 'vi' })).rejects.toMatchObject({ code: CHECK, constraint: 'topics_language_supported' });
      await expect(insert('coverage_gaps', { niche_id: n, language: 'en-GB', day: '2027-01-05', reason: 'all_stale' })).rejects.toMatchObject({
        code: CHECK,
        constraint: 'coverage_gaps_language_supported',
      });
    });

    it('the registry checks kind, type and blanks, and holds one row per niche, language, kind and locator', async () => {
      const n = await niche();
      const locator = `https://site.example/${randomUUID()}`;
      await registry({ niche_id: n, locator, kind: 'site', source_type: 'reference' });
      await expect(registry({ niche_id: n, locator, kind: 'site', source_type: 'data' })).rejects.toMatchObject({ code: UNIQUE });
      await expect(registry({ niche_id: n, locator, kind: 'sitemap' })).resolves.toBeDefined();
      await expect(registry({ kind: 'paid_api' })).rejects.toMatchObject({ code: CHECK, constraint: 'source_registry_kind_known' });
      await expect(registry({ source_type: 'gossip' })).rejects.toMatchObject({ code: CHECK, constraint: 'source_registry_source_type_known' });
      await expect(registry({ locator: '  ' })).rejects.toMatchObject({ code: CHECK, constraint: 'source_registry_locator_not_blank' });
      await expect(registry({ kind: 'serp_query', locator: 'museum tools history' })).resolves.toMatchObject({ enabled: true });
    });

    it('a coverage gap is per niche, or per channel; the reason is known and counts is an object', async () => {
      const n = await niche();
      const channel = (
        await db.pool.query<{ id: string }>(
          `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status) values ($1, 'threads', $2, 'P', 'en', 'UTC', 'setup') returning id`,
          [n, randomUUID()],
        )
      ).rows[0]!.id;
      const gap = { niche_id: n, language: 'en', day: '2027-01-05' };
      await expect(insert('coverage_gaps', { ...gap, reason: 'all_stale', counts: { stale: 4 } })).resolves.toMatchObject({ channel_id: null, counts: { stale: 4 } });
      await expect(insert('coverage_gaps', { ...gap, reason: 'no_fresh_topic', channel_id: channel })).resolves.toMatchObject({ channel_id: channel });
      await expect(insert('coverage_gaps', { ...gap, reason: 'no_fresh_topic', channel_id: randomUUID() })).rejects.toMatchObject({ code: FOREIGN_KEY });
      await expect(insert('coverage_gaps', { ...gap, reason: 'bored' })).rejects.toMatchObject({ code: CHECK, constraint: 'coverage_gaps_reason_known' });
      await expect(insert('coverage_gaps', { ...gap, reason: 'all_stale', counts: '[1]' })).rejects.toMatchObject({ code: CHECK, constraint: 'coverage_gaps_counts_object' });
    });
  });

  describe('AC5: what app may change', () => {
    it('it cannot delete or truncate any sourcing row (42501)', async () => {
      const r = await registry();
      const c = await candidate(r.id);
      const t = await topic(await niche());
      await expect(app.query(`delete from source_candidates where id = $1`, [c.id])).rejects.toMatchObject({ code: DENIED });
      await expect(app.query(`delete from source_registry where id = $1`, [r.id])).rejects.toMatchObject({ code: DENIED });
      await expect(app.query(`delete from topics where id = $1`, [t.id])).rejects.toMatchObject({ code: DENIED });
      await expect(app.query(`delete from coverage_gaps`)).rejects.toMatchObject({ code: DENIED });
      for (const table of ['source_registry', 'source_candidates', 'topics', 'coverage_gaps']) {
        await expect(app.query(`truncate ${table} cascade`)).rejects.toMatchObject({ code: DENIED });
      }
    });

    it('it updates the listed columns, and a column outside the list is refused (42501)', async () => {
      const r = await registry();
      const c = await candidate(r.id);
      await app.query(`update source_registry set enabled = false, source_type = 'reference', last_ok_at = now(), last_error = 'timeout' where id = $1`, [r.id]);
      await app.query(`update source_candidates set status = 'rejected', reject_reason = 'duplicate', embedding = $2::vector where id = $1`, [c.id, vector(3)]);
      for (const sql of [
        `update source_registry set locator = 'https://elsewhere.example/' where id = $1`,
        `update source_registry set niche_id = gen_random_uuid() where id = $1`,
        `update source_registry set language = 'en' where id = $1`,
      ]) {
        await expect(app.query(sql, [r.id])).rejects.toMatchObject({ code: DENIED });
      }
      for (const sql of [
        `update source_candidates set url = 'https://other.example/' where id = $1`,
        `update source_candidates set published_at = now() where id = $1`,
        `update source_candidates set text_ref = 'x' where id = $1`,
      ]) {
        await expect(app.query(sql, [c.id])).rejects.toMatchObject({ code: DENIED });
      }
      const t = await topic(await niche());
      await expect(app.query(`update topics set title = 'renamed' where id = $1`, [t.id])).rejects.toMatchObject({ code: DENIED });
      await expect(app.query(`update coverage_gaps set reason = 'all_stale'`)).rejects.toMatchObject({ code: DENIED });
    });
  });
});
