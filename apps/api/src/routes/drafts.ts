import { approveDraft, DraftActionError, rejectDraft, rescheduleDraft, reviseDraft, type DraftActionErrorCode, type TransactionalDb } from '@nuoikenh/db';
import { approveDraftSchema, rejectDraftSchema, rescheduleDraftSchema, reviseDraftSchema } from '@nuoikenh/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.js';

/**
 * The owner's review actions (nuoikenh#104, design #63 §3), behind nuoikenh#87's service token (ADR-021):
 * the auth hook refuses a call without a valid token (401) before a route runs, and the actor is
 * `X-Actor`. Each action is one transaction with the draft row locked (`@nuoikenh/db` draft-actions).
 *
 * - `POST /drafts/:id/approve {revision}`: `awaiting_review → scheduled`; the approved revision again is a
 *   no-op (200, `changed: false`).
 * - `POST /drafts/:id/revisions {body, media_item_ids}`: revision n+1, approval cleared (201).
 * - `POST /drafts/:id/reject {revision, reason}`: `rejected`, final.
 * - `POST /drafts/:id/reschedule {slot_at}`: a missed draft back in review at a free future slot.
 *
 * 404 for an unknown draft; 422 for a body that is not valid (nothing is written); 409 when the draft's
 * state or revision does not allow the action, or the slot has passed or is taken.
 */
export interface DraftErrorBody {
  error: 'invalid_request' | DraftActionErrorCode;
  message: string;
  issues?: Array<{ path: string; message: string }>;
  current_revision?: number;
  status?: string;
}

const params = z.object({ id: z.uuid() });

/** The HTTP status of each refusal: the caller's input (422), or the draft's state (409). */
const STATUS: Record<DraftActionErrorCode, 404 | 409 | 422> = {
  draft_not_found: 404,
  stale_revision: 409,
  invalid_state: 409,
  slot_in_past: 409,
  slot_taken: 409,
  body_collision: 409,
  body_too_long: 422,
  no_text_limit: 422,
  media_not_valid: 422,
};

/** Where a 422 refusal points in the request body, as the zod issues do. */
const ISSUE_PATH: Partial<Record<DraftActionErrorCode, string>> = { body_too_long: 'body', no_text_limit: 'body', media_not_valid: 'media_item_ids' };

const send = (reply: FastifyReply, code: number, body: DraftErrorBody) => reply.code(code).send(body);

const refusal = (reply: FastifyReply, error: DraftActionError) => {
  const body: DraftErrorBody = { error: error.code, message: error.message };
  const path = ISSUE_PATH[error.code];
  if (path) body.issues = [{ path, message: error.message }];
  if (typeof error.details.current_revision === 'number') body.current_revision = error.details.current_revision;
  if (typeof error.details.status === 'string') body.status = error.details.status;
  return send(reply, STATUS[error.code], body);
};

/**
 * Validates the id and the body, then runs the action; a refusal becomes its error body. An id that is not
 * a uuid is a draft that does not exist (404), as on the channel routes.
 */
function route<S extends z.ZodType, R>(
  schema: S,
  action: (input: { draftId: string; body: z.output<S>; request: FastifyRequest }) => Promise<R>,
  reply200 = 200,
) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const id = params.safeParse(request.params);
    if (!id.success) return send(reply, 404, { error: 'draft_not_found', message: 'no such draft' });
    const body = schema.safeParse(request.body ?? {});
    if (!body.success) {
      return send(reply, 422, {
        error: 'invalid_request',
        message: 'the request body is not valid',
        issues: body.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      });
    }
    try {
      const result = await action({ draftId: id.data.id.toLowerCase(), body: body.data, request });
      return reply.code(reply200).send(result);
    } catch (error) {
      if (error instanceof DraftActionError) return refusal(reply, error);
      throw error;
    }
  };
}

export function registerDraftRoutes(app: FastifyInstance, db: TransactionalDb, now: () => Date = () => new Date()) {
  app.post(
    '/drafts/:id/approve',
    route(approveDraftSchema, async ({ draftId, body, request }) => {
      const result = await approveDraft(db, { draftId, revision: body.revision, actor: actorOf(request) });
      return { draft_id: result.draftId, status: result.status, approved_revision: result.revision, changed: result.changed };
    }),
  );

  app.post(
    '/drafts/:id/revisions',
    route(
      reviseDraftSchema,
      async ({ draftId, body, request }) => {
        const result = await reviseDraft(db, {
          draftId,
          text: body.body,
          mediaItemIds: body.media_item_ids.map((id) => id.toLowerCase()),
          actor: actorOf(request),
        });
        return { draft_id: result.draftId, status: result.status, revision: result.revision };
      },
      201,
    ),
  );

  app.post(
    '/drafts/:id/reject',
    route(rejectDraftSchema, async ({ draftId, body, request }) => {
      const result = await rejectDraft(db, { draftId, revision: body.revision, reason: body.reason, actor: actorOf(request) });
      return { draft_id: result.draftId, status: result.status, revision: result.revision };
    }),
  );

  app.post(
    '/drafts/:id/reschedule',
    route(rescheduleDraftSchema, async ({ draftId, body, request }) => {
      const result = await rescheduleDraft(db, { draftId, slotAt: body.slot_at, now: now(), actor: actorOf(request) });
      return { draft_id: result.draftId, status: result.status, revision: result.revision, slot_at: result.slotAt.toISOString() };
    }),
  );
}
