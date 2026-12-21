import { createHash, randomUUID } from 'node:crypto';
import { aiIsmListSchema, VOICE_PROFILE_EXAMPLE } from '@nuoikenh/domain';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  approveVoiceProfile,
  getApprovedVoiceProfile,
  requestVoiceChanges,
  saveVoiceDraft,
  seedVoiceExample,
  setPolicy,
  type SqlClient,
  VoiceProfileChangedError,
  VoiceProfileInvalidError,
  VoiceProfileNotDraftError,
} from '../../src/index.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// nuoikenh#92 (slice A of design #19, AC1–AC6 at the data level). Every call goes through app_rw, the
// api's login, so the grants are what is tested; the owner pool only sets up and inspects.
const DENIED = '42501';
const CHECK = '23514';
const FOREIGN_KEY = '23503';
const UNIQUE = '23505';
const OWNER = randomUUID();
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest();

describe('voice profiles (nuoikenh#92)', () => {
  let db: TestDatabase;
  let app: pg.Pool;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    app = new pg.Pool({ connectionString: db.runtimeUrl, max: 4 });
  });
  afterAll(async () => {
    await app.end();
    await db.drop();
  });

  const channel = async () => {
    const niche = (await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
    const { rows } = await db.pool.query<{ id: string }>(
      `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status)
       values ($1, 'facebook', $2, 'Page', 'en', 'UTC', 'setup') returning id`,
      [niche, randomUUID()],
    );
    return rows[0]!.id;
  };
  const profiles = async (channelId: string) =>
    (await db.pool.query(`select version, status, approved_by from voice_profiles where channel_id = $1 order by version`, [channelId])).rows;
  const decisions = async (channelId: string) =>
    (await db.pool.query(`select decision, decided_by from voice_profile_decisions where channel_id = $1 order by decided_at, decision`, [channelId])).rows;
  const approveNew = async (channelId: string, change: Record<string, unknown> = {}) => {
    const draft = await saveVoiceDraft(app, { channelId, profile: { ...VOICE_PROFILE_EXAMPLE, ...change }, actor: OWNER });
    await approveVoiceProfile(app, { profileId: draft.id, actor: OWNER });
    return draft;
  };

  describe('AC1: approving a new version', () => {
    it('supersedes the approved one in the same transaction; one approved row remains, one decision per approval', async () => {
      const c = await channel();
      const v1 = await approveNew(c);
      const v2 = await approveNew(c, { rhythm: 'short lines, one fact each' });
      expect(await profiles(c)).toEqual([
        { version: 1, status: 'superseded', approved_by: OWNER },
        { version: 2, status: 'approved', approved_by: OWNER },
      ]);
      expect(await decisions(c)).toEqual([
        { decision: 'approve', decided_by: OWNER },
        { decision: 'approve', decided_by: OWNER },
      ]);
      expect((await getApprovedVoiceProfile(app, c))?.id).toBe(v2.id);
      await expect(approveVoiceProfile(app, { profileId: v1.id, actor: OWNER })).rejects.toBeInstanceOf(VoiceProfileNotDraftError);
    });

    it('two concurrent approvals of the same draft leave one approved row and one decision', async () => {
      const c = await channel();
      await approveNew(c);
      const draft = await saveVoiceDraft(app, { channelId: c, profile: VOICE_PROFILE_EXAMPLE, actor: OWNER });
      const results = await Promise.allSettled([1, 2, 3].map(() => approveVoiceProfile(app, { profileId: draft.id, actor: OWNER })));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(VoiceProfileNotDraftError);
      expect((await profiles(c)).map((p) => p.status)).toEqual(['superseded', 'approved']);
      expect(await decisions(c)).toHaveLength(2);
    });

    it('an approval waits for one in progress on the same channel, then finds the version no longer a draft (22023)', async () => {
      const c = await channel();
      await approveNew(c);
      const draft = await saveVoiceDraft(app, { channelId: c, profile: VOICE_PROFILE_EXAMPLE, actor: OWNER });
      const first = await app.connect();
      const second = await app.connect();
      try {
        await first.query('begin');
        await first.query('select approve_voice_profile($1, $2, $3::jsonb)', [draft.id, OWNER, JSON.stringify(draft.profile)]);
        const waiting = second.query('select approve_voice_profile($1, $2, $3::jsonb)', [draft.id, OWNER, JSON.stringify(draft.profile)]).then(
          () => 'approved',
          (e: { code?: string }) => e.code,
        );
        // It must block on the channel lock, not read the still-uncommitted draft and race ahead.
        await new Promise((resolve) => setTimeout(resolve, 300));
        await first.query('commit');
        expect(await waiting).toBe('22023');
      } finally {
        first.release();
        second.release();
      }
      expect((await profiles(c)).map((p) => p.status)).toEqual(['superseded', 'approved']);
      expect(await decisions(c)).toHaveLength(2);
    });

    it('a direct call on a version that is not a draft is refused with 22023 and changes nothing', async () => {
      const c = await channel();
      const v1 = await approveNew(c);
      const v2 = await approveNew(c);
      for (const id of [v1.id, v2.id]) {
        await expect(app.query(`select approve_voice_profile($1, $2, '{}'::jsonb)`, [id, OWNER])).rejects.toMatchObject({ code: '22023' });
      }
      expect((await profiles(c)).map((p) => p.status)).toEqual(['superseded', 'approved']);
      await expect(app.query(`select approve_voice_profile($1, $2, '{}'::jsonb)`, [randomUUID(), OWNER])).rejects.toMatchObject({ code: 'P0002' });
    });

    it('a second draft or a second approved row is refused by the partial unique indexes, for the owner too', async () => {
      const c = await channel();
      await approveNew(c);
      await saveVoiceDraft(app, { channelId: c, profile: {}, actor: OWNER });
      await expect(db.pool.query(`insert into voice_profiles (channel_id, version, created_by) values ($1, 9, 'system')`, [c])).rejects.toMatchObject({
        code: UNIQUE,
        constraint: 'voice_profiles_one_draft',
      });
      await expect(
        db.pool.query(`insert into voice_profiles (channel_id, version, created_by, status, approved_by, approved_at) values ($1, 10, 'system', 'approved', $2, now())`, [c, OWNER]),
      ).rejects.toMatchObject({ code: UNIQUE, constraint: 'voice_profiles_one_approved' });
    });

    it('saving a draft again updates the one draft row; the approved version is untouched', async () => {
      const c = await channel();
      await approveNew(c);
      const a = await saveVoiceDraft(app, { channelId: c, profile: { speaker: 'first try' }, actor: OWNER });
      const b = await saveVoiceDraft(app, { channelId: c, profile: { speaker: 'second try' }, actor: OWNER });
      expect(b).toMatchObject({ id: a.id, version: 2, status: 'draft', profile: { speaker: 'second try' } });
      expect((await getApprovedVoiceProfile(app, c))?.version).toBe(1);
    });
  });

  describe('TL bounce 1: the approved content is the content that passed the check', () => {
    // The worked example without its speaker: a draft may save it, but it cannot be approved.
    const noSpeaker: Record<string, unknown> = { ...VOICE_PROFILE_EXAMPLE };
    delete noSpeaker.speaker;

    it('approving with content checked before a later save fails with 40001; nothing is approved and no decision is written', async () => {
      const c = await channel();
      const checked = await saveVoiceDraft(app, { channelId: c, profile: VOICE_PROFILE_EXAMPLE, actor: OWNER });
      await saveVoiceDraft(app, { channelId: c, profile: noSpeaker, actor: OWNER });
      await expect(
        app.query('select approve_voice_profile($1, $2, $3::jsonb)', [checked.id, OWNER, JSON.stringify(checked.profile)]),
      ).rejects.toMatchObject({ code: '40001' });
      expect(await profiles(c)).toEqual([{ version: 1, status: 'draft', approved_by: null }]);
      expect(await decisions(c)).toEqual([]);
    });

    it('approveVoiceProfile: a save landing between the check and the approval gives VoiceProfileChangedError, and the next try checks the new content', async () => {
      const c = await channel();
      const draft = await saveVoiceDraft(app, { channelId: c, profile: VOICE_PROFILE_EXAMPLE, actor: OWNER });
      // Runs the other editor's save just before the approval statement, after the wrapper read and checked the draft.
      const racing: SqlClient = {
        query: (async (text: string, params?: unknown[]) => {
          if (text.includes('approve_voice_profile')) await saveVoiceDraft(app, { channelId: c, profile: noSpeaker, actor: OWNER });
          return app.query(text, params);
        }) as SqlClient['query'],
      };
      await expect(approveVoiceProfile(racing, { profileId: draft.id, actor: OWNER })).rejects.toBeInstanceOf(VoiceProfileChangedError);
      expect(await profiles(c)).toEqual([{ version: 1, status: 'draft', approved_by: null }]);
      expect(await decisions(c)).toEqual([]);
      await expect(approveVoiceProfile(app, { profileId: draft.id, actor: OWNER })).rejects.toBeInstanceOf(VoiceProfileInvalidError);
      expect(await decisions(c)).toEqual([]);
    });

    it('a save still in progress makes the approval wait on the row, then fail with 40001', async () => {
      const c = await channel();
      const draft = await saveVoiceDraft(app, { channelId: c, profile: VOICE_PROFILE_EXAMPLE, actor: OWNER });
      const editor = await app.connect();
      try {
        await editor.query('begin');
        await saveVoiceDraft(editor, { channelId: c, profile: noSpeaker, actor: OWNER });
        const approving = app
          .query('select approve_voice_profile($1, $2, $3::jsonb)', [draft.id, OWNER, JSON.stringify(draft.profile)])
          .then(
            () => 'approved',
            (e: { code?: string }) => e.code,
          );
        await new Promise((resolve) => setTimeout(resolve, 300));
        await editor.query('commit');
        expect(await approving).toBe('40001');
      } finally {
        editor.release();
      }
      expect(await profiles(c)).toEqual([{ version: 1, status: 'draft', approved_by: null }]);
      expect(await decisions(c)).toEqual([]);
    });
  });

  describe('TL ruling: approval only through approve_voice_profile()', () => {
    it('app_rw cannot set status or the approval columns directly (42501); it can edit a draft, never an approved row', async () => {
      const c = await channel();
      const v1 = await approveNew(c);
      const draft = await saveVoiceDraft(app, { channelId: c, profile: { speaker: 'draft' }, actor: OWNER });
      await expect(app.query(`update voice_profiles set status = 'approved' where id = $1`, [draft.id])).rejects.toMatchObject({ code: DENIED });
      await expect(app.query(`update voice_profiles set approved_by = $2, approved_at = now() where id = $1`, [draft.id, OWNER])).rejects.toMatchObject({ code: DENIED });
      await expect(app.query(`update voice_profiles set status = 'superseded' where id = $1`, [v1.id])).rejects.toMatchObject({ code: DENIED });
      await expect(app.query(`update voice_profiles set profile = '{"speaker": "edited"}' where id = $1`, [draft.id])).resolves.toMatchObject({ rowCount: 1 });
      await expect(app.query(`update voice_profiles set profile = '{"speaker": "edited"}' where id = $1`, [v1.id])).rejects.toMatchObject({ code: DENIED });
      await expect(app.query(`delete from voice_profiles where id = $1`, [draft.id])).rejects.toMatchObject({ code: DENIED });
      expect((await profiles(c)).map((p) => p.status)).toEqual(['approved', 'draft']);
    });

    it('the status only moves draft → approved → superseded, for the owner too', async () => {
      const c = await channel();
      const v1 = await approveNew(c);
      await approveNew(c);
      await expect(db.pool.query(`update voice_profiles set status = 'approved' where id = $1`, [v1.id])).rejects.toMatchObject({ code: DENIED });
      await expect(db.pool.query(`update voice_profiles set status = 'draft', approved_by = null, approved_at = null where id = $1`, [v1.id])).rejects.toMatchObject({ code: DENIED });
      await expect(db.pool.query(`update voice_profiles set version = 7 where id = $1`, [v1.id])).rejects.toMatchObject({ code: DENIED });
      // A move the trigger allows still may not carry a content change.
      const v2 = (await profiles(c))[1];
      expect(v2.status).toBe('approved');
      await expect(
        db.pool.query(`update voice_profiles set status = 'superseded', profile = '{"speaker": "rewritten"}' where channel_id = $1 and status = 'approved'`, [c]),
      ).rejects.toMatchObject({ code: DENIED, message: expect.stringMatching(/only a draft can be edited/) });
      await expect(db.pool.query(`delete from voice_profiles where id = $1`, [v1.id])).rejects.toMatchObject({ code: DENIED });
      await expect(db.pool.query(`truncate voice_profiles cascade`)).rejects.toMatchObject({ code: DENIED });
    });

    it("a temp voice_profiles on the caller's session cannot stand in for ours", async () => {
      const c = await channel();
      const draft = await saveVoiceDraft(app, { channelId: c, profile: VOICE_PROFILE_EXAMPLE, actor: OWNER });
      const client = await app.connect();
      try {
        // The shadow claims the draft is already approved; the function must read the real row.
        await client.query(`create temp table voice_profiles (id uuid, channel_id uuid, version int, status text)`);
        await client.query(`insert into voice_profiles values ($1, $2, 1, 'approved')`, [draft.id, c]);
        await client.query(`create temp table voice_profile_decisions (channel_id uuid, profile_id uuid, decision text, decided_by uuid)`);
        await expect(client.query('select approve_voice_profile($1, $2, $3::jsonb) as version', [draft.id, OWNER, JSON.stringify(draft.profile)])).resolves.toMatchObject({ rows: [{ version: 1 }] });
        expect((await client.query(`select count(*)::int as n from pg_temp.voice_profile_decisions`)).rows[0].n).toBe(0);
      } finally {
        client.release(true);
      }
      expect(await profiles(c)).toEqual([{ version: 1, status: 'approved', approved_by: OWNER }]);
      expect(await decisions(c)).toEqual([{ decision: 'approve', decided_by: OWNER }]);
    });
  });

  describe('AC2: validation', () => {
    it('an empty draft saves, but approving it names the missing speaker and leaves the approved version approved', async () => {
      const c = await channel();
      const v1 = await approveNew(c);
      const empty = await saveVoiceDraft(app, { channelId: c, profile: {}, actor: OWNER });
      const error = await approveVoiceProfile(app, { profileId: empty.id, actor: OWNER }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(VoiceProfileInvalidError);
      expect((error as VoiceProfileInvalidError).issues.map((i) => i.field)).toContain('speaker');
      expect((await getApprovedVoiceProfile(app, c))?.id).toBe(v1.id);
      expect(await profiles(c)).toEqual([
        { version: 1, status: 'approved', approved_by: OWNER },
        { version: 2, status: 'draft', approved_by: null },
      ]);
      expect(await decisions(c)).toHaveLength(1);
    });

    it('"tool" both preferred and avoided fails approval naming "tool"', async () => {
      const c = await channel();
      const draft = await saveVoiceDraft(app, { channelId: c, profile: { ...VOICE_PROFILE_EXAMPLE, avoid: ['Tool'] }, actor: OWNER });
      const error = (await approveVoiceProfile(app, { profileId: draft.id, actor: OWNER }).catch((e: unknown) => e)) as VoiceProfileInvalidError;
      expect(error.issues).toContainEqual({ field: 'preferred', message: 'in both preferred and avoid: tool' });
      expect(await getApprovedVoiceProfile(app, c)).toBeUndefined();
    });

    it('a request for changes is recorded with its note; the version stays a draft', async () => {
      const c = await channel();
      const draft = await seedVoiceExample(app, c);
      await requestVoiceChanges(app, { profileId: draft.id, note: 'Warmer, please.', actor: OWNER });
      expect(await decisions(c)).toEqual([{ decision: 'request_changes', decided_by: OWNER }]);
      expect((await profiles(c))[0].status).toBe('draft');
      await expect(app.query(`insert into voice_profile_decisions (channel_id, profile_id, decision, decided_by) values ($1, $2, 'request_changes', $3)`, [c, draft.id, OWNER])).rejects.toMatchObject({
        code: CHECK,
        constraint: 'voice_profile_decisions_note_for_changes',
      });
    });
  });

  describe('AC3: revisions pin a profile of their own channel', () => {
    const draftOf = async (channelId: string) => {
      const niche = (await db.pool.query<{ niche_id: string }>(`select niche_id from channels where id = $1`, [channelId])).rows[0]!.niche_id;
      const core = (await db.pool.query<{ id: string }>(`insert into core_contents (niche_id, language, topic_id) values ($1, 'en', $2) returning id`, [niche, randomUUID()])).rows[0]!.id;
      const ccv = (await db.pool.query<{ id: string }>(`insert into core_content_versions (core_content_id, version, brief, policy_version) values ($1, 1, '{"claims": []}', 'p1') returning id`, [core])).rows[0]!.id;
      return (
        await db.pool.query<{ id: string }>(
          // Every draft sits in a schedule slot (channel_drafts_slot_fk, nuoikenh#85).
          `with s as (insert into schedule_slots (channel_id, kind, slot_at, local_day)
                      values ($1::uuid, 'post', now() + interval '1 day', current_date + 1) returning slot_at)
           insert into channel_drafts (channel_id, core_content_version_id, kind, slot_at, status)
           select $1::uuid, $2::uuid, 'post', s.slot_at, 'drafting' from s returning id`,
          [channelId, ccv],
        )
      ).rows[0]!.id;
    };
    const revise = (channelId: string, draftId: string, profileId: string, revision = 1) =>
      app.query(
        `insert into draft_revisions (channel_id, draft_id, revision, body, body_sha256, created_by, voice_profile_id) values ($1, $2, $3, $4, $5, 'system', $6)`,
        [channelId, draftId, revision, { text: `body ${revision}` }, sha(`body ${revision} ${randomUUID()}`), profileId],
      );

    it("a revision of channel B pinned to channel A's profile is refused by the composite foreign key", async () => {
      const a = await channel();
      const b = await channel();
      const profileA = await approveNew(a);
      await expect(revise(b, await draftOf(b), profileA.id)).rejects.toMatchObject({ code: FOREIGN_KEY, constraint: 'draft_revisions_voice_profile_same_channel_fk' });
    });

    it('a revision written under v1 keeps its voice_profile_id after v2 is approved', async () => {
      const c = await channel();
      const v1 = await approveNew(c);
      const d = await draftOf(c);
      await revise(c, d, v1.id);
      await approveNew(c, { rhythm: 'brisk' });
      const { rows } = await db.pool.query(`select voice_profile_id from draft_revisions where draft_id = $1`, [d]);
      expect(rows).toEqual([{ voice_profile_id: v1.id }]);
      await expect(app.query(`update draft_revisions set voice_profile_id = null where draft_id = $1`, [d])).rejects.toMatchObject({ code: DENIED });
    });
  });

  describe('AC4: invalid input is rejected', () => {
    it('above 32 KB: zod refuses the draft, and the database refuses it for any caller', async () => {
      const c = await channel();
      const big = { stances: ['x'.repeat(33 * 1024)] };
      await expect(saveVoiceDraft(app, { channelId: c, profile: big, actor: OWNER })).rejects.toBeInstanceOf(VoiceProfileInvalidError);
      await expect(
        db.pool.query(`insert into voice_profiles (channel_id, version, created_by, profile) values ($1, 1, 'system', $2)`, [c, JSON.stringify({ speaker: 'y'.repeat(33 * 1024) })]),
      ).rejects.toMatchObject({ code: CHECK, constraint: 'voice_profiles_profile_size' });
      await expect(db.pool.query(`insert into voice_profiles (channel_id, version, created_by, profile) values ($1, 1, 'system', '[]')`, [c])).rejects.toMatchObject({
        code: CHECK,
        constraint: 'voice_profiles_profile_object',
      });
    });

    it('a non-string list item, hashtags.max above 5 and an unknown field are refused, and nothing is stored', async () => {
      const c = await channel();
      for (const profile of [{ preferred: ['tool', 3] }, { hashtags: { max: 6 } }, { speakr: 'typo' }]) {
        await expect(saveVoiceDraft(app, { channelId: c, profile, actor: OWNER })).rejects.toBeInstanceOf(VoiceProfileInvalidError);
      }
      expect(await profiles(c)).toEqual([]);
    });

    it('ai_ism.en: an entry with an empty pattern, an unknown category or a duplicate pattern is refused; the seed stays current', async () => {
      const current = (await db.pool.query(`select version from policy_config_current where key = 'ai_ism.en'`)).rows[0];
      for (const value of [
        [{ pattern: ' ', category: 'stock_opening', action: 'start with the event' }],
        [{ pattern: 'delve', category: 'made_up', action: 'examine' }],
        [
          { pattern: 'Delve into', category: 'vague_phrasing', action: 'examine' },
          { pattern: 'delve into', category: 'vague_phrasing', action: 'look at' },
        ],
      ]) {
        await expect(setPolicy(app, { key: 'ai_ism.en', value, actorKind: 'system', actor: 'system', reason: 'test' })).rejects.toThrow();
      }
      expect((await db.pool.query(`select version from policy_config_current where key = 'ai_ism.en'`)).rows[0]).toEqual(current);
    });

    it('ai_ism.en: the database refuses a bad list too, when set_policy is called directly as app_rw (22023, nuoikenh#80)', async () => {
      const current = (await db.pool.query(`select version from policy_config_current where key = 'ai_ism.en'`)).rows[0];
      for (const value of [
        [{ pattern: ' ', category: 'stock_opening', action: 'start with the event' }],
        [{ pattern: 'delve', category: 'made_up', action: 'examine' }],
        [
          { pattern: 'Delve into', category: 'vague_phrasing', action: 'examine' },
          { pattern: 'delve into', category: 'vague_phrasing', action: 'look at' },
        ],
      ]) {
        await expect(app.query(`select set_policy('ai_ism.en', $1::jsonb, 'system', 'system', 'test')`, [JSON.stringify(value)])).rejects.toMatchObject({
          code: '22023',
        });
      }
      expect((await db.pool.query(`select version from policy_config_current where key = 'ai_ism.en'`)).rows[0]).toEqual(current);
      const ok = [{ pattern: 'delve into', category: 'vague_phrasing', action: 'examine' }];
      await app.query(`select set_policy('ai_ism.en', $1::jsonb, 'system', 'system', 'test')`, [JSON.stringify(ok)]);
      expect((await db.pool.query(`select version, value from policy_config_current where key = 'ai_ism.en'`)).rows[0]).toEqual({
        version: current.version + 1,
        value: ok,
      });
    });
  });

  describe('AC5: seeds and kept rows', () => {
    it("the BA's worked example is seeded as a draft by system, never approved", async () => {
      const c = await channel();
      const seeded = await seedVoiceExample(app, c);
      expect(seeded).toMatchObject({ status: 'draft', version: 1, profile: VOICE_PROFILE_EXAMPLE });
      expect((await db.pool.query(`select created_by, approved_by from voice_profiles where id = $1`, [seeded.id])).rows).toEqual([{ created_by: 'system', approved_by: null }]);
      expect(await getApprovedVoiceProfile(app, c)).toBeUndefined();
      expect(await decisions(c)).toEqual([]);
    });

    it('app_rw cannot update or delete a decision (42501), and the owner cannot either', async () => {
      const c = await channel();
      await approveNew(c);
      for (const sql of [`update voice_profile_decisions set note = 'changed' where channel_id = $1`, `delete from voice_profile_decisions where channel_id = $1`]) {
        await expect(app.query(sql, [c])).rejects.toMatchObject({ code: DENIED });
        await expect(db.pool.query(sql, [c])).rejects.toMatchObject({ code: DENIED });
      }
      expect(await decisions(c)).toHaveLength(1);
    });

    it('the ai_ism.en seed is the BA list of 40 entries and parses with the zod schema', async () => {
      // version 1 is the seed; other tests in this file add later versions
      const { rows } = await app.query(`select value, version from policy_config where key = 'ai_ism.en' and version = 1`);
      expect(rows[0].version).toBe(1);
      const list = aiIsmListSchema.parse(rows[0].value);
      expect(list).toHaveLength(40);
      expect(new Set(list.map((e) => e.category))).toEqual(new Set(['stock_opening', 'inflated_description', 'vague_phrasing', 'formulaic_transition']));
    });
  });
});
