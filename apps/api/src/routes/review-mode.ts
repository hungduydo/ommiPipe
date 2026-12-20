import { ChannelNotFoundError, ReviewModeUnchangedError, setReviewMode, type TransactionalDb } from '@nuoikenh/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.js';

/**
 * The owner's review-mode switch (nuoikenh#94, design #63 §5, ADR-017): `POST /channels/:id/review-mode`
 * `{mode, reason}`. The reason is required. The switch, its `channel_mode_changes` row, the pull-back of
 * unapproved scheduled drafts and the cancel of their dispatch jobs happen in one transaction.
 *
 * The route sits behind nuoikenh#87's service token (ADR-021): the auth hook refuses a call without a valid
 * token (401) before the route runs, then reads `X-Actor` (400 if missing or not a uuid). The owner is
 * `actorOf(request)`, as on every protected route (PO condition on #94).
 */
export interface ReviewModeErrorBody {
  error: 'invalid_request' | 'channel_not_found' | 'mode_unchanged';
  message: string;
  issues?: Array<{ path: string; message: string }>;
}

const reviewModeBody = z.strictObject({
  mode: z.enum(['review_first', 'auto_publish']),
  reason: z.string().trim().min(1, 'a reason is required').max(500),
});
const params = z.object({ id: z.uuid() });

const send = (reply: FastifyReply, code: number, body: ReviewModeErrorBody) => reply.code(code).send(body);

export function registerReviewModeRoutes(app: FastifyInstance, db: TransactionalDb) {
  app.post('/channels/:id/review-mode', async (request, reply) => {
    const owner = actorOf(request);
    const channel = params.safeParse(request.params);
    if (!channel.success) return send(reply, 404, { error: 'channel_not_found', message: 'no such channel' });
    const body = reviewModeBody.safeParse(request.body ?? {});
    if (!body.success) {
      return send(reply, 422, {
        error: 'invalid_request',
        message: 'the request body is not valid',
        issues: body.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      });
    }
    try {
      const result = await setReviewMode(db, {
        channelId: channel.data.id,
        mode: body.data.mode,
        actor: { kind: 'owner', id: owner.id.toLowerCase() },
        reason: body.data.reason,
      });
      return {
        channel_id: channel.data.id,
        mode: body.data.mode,
        pulled_back: result.pulledBack.map((d) => ({ draft_id: d.draftId, revision: d.revision })),
        cancelled_jobs: result.cancelledJobs,
      };
    } catch (error) {
      if (error instanceof ChannelNotFoundError) return send(reply, 404, { error: 'channel_not_found', message: 'no such channel' });
      if (error instanceof ReviewModeUnchangedError) return send(reply, 409, { error: 'mode_unchanged', message: error.message });
      throw error;
    }
  });
}
