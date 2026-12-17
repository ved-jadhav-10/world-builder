import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { notificationListQuerySchema, notificationParamsSchema } from '@atlas/shared';
import { db } from '../../db/client';
import { forbidden } from '../../errors';
import { currentUser, currentWorldId } from '../../plugins/auth-guard';
import { countUnread, listNotifications, markAllRead, markRead } from './service';

/**
 * A member's own notifications in one world. Every member may ask (a player has the ones from
 * the party board), and the rows are always the caller's own. They are judged by the person's real role, so a GM
 * previewing the world as a player still sees their own. Reading one changes nothing about the
 * world, so these calls are kept out of the activity feed's "something changed" hint.
 */
export const notificationRoutes: FastifyPluginAsyncZod = async (app) => {
  const quiet = { noActivity: true };
  const role = (request: Parameters<typeof currentWorldId>[0]) => {
    if (!request.world) throw forbidden();
    return request.world.role;
  };

  app.get(
    '/notifications',
    { schema: { querystring: notificationListQuerySchema } },
    async (request) =>
      listNotifications(db, currentWorldId(request), currentUser(request).id, role(request), {
        before: request.query.before,
        limit: request.query.limit,
      }),
  );

  app.get('/notifications/unread-count', async (request) => ({
    count: await countUnread(db, currentWorldId(request), currentUser(request).id, role(request)),
  }));

  app.post('/notifications/read-all', { config: quiet }, async (request, reply) => {
    await markAllRead(db, currentWorldId(request), currentUser(request).id);
    return reply.status(204).send();
  });

  app.post(
    '/notifications/:id/read',
    { config: quiet, schema: { params: notificationParamsSchema } },
    async (request, reply) => {
      await markRead(db, currentWorldId(request), currentUser(request).id, request.params.id);
      return reply.status(204).send();
    },
  );
};
