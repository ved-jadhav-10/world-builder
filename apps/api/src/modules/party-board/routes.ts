import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  boardPostCreateSchema,
  boardPostParamsSchema,
  boardFollowSchema,
  boardPostUpdateSchema,
  boardSearchQuerySchema,
  boardThreadCreateSchema,
  boardThreadListQuerySchema,
  boardThreadParamsSchema,
  boardThreadUpdateSchema,
} from '@atlas/shared';
import { db } from '../../db/client';
import { forbidden } from '../../errors';
import { limits } from '../../lib/rate-limits';
import { postBoardPost } from '../webhooks/service';
import {
  currentAudience,
  currentUser,
  currentWorldId,
  requireRole,
} from '../../plugins/auth-guard';
import {
  createPost,
  createThread,
  deletePost,
  deleteThread,
  getThread,
  listThreads,
  markThreadRead,
  newThreadPeople,
  searchBoard,
  setFollowing,
  threadPeople,
  unreadSummary,
  updatePost,
  updateThread,
  type Actor,
} from './service';

function actorOf(request: FastifyRequest): Actor {
  if (!request.world) throw forbidden();
  return {
    userId: currentUser(request).id,
    role: request.world.role,
    audience: currentAudience(request),
  };
}

/**
 * Writing on the board: everyone but readers (players, commenters, co-GMs, the owner), and never
 * from a preview, which the role guard refuses.
 */
const writes = async (request: FastifyRequest, reply: FastifyReply) => {
  await requireRole('player')(request, reply);
  if (request.world?.role === 'reader') throw forbidden('Readers can read the board but not write');
};

/**
 * The party board: threads and posts where the people of a world talk between sessions. Every
 * member may read it (what a thread's audience allows; see service.ts); writing is above. The
 * audience for reads is the view the person has now, so a GM previewing as a player sees the
 * player's board.
 */
export const partyBoardRoutes: FastifyPluginAsyncZod = async (app) => {
  const thread = { params: boardThreadParamsSchema };
  const quiet = { noActivity: true };

  app.get(
    '/party-board/threads',
    { schema: { querystring: boardThreadListQuerySchema } },
    async (request) =>
      listThreads(db, currentWorldId(request), actorOf(request), {
        category: request.query.category,
        limit: request.query.limit,
        offset: request.query.offset,
      }),
  );

  // Words in thread titles and posts, among what this person may read.
  app.get(
    '/party-board/search',
    { schema: { querystring: boardSearchQuerySchema } },
    async (request) => searchBoard(db, currentWorldId(request), actorOf(request), request.query),
  );

  app.get('/party-board/unread', async (request) =>
    unreadSummary(db, currentWorldId(request), actorOf(request)),
  );

  // Who can be mentioned in a new thread; `gmOnly=true` for one meant for the GMs.
  app.get(
    '/party-board/people',
    { schema: { querystring: z.object({ gmOnly: z.enum(['true', 'false']).default('false') }) } },
    async (request) =>
      newThreadPeople(
        db,
        currentWorldId(request),
        actorOf(request),
        request.query.gmOnly === 'true',
      ),
  );

  app.post(
    '/party-board/threads',
    { onRequest: writes, config: limits.boardThread, schema: { body: boardThreadCreateSchema } },
    async (request, reply) => {
      const created = await createThread(
        db,
        currentWorldId(request),
        actorOf(request),
        request.body,
      );
      // A thread everyone can read is told to Discord; one for the GMs alone never is.
      if (!created.thread.gmOnly) {
        postBoardPost(db, currentWorldId(request), created.thread.id, created.posts[0]!.id, true);
      }
      return reply.status(201).send(created);
    },
  );

  app.get('/party-board/threads/:id', { schema: thread }, async (request) =>
    getThread(db, currentWorldId(request), request.params.id, actorOf(request)),
  );

  app.get('/party-board/threads/:id/people', { schema: thread }, async (request) =>
    threadPeople(db, currentWorldId(request), request.params.id, actorOf(request)),
  );

  app.patch(
    '/party-board/threads/:id',
    {
      onRequest: writes,
      config: limits.boardPost,
      schema: { ...thread, body: boardThreadUpdateSchema },
    },
    async (request) =>
      updateThread(db, currentWorldId(request), request.params.id, actorOf(request), request.body),
  );

  app.delete(
    '/party-board/threads/:id',
    { onRequest: writes, config: limits.boardPost, schema: thread },
    async (request, reply) => {
      await deleteThread(db, currentWorldId(request), request.params.id, actorOf(request));
      return reply.status(204).send();
    },
  );

  // Opening a thread marks it read. A preview changes nothing, so it quietly does nothing.
  app.post(
    '/party-board/threads/:id/read',
    { config: quiet, schema: thread },
    async (request, reply) => {
      if (!request.world?.previewing) {
        await markThreadRead(db, currentWorldId(request), request.params.id, actorOf(request));
      }
      return reply.status(204).send();
    },
  );

  app.post(
    '/party-board/threads/:id/posts',
    {
      onRequest: writes,
      config: limits.boardPost,
      schema: { ...thread, body: boardPostCreateSchema },
    },
    async (request, reply) => {
      const created = await createPost(
        db,
        currentWorldId(request),
        request.params.id,
        actorOf(request),
        request.body,
      );
      postBoardPost(db, currentWorldId(request), request.params.id, created.id, false);
      return reply.status(201).send(created);
    },
  );

  // Follow or mute a thread. Readers may too; a preview may not (the role guard refuses it).
  app.put(
    '/party-board/threads/:id/follow',
    {
      onRequest: requireRole('reader'),
      config: quiet,
      schema: { ...thread, body: boardFollowSchema },
    },
    async (request) =>
      setFollowing(
        db,
        currentWorldId(request),
        request.params.id,
        actorOf(request),
        request.body.following,
      ),
  );

  app.patch(
    '/party-board/posts/:id',
    {
      onRequest: writes,
      config: limits.boardPost,
      schema: { params: boardPostParamsSchema, body: boardPostUpdateSchema },
    },
    async (request) =>
      updatePost(db, currentWorldId(request), request.params.id, actorOf(request), request.body),
  );

  app.delete(
    '/party-board/posts/:id',
    { onRequest: writes, config: limits.boardPost, schema: { params: boardPostParamsSchema } },
    async (request, reply) => {
      await deletePost(db, currentWorldId(request), request.params.id, actorOf(request));
      return reply.status(204).send();
    },
  );
};
