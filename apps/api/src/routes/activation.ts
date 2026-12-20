import { activateChannel, getActivationToken, getChannel, type ChannelSettings, type SqlClient } from '@nuoikenh/db';
import {
  ACTIVATION_SCOPES,
  activationReasons,
  isMvpPlatform,
  MVP_PLATFORMS,
  publishModeOf,
  SUPPORTED_LANGUAGES,
  type ActivationReason,
  type PublishMode,
} from '@nuoikenh/domain';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.js';

/**
 * `POST /channels/:id/activate` (nuoikenh#91, design #61 §1, §4, §6 AC 1–3), behind the service token
 * (ADR-021). A channel in `setup` becomes `active` only when every check passes: a usable token with the
 * platform's scopes, an MVP platform and a supported language. Otherwise it is 422 with every reason,
 * and nothing is written: the channel stays in `setup`, with no slots and no jobs. The slots come from
 * the next `schedule.plan` sweep (#85), queued by the status change itself.
 */
export interface ActivationErrorBody {
  error: 'channel_not_found' | 'activation_refused' | 'channel_not_in_setup' | 'activation_conflict';
  message: string;
  reasons?: ActivationReason[];
}

export type ActivationBody = ChannelSettings & {
  /** `dry_run` for YouTube (D44): no public upload while the Google OAuth app is in "Testing". */
  publishMode: PublishMode;
};

const params = z.object({ id: z.uuid() });

/** How often the route looks again when the channel or its token changed between the checks and the update. */
const ATTEMPTS = 3;

const send = (reply: FastifyReply, code: number, body: ActivationErrorBody) => reply.code(code).send(body);
const activated = (channel: ChannelSettings): ActivationBody => ({ ...channel, publishMode: publishModeOf(channel.platform) });

export function registerActivationRoutes(app: FastifyInstance, db: SqlClient, now: () => Date = () => new Date()) {
  app.post('/channels/:id/activate', async (request, reply) => {
    const channelId = params.safeParse(request.params);
    if (!channelId.success) return send(reply, 404, { error: 'channel_not_found', message: 'no such channel' });
    const actor = actorOf(request);
    const id = channelId.data.id;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const channel = await getChannel(db, id);
      if (!channel) return send(reply, 404, { error: 'channel_not_found', message: 'no such channel' });
      // A second activation changes nothing (AC 2): the schedule already exists or is queued.
      if (channel.status === 'active') return activated(channel);
      if (channel.status !== 'setup') {
        return send(reply, 409, { error: 'channel_not_in_setup', message: `the channel is ${channel.status}, not in setup` });
      }
      const at = now();
      const token = (await getActivationToken(db, id)) ?? null;
      const reasons = activationReasons({ platform: channel.platform, language: channel.language, token, now: at });
      if (reasons.length > 0) {
        request.log.info({ channelId: id, reasons }, 'channel activation refused');
        return send(reply, 422, { error: 'activation_refused', message: 'the channel cannot be activated', reasons });
      }
      if (!isMvpPlatform(channel.platform)) throw new Error('unreachable: an MVP platform passed the checks');
      const result = await activateChannel(
        db,
        { channelId: id, now: at, platforms: MVP_PLATFORMS, languages: SUPPORTED_LANGUAGES, scopes: ACTIVATION_SCOPES[channel.platform] },
        actor,
      );
      if (result) return activated(result);
      // The channel or its token changed after the checks: look again.
    }
    return send(reply, 409, { error: 'activation_conflict', message: 'the channel kept changing; try again' });
  });
}
