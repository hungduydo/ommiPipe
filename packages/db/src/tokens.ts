import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { SqlClient } from './sql.js';

/**
 * Platform tokens, envelope-encrypted in Node (nuoikenh#86, design #61 §2 "Token keys and roles").
 *
 * - The KEK is `TOKEN_KEK`: 32 random bytes, base64. Only the api (which encrypts) and the worker
 *   (which decrypts) have it; it never reaches the database.
 * - Each token gets a fresh 32-byte data key (DEK). The token is encrypted with the DEK and the DEK is
 *   wrapped with the KEK, both AES-256-GCM with a random 12-byte IV and a 16-byte tag.
 * - Both use `channel_id || platform` as additional authenticated data, so an envelope copied onto
 *   another channel's row fails to decrypt: a channel can never use another account's token.
 * - `key_id` names the KEK (a fingerprint), so a rotation can tell old envelopes from new ones.
 *
 * No error message here ever contains a token or a key.
 */

export interface TokenKey {
  /** The first 16 hex digits of sha256(key): names the key without revealing it. */
  id: string;
  key: Buffer;
}

export class TokenKeyError extends Error {
  override readonly name = 'TokenKeyError';
}

/** The envelope could not be opened: a wrong key, a changed row, or another channel's envelope. */
export class TokenDecryptError extends Error {
  override readonly name = 'TokenDecryptError';
  constructor(
    public readonly channelId: string,
    reason: string,
  ) {
    super(`the token of channel ${channelId} could not be decrypted: ${reason}`);
  }
}

/** Parses `TOKEN_KEK`. Throws `TokenKeyError` (without the value) if it is not 32 base64 bytes. */
export function parseTokenKey(base64: string | undefined): TokenKey {
  if (!base64?.trim()) throw new TokenKeyError('TOKEN_KEK is not set');
  const key = Buffer.from(base64.trim(), 'base64');
  if (key.length !== 32 || key.toString('base64') !== base64.trim()) {
    throw new TokenKeyError('TOKEN_KEK must be 32 random bytes, base64-encoded');
  }
  return { id: createHash('sha256').update(key).digest('hex').slice(0, 16), key };
}

export interface TokenEnvelope {
  keyId: string;
  ciphertext: Buffer;
  tokenIv: Buffer;
  tokenTag: Buffer;
  dekWrapped: Buffer;
  dekIv: Buffer;
  dekTag: Buffer;
}

const aad = (channelId: string, platform: string) => Buffer.from(`${channelId}|${platform}`, 'utf8');

function seal(key: Buffer, plaintext: Buffer, additional: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(additional);
  const sealed = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { sealed, iv, tag: cipher.getAuthTag() };
}

function open(key: Buffer, sealed: Buffer, iv: Buffer, tag: Buffer, additional: Buffer): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(additional);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(sealed), decipher.final()]);
}

export function encryptToken(input: { token: string; channelId: string; platform: string }, kek: TokenKey): TokenEnvelope {
  if (input.token === '') throw new TokenKeyError('refusing to store an empty token');
  const additional = aad(input.channelId, input.platform);
  const dek = randomBytes(32);
  const token = seal(dek, Buffer.from(input.token, 'utf8'), additional);
  const wrapped = seal(kek.key, dek, additional);
  dek.fill(0);
  return {
    keyId: kek.id,
    ciphertext: token.sealed,
    tokenIv: token.iv,
    tokenTag: token.tag,
    dekWrapped: wrapped.sealed,
    dekIv: wrapped.iv,
    dekTag: wrapped.tag,
  };
}

/** Opens an envelope with the KEK its `key_id` names (the current key, or a previous one). */
export function decryptToken(envelope: TokenEnvelope, input: { channelId: string; platform: string }, keys: readonly TokenKey[]): string {
  const kek = keys.find((k) => k.id === envelope.keyId);
  if (!kek) throw new TokenDecryptError(input.channelId, `no TOKEN_KEK with key id ${envelope.keyId}`);
  const additional = aad(input.channelId, input.platform);
  let dek: Buffer;
  try {
    dek = open(kek.key, envelope.dekWrapped, envelope.dekIv, envelope.dekTag, additional);
  } catch {
    throw new TokenDecryptError(input.channelId, 'the data key does not unwrap for this channel and key');
  }
  try {
    return open(dek, envelope.ciphertext, envelope.tokenIv, envelope.tokenTag, additional).toString('utf8');
  } catch {
    throw new TokenDecryptError(input.channelId, 'the token does not decrypt for this channel');
  } finally {
    dek.fill(0);
  }
}

export interface StoredToken {
  channelId: string;
  platform: string;
  scopes: string[];
  expiresAt: Date | null;
  refreshedAt: Date;
  lastCheckOk: boolean | null;
  lastCheckedAt: Date | null;
  lastCheckReason: string | null;
}

/**
 * Encrypts and stores a channel's token, replacing the one before (a reconnect or a refresh). The
 * new token counts as checked now: the callback or the refresh just used it. `app` writes the
 * envelope but can't read it back, so this is an UPDATE, then an INSERT if there was no row: an
 * `ON CONFLICT DO UPDATE` reading `excluded.*` would need SELECT on the envelope columns.
 */
export async function storeToken(
  db: SqlClient,
  input: { channelId: string; platform: string; token: string; scopes: readonly string[]; expiresAt: Date | null },
  kek: TokenKey,
): Promise<void> {
  const e = encryptToken(input, kek);
  const values = [input.channelId, input.platform, e.keyId, e.ciphertext, e.tokenIv, e.tokenTag, e.dekWrapped, e.dekIv, e.dekTag, [...input.scopes], input.expiresAt];
  const update = () =>
    db.query(
      `update channel_tokens set key_id = $3, ciphertext = $4, token_iv = $5, token_tag = $6, dek_wrapped = $7, dek_iv = $8, dek_tag = $9,
              scopes = $10, expires_at = $11, refreshed_at = now(), last_check_ok = true, last_checked_at = now(), last_check_reason = null
        where channel_id = $1 and platform = $2 returning channel_id`,
      values,
    );
  if ((await update()).rows.length) return;
  try {
    await db.query(
      `insert into channel_tokens (channel_id, platform, key_id, ciphertext, token_iv, token_tag, dek_wrapped, dek_iv, dek_tag,
                                   scopes, expires_at, refreshed_at, last_check_ok, last_checked_at, last_check_reason)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now(), true, now(), null)`,
      values,
    );
  } catch (error) {
    // Another connect of the same channel inserted first: replace its token with this newer one.
    if ((error as { code?: string }).code === '23505' && (await update()).rows.length) return;
    throw error;
  }
}

/**
 * Fetches a channel's envelope through `decrypt_token()` and opens it. Needs a login in `connector`
 * or `publisher` (the worker's `connector_rw`); `app_rw` gets 42501. Returns undefined when the
 * channel has no token. The platform comes from the channel row, never from the caller, so another
 * channel's envelope can't be opened under this channel's name.
 */
export async function fetchToken(db: SqlClient, channelId: string, keys: readonly TokenKey[]): Promise<{ token: string; platform: string } | undefined> {
  const { rows } = await db.query<{
    platform: string;
    key_id: string;
    ciphertext: Buffer;
    token_iv: Buffer;
    token_tag: Buffer;
    dek_wrapped: Buffer;
    dek_iv: Buffer;
    dek_tag: Buffer;
  }>(`select * from decrypt_token($1)`, [channelId]);
  const row = rows[0];
  if (!row) return undefined;
  const token = decryptToken(
    {
      keyId: row.key_id,
      ciphertext: row.ciphertext,
      tokenIv: row.token_iv,
      tokenTag: row.token_tag,
      dekWrapped: row.dek_wrapped,
      dekIv: row.dek_iv,
      dekTag: row.dek_tag,
    },
    { channelId, platform: row.platform },
    keys,
  );
  return { token, platform: row.platform };
}

/** Records a failed check: "access missing" on the channel. The reason is a code, never a token. */
export async function markTokenFailed(db: SqlClient, channelId: string, reason: string): Promise<void> {
  await db.query(
    `update channel_tokens set last_check_ok = false, last_checked_at = now(), last_check_reason = $2 where channel_id = $1`,
    [channelId, reason],
  );
}

export async function markTokenOk(db: SqlClient, channelId: string): Promise<void> {
  await db.query(`update channel_tokens set last_check_ok = true, last_checked_at = now(), last_check_reason = null where channel_id = $1`, [channelId]);
}

/**
 * Holds the channel's scheduled drafts: `held` with `hold_reason = 'token'` (design #61 §5; TL ruling on
 * #94). The move goes through `channel_drafts_guard` (`scheduled → held`), which writes its audit row.
 * Returns how many were held. Drafts in review cannot publish, so they are left as they are, and so are
 * published, rejected and already held drafts.
 */
export async function holdDispatchForToken(db: SqlClient, channelId: string): Promise<number> {
  const { rows } = await db.query<{ id: string }>(
    `update channel_drafts set status = 'held', hold_reason = 'token'
      where channel_id = $1 and status = 'scheduled' returning id`,
    [channelId],
  );
  return rows.length;
}

/**
 * Releases the channel's token holds once its token is valid again: after a successful OAuth callback or
 * `tokens.check` (TL ruling on #94). A held draft whose slot is still ahead goes back to `scheduled` when the
 * channel publishes automatically or the draft is approved at its current revision, and to `awaiting_review`
 * otherwise; the reason is cleared. `channel_drafts_guard` checks the same rule again (and the token), so
 * this cannot skip review. A draft whose slot has passed stays held (#63 E makes it `missed`). Returns the
 * drafts released, by the status they went to.
 */
export async function releaseTokenHolds(db: SqlClient, channelId: string): Promise<{ scheduled: number; awaitingReview: number }> {
  const { rows } = await db.query<{ status: 'scheduled' | 'awaiting_review' }>(
    `update channel_drafts d
        set hold_reason = null,
            status = case when c.review_mode = 'auto_publish' or d.approved_revision = d.current_revision
                          then 'scheduled' else 'awaiting_review' end::draft_status
       from channels c
      where c.id = d.channel_id
        and d.channel_id = $1 and d.status = 'held' and d.hold_reason = 'token' and d.slot_at > now()
      returning d.status`,
    [channelId],
  );
  return {
    scheduled: rows.filter((r) => r.status === 'scheduled').length,
    awaitingReview: rows.filter((r) => r.status === 'awaiting_review').length,
  };
}

export async function listTokens(db: SqlClient): Promise<StoredToken[]> {
  const { rows } = await db.query<StoredToken>(
    `select channel_id as "channelId", platform, scopes, expires_at as "expiresAt", refreshed_at as "refreshedAt",
            last_check_ok as "lastCheckOk", last_checked_at as "lastCheckedAt", last_check_reason as "lastCheckReason"
       from channel_tokens order by channel_id`,
  );
  return rows;
}

/** What the channel shows: `missing` after a failed check (design #61 §5), `none` without a token. */
export async function channelAccess(db: SqlClient, channelId: string): Promise<{ access: 'ok' | 'missing' | 'unchecked' | 'none'; reason: string | null }> {
  const { rows } = await db.query<{ last_check_ok: boolean | null; last_check_reason: string | null }>(
    `select last_check_ok, last_check_reason from channel_tokens where channel_id = $1`,
    [channelId],
  );
  const row = rows[0];
  if (!row) return { access: 'none', reason: null };
  if (row.last_check_ok === null) return { access: 'unchecked', reason: null };
  return row.last_check_ok ? { access: 'ok', reason: null } : { access: 'missing', reason: row.last_check_reason };
}
