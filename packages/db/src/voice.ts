import { VOICE_PROFILE_EXAMPLE, voiceProfileDraftSchema, voiceProfileIssues, voiceProfileSchema, type VoiceProfileIssue } from '@nuoikenh/domain';
import type { SqlClient } from './sql.js';
import type { VoiceProfileStatus } from './schema.js';

/**
 * Channel voice profiles (nuoikenh#92, slice A of design #19). The api (slice B) calls these; the
 * database keeps the rules that must hold for every caller (one approved and one draft version per
 * channel, drafts only edited, decisions append-only), and these functions add the zod checks.
 */

export interface VoiceProfileRow {
  id: string;
  channel_id: string;
  version: number;
  profile: Record<string, unknown>;
  status: VoiceProfileStatus;
}

/** The profile fails validation: a draft field is invalid, or the profile is not complete enough to approve. */
export class VoiceProfileInvalidError extends Error {
  constructor(public readonly issues: VoiceProfileIssue[]) {
    super(`voice profile invalid: ${issues.map((i) => `${i.field}: ${i.message}`).join('; ')}`);
    this.name = 'VoiceProfileInvalidError';
  }
}

export class VoiceProfileNotFoundError extends Error {
  constructor(public readonly id: string) {
    super(`no voice profile or channel ${id}`);
    this.name = 'VoiceProfileNotFoundError';
  }
}

/** The draft changed between the zod check and the approval (40001): nothing was approved; check it again. */
export class VoiceProfileChangedError extends Error {
  constructor(public readonly id: string) {
    super(`voice profile ${id} changed since it was checked; check it again`);
    this.name = 'VoiceProfileChangedError';
  }
}

/** Approve or request changes on a version that is no longer a draft. */
export class VoiceProfileNotDraftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VoiceProfileNotDraftError';
  }
}

const COLUMNS = 'id, channel_id, version, profile, status';
const codeOf = (error: unknown) => (error as { code?: string } | null)?.code;

/**
 * Creates the channel's draft version, or replaces the content of the one it has (a channel has at
 * most one draft). Partial validation: any subset of fields, each valid. The approved version, if any,
 * is untouched. `actor` is `system` or the owner's id.
 */
export async function saveVoiceDraft(db: SqlClient, input: { channelId: string; profile: unknown; actor: string }): Promise<VoiceProfileRow> {
  const parsed = voiceProfileDraftSchema.safeParse(input.profile);
  if (!parsed.success) throw new VoiceProfileInvalidError(voiceProfileIssues(parsed.error));
  try {
    const { rows } = await db.query<VoiceProfileRow>(
      `insert into voice_profiles (channel_id, version, profile, created_by)
       select $1, coalesce(max(version), 0) + 1, $2::jsonb, $3 from voice_profiles where channel_id = $1
       on conflict (channel_id) where status = 'draft' do update set profile = excluded.profile
       returning ${COLUMNS}`,
      [input.channelId, JSON.stringify(parsed.data), input.actor],
    );
    return rows[0]!;
  } catch (error) {
    if (codeOf(error) === '23503') throw new VoiceProfileNotFoundError(input.channelId);
    throw error;
  }
}

/**
 * Approves a draft version: full validation first, so a profile with a missing field or a phrase both
 * preferred and avoided changes nothing and the approved version stays approved (BA row 3). Then
 * approve_voice_profile() supersedes the old version, approves this one and records the decision in
 * one transaction. Returns the approved version number.
 */
export async function approveVoiceProfile(db: SqlClient, input: { profileId: string; actor: string }): Promise<number> {
  const { rows } = await db.query<VoiceProfileRow>(`select ${COLUMNS} from voice_profiles where id = $1`, [input.profileId]);
  const row = rows[0];
  if (!row) throw new VoiceProfileNotFoundError(input.profileId);
  if (row.status !== 'draft') throw new VoiceProfileNotDraftError(`voice profile version ${row.version} is ${row.status}, not a draft`);
  const parsed = voiceProfileSchema.safeParse(row.profile);
  if (!parsed.success) throw new VoiceProfileInvalidError(voiceProfileIssues(parsed.error));
  try {
    // The exact content that passed the check: the database refuses if the draft changed since (40001).
    const result = await db.query<{ version: number }>('select approve_voice_profile($1, $2, $3::jsonb) as version', [
      input.profileId,
      input.actor,
      JSON.stringify(row.profile),
    ]);
    return result.rows[0]!.version;
  } catch (error) {
    if (codeOf(error) === '40001') throw new VoiceProfileChangedError(input.profileId);
    if (codeOf(error) === '22023') throw new VoiceProfileNotDraftError((error as Error).message);
    throw error;
  }
}

/** Records the owner's request for changes on a draft version; the version stays a draft (BA row 6). */
export async function requestVoiceChanges(db: SqlClient, input: { profileId: string; note: string; actor: string }): Promise<void> {
  const { rows } = await db.query<{ id: string }>(
    `insert into voice_profile_decisions (channel_id, profile_id, decision, note, decided_by)
     select channel_id, id, 'request_changes', $2, $3 from voice_profiles where id = $1 and status = 'draft'
     returning id`,
    [input.profileId, input.note, input.actor],
  );
  if (rows.length === 0) {
    const exists = await db.query('select 1 from voice_profiles where id = $1', [input.profileId]);
    if (exists.rows.length === 0) throw new VoiceProfileNotFoundError(input.profileId);
    throw new VoiceProfileNotDraftError(`voice profile ${input.profileId} is not a draft`);
  }
}

/** The channel's approved profile, or undefined: "voice setup incomplete" (design #19 §5). */
export async function getApprovedVoiceProfile(db: SqlClient, channelId: string): Promise<VoiceProfileRow | undefined> {
  const { rows } = await db.query<VoiceProfileRow>(`select ${COLUMNS} from voice_profiles where channel_id = $1 and status = 'approved'`, [channelId]);
  return rows[0];
}

/**
 * Seeds the BA's worked example on a channel as its draft, by `system`. Never approved: only the owner
 * approves a voice (BA row 6), so the channel stays "voice setup incomplete" until they do.
 */
export const seedVoiceExample = (db: SqlClient, channelId: string): Promise<VoiceProfileRow> =>
  saveVoiceDraft(db, { channelId, profile: VOICE_PROFILE_EXAMPLE, actor: 'system' });
