import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// Postgres error codes.
const CHECK = '23514'; // check_violation (also the collision trigger)
const UNIQUE = '23505'; // unique_violation
const FOREIGN_KEY = '23503'; // foreign_key_violation
const DENIED = '42501'; // insufficient_privilege
const COLLISION = { code: CHECK, constraint: 'draft_revisions_same_platform_collision' };

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest();

describe('channels, core content and drafts (nuoikenh#74)', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
  });
  afterAll(() => db.drop());

  // Inserts one row as the owner and returns it; column names are trusted test literals.
  const insert = async (table: string, row: Record<string, unknown>, client: pg.Pool | pg.PoolClient | pg.Client = db.pool) => {
    const columns = Object.keys(row);
    const params = columns.map((_, i) => `$${i + 1}`);
    const { rows } = await client.query(`insert into ${table} (${columns.join(', ')}) values (${params.join(', ')}) returning *`, Object.values(row));
    return rows[0] as Record<string, unknown> & { id: string };
  };

  const niche = (name = `niche ${randomUUID()}`) => insert('niches', { name });
  const channelRow = (nicheId: string, over: Record<string, unknown> = {}) => ({
    niche_id: nicheId,
    platform: 'facebook',
    external_account_id: randomUUID(),
    display_name: 'A page',
    language: 'en',
    timezone: 'Asia/Ho_Chi_Minh',
    status: 'setup',
    ...over,
  });
  const channel = async (over: Record<string, unknown> = {}) => insert('channels', channelRow((await niche()).id, over));
  const coreVersion = async () => {
    const n = await niche();
    const core = await insert('core_contents', { niche_id: n.id, language: 'en', topic_id: randomUUID() });
    return insert('core_content_versions', { core_content_id: core.id, version: 1, brief: { claims: [] }, policy_version: 'p1' });
  };
  let slot = Date.UTC(2027, 0, 1);
  // Every draft sits in a schedule slot (channel_drafts_slot_fk, TL on nuoikenh#85), so the helper makes the slot first.
  const draft = async (channelId: string, ccvId: string, over: Record<string, unknown> = {}) => {
    const row = { channel_id: channelId, core_content_version_id: ccvId, kind: 'post', slot_at: new Date((slot += 3_600_000)), status: 'drafting', ...over };
    await db.pool.query(
      `insert into schedule_slots (channel_id, kind, slot_at, local_day) values ($1, $2, $3, ($3::timestamptz at time zone 'UTC')::date) on conflict do nothing`,
      [row.channel_id, row.kind, row.slot_at],
    );
    return insert('channel_drafts', row);
  };
  const revision = (d: Record<string, unknown> & { id: string }, body: string, over: Record<string, unknown> = {}, client?: pg.PoolClient | pg.Client) =>
    insert('draft_revisions', { channel_id: d.channel_id, draft_id: d.id, revision: 1, body: { text: body }, body_sha256: sha(body), created_by: 'system', ...over }, client);

  describe('niches', () => {
    it('refuse delete and truncate for every role, the owner included (D29)', async () => {
      const n = await niche();
      await expect(db.pool.query('delete from niches where id = $1', [n.id])).rejects.toMatchObject({ code: DENIED, message: 'niches are never deleted (D29)' });
      await expect(db.pool.query('delete from niches where false')).rejects.toMatchObject({ code: DENIED });
      await expect(db.pool.query('truncate niches cascade')).rejects.toMatchObject({ code: DENIED });
      const client = new pg.Client({ connectionString: db.runtimeUrl });
      await client.connect();
      try {
        await expect(client.query('delete from niches where id = $1', [n.id])).rejects.toMatchObject({ code: DENIED });
      } finally {
        await client.end();
      }
      await expect(db.pool.query('select 1 from niches where id = $1', [n.id])).resolves.toMatchObject({ rowCount: 1 });
    });

    it('are unique by name in any letter case, and the name may not be blank', async () => {
      const name = `Home Cooking ${randomUUID()}`;
      await niche(name);
      await expect(niche(name.toUpperCase())).rejects.toMatchObject({ code: UNIQUE, constraint: 'niches_name_lower_unique' });
      await expect(niche(' \t')).rejects.toMatchObject({ code: CHECK, constraint: 'niches_name_not_blank' });
    });
  });

  describe('channels', () => {
    it('get the defaults: review first, 1 post a day and 3 Shorts a week', async () => {
      const c = await channel();
      expect(c).toMatchObject({ review_mode: 'review_first', posting_plan: { posts_per_day: 1, shorts_per_week: 3 }, nurtured_from: null, brand_id: null });
    });

    it.each(['EN_us', 'english', '', 'EN', 'en-us', 'en_US', 'eng', 'en-GBR'])('reject the language %j', async (language) => {
      await expect(channel({ language })).rejects.toMatchObject({ code: CHECK, constraint: 'channels_language_tag' });
    });

    it.each(['fr', 'en', 'en-GB'])('accept the well-formed language %j (English only is checked at activation, #61)', async (language) => {
      await expect(channel({ language })).resolves.toMatchObject({ language });
    });

    it.each(['archived', 'Active', ''])('reject the unknown status %j', async (status) => {
      await expect(channel({ status })).rejects.toMatchObject({ code: CHECK, constraint: 'channels_status_known' });
    });

    it.each<[string, unknown]>([
      ['negative posts', { posts_per_day: -1, shorts_per_week: 3 }],
      ['4 posts a day', { posts_per_day: 4, shorts_per_week: 3 }],
      ['8 Shorts a week', { posts_per_day: 1, shorts_per_week: 8 }],
      ['negative Shorts', { posts_per_day: 1, shorts_per_week: -1 }],
      ['a fraction', { posts_per_day: 1.5, shorts_per_week: 3 }],
      ['a number as text', { posts_per_day: '1', shorts_per_week: 3 }],
      ['a missing key', { posts_per_day: 1 }],
      ['null values', { posts_per_day: null, shorts_per_week: null }],
      ['an array', [1, 3]],
    ])('reject a posting plan with %s', async (_, plan) => {
      await expect(channel({ posting_plan: JSON.stringify(plan) })).rejects.toMatchObject({ code: CHECK, constraint: 'channels_posting_plan_range' });
    });

    it.each([
      [0, 0],
      [3, 7],
      [2, 5],
    ])('accept %i posts a day and %i Shorts a week (0 is allowed, #61)', async (posts, shorts) => {
      await expect(channel({ posting_plan: { posts_per_day: posts, shorts_per_week: shorts } })).resolves.toBeDefined();
    });

    it('reject a second channel for the same platform account, but allow it on another platform', async () => {
      const account = randomUUID();
      await channel({ external_account_id: account });
      await expect(channel({ external_account_id: account })).rejects.toMatchObject({ code: UNIQUE, constraint: 'channels_platform_account_unique' });
      await expect(channel({ external_account_id: account, platform: 'threads' })).resolves.toBeDefined();
    });

    it.each([
      ['external_account_id', ' '],
      ['display_name', ''],
      ['timezone', '\t'],
      ['token_ref', ' '],
    ])('reject a blank %s', async (column, value) => {
      await expect(channel({ [column]: value })).rejects.toMatchObject({ code: CHECK });
    });

    it('cannot be put in auto_publish by the app login, at insert or by update (D28, ADR-017; TL bounce 1)', async () => {
      const n = await niche();
      const client = new pg.Client({ connectionString: db.runtimeUrl });
      await client.connect();
      try {
        for (const mode of ['auto_publish', 'review_first']) {
          await expect(insert('channels', channelRow(n.id, { review_mode: mode }), client)).rejects.toMatchObject({ code: DENIED });
        }
        const c = await insert('channels', channelRow(n.id), client);
        expect(c.review_mode).toBe('review_first');
        await expect(client.query(`update channels set review_mode = 'auto_publish' where id = $1`, [c.id])).rejects.toMatchObject({ code: DENIED });
        await expect(client.query(`update channels set display_name = 'Renamed', status = 'active' where id = $1`, [c.id])).resolves.toMatchObject({ rowCount: 1 });
        await expect(db.pool.query('select review_mode from channels where id = $1', [c.id])).resolves.toMatchObject({ rows: [{ review_mode: 'review_first' }] });
      } finally {
        await client.end();
      }
    });

    it('make the channel ids in audit_log and cost_ledger real foreign keys', async () => {
      const c = await channel();
      await insert('audit_log', { actor_kind: 'job', actor: 'x', action: 'y', subject_type: 'channel', channel_id: c.id });
      await expect(insert('audit_log', { actor_kind: 'job', actor: 'x', action: 'y', subject_type: 'channel', channel_id: randomUUID() })).rejects.toMatchObject({
        code: FOREIGN_KEY,
        constraint: 'audit_log_channel_id_channels_id_fk',
      });
      await expect(
        insert('cost_ledger', { occurred_at: new Date(), kind: 'llm', provider: 'p', units: 1, unit: 'tok', cost_usd: 0, channel_id: randomUUID() }),
      ).rejects.toMatchObject({ code: FOREIGN_KEY, constraint: 'cost_ledger_channel_id_channels_id_fk' });
    });
  });

  describe('platform warnings and mode changes', () => {
    const warning = (channelId: string, over: Record<string, unknown> = {}) =>
      insert('platform_warnings', { channel_id: channelId, observed_at: new Date(), source: 'adapter_error', platform_message: 'Policy restriction', ...over });
    const change = (channelId: string, over: Record<string, unknown> = {}, client?: pg.Client) =>
      insert(
        'channel_mode_changes',
        { channel_id: channelId, from_mode: 'auto_publish', to_mode: 'review_first', actor_kind: 'owner', actor_id: randomUUID(), reason: 'owner wants to review', ...over },
        client,
      );

    it('reject an owner change with no actor_id, and a system change with one', async () => {
      const c = await channel();
      await expect(change(c.id, { actor_id: null })).rejects.toMatchObject({ code: CHECK, constraint: 'channel_mode_changes_owner_has_actor_id' });
      await expect(change(c.id, { actor_kind: 'system' })).rejects.toMatchObject({ code: CHECK, constraint: 'channel_mode_changes_owner_has_actor_id' });
      await expect(change(c.id, { actor_kind: 'job', actor_id: null })).rejects.toMatchObject({ code: CHECK, constraint: 'channel_mode_changes_actor_kind_known' });
    });

    it.each(['', '   ', '\t\n'])('reject the empty reason %j', async (reason) => {
      const c = await channel();
      await expect(change(c.id, { reason })).rejects.toMatchObject({ code: CHECK, constraint: 'channel_mode_changes_reason_not_blank' });
    });

    it('accept a system change caused by a warning of the same channel', async () => {
      const c = await channel();
      const w = await warning(c.id);
      await expect(change(c.id, { actor_kind: 'system', actor_id: null, warning_id: w.id, reason: `platform_warning:${w.id}` })).resolves.toMatchObject({ warning_id: w.id });
    });

    it("reject a change that names another channel's warning, or does not change the mode", async () => {
      const [a, b] = [await channel(), await channel()];
      const w = await warning(a.id);
      await expect(change(b.id, { actor_kind: 'system', actor_id: null, warning_id: w.id })).rejects.toMatchObject({
        code: FOREIGN_KEY,
        constraint: 'channel_mode_changes_warning_same_channel_fk',
      });
      await expect(change(a.id, { from_mode: 'review_first' })).rejects.toMatchObject({ code: CHECK, constraint: 'channel_mode_changes_mode_changes' });
    });

    it('need the owner id on an owner entry warning and none on an adapter warning', async () => {
      const c = await channel();
      await expect(warning(c.id, { source: 'owner_entry' })).rejects.toMatchObject({ code: CHECK, constraint: 'platform_warnings_recorded_by_matches_source' });
      await expect(warning(c.id, { recorded_by: randomUUID() })).rejects.toMatchObject({ code: CHECK, constraint: 'platform_warnings_recorded_by_matches_source' });
      await expect(warning(c.id, { source: 'owner_entry', recorded_by: randomUUID() })).resolves.toBeDefined();
      await expect(warning(c.id, { source: 'email' })).rejects.toMatchObject({ code: CHECK, constraint: 'platform_warnings_source_known' });
    });

    it('refuse update and delete through the app login (append-only)', async () => {
      const c = await channel();
      const w = await warning(c.id);
      const m = await change(c.id);
      const client = new pg.Client({ connectionString: db.runtimeUrl });
      await client.connect();
      try {
        for (const [table, id] of [
          ['channel_mode_changes', m.id],
          ['platform_warnings', w.id],
        ]) {
          await expect(client.query(`update ${table} set channel_id = channel_id where id = $1`, [id])).rejects.toMatchObject({ code: DENIED });
          await expect(client.query(`delete from ${table} where id = $1`, [id])).rejects.toMatchObject({ code: DENIED });
        }
        await expect(change(c.id, {}, client)).resolves.toBeDefined();
      } finally {
        await client.end();
      }
      await expect(db.pool.query('select reason from channel_mode_changes where id = $1', [m.id])).resolves.toMatchObject({ rows: [{ reason: 'owner wants to review' }] });
    });
  });

  describe('core content', () => {
    it('is unique per niche, language and topic, and versions are unique and positive', async () => {
      const n = await niche();
      const topic = randomUUID();
      const core = await insert('core_contents', { niche_id: n.id, language: 'en', topic_id: topic });
      await expect(insert('core_contents', { niche_id: n.id, language: 'en', topic_id: topic })).rejects.toMatchObject({ code: UNIQUE });
      await expect(insert('core_contents', { niche_id: n.id, language: 'fr', topic_id: topic })).resolves.toBeDefined();
      await expect(insert('core_contents', { niche_id: n.id, language: 'English', topic_id: topic })).rejects.toMatchObject({ code: CHECK, constraint: 'core_contents_language_tag' });
      const version = { core_content_id: core.id, version: 1, brief: { claims: [] }, policy_version: 'p1' };
      await insert('core_content_versions', version);
      await expect(insert('core_content_versions', version)).rejects.toMatchObject({ code: UNIQUE });
      await expect(insert('core_content_versions', { ...version, version: 0 })).rejects.toMatchObject({ code: CHECK });
      await expect(insert('core_content_versions', { ...version, version: 2, brief: '[]' })).rejects.toMatchObject({ code: CHECK, constraint: 'core_content_versions_brief_object' });
    });
  });

  describe('drafts and revisions', () => {
    it('allow one item per channel, kind and slot', async () => {
      const [c, ccv] = [await channel(), await coreVersion()];
      const slotAt = new Date(Date.UTC(2027, 5, 1, 9));
      await draft(c.id, ccv.id, { slot_at: slotAt });
      await expect(draft(c.id, ccv.id, { slot_at: slotAt })).rejects.toMatchObject({ code: UNIQUE, constraint: 'channel_drafts_channel_kind_slot_unique' });
      await expect(draft(c.id, ccv.id, { slot_at: slotAt, kind: 'short' })).resolves.toBeDefined();
    });

    it('sit in a real slot: a draft for a slot that does not exist → 23503, and a slot holding a draft cannot be removed (nuoikenh#85)', async () => {
      const [c, other, ccv] = [await channel(), await channel(), await coreVersion()];
      const slotAt = new Date(Date.UTC(2027, 5, 2, 12));
      const row = { channel_id: c.id, core_content_version_id: ccv.id, kind: 'post', slot_at: slotAt, status: 'drafting' };
      await expect(insert('channel_drafts', row)).rejects.toMatchObject({ code: FOREIGN_KEY, constraint: 'channel_drafts_slot_fk' });
      // The same time as a Short slot, or another channel's slot, is not this draft's slot.
      await db.pool.query(`insert into schedule_slots (channel_id, kind, slot_at, local_day) values ($1, 'short', $2, '2027-06-02'), ($3, 'post', $2, '2027-06-02')`, [
        c.id,
        slotAt,
        other.id,
      ]);
      await expect(insert('channel_drafts', row)).rejects.toMatchObject({ code: FOREIGN_KEY, constraint: 'channel_drafts_slot_fk' });
      const d = await draft(c.id, ccv.id, { slot_at: slotAt });
      await expect(db.pool.query(`delete from schedule_slots where channel_id = $1 and kind = 'post' and slot_at = $2`, [c.id, slotAt])).rejects.toMatchObject({
        code: FOREIGN_KEY,
        constraint: 'channel_drafts_slot_fk',
      });
      expect(d.slot_at).toEqual(slotAt);
    });

    it("reject a revision of channel B that points at channel A's draft", async () => {
      const [a, b, ccv] = [await channel(), await channel(), await coreVersion()];
      const d = await draft(a.id, ccv.id);
      await expect(revision({ id: d.id, channel_id: b.id }, 'hello')).rejects.toMatchObject({ code: FOREIGN_KEY, constraint: 'draft_revisions_draft_same_channel_fk' });
    });

    it("reject a review decision of channel B on channel A's draft, or on a revision that does not exist", async () => {
      const [a, b, ccv] = [await channel(), await channel(), await coreVersion()];
      const d = await draft(a.id, ccv.id);
      await revision(d, 'decide me');
      const decision = { channel_id: a.id, draft_id: d.id, revision: 1, decision: 'approve', decided_by: randomUUID() };
      await expect(insert('review_decisions', decision)).resolves.toBeDefined();
      await expect(insert('review_decisions', { ...decision, channel_id: b.id })).rejects.toMatchObject({ code: FOREIGN_KEY, constraint: 'review_decisions_draft_same_channel_fk' });
      await expect(insert('review_decisions', { ...decision, revision: 2 })).rejects.toMatchObject({ code: FOREIGN_KEY, constraint: 'review_decisions_revision_fk' });
      await expect(insert('review_decisions', { ...decision, decision: 'publish' })).rejects.toMatchObject({ code: CHECK });
    });

    it('keep the approved revision between 1 and the current one, and revisions unique', async () => {
      const [c, ccv] = [await channel(), await coreVersion()];
      // A new draft has no approved revision at all (#94's insert guard); the range applies to updates.
      await expect(draft(c.id, ccv.id, { approved_revision: 1 })).rejects.toMatchObject({ code: CHECK, constraint: 'channel_drafts_starts_drafting' });
      await expect(draft(c.id, ccv.id, { current_revision: 0 })).rejects.toMatchObject({ code: CHECK });
      const d = await draft(c.id, ccv.id);
      await expect(db.pool.query('update channel_drafts set approved_revision = 2 where id = $1', [d.id])).rejects.toMatchObject({
        code: CHECK,
        constraint: 'channel_drafts_approved_revision_range',
      });
      await revision(d, 'one');
      await expect(revision(d, 'two')).rejects.toMatchObject({ code: UNIQUE, constraint: 'draft_revisions_draft_revision_unique' });
      await expect(revision(d, 'short hash', { revision: 2, body_sha256: randomBytes(16) })).rejects.toMatchObject({ code: CHECK, constraint: 'draft_revisions_body_sha256_length' });
    });
  });

  describe('same-platform collision (§10.2)', () => {
    it('rejects the same body on another channel of the same platform for the same core content version', async () => {
      const ccv = await coreVersion();
      const [a, b] = [await channel(), await channel()];
      await revision(await draft(a.id, ccv.id), 'the same words');
      await expect(revision(await draft(b.id, ccv.id), 'the same words')).rejects.toMatchObject(COLLISION);
    });

    it('accepts the same body on another platform, for another core content version, or as a different text', async () => {
      const [ccv, other] = [await coreVersion(), await coreVersion()];
      const [a, b, t] = [await channel(), await channel(), await channel({ platform: 'threads' })];
      await revision(await draft(a.id, ccv.id), 'shared words');
      await expect(revision(await draft(t.id, ccv.id), 'shared words')).resolves.toBeDefined();
      await expect(revision(await draft(b.id, other.id), 'shared words')).resolves.toBeDefined();
      await expect(revision(await draft(b.id, ccv.id), 'other words')).resolves.toBeDefined();
    });

    it('lets one channel reuse its own body, for example in a later slot', async () => {
      const [ccv, a] = [await coreVersion(), await channel()];
      await revision(await draft(a.id, ccv.id), 'my words');
      await expect(revision(await draft(a.id, ccv.id), 'my words')).resolves.toBeDefined();
    });

    it("compares only with other drafts' current revision, and ignores rejected drafts", async () => {
      const ccv = await coreVersion();
      const [a, b, c] = [await channel(), await channel(), await channel()];
      const da = await draft(a.id, ccv.id);
      await revision(da, 'first wording');
      await revision(da, 'second wording', { revision: 2 });
      await db.pool.query('update channel_drafts set current_revision = 2 where id = $1', [da.id]);
      await expect(revision(await draft(b.id, ccv.id), 'first wording')).resolves.toBeDefined();
      await expect(revision(await draft(b.id, ccv.id), 'second wording')).rejects.toMatchObject(COLLISION);
      // Through review: the state machine (nuoikenh#94) has no drafting → rejected.
      await db.pool.query(`update channel_drafts set status = 'awaiting_review' where id = $1`, [da.id]);
      await db.pool.query(`update channel_drafts set status = 'rejected' where id = $1`, [da.id]);
      await expect(revision(await draft(c.id, ccv.id), 'second wording')).resolves.toBeDefined();
    });

    it('rejects a collision through the app login too', async () => {
      const ccv = await coreVersion();
      const [a, b] = [await channel(), await channel()];
      await revision(await draft(a.id, ccv.id), 'app words');
      const d = await draft(b.id, ccv.id);
      const client = new pg.Client({ connectionString: db.runtimeUrl });
      await client.connect();
      try {
        await expect(revision(d, 'app words', {}, client)).rejects.toMatchObject(COLLISION);
        await expect(revision(d, 'app other words', {}, client)).resolves.toBeDefined();
      } finally {
        await client.end();
      }
    });

    it('lets exactly one of two concurrent inserts of the same body pass: the second waits for the lock, then sees the first', async () => {
      const ccv = await coreVersion();
      const [a, b] = [await channel(), await channel()];
      const [da, dbb] = [await draft(a.id, ccv.id), await draft(b.id, ccv.id)];
      const [first, second] = [await db.pool.connect(), await db.pool.connect()];
      try {
        await first.query('begin');
        await second.query('begin');
        await revision(da, 'racing words', {}, first);
        let settled = false;
        const waiting = revision(dbb, 'racing words', {}, second).finally(() => {
          settled = true;
        });
        waiting.catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(settled).toBe(false); // blocked on the advisory lock
        await first.query('commit');
        await expect(waiting).rejects.toMatchObject(COLLISION);
      } finally {
        await second.query('rollback');
        first.release();
        second.release();
      }
    });

    it('lets exactly one pass when both race from the start, every time', async () => {
      for (let round = 0; round < 10; round++) {
        const ccv = await coreVersion();
        const [a, b] = [await channel(), await channel()];
        const drafts = [await draft(a.id, ccv.id), await draft(b.id, ccv.id)];
        const results = await Promise.allSettled(
          drafts.map(async (d) => {
            const client = await db.pool.connect();
            try {
              await client.query('begin');
              await revision(d, `race ${round}`, {}, client);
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
        expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: COLLISION });
      }
    });
  });
});
