import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import {
  boardCommentCreateSchema,
  commentCreateSchema,
  commentInboxQuerySchema,
  commentParamsSchema,
  commentUpdateSchema,
  worldItemParamsSchema,
} from '@atlas/shared';
import { db } from '../../db/client';
import { forbidden } from '../../errors';
import {
  currentAudience,
  currentUser,
  currentWorldId,
  requireRole,
} from '../../plugins/auth-guard';
import {
  createComment,
  deleteComment,
  listComments,
  listInbox,
  listMentionable,
  updateComment,
  type Actor,
  type Subject,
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
 * Comments on entries and scenes are for the people working on the world: the owner, co-GMs and
 * commenters. Players and readers never see them, and neither does a GM previewing as one of them
 * (the role guard refuses previews). What a commenter can comment on is limited to what readers
 * can see.
 *
 * Comments on a board (M106) are for whoever can see the board: the GM side, and players when the
 * board is shared. A pin on an item hidden from players keeps the thread GM-only. Reading works in
 * a "view as" preview (as that audience); writing never does.
 */
export const commentRoutes: FastifyPluginAsyncZod = async (app) => {
  const team = { onRequest: requireRole('commenter') };

  const mount = (prefix: string, kind: Subject['kind']) => {
    const subject = (id: string): Subject => ({ kind, id });

    app.get(
      `${prefix}/:id/comments`,
      { ...team, schema: { params: worldItemParamsSchema } },
      async (request) =>
        listComments(
          db,
          currentWorldId(request),
          subject(request.params.id),
          currentAudience(request),
        ),
    );

    // Who can be mentioned here: members who comment and can see this page. Names only.
    app.get(
      `${prefix}/:id/comment-people`,
      { ...team, schema: { params: worldItemParamsSchema } },
      async (request) =>
        listMentionable(
          db,
          currentWorldId(request),
          subject(request.params.id),
          currentAudience(request),
        ),
    );

    app.post(
      `${prefix}/:id/comments`,
      { ...team, schema: { params: worldItemParamsSchema, body: commentCreateSchema } },
      async (request, reply) => {
        const created = await createComment(
          db,
          currentWorldId(request),
          subject(request.params.id),
          actorOf(request),
          request.body,
        );
        return reply.status(201).send(created);
      },
    );
  };
  mount('/entities', 'entity');
  mount('/manuscript/scenes', 'scene');

  // Boards: any member, though the board itself decides who may see it (others get a 404).
  const member = { onRequest: requireRole('player') };
  const board = (id: string): Subject => ({ kind: 'board', id });

  app.get('/boards/:id/comments', { schema: { params: worldItemParamsSchema } }, async (request) =>
    listComments(db, currentWorldId(request), board(request.params.id), currentAudience(request)),
  );

  app.get(
    '/boards/:id/comment-people',
    { schema: { params: worldItemParamsSchema } },
    async (request) =>
      listMentionable(
        db,
        currentWorldId(request),
        board(request.params.id),
        currentAudience(request),
      ),
  );

  app.post(
    '/boards/:id/comments',
    { ...member, schema: { params: worldItemParamsSchema, body: boardCommentCreateSchema } },
    async (request, reply) => {
      const created = await createComment(
        db,
        currentWorldId(request),
        board(request.params.id),
        actorOf(request),
        request.body,
      );
      return reply.status(201).send(created);
    },
  );

  app.get(
    '/comments',
    { ...team, schema: { querystring: commentInboxQuerySchema } },
    async (request) =>
      listInbox(db, currentWorldId(request), currentAudience(request), request.query.status, {
        limit: request.query.limit,
        offset: request.query.offset,
      }),
  );

  app.patch(
    '/comments/:id',
    // Players may change their own comments on a board; the service refuses them the rest.
    {
      onRequest: requireRole('player'),
      schema: { params: commentParamsSchema, body: commentUpdateSchema },
    },
    async (request) =>
      updateComment(db, currentWorldId(request), request.params.id, actorOf(request), request.body),
  );

  app.delete(
    '/comments/:id',
    { onRequest: requireRole('player'), schema: { params: commentParamsSchema } },
    async (request, reply) => {
      await deleteComment(db, currentWorldId(request), request.params.id, actorOf(request));
      return reply.status(204).send();
    },
  );
};
