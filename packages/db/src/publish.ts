import type pg from 'pg';
import type { SqlClient } from './sql.js';

/**
 * Publish attempts, publications and their events (nuoikenh#82, data-model §5). The database holds
 * the rules: the trigger `publish_attempts_transition` allows only the §5 moves, the live idempotency
 * key refuses a retry while an attempt is pending, uncertain or succeeded, and `publications_deleted_once`
 * sets `deleted_at` once and only after a `deletion_confirmed` event. These functions are the paths the
 * dispatch job (#63), the adapters (#76) and the reconcile job use.
 */

export type AttemptOutcome = 'pending' | 'succeeded' | 'failed' | 'uncertain';

export interface PublishAttempt {
  id: string;
  channelId: string;
  draftId: string;
  revision: number;
  attemptNo: number;
  idempotencyKey: string;
  outcome: AttemptOutcome;
  externalId: string | null;
  startedAt: Date;
  escalatedAt: Date | null;
}

/** A pool or anything else that hands out a client for a transaction. */
export interface Connectable {
  connect(): Promise<pg.PoolClient>;
}

/** A retry refused because an attempt with the same draft, revision and body is still live (§10.1). */
export class AttemptInFlightError extends Error {
  constructor(
    public readonly draftId: string,
    public readonly revision: number,
    options?: { cause?: unknown },
  ) {
    super(`draft ${draftId} revision ${revision} already has a pending, uncertain or succeeded attempt`, options);
    this.name = 'AttemptInFlightError';
  }
}

/** The attempt is in a state that does not allow the change (for example, it is already final). */
export class AttemptStateError extends Error {
  constructor(
    public readonly attemptId: string,
    public readonly outcome: AttemptOutcome | undefined,
    message: string,
  ) {
    super(`publish attempt ${attemptId}: ${message}`);
    this.name = 'AttemptStateError';
  }
}

async function inTransaction<T>(pool: Connectable, run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await run(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

const ATTEMPT_COLUMNS = `id, channel_id as "channelId", draft_id as "draftId", revision, attempt_no as "attemptNo",
  idempotency_key as "idempotencyKey", outcome, external_id as "externalId", started_at as "startedAt", escalated_at as "escalatedAt"`;

const isUniqueViolation = (error: unknown) => (error as { code?: string } | null)?.code === '23505';

/**
 * Starts an attempt for one revision of a draft: the next attempt number, the revision's body hash, and
 * the eligibility result that allowed it. It starts `pending`. A retry while an earlier attempt is live
 * fails with `AttemptInFlightError`; after a definite failure a new attempt is allowed.
 */
export async function startAttempt(
  db: SqlClient,
  input: { draftId: string; revision: number; eligibilitySnapshot: object },
): Promise<PublishAttempt> {
  try {
    const { rows } = await db.query<PublishAttempt>(
      `insert into publish_attempts (channel_id, draft_id, revision, body_sha256, attempt_no, eligibility_snapshot)
       select dr.channel_id, dr.draft_id, dr.revision, dr.body_sha256,
              coalesce((select max(attempt_no) from publish_attempts pa
                         where pa.draft_id = dr.draft_id and pa.revision = dr.revision), 0) + 1,
              $3::jsonb
         from draft_revisions dr
        where dr.draft_id = $1 and dr.revision = $2
       returning ${ATTEMPT_COLUMNS}`,
      [input.draftId, input.revision, JSON.stringify(input.eligibilitySnapshot)],
    );
    const attempt = rows[0];
    if (!attempt) throw new Error(`draft ${input.draftId} has no revision ${input.revision}`);
    return attempt;
  } catch (error) {
    if (isUniqueViolation(error)) throw new AttemptInFlightError(input.draftId, input.revision, { cause: error });
    throw error;
  }
}

export interface Confirmation {
  publicationId: string;
  /** True when this confirmation had already been recorded, so nothing changed (§5). */
  duplicate: boolean;
}

/**
 * The platform returned a post id, at once or found later by reconciliation: the attempt becomes
 * `succeeded`, and its publication and a `confirmed` event are written in the same transaction. A
 * duplicate confirmation of the same post is a no-op; a different post id for a succeeded attempt, or
 * any confirmation of a failed one, is an `AttemptStateError`.
 */
type ConfirmInput = { attemptId: string; externalId: string; publishedAt: Date; actor: string; payload?: object };

async function confirmIn(client: pg.PoolClient, input: ConfirmInput): Promise<Confirmation> {
  const { rows } = await client.query<PublishAttempt>(`select ${ATTEMPT_COLUMNS} from publish_attempts where id = $1 for update`, [input.attemptId]);
  const attempt = rows[0];
  if (!attempt) throw new AttemptStateError(input.attemptId, undefined, 'not found');
  if (attempt.outcome === 'failed') throw new AttemptStateError(attempt.id, attempt.outcome, 'is failed, which is final');
  const existing = async () =>
    (await client.query<{ id: string }>(`select id from publications where channel_id = $1 and external_id = $2`, [attempt.channelId, input.externalId])).rows[0]!.id;
  if (attempt.outcome === 'succeeded') {
    if (attempt.externalId !== input.externalId) {
      throw new AttemptStateError(attempt.id, attempt.outcome, `already confirmed as ${attempt.externalId}, not ${input.externalId}`);
    }
    return { publicationId: await existing(), duplicate: true };
  }

  await client.query(`update publish_attempts set outcome = 'succeeded', external_id = $2, finished_at = now() where id = $1`, [attempt.id, input.externalId]);
  const inserted = await client.query<{ id: string }>(
    `insert into publications (channel_id, draft_id, attempt_id, external_id, published_at)
     values ($1, $2, $3, $4, $5)
     on conflict (channel_id, external_id) do nothing
     returning id`,
    [attempt.channelId, attempt.draftId, attempt.id, input.externalId, input.publishedAt],
  );
  // No row: another attempt already recorded this post, so it is counted once.
  if (!inserted.rows[0]) return { publicationId: await existing(), duplicate: true };
  const publicationId = inserted.rows[0].id;
  await client.query(
    `insert into publication_events (channel_id, publication_id, kind, observed_at, actor, payload)
     values ($1, $2, 'confirmed', $3, $4, $5)`,
    [attempt.channelId, publicationId, input.publishedAt, input.actor, input.payload ? JSON.stringify(input.payload) : null],
  );
  return { publicationId, duplicate: false };
}

export async function confirmAttempt(pool: Connectable, input: ConfirmInput): Promise<Confirmation> {
  return inTransaction(pool, (client) => confirmIn(client, input));
}

/** A definite error from the platform, or reconciliation proved the post is absent: `failed`, final. */
export async function failAttempt(db: SqlClient, input: { attemptId: string; error: object }): Promise<void> {
  const { rows } = await db.query<{ id: string }>(
    `update publish_attempts set outcome = 'failed', error = $2, finished_at = now()
      where id = $1 and outcome in ('pending', 'uncertain') returning id`,
    [input.attemptId, JSON.stringify(input.error)],
  );
  if (!rows[0]) throw new AttemptStateError(input.attemptId, undefined, 'is not pending or uncertain');
}

/** A timeout or 5xx after the request was sent: `uncertain`. The caller schedules reconciliation. */
export async function markAttemptUncertain(db: SqlClient, input: { attemptId: string; error: object }): Promise<void> {
  const { rows } = await db.query<{ id: string }>(
    `update publish_attempts set outcome = 'uncertain', error = $2 where id = $1 and outcome = 'pending' returning id`,
    [input.attemptId, JSON.stringify(input.error)],
  );
  if (!rows[0]) throw new AttemptStateError(input.attemptId, undefined, 'is not pending');
}

export async function getAttempt(db: SqlClient, attemptId: string): Promise<PublishAttempt | undefined> {
  const { rows } = await db.query<PublishAttempt>(`select ${ATTEMPT_COLUMNS} from publish_attempts where id = $1`, [attemptId]);
  return rows[0];
}

/**
 * Reconciliation gave up: the attempt is surfaced to a human. Sets `escalated_at` once and writes an
 * `attempt.escalated` audit row; the outcome stays `uncertain` (§5). Returns false when the attempt was
 * already escalated or is no longer uncertain, so a repeated call does nothing.
 */
export async function escalateAttempt(pool: Connectable, input: { attemptId: string; at: Date; reason: string }): Promise<boolean> {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ channel_id: string }>(
      `update publish_attempts set escalated_at = $2
        where id = $1 and outcome = 'uncertain' and escalated_at is null returning channel_id`,
      [input.attemptId, input.at],
    );
    if (!rows[0]) return false;
    await client.query(
      `insert into audit_log (actor_kind, actor, action, subject_type, subject_id, channel_id, details)
       values ('job', 'publish.reconcile', 'attempt.escalated', 'publish_attempt', $1, $2, $3)`,
      [input.attemptId, rows[0].channel_id, JSON.stringify({ reason: input.reason, at: input.at.toISOString() })],
    );
    return true;
  });
}

/**
 * A human settles an uncertain attempt (§5: "a human decision backed by evidence"). The evidence is
 * required and goes into the `attempt.resolved` audit row with the decision, in the same transaction.
 */
export async function resolveAttempt(
  pool: Connectable,
  input:
    | { attemptId: string; outcome: 'succeeded'; externalId: string; publishedAt: Date; actor: string; evidenceRef: string; reason: string }
    | { attemptId: string; outcome: 'failed'; actor: string; evidenceRef: string; reason: string },
): Promise<void> {
  if (!input.evidenceRef.trim() || !input.actor.trim() || !input.reason.trim()) {
    throw new AttemptStateError(input.attemptId, undefined, 'a human resolution needs an actor, a reason and evidence');
  }
  await inTransaction(pool, async (client) => {
    const { rows } = await client.query<PublishAttempt>(`select ${ATTEMPT_COLUMNS} from publish_attempts where id = $1 for update`, [input.attemptId]);
    const attempt = rows[0];
    if (attempt?.outcome !== 'uncertain') throw new AttemptStateError(input.attemptId, attempt?.outcome, 'only an uncertain attempt is resolved by hand');
    if (input.outcome === 'succeeded') {
      await confirmIn(client, { attemptId: attempt.id, externalId: input.externalId, publishedAt: input.publishedAt, actor: input.actor, payload: { evidenceRef: input.evidenceRef } });
    } else {
      await client.query(`update publish_attempts set outcome = 'failed', error = $2, finished_at = now() where id = $1`, [
        attempt.id,
        JSON.stringify({ resolvedBy: input.actor, evidenceRef: input.evidenceRef, reason: input.reason }),
      ]);
    }
    await client.query(
      `insert into audit_log (actor_kind, actor, action, subject_type, subject_id, channel_id, details)
       values ('owner', $1, 'attempt.resolved', 'publish_attempt', $2, $3, $4)`,
      [input.actor, attempt.id, attempt.channelId, JSON.stringify({ outcome: input.outcome, evidence_ref: input.evidenceRef, reason: input.reason })],
    );
  });
}

export type PublicationObservation = 'observed_forbidden' | 'observed_timeout' | 'reconciled' | 'rights_hold';

/**
 * Writes an observation about a publication. A 403 or a timeout on a deletion check is only an
 * observation: it never sets `deleted_at`; the caller schedules reconciliation (§5).
 */
export async function recordObservation(
  db: SqlClient,
  input: { publicationId: string; kind: PublicationObservation; observedAt: Date; actor: string; reason?: string; payload?: object },
): Promise<void> {
  const { rows } = await db.query<{ id: string }>(
    `insert into publication_events (channel_id, publication_id, kind, observed_at, actor, reason, payload)
     select channel_id, id, $2, $3, $4, $5, $6 from publications where id = $1
     returning id`,
    [input.publicationId, input.kind, input.observedAt, input.actor, input.reason ?? null, input.payload ? JSON.stringify(input.payload) : null],
  );
  if (!rows[0]) throw new Error(`publication ${input.publicationId} not found`);
}

/**
 * A platform signal or an authorised editor confirms the post is gone: one `deletion_confirmed` event,
 * then `deleted_at`, in one transaction. A second confirmation is a no-op and keeps the first time.
 */
export async function confirmDeletion(
  pool: Connectable,
  input: { publicationId: string; observedAt: Date; actor: string; reason?: string; payload?: object },
): Promise<{ deletedAt: Date; duplicate: boolean }> {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ channel_id: string }>(`select channel_id from publications where id = $1 for update`, [input.publicationId]);
    if (!rows[0]) throw new Error(`publication ${input.publicationId} not found`);
    await client.query(
      `insert into publication_events (channel_id, publication_id, kind, observed_at, actor, reason, payload)
       values ($1, $2, 'deletion_confirmed', $3, $4, $5, $6)
       on conflict (publication_id) where kind = 'deletion_confirmed' do nothing`,
      [rows[0].channel_id, input.publicationId, input.observedAt, input.actor, input.reason ?? null, input.payload ? JSON.stringify(input.payload) : null],
    );
    const updated = await client.query<{ deleted_at: Date }>(
      `update publications set deleted_at = $2 where id = $1 and deleted_at is null returning deleted_at`,
      [input.publicationId, input.observedAt],
    );
    if (updated.rows[0]) return { deletedAt: updated.rows[0].deleted_at, duplicate: false };
    const current = await client.query<{ deleted_at: Date }>(`select deleted_at from publications where id = $1`, [input.publicationId]);
    return { deletedAt: current.rows[0]!.deleted_at, duplicate: true };
  });
}
