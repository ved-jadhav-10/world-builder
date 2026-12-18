import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  scheduleFeedParamsSchema,
  scheduleReminderSchema,
  sessionPollAnswersSchema,
  sessionPollConfirmSchema,
  sessionPollCreateSchema,
  sessionPollUpdateSchema,
} from '@atlas/shared';
import { db } from '../../db/client';
import { forbidden, notFound } from '../../errors';
import { limits } from '../../lib/rate-limits';
import {
  currentAudience,
  currentUser,
  currentWorldId,
  requireRole,
  requireSession,
} from '../../plugins/auth-guard';
import {
  answerPoll,
  buildFeed,
  cancelPoll,
  closePoll,
  confirmPoll,
  createFeed,
  createPoll,
  getFeedState,
  getSchedule,
  reopenPoll,
  revokeFeed,
  sessionIcs,
  setReminder,
  updatePoll,
  type Viewer,
} from './service';

function viewerOf(request: FastifyRequest): Viewer {
  if (!request.world) throw forbidden();
  return {
    userId: currentUser(request).id,
    role: request.world.role,
    audience: currentAudience(request),
    previewing: request.world.previewing,
  };
}

const pollParams = z.object({ worldId: z.uuid(), pollId: z.uuid() });
/** Proposing, confirming and cancelling are the owner's and co-GMs', and never from a preview. */
const gmOnly = { onRequest: requireRole('editor') };

/**
 * /api/worlds/:worldId/schedule: session scheduling. Reading is for every member, and what comes
 * back depends on the audience being looked at (see service.ts); the writes are guarded one by one.
 */
export const scheduleRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/schedule', async (request) =>
    getSchedule(db, currentWorldId(request), viewerOf(request)),
  );

  app.post(
    '/schedule/polls',
    { ...gmOnly, schema: { body: sessionPollCreateSchema } },
    async (request, reply) => {
      const id = await createPoll(
        db,
        currentWorldId(request),
        currentUser(request).id,
        request.body,
      );
      return reply.status(201).send({ id });
    },
  );

  app.patch(
    '/schedule/polls/:pollId',
    { ...gmOnly, schema: { params: pollParams, body: sessionPollUpdateSchema } },
    async (request, reply) => {
      await updatePoll(db, currentWorldId(request), request.params.pollId, request.body);
      return reply.status(204).send();
    },
  );

  for (const [name, action] of [
    ['close', closePoll],
    ['reopen', reopenPoll],
    ['cancel', cancelPoll],
  ] as const) {
    app.post(
      `/schedule/polls/:pollId/${name}`,
      { ...gmOnly, schema: { params: pollParams } },
      async (request, reply) => {
        await action(db, currentWorldId(request), request.params.pollId);
        return reply.status(204).send();
      },
    );
  }

  app.post(
    '/schedule/polls/:pollId/confirm',
    { ...gmOnly, schema: { params: pollParams, body: sessionPollConfirmSchema } },
    async (request, reply) => {
      await confirmPoll(db, currentWorldId(request), request.params.pollId, request.body.optionId);
      return reply.status(204).send();
    },
  );

  // Any member may answer for themselves except readers and commenters (the service refuses
  // them); a preview is read-only, and `requireRole` refuses it before the service is reached.
  app.put(
    '/schedule/polls/:pollId/answers',
    {
      onRequest: requireRole('player'),
      schema: { params: pollParams, body: sessionPollAnswersSchema },
    },
    async (request, reply) => {
      await answerPoll(
        db,
        currentWorldId(request),
        request.params.pollId,
        viewerOf(request),
        request.body,
      );
      return reply.status(204).send();
    },
  );

  app.get(
    '/schedule/polls/:pollId/ics',
    { schema: { params: pollParams } },
    async (request, reply) => {
      const { text, fileName } = await sessionIcs(
        db,
        currentWorldId(request),
        request.params.pollId,
      );
      return reply
        .header('content-type', 'text/calendar; charset=utf-8')
        .header('content-disposition', `attachment; filename="${fileName}"`)
        .header('cache-control', 'private, no-store')
        .send(text);
    },
  );

  app.put(
    '/schedule/reminder',
    { onRequest: requireRole('player'), schema: { body: scheduleReminderSchema } },
    async (request, reply) => {
      await setReminder(db, currentWorldId(request), currentUser(request).id, request.body);
      return reply.status(204).send();
    },
  );
};

/** /api/schedule: the signed-in person's own calendar feed address. */
export const scheduleFeedManageRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', requireSession);
  app.get('/feed', async (request) => getFeedState(db, currentUser(request).id));
  app.post('/feed', async (request, reply) =>
    reply.status(201).send(await createFeed(db, currentUser(request).id)),
  );
  app.delete('/feed', async (request, reply) => {
    await revokeFeed(db, currentUser(request).id);
    return reply.status(204).send();
  });
};

/**
 * /api/schedule-feed/<secret>.ics: the calendar feed itself. No account: the secret in the
 * address is the key, and an address that is wrong or has been revoked is a plain 404.
 */
export const scheduleFeedRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/:file',
    { config: limits.scheduleFeed, schema: { params: scheduleFeedParamsSchema } },
    async (request, reply) => {
      const text = await buildFeed(db, request.params.file);
      if (text === null) throw notFound('Calendar');
      return reply
        .header('content-type', 'text/calendar; charset=utf-8')
        .header('cache-control', 'private, no-store')
        .send(text);
    },
  );
};
