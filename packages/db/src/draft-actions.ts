import { createHash } from 'node:crypto';
import { canonicalJson, textLength, textLimitOf } from '@nuoikenh/domain';
import type { Actor } from './channels.js';
import { cancelDispatchJobs, type TransactionalDb } from './review.js';
import type { SqlClient } from './sql.js';

/**
 * The owner's review actions (nuoikenh#104, design #63 §1, §3): approve, edit (a new revision), reject and
 * reschedule. Each runs in one transaction on the `app` login:
 * - the draft row is locked first (`for update`), so two approvals of one revision make exactly one state
 *   change and one audit row (TL on #104), and an edit cannot interleave with an approval;
 * - the owner is the transaction's actor, so `channel_drafts_guard`'s audit row names them;
 * - the database has the last word: `channel_drafts_guard` checks every transition, the current revision
 *   and the slot rule, and the collision trigger checks a new body. Its refusals map to the errors below.
 */

export type DraftActionErrorCode =
  | 'draft_not_found'
  | 'stale_revision'
  | 'invalid_state'
  | 'slot_in_past'
  | 'slot_taken'
  | 'body_collision'
  | 'body_too_long'
  | 'no_text_limit'
  | 'media_not_valid';

/** A review action that was refused; nothing was written. */
export class DraftActionError extends Error {
  constructor(
    public readonly code: DraftActionErrorCode,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'DraftActionError';
  }
}

export type DraftStatus =
  | 'drafting'
  | 'awaiting_review'
  | 'approved'
  | 'scheduled'
  | 'dispatching'
  | 'published'
  | 'rejected'
  | 'held'
  | 'missed'
  | 'manual_required'
  | 'failed';

interface LockedDraft {
  id: string;
  channel_id: string;
  kind: 'post' | 'short';
  status: DraftStatus;
  current_revision: number;
  approved_revision: number | null;
  review_mode: 'review_first' | 'auto_publish';
  platform: string;
  timezone: string;
}

type PgError = { code?: string; constraint?: string };

/** The database's refusals that are the caller's to fix, as review errors; anything else is rethrown. */
function mapRefusal(error: unknown): unknown {
  const { code, constraint } = (error ?? {}) as PgError;
  if (code === '23505' && constraint === 'channel_drafts_channel_kind_slot_unique') {
    return new DraftActionError('slot_taken', 'another draft holds that slot');
  }
  if (code === '23514' && constraint === 'channel_drafts_slot_change') {
    return new DraftActionError('slot_in_past', 'the slot has passed');
  }
  if (code === '23514' && constraint === 'draft_revisions_same_platform_collision') {
    return new DraftActionError('body_collision', 'another channel on this platform has the same body for this content');
  }
  return error;
}

async function inDraftTransaction<T>(db: TransactionalDb, draftId: string, actor: Actor, run: (client: SqlClient, draft: LockedDraft) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('nuoikenh.actor_kind', 'owner', true), set_config('nuoikenh.actor', $1, true)`, [actor.id]);
    const { rows } = await client.query<LockedDraft>(
      `select d.id, d.channel_id, d.kind, d.status, d.current_revision, d.approved_revision, c.review_mode, c.platform, c.timezone
         from channel_drafts d join channels c on c.id = d.channel_id
        where d.id = $1
          for update of d`,
      [draftId],
    );
    const draft = rows[0];
    if (!draft) throw new DraftActionError('draft_not_found', 'no such draft');
    const result = await run(client, draft);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw mapRefusal(error);
  } finally {
    client.release();
  }
}

const refuseState = (draft: LockedDraft, action: string): never => {
  throw new DraftActionError('invalid_state', `a ${draft.status} draft cannot be ${action}`, { status: draft.status });
};

const requireCurrent = (draft: LockedDraft, revision: number) => {
  if (revision !== draft.current_revision) {
    throw new DraftActionError('stale_revision', `revision ${revision} is not the current revision`, { current_revision: draft.current_revision });
  }
};

const decide = (client: SqlClient, draft: LockedDraft, revision: number, decision: 'approve' | 'reject' | 'edit', actor: Actor, reason: string | null = null) =>
  client.query(`insert into review_decisions (channel_id, draft_id, revision, decision, decided_by, reason) values ($1, $2, $3, $4, $5, $6)`, [
    draft.channel_id,
    draft.id,
    revision,
    decision,
    actor.id,
    reason,
  ]);

export interface DraftActionResult {
  draftId: string;
  status: DraftStatus;
  revision: number;
}

/**
 * Approves the current revision: `awaiting_review → scheduled` with `approved_revision` in the same update
 * (#94's guard checks them together). A scheduled draft not yet approved at this revision (an
 * auto_publish channel) is marked approved and stays scheduled. Approving the approved revision again
 * writes nothing (`changed: false`). Enqueueing the dispatch job is slice E.
 */
export async function approveDraft(db: TransactionalDb, input: { draftId: string; revision: number; actor: Actor }): Promise<DraftActionResult & { changed: boolean }> {
  return inDraftTransaction(db, input.draftId, input.actor, async (client, draft) => {
    const done = { draftId: draft.id, status: 'scheduled' as const, revision: input.revision };
    if (draft.status === 'scheduled' && draft.approved_revision === input.revision && draft.current_revision === input.revision) return { ...done, changed: false };
    if (draft.status !== 'awaiting_review' && draft.status !== 'scheduled') refuseState(draft, 'approved');
    requireCurrent(draft, input.revision);
    await client.query(`update channel_drafts set approved_revision = $2, status = 'scheduled' where id = $1`, [draft.id, input.revision]);
    await decide(client, draft, input.revision, 'approve', input.actor);
    return { ...done, changed: true };
  });
}

/** Statuses a draft may be edited in: not yet dispatched, and not final. */
const EDITABLE: ReadonlySet<DraftStatus> = new Set(['awaiting_review', 'scheduled', 'missed']);

/**
 * Inserts revision n+1 and moves `current_revision` to it in one transaction (the collision trigger holds
 * its advisory lock until commit), clears the approval, and puts a scheduled draft of a review_first
 * channel back in `awaiting_review`. The new body is the current one with its text replaced, so what
 * draft.adapt put beside the text is kept. Pending dispatch jobs of the draft are cancelled.
 */
export async function reviseDraft(
  db: TransactionalDb,
  input: { draftId: string; text: string; mediaItemIds: string[]; actor: Actor },
): Promise<DraftActionResult> {
  return inDraftTransaction(db, input.draftId, input.actor, async (client, draft) => {
    if (!EDITABLE.has(draft.status)) refuseState(draft, 'edited');
    const limit = textLimitOf(draft.platform);
    if (limit === null) throw new DraftActionError('no_text_limit', `no text limit is known for ${draft.platform}`, { platform: draft.platform });
    const length = textLength(input.text);
    if (length > limit) throw new DraftActionError('body_too_long', `the body has ${length} characters; ${draft.platform} allows ${limit}`, { limit, length });
    if (input.mediaItemIds.length > 0) {
      // Only `valid` media items may be used (design #37). Media items come with #37 B; until then there is
      // no table to find them in, so none is valid.
      throw new DraftActionError('media_not_valid', 'these media items are not valid', { media_item_ids: input.mediaItemIds });
    }
    const current = (
      await client.query<{ body: Record<string, unknown>; voice_profile_id: string | null }>(
        'select body, voice_profile_id from draft_revisions where draft_id = $1 and revision = $2',
        [draft.id, draft.current_revision],
      )
    ).rows[0];
    const body = { ...(current?.body ?? {}), text: input.text };
    const revision = draft.current_revision + 1;
    await client.query(
      `insert into draft_revisions (channel_id, draft_id, revision, body, body_sha256, media_item_ids, voice_profile_id, created_by)
       values ($1, $2, $3, $4, $5, $6::uuid[], $7, $8)`,
      [draft.channel_id, draft.id, revision, body, createHash('sha256').update(canonicalJson(body), 'utf8').digest(), input.mediaItemIds, current?.voice_profile_id ?? null, `owner:${input.actor.id}`],
    );
    const status: DraftStatus = draft.status === 'scheduled' && draft.review_mode === 'review_first' ? 'awaiting_review' : draft.status;
    await client.query('update channel_drafts set current_revision = $2, approved_revision = null, status = $3 where id = $1', [draft.id, revision, status]);
    await decide(client, draft, revision, 'edit', input.actor);
    await cancelDispatchJobs(client, [draft.id]);
    return { draftId: draft.id, status, revision };
  });
}

/** Rejects the current revision of a draft in review, with the owner's reason. `rejected` is final. */
export async function rejectDraft(db: TransactionalDb, input: { draftId: string; revision: number; reason: string; actor: Actor }): Promise<DraftActionResult> {
  return inDraftTransaction(db, input.draftId, input.actor, async (client, draft) => {
    if (draft.status !== 'awaiting_review') refuseState(draft, 'rejected');
    requireCurrent(draft, input.revision);
    await client.query(`update channel_drafts set status = 'rejected' where id = $1`, [draft.id]);
    await decide(client, draft, input.revision, 'reject', input.actor, input.reason);
    return { draftId: draft.id, status: 'rejected', revision: input.revision };
  });
}

/**
 * Puts a missed draft back in review at a new slot (TL on #104): the slot row first (in the channel's
 * local day; an empty slot `schedule.plan` already made is reused), then the draft moves to it and to
 * `awaiting_review` in one update, which is the only update the guard lets change `slot_at`. A slot
 * another draft holds is refused by the unique (channel_id, kind, slot_at).
 */
export async function rescheduleDraft(
  db: TransactionalDb,
  input: { draftId: string; slotAt: Date; now: Date; actor: Actor },
): Promise<DraftActionResult & { slotAt: Date }> {
  return inDraftTransaction(db, input.draftId, input.actor, async (client, draft) => {
    if (draft.status !== 'missed') refuseState(draft, 'rescheduled');
    if (input.slotAt.getTime() <= input.now.getTime()) throw new DraftActionError('slot_in_past', 'the slot has passed');
    await client.query(
      `insert into schedule_slots (channel_id, kind, slot_at, local_day)
       values ($1, $2, $3, ($3::timestamptz at time zone $4)::date)
       on conflict (channel_id, kind, slot_at) do nothing`,
      [draft.channel_id, draft.kind, input.slotAt, draft.timezone],
    );
    await client.query(`update channel_drafts set slot_at = $2, status = 'awaiting_review' where id = $1`, [draft.id, input.slotAt]);
    return { draftId: draft.id, status: 'awaiting_review', revision: draft.current_revision, slotAt: input.slotAt };
  });
}
