import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  webhookCreateSchema,
  webhookParamsSchema,
  webhookUpdateSchema,
  worldItemParamsSchema,
  type EntryPostResult,
} from '@atlas/shared';
import { db } from '../../db/client';
import { limits } from '../../lib/rate-limits';
import {
  currentUser,
  currentWorldId,
  requireAudience,
  requireRole,
} from '../../plugins/auth-guard';
import {
  createWebhook,
  deleteWebhook,
  listWebhooks,
  postEntryToDiscord,
  testWebhook,
  updateWebhook,
} from './service';

/**
 * The Discord channels a world posts to. Only the owner and co-GMs may see or change them, and
 * not while previewing as a player (the address is a credential, even masked it is the GM's).
 */
export const webhookRoutes: FastifyPluginAsyncZod = async (app) => {
  const edit = { onRequest: requireRole('editor') };

  app.get('/webhooks', { onRequest: requireAudience('gm') }, async (request) =>
    listWebhooks(db, currentWorldId(request)),
  );

  app.post(
    '/webhooks',
    { ...edit, schema: { body: webhookCreateSchema } },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await createWebhook(db, currentWorldId(request), currentUser(request).id, request.body),
        ),
  );

  app.patch(
    '/webhooks/:id',
    { ...edit, schema: { params: webhookParamsSchema, body: webhookUpdateSchema } },
    async (request) => updateWebhook(db, currentWorldId(request), request.params.id, request.body),
  );

  app.delete(
    '/webhooks/:id',
    { ...edit, schema: { params: webhookParamsSchema } },
    async (request, reply) => {
      await deleteWebhook(db, currentWorldId(request), request.params.id);
      return reply.status(204).send();
    },
  );

  // The one place a post is waited for: the GM asked to see whether Discord took it.
  app.post(
    '/webhooks/:id/test',
    { ...edit, config: limits.webhookSend, schema: { params: webhookParamsSchema } },
    async (request) => testWebhook(db, currentWorldId(request), request.params.id),
  );

  app.post(
    '/entities/:id/post-to-discord',
    { ...edit, config: limits.webhookSend, schema: { params: worldItemParamsSchema } },
    async (request, reply): Promise<EntryPostResult> => {
      const queued = await postEntryToDiscord(db, currentWorldId(request), request.params.id);
      return reply.status(202).send({ queued });
    },
  );
};
