import {
  confirmAttempt,
  confirmDeletion,
  escalateAttempt,
  failAttempt,
  getAttempt,
  markAttemptUncertain,
  recordObservation,
  type Connectable,
  type PublishAttempt,
  type SqlClient,
} from '@nuoikenh/db';
import type { PgBoss } from 'pg-boss';
import type { Log } from '../log.js';

type PoolClient = Awaited<ReturnType<Connectable['connect']>>;

/**
 * Reconciliation (nuoikenh#82, data-model §5). An attempt that timed out after send is `uncertain`: the
 * post may or may not exist. `publish.reconcile` looks for it at +2, +10 and +60 minutes (a TL operating
 * schedule, set by RECONCILE_DELAYS_SECONDS). Found → `succeeded` with its publication; proven absent →
 * `failed`; still unknown after the last step → surfaced to a human (escalated, Sentry) and left
 * `uncertain`. A 403 or timeout on a deletion check is reconciled the same way. The platform lookup is
 * an interface: a fake in the tests, the real adapters in #76.
 */
export const RECONCILE_QUEUE = 'publish.reconcile';
export const DEFAULT_RECONCILE_DELAYS_SECONDS = [120, 600, 3600] as const;

export type LookupResult<Found> = { status: 'found'; post: Found } | { status: 'absent'; evidence: object } | { status: 'unknown'; reason: string };

export interface PlatformLookup {
  /** Looks for the post an uncertain attempt may have created, by its marker or its time window. */
  findAttemptPost(attempt: PublishAttempt): Promise<LookupResult<{ externalId: string; publishedAt: Date }>>;
  /** Checks whether a publication is still live on the platform. `absent` must be a platform signal (a 404). */
  findPublication(publication: { id: string; channelId: string; externalId: string }): Promise<LookupResult<{ externalId: string }>>;
}

/** Until the platform adapters land (#76) nothing can be looked up, so every case reaches a human. */
export const unconfiguredLookup: PlatformLookup = {
  findAttemptPost: async () => ({ status: 'unknown', reason: 'no platform lookup configured yet (nuoikenh#76)' }),
  findPublication: async () => ({ status: 'unknown', reason: 'no platform lookup configured yet (nuoikenh#76)' }),
};

export type ReconcileTarget = { target: 'attempt'; attemptId: string } | { target: 'deletion'; publicationId: string };
export type ReconcileJob = ReconcileTarget & { step: number };

export interface ReconcileDeps {
  pool: Connectable & SqlClient;
  lookup: PlatformLookup;
  log: Log;
  /**
   * Reports a case a human must see: reportReconcileEscalation in the worker (nuoikenh#97). The context
   * has `job` and, from registerReconcile, the pg-boss `jobId`.
   */
  report(error: Error, context: Record<string, string>): void;
  delaysSeconds: readonly number[];
  now(): Date;
}

/** pg-boss through the caller's transaction, so the state change and the schedule commit together. */
const viaClient = (client: PoolClient) => ({ executeSql: (text: string, values?: unknown[]) => client.query(text, values) });

const targetId = (t: ReconcileTarget) => (t.target === 'attempt' ? t.attemptId : t.publicationId);

/** Queues every reconcile step for a target. Queuing the same step again is a no-op (singletonKey). */
export async function scheduleReconcile(boss: PgBoss, target: ReconcileTarget, delaysSeconds: readonly number[], client?: PoolClient): Promise<void> {
  for (const [step, delay] of delaysSeconds.entries()) {
    const job: ReconcileJob = { ...target, step };
    await boss.send(RECONCILE_QUEUE, job, {
      startAfter: delay,
      singletonKey: `${target.target}:${targetId(target)}:${step}`,
      ...(client ? { db: viaClient(client) } : {}),
    });
  }
}

async function inTransaction<T>(pool: Connectable, run: (client: PoolClient) => Promise<T>): Promise<T> {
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

/**
 * What the publish job (#63) calls on a timeout or 5xx after send: the attempt becomes `uncertain` and
 * its reconcile steps are queued in the same transaction, so an uncertain attempt always has them.
 */
export async function onAttemptUncertain(boss: PgBoss, pool: Connectable, input: { attemptId: string; error: object }, delaysSeconds: readonly number[]): Promise<void> {
  await inTransaction(pool, async (client) => {
    await markAttemptUncertain(client, input);
    await scheduleReconcile(boss, { target: 'attempt', attemptId: input.attemptId }, delaysSeconds, client);
  });
}

/** A 403 or a timeout while checking a deletion: an observation, never `deleted_at`, and reconciliation. */
export async function onDeletionUnclear(
  boss: PgBoss,
  pool: Connectable,
  input: { publicationId: string; kind: 'observed_forbidden' | 'observed_timeout'; observedAt: Date; payload?: object },
  delaysSeconds: readonly number[],
): Promise<void> {
  await inTransaction(pool, async (client) => {
    await recordObservation(client, { ...input, actor: 'platform' });
    await scheduleReconcile(boss, { target: 'deletion', publicationId: input.publicationId }, delaysSeconds, client);
  });
}

/** Runs one reconcile step. Returns a small summary that pg-boss stores as the job output. */
export async function runReconcileStep(job: ReconcileJob, deps: ReconcileDeps): Promise<object> {
  const last = job.step >= deps.delaysSeconds.length - 1;
  const lookup = async <T>(call: () => Promise<LookupResult<T>>): Promise<LookupResult<T>> => {
    try {
      return await call();
    } catch (error) {
      // A failing lookup is an unknown, so the last step still escalates instead of failing silently.
      const reason = error instanceof Error ? error.message : String(error);
      deps.log('warn', 'reconcile lookup failed', { ...job, err: reason });
      return { status: 'unknown', reason: `lookup failed: ${reason}` };
    }
  };

  if (job.target === 'attempt') {
    const attempt = await getAttempt(deps.pool, job.attemptId);
    if (!attempt) return { skipped: 'not_found' };
    if (attempt.outcome !== 'uncertain') return { skipped: attempt.outcome };
    const result = await lookup(() => deps.lookup.findAttemptPost(attempt));
    if (result.status === 'found') {
      await confirmAttempt(deps.pool, { attemptId: attempt.id, ...result.post, actor: 'reconcile', payload: { step: job.step } });
      deps.log('info', 'reconcile found the post', { attemptId: attempt.id, step: job.step, externalId: result.post.externalId });
      return { resolved: 'succeeded' };
    }
    if (result.status === 'absent') {
      await failAttempt(deps.pool, { attemptId: attempt.id, error: { reconciled: 'absent', step: job.step, evidence: result.evidence } });
      deps.log('info', 'reconcile proved the post absent', { attemptId: attempt.id, step: job.step });
      return { resolved: 'failed' };
    }
    if (!last) return { unknown: result.reason, next: job.step + 1 };
    const escalated = await escalateAttempt(deps.pool, { attemptId: attempt.id, at: deps.now(), reason: result.reason });
    if (escalated) {
      deps.log('warn', 'publish attempt needs a human', { attemptId: attempt.id, channelId: attempt.channelId, reason: result.reason });
      deps.report(new Error(`publish attempt ${attempt.id} is still uncertain after reconciliation: ${result.reason}`), {
        job: RECONCILE_QUEUE,
        attemptId: attempt.id,
        channelId: attempt.channelId,
      });
    }
    return { escalated };
  }

  const { rows } = await deps.pool.query<{ id: string; channelId: string; externalId: string; deletedAt: Date | null }>(
    `select id, channel_id as "channelId", external_id as "externalId", deleted_at as "deletedAt" from publications where id = $1`,
    [job.publicationId],
  );
  const publication = rows[0];
  if (!publication) return { skipped: 'not_found' };
  if (publication.deletedAt) return { skipped: 'deleted' };
  // An earlier step already saw the post live after the unclear check: nothing left to settle.
  const latest = await deps.pool.query<{ kind: string }>(
    `select kind from publication_events where publication_id = $1 order by observed_at desc, created_at desc limit 1`,
    [publication.id],
  );
  if (latest.rows[0]?.kind === 'reconciled') return { skipped: 'live' };
  const result = await lookup(() => deps.lookup.findPublication(publication));
  if (result.status === 'found') {
    await recordObservation(deps.pool, { publicationId: publication.id, kind: 'reconciled', observedAt: deps.now(), actor: 'reconcile', payload: { step: job.step, live: true } });
    return { resolved: 'live' };
  }
  if (result.status === 'absent') {
    await confirmDeletion(deps.pool, { publicationId: publication.id, observedAt: deps.now(), actor: 'reconcile', payload: { step: job.step, evidence: result.evidence } });
    return { resolved: 'deleted' };
  }
  if (!last) return { unknown: result.reason, next: job.step + 1 };
  deps.log('warn', 'publication deletion still unclear', { publicationId: publication.id, reason: result.reason });
  deps.report(new Error(`publication ${publication.id}: deletion still unclear after reconciliation: ${result.reason}`), {
    job: RECONCILE_QUEUE,
    publicationId: publication.id,
    channelId: publication.channelId,
  });
  return { unresolved: true };
}

/** Creates the reconcile queue and starts its handler. */
export async function registerReconcile(boss: PgBoss, deps: ReconcileDeps): Promise<void> {
  await boss.createQueue(RECONCILE_QUEUE, { policy: 'exclusive', retryLimit: 2, retryDelay: 30, retryBackoff: true });
  await boss.work<ReconcileJob>(RECONCILE_QUEUE, async ([job]) => {
    if (!job) return {};
    // The step does not know its pg-boss job id; the report names it (nuoikenh#97, AC1).
    return runReconcileStep(job.data, { ...deps, report: (error, context) => deps.report(error, { ...context, jobId: job.id }) });
  });
}
