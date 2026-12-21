import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  channelAccess,
  encryptToken,
  fetchToken,
  holdDispatchForToken,
  listTokens,
  markTokenFailed,
  parseTokenKey,
  storeToken,
  TokenDecryptError,
  TokenKeyError,
} from '../../src/index.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// nuoikenh#86: channel tokens, envelope-encrypted in Node (design #61 §2 "Token keys and roles").
const DENIED = '42501';
const FOREIGN_KEY = '23503';
const CHECK = '23514';

const kek = parseTokenKey(randomBytes(32).toString('base64'));
const otherKek = parseTokenKey(randomBytes(32).toString('base64'));
const TOKEN = `EAAB-test-token-${randomUUID()}`;

describe('channel tokens (nuoikenh#86)', () => {
  let db: TestDatabase;
  let rw: pg.Client;
  let connector: pg.Client;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = new pg.Client({ connectionString: db.runtimeUrl });
    connector = new pg.Client({ connectionString: db.connectorUrl });
    await Promise.all([rw.connect(), connector.connect()]);
  });
  afterAll(async () => {
    await Promise.all([rw.end(), connector.end()]);
    await db.drop();
  });

  const channel = async (platform = 'facebook') => {
    const niche = await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`]);
    const { rows } = await db.pool.query<{ id: string }>(
      `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status)
       values ($1, $2, $3, 'A page', 'en', 'Asia/Ho_Chi_Minh', 'setup') returning id`,
      [niche.rows[0]!.id, platform, randomUUID()],
    );
    return rows[0]!.id;
  };
  const stored = async (token = TOKEN, platform = 'facebook') => {
    const channelId = await channel(platform);
    await storeToken(rw, { channelId, platform, token, scopes: ['pages_show_list'], expiresAt: null }, kek);
    return channelId;
  };

  describe('roles and logins', () => {
    it('connector_rw is a plain login in app and connector; app_rw is in neither secret role', async () => {
      const { rows } = await db.pool.query(
        `select rolname, rolcanlogin, rolsuper, pg_has_role(rolname, 'app', 'member') as app,
                pg_has_role(rolname, 'connector', 'member') as connector, pg_has_role(rolname, 'publisher', 'member') as publisher
           from pg_roles where rolname in ('app_rw', 'connector_rw', 'connector', 'publisher') order by rolname`,
      );
      expect(rows).toEqual([
        { rolname: 'app_rw', rolcanlogin: true, rolsuper: false, app: true, connector: false, publisher: false },
        { rolname: 'connector', rolcanlogin: false, rolsuper: false, app: false, connector: true, publisher: false },
        { rolname: 'connector_rw', rolcanlogin: true, rolsuper: false, app: true, connector: true, publisher: false },
        { rolname: 'publisher', rolcanlogin: false, rolsuper: false, app: false, connector: false, publisher: true },
      ]);
    });

    it('only connector and publisher may execute decrypt_token()', async () => {
      const { rows } = await db.pool.query(
        `select r.rolname from pg_roles r where has_function_privilege(r.oid, 'decrypt_token(uuid)', 'EXECUTE')
            and not r.rolsuper and r.rolname not like 'pg\\_%' and r.oid <> (select nspowner from pg_namespace where nspname = 'public') order by 1`,
      );
      expect(rows.map((r) => r.rolname)).toEqual(['connector', 'connector_rw', 'publisher']);
    });
  });

  describe('app_rw (the api)', () => {
    it('stores a token and reads its non-secret columns', async () => {
      const channelId = await stored();
      const [row] = (await listTokens(rw)).filter((t) => t.channelId === channelId);
      expect(row).toMatchObject({ platform: 'facebook', scopes: ['pages_show_list'], lastCheckOk: true, lastCheckReason: null });
      // Storing again (a reconnect) replaces the envelope in place.
      await storeToken(rw, { channelId, platform: 'facebook', token: 'second', scopes: ['pages_show_list', 'read_insights'], expiresAt: null }, kek);
      expect((await listTokens(rw)).filter((t) => t.channelId === channelId)).toHaveLength(1);
    });

    it.each(['ciphertext', 'dek_wrapped', 'token_iv', 'token_tag', 'dek_iv', 'dek_tag', '*'])('selecting %s gets 42501', async (column) => {
      await stored();
      await expect(rw.query(`select ${column} from channel_tokens`)).rejects.toMatchObject({ code: DENIED });
    });

    it('executing decrypt_token() gets 42501', async () => {
      const channelId = await stored();
      await expect(rw.query(`select * from decrypt_token($1)`, [channelId])).rejects.toMatchObject({ code: DENIED });
      await expect(fetchToken(rw, channelId, [kek])).rejects.toMatchObject({ code: DENIED });
    });

    it('cannot delete a token or move it to another channel', async () => {
      const channelId = await stored();
      await expect(rw.query(`delete from channel_tokens where channel_id = $1`, [channelId])).rejects.toMatchObject({ code: DENIED });
      await expect(rw.query(`update channel_tokens set channel_id = $2 where channel_id = $1`, [channelId, await channel()])).rejects.toMatchObject({ code: DENIED });
    });
  });

  describe('connector_rw (the worker token jobs)', () => {
    it('gets the envelope from decrypt_token() and Node decrypts it; the database never sees the token', async () => {
      const channelId = await stored();
      await expect(fetchToken(connector, channelId, [kek])).resolves.toEqual({ token: TOKEN, platform: 'facebook' });
      const raw = await db.pool.query<{ ciphertext: Buffer }>(`select ciphertext from channel_tokens where channel_id = $1`, [channelId]);
      expect(raw.rows[0]!.ciphertext.toString('utf8')).not.toContain(TOKEN);
      const dump = await db.pool.query(`select row_to_json(t)::text as row from channel_tokens t where channel_id = $1`, [channelId]);
      expect(dump.rows[0].row).not.toContain(TOKEN);
    });

    it('a temp channel_tokens on the caller\'s session cannot plant an envelope: decrypt_token() reads public.channel_tokens (TL review)', async () => {
      const channelId = await stored();
      // The strongest case: the planted envelope is valid for this channel and key, so it would decrypt.
      const planted = encryptToken({ token: 'planted-token', channelId, platform: 'facebook' }, kek);
      const attacker = new pg.Client({ connectionString: db.connectorUrl });
      await attacker.connect();
      try {
        await attacker.query(
          `create temp table channel_tokens (channel_id uuid, platform platform, key_id text, ciphertext bytea, token_iv bytea, token_tag bytea,
             dek_wrapped bytea, dek_iv bytea, dek_tag bytea)`,
        );
        await attacker.query(`insert into pg_temp.channel_tokens values ($1, 'facebook', $2, $3, $4, $5, $6, $7, $8)`, [
          channelId,
          planted.keyId,
          planted.ciphertext,
          planted.tokenIv,
          planted.tokenTag,
          planted.dekWrapped,
          planted.dekIv,
          planted.dekTag,
        ]);
        await expect(fetchToken(attacker, channelId, [kek])).resolves.toEqual({ token: TOKEN, platform: 'facebook' });
      } finally {
        await attacker.end();
      }
    });

    it('returns undefined for a channel with no token', async () => {
      await expect(fetchToken(connector, await channel(), [kek])).resolves.toBeUndefined();
    });

    it('an envelope copied onto another channel\'s row does not decrypt', async () => {
      const victim = await stored();
      const thief = await stored('thief-token');
      await db.pool.query(
        `update channel_tokens t set key_id = s.key_id, ciphertext = s.ciphertext, token_iv = s.token_iv, token_tag = s.token_tag,
                dek_wrapped = s.dek_wrapped, dek_iv = s.dek_iv, dek_tag = s.dek_tag
           from channel_tokens s where s.channel_id = $1 and t.channel_id = $2`,
        [victim, thief],
      );
      const attempt = fetchToken(connector, thief, [kek]);
      await expect(attempt).rejects.toBeInstanceOf(TokenDecryptError);
      await expect(attempt).rejects.not.toThrow(TOKEN);
    });

    it('the same channel id under another platform does not decrypt either', async () => {
      const channelId = await stored();
      // The (channel_id, platform) key keeps the row on the channel's own platform.
      await expect(db.pool.query(`update channel_tokens set platform = 'threads' where channel_id = $1`, [channelId])).rejects.toMatchObject({ code: FOREIGN_KEY });
    });

    it('a wrong or missing KEK is a clear error that carries no token or key', async () => {
      const channelId = await stored();
      const wrong = fetchToken(connector, channelId, [otherKek]);
      await expect(wrong).rejects.toBeInstanceOf(TokenDecryptError);
      await expect(wrong).rejects.toThrow(/no TOKEN_KEK with key id/);
      const errors: string[] = [];
      for (const value of [undefined, '', 'short', randomBytes(16).toString('base64'), `${randomBytes(32).toString('base64')}x`]) {
        try {
          parseTokenKey(value);
        } catch (error) {
          expect(error).toBeInstanceOf(TokenKeyError);
          errors.push(String(error));
        }
      }
      expect(errors).toHaveLength(5);
      for (const message of errors) expect(message).not.toContain('short');
      // With the right key id but other bytes (a corrupted key), the data key does not unwrap.
      const forged = { ...otherKek, id: kek.id };
      await expect(fetchToken(connector, channelId, [forged])).rejects.toThrow(/does not unwrap/);
    });

    it('records a failed check and holds the channel\'s scheduled drafts with hold_reason token', async () => {
      const channelId = await stored();
      const ccv = await db.pool.query<{ id: string }>(
        `with n as (select niche_id from channels where id = $1),
              c as (insert into core_contents (niche_id, language, topic_id) select niche_id, 'en', gen_random_uuid() from n returning id)
         insert into core_content_versions (core_content_id, version, brief, policy_version) select id, 1, '{"claims": []}', 'p1' from c returning id`,
        [channelId],
      );
      // A new draft starts in drafting (#94); each is walked to its state through the allowed transitions.
      const paths = [
        ['awaiting_review', 'scheduled'],
        ['awaiting_review', 'scheduled'],
        ['awaiting_review', 'scheduled', 'dispatching', 'published'],
        ['awaiting_review'],
      ];
      for (const [i, path] of paths.entries()) {
        const draft = await db.pool.query<{ id: string }>(
          // Every draft sits in a schedule slot (channel_drafts_slot_fk, nuoikenh#85).
          `with s as (insert into schedule_slots (channel_id, kind, slot_at, local_day)
                      values ($1::uuid, 'post', now() + make_interval(hours => $3::int), current_date) returning slot_at)
           insert into channel_drafts (channel_id, core_content_version_id, kind, slot_at, status)
           select $1::uuid, $2::uuid, 'post', s.slot_at, 'drafting' from s returning id`,
          [channelId, ccv.rows[0]!.id, i + 1],
        );
        const id = draft.rows[0]!.id;
        await db.pool.query(
          `insert into draft_revisions (channel_id, draft_id, revision, body, body_sha256, created_by) values ($1, $2, 1, '{"text": "b"}', $3, 'system')`,
          [channelId, id, randomBytes(32)],
        );
        for (const status of path) {
          const approve = status === 'scheduled' ? ', approved_revision = current_revision' : '';
          await db.pool.query(`update channel_drafts set status = $2${approve} where id = $1`, [id, status]);
        }
      }
      await markTokenFailed(connector, channelId, 'token_invalid');
      await expect(holdDispatchForToken(connector, channelId)).resolves.toBe(2);
      await expect(channelAccess(rw, channelId)).resolves.toEqual({ access: 'missing', reason: 'token_invalid' });
      const drafts = await db.pool.query(`select status, hold_reason from channel_drafts where channel_id = $1 order by slot_at`, [channelId]);
      expect(drafts.rows).toEqual([
        { status: 'held', hold_reason: 'token' },
        { status: 'held', hold_reason: 'token' },
        { status: 'published', hold_reason: null },
        { status: 'awaiting_review', hold_reason: null },
      ]);
      // The hold is a scheduled → held transition (#94), so each held draft has its one audit row.
      const audit = await db.pool.query(
        `select count(*)::int as n from audit_log a join channel_drafts d on d.id::text = a.subject_id
          where d.channel_id = $1 and a.action = 'draft.transition' and a.details->>'to' = 'held'`,
        [channelId],
      );
      expect(audit.rows[0].n).toBe(2);
    });
  });

  describe('constraints', () => {
    it('a token row names its channel\'s own platform', async () => {
      const channelId = await channel('threads');
      await expect(storeToken(rw, { channelId, platform: 'facebook', token: 't', scopes: [], expiresAt: null }, kek)).rejects.toMatchObject({
        code: FOREIGN_KEY,
        constraint: 'channel_tokens_channel_platform_fk',
      });
    });

    it('a failed check needs a reason, and a reason needs a failed check', async () => {
      const channelId = await stored();
      await expect(db.pool.query(`update channel_tokens set last_check_ok = false where channel_id = $1`, [channelId])).rejects.toMatchObject({ code: CHECK });
      await expect(db.pool.query(`update channel_tokens set last_check_reason = 'x' where channel_id = $1`, [channelId])).rejects.toMatchObject({ code: CHECK });
    });

    it('a state nonce is used once', async () => {
      const nonce = randomBytes(16).toString('base64url');
      await rw.query(`insert into oauth_state_uses (nonce, platform) values ($1, 'facebook')`, [nonce]);
      await expect(rw.query(`insert into oauth_state_uses (nonce, platform) values ($1, 'facebook')`, [nonce])).rejects.toMatchObject({ code: '23505' });
      await expect(rw.query(`insert into oauth_state_uses (nonce, platform) values ('x', 'facebook')`)).rejects.toMatchObject({ code: CHECK });
    });
  });
});
