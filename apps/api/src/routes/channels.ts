import {
  createNiche,
  DuplicateNicheError,
  UnknownNicheError,
  updateChannelSettings,
  type SqlClient,
} from '@nuoikenh/db';
import { channelSettingsPatchSchema, nicheCreateSchema } from '@nuoikenh/domain';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { actorOf } from '../auth.js';
import { z } from 'zod';

/**
 * Niche and channel settings (nuoikenh#84, design #61 §4). The body is validated with zod before
 * anything is written; a rejected request writes nothing. Niches are never deleted (D29), so there is
 * no delete route.
 */
export interface ErrorBody {
  error: 'invalid_request' | 'unknown_niche' | 'niche_exists' | 'channel_not_found';
  message: string;
  issues?: Array<{ path: string; message: string }>;
}

const invalid = (reply: FastifyReply, error: z.ZodError) =>
  reply.code(422).send({
    error: 'invalid_request',
    message: 'the request body is not valid',
    issues: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  } satisfies ErrorBody);

const channelIdParams = z.object({ id: z.uuid() });

export function registerChannelRoutes(app: FastifyInstance, db: SqlClient) {
  app.post('/niches', async (request, reply) => {
    const body = nicheCreateSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    try {
      return reply.code(201).send(await createNiche(db, body.data, actorOf(request)));
    } catch (error) {
      if (error instanceof DuplicateNicheError) {
        return reply.code(409).send({ error: 'niche_exists', message: error.message } satisfies ErrorBody);
      }
      throw error;
    }
  });

  app.patch('/channels/:id', async (request, reply) => {
    const params = channelIdParams.safeParse(request.params);
    if (!params.success) {
      return reply.code(404).send({ error: 'channel_not_found', message: 'no such channel' } satisfies ErrorBody);
    }
    const body = channelSettingsPatchSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    try {
      const channel = await updateChannelSettings(db, params.data.id, body.data, actorOf(request));
      if (!channel) return reply.code(404).send({ error: 'channel_not_found', message: 'no such channel' } satisfies ErrorBody);
      return channel;
    } catch (error) {
      if (error instanceof UnknownNicheError) {
        return reply.code(422).send({
          error: 'unknown_niche',
          message: error.message,
          issues: [{ path: 'niche_id', message: 'no such niche' }],
        } satisfies ErrorBody);
      }
      throw error;
    }
  });
}
