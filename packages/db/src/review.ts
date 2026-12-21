import type { SqlClient } from './sql.js';

/**
 * The review-mode switch (nuoikenh#94, design #63 §5, ADR-017). `set_review_mode()` in the database
 * records the change, switches the mode and pulls back scheduled drafts that were never approved at
 * their current revision; this wrapper cancels those drafts' pending dispatch jobs in the same
 * transaction, so a pulled-back draft can never still be published by an old job.
 */

/** The pg-boss queue of the publish step (design #63 §4). */
export const PUBLISH_DISPATCH_QUEUE = 'publish.dispatch';
/** One dispatch job per draft revision (design #63 §4): a second enqueue of the same revision is a no-op. */
export const dispatchSingletonKey = (draftId: string, revision: number) => `${draftId}:${revision}`;

export type ReviewMode = 'review_first' | 'auto_publish';
export type ModeActor = { kind: 'owner'; id: string } | { kind: 'system' };

export interface ReviewModeSwitch {
  channelId: string;
  mode: ReviewMode;
  actor: ModeActor;
  /** Required and not blank: the owner's words, or `platform_warning:<id>` for the system. */
  reason: string;
  warningId?: string;
}

export interface ReviewModeResult {
  /** Drafts moved from `scheduled` back to `awaiting_review`, at their current revision. */
  pulledBack: Array<{ draftId: string; revision: number }>;
  /** Pending `publish.dispatch` jobs of those drafts, now cancelled. */
  cancelledJobs: number;
}

/** A client that can hold a transaction: a `pg.Pool`. */
export interface TransactionalDb extends SqlClient {
  connect(): Promise<SqlClient & { release(error?: Error | boolean): void }>;
}

export class ChannelNotFoundError extends Error {
  constructor(public readonly channelId: string) {
    super(`no channel ${channelId}`);
    this.name = 'ChannelNotFoundError';
  }
}

/** The channel is already in the requested mode; nothing was written. */
export class ReviewModeUnchangedError extends Error {
  constructor(public readonly mode: ReviewMode) {
    super(`the channel is already ${mode}`);
    this.name = 'ReviewModeUnchangedError';
  }
}

const codeOf = (error: unknown) => (error as { code?: string } | null)?.code;

/**
 * Cancels the pending `publish.dispatch` jobs of these drafts, in the caller's transaction: a draft that
 * was pulled back or edited can never still be published by an old job. Returns how many were cancelled.
 */
export async function cancelDispatchJobs(client: SqlClient, draftIds: string[]): Promise<number> {
  if (draftIds.length === 0) return 0;
  // pg-boss creates its schema when the worker first starts; before that there is no job to cancel.
  const boss = await client.query<{ job: string | null }>(`select to_regclass('pgboss.job')::text as job`);
  if (!boss.rows[0]?.job) return 0;
  const cancelled = await client.query<{ id: string }>(
    `update pgboss.job set state = 'cancelled', completed_on = now()
      where name = $1 and state < 'active' and split_part(singleton_key, ':', 1) = any($2::text[])
      returning id`,
    [PUBLISH_DISPATCH_QUEUE, draftIds],
  );
  return cancelled.rows.length;
}

export async function setReviewMode(db: TransactionalDb, change: ReviewModeSwitch): Promise<ReviewModeResult> {
  const client = await db.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query<{ draft_id: string; revision: number }>(
      'select draft_id, revision from set_review_mode($1, $2, $3, $4, $5, $6)',
      [change.channelId, change.mode, change.actor.kind, change.actor.kind === 'owner' ? change.actor.id : null, change.reason, change.warningId ?? null],
    );
    const cancelledJobs = await cancelDispatchJobs(client, rows.map((r) => r.draft_id));
    await client.query('commit');
    return { pulledBack: rows.map((r) => ({ draftId: r.draft_id, revision: r.revision })), cancelledJobs };
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    if (codeOf(error) === '22023') throw new ReviewModeUnchangedError(change.mode);
    if (codeOf(error) === 'P0002') throw new ChannelNotFoundError(change.channelId);
    throw error;
  } finally {
    client.release();
  }
}
