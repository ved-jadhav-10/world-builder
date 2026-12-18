import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  libraryCopySchema,
  libraryCreateSchema,
  libraryItemListQuerySchema,
  libraryItemParamsSchema,
  libraryItemUpdateSchema,
  libraryMemberAddSchema,
  libraryMemberParamsSchema,
  libraryMemberUpdateSchema,
  libraryParamsSchema,
  libraryPlanQuerySchema,
  librarySaveSchema,
  libraryUpdateSchema,
} from '@atlas/shared';
import { db } from '../../db/client';
import { forbidden } from '../../errors';
import { limits } from '../../lib/rate-limits';
import {
  currentAudience,
  currentUser,
  currentWorldId,
  requireRole,
  requireSession,
} from '../../plugins/auth-guard';
import { copyIntoWorld, planCopy, type CopyViewer } from './into-world';
import { saveToLibrary } from './save';
import {
  addMember,
  createSharedLibrary,
  deleteItem,
  deleteLibrary,
  getItem,
  listItems,
  listLibraries,
  listMembers,
  listPeople,
  previewLibraryHandOver,
  removeMember,
  renameLibrary,
  updateItem,
  updateMember,
} from './service';
import type { FastifyRequest } from 'fastify';

/**
 * /api/library: a person's libraries, outside any world. Every route needs a session and answers
 * only about libraries the person is in; a library they are not in does not exist for them.
 */
export const libraryRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', requireSession);

  app.get('/', async (request) => listLibraries(db, currentUser(request).id));

  app.post(
    '/',
    { config: limits.libraryMembers, schema: { body: libraryCreateSchema } },
    async (request, reply) =>
      reply
        .status(201)
        .send(await createSharedLibrary(db, currentUser(request).id, request.body.name)),
  );

  // What deleting the account would do to the shared libraries this person owns.
  app.get('/deletion-preview', async (request) =>
    previewLibraryHandOver(db, currentUser(request).id),
  );

  // People the person shares a world with: the ones a library can be shared with.
  app.get('/people', async (request) => listPeople(db, currentUser(request).id));

  app.patch(
    '/:libraryId',
    {
      config: limits.libraryMembers,
      schema: { params: libraryParamsSchema, body: libraryUpdateSchema },
    },
    async (request) =>
      renameLibrary(db, currentUser(request).id, request.params.libraryId, request.body.name),
  );

  app.delete(
    '/:libraryId',
    { config: limits.libraryMembers, schema: { params: libraryParamsSchema } },
    async (request, reply) => {
      await deleteLibrary(db, currentUser(request).id, request.params.libraryId);
      return reply.status(204).send();
    },
  );

  app.get('/:libraryId/members', { schema: { params: libraryParamsSchema } }, async (request) =>
    listMembers(db, currentUser(request).id, request.params.libraryId),
  );

  app.post(
    '/:libraryId/members',
    {
      config: limits.libraryMembers,
      schema: { params: libraryParamsSchema, body: libraryMemberAddSchema },
    },
    async (request, reply) =>
      reply
        .status(201)
        .send(await addMember(db, currentUser(request).id, request.params.libraryId, request.body)),
  );

  app.patch(
    '/:libraryId/members/:userId',
    {
      config: limits.libraryMembers,
      schema: { params: libraryMemberParamsSchema, body: libraryMemberUpdateSchema },
    },
    async (request) =>
      updateMember(
        db,
        currentUser(request).id,
        request.params.libraryId,
        request.params.userId,
        request.body.role,
      ),
  );

  // The owner removes someone; a member leaves by removing themselves.
  app.delete(
    '/:libraryId/members/:userId',
    { config: limits.libraryMembers, schema: { params: libraryMemberParamsSchema } },
    async (request, reply) => {
      await removeMember(
        db,
        currentUser(request).id,
        request.params.libraryId,
        request.params.userId,
      );
      return reply.status(204).send();
    },
  );

  app.get(
    '/:libraryId/items',
    { schema: { params: libraryParamsSchema, querystring: libraryItemListQuerySchema } },
    async (request) =>
      listItems(db, currentUser(request).id, request.params.libraryId, request.query),
  );

  app.get(
    '/:libraryId/items/:itemId',
    { schema: { params: libraryItemParamsSchema } },
    async (request) =>
      getItem(db, currentUser(request).id, request.params.libraryId, request.params.itemId),
  );

  app.patch(
    '/:libraryId/items/:itemId',
    {
      config: limits.libraryWrite,
      schema: { params: libraryItemParamsSchema, body: libraryItemUpdateSchema },
    },
    async (request) =>
      updateItem(
        db,
        currentUser(request).id,
        request.params.libraryId,
        request.params.itemId,
        request.body,
      ),
  );

  app.delete(
    '/:libraryId/items/:itemId',
    { config: limits.libraryWrite, schema: { params: libraryItemParamsSchema } },
    async (request, reply) => {
      await deleteItem(
        db,
        currentUser(request).id,
        request.params.libraryId,
        request.params.itemId,
      );
      return reply.status(204).send();
    },
  );
};

function copyViewer(request: FastifyRequest): CopyViewer {
  if (!request.world) throw forbidden();
  return {
    userId: currentUser(request).id,
    worldId: currentWorldId(request),
    audience: currentAudience(request),
    previewing: request.world.previewing,
  };
}

/**
 * /api/worlds/:worldId/library: saving a world's things into a library, and copying library items
 * into the world. Saving is open to every member (through their own audience, see save.ts) but
 * never from a "view as" preview; copying in is for the owner and co-GMs only.
 */
export const worldLibraryRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/library/save',
    {
      // requireRole('player') lets every member in and refuses a preview, which changes nothing.
      onRequest: requireRole('player'),
      // Saving changes the person's library, not the world: nobody in the world is told.
      config: { ...limits.libraryWrite, noActivity: true },
      schema: { body: librarySaveSchema },
    },
    async (request, reply) => {
      const user = currentUser(request);
      const world = request.world!;
      return reply.status(201).send(
        await saveToLibrary(
          db,
          {
            userId: user.id,
            worldId: world.id,
            role: world.role,
            audience: world.audience,
            previewing: world.previewing,
          },
          request.body,
        ),
      );
    },
  );

  app.get(
    '/library/plan',
    { onRequest: requireRole('editor'), schema: { querystring: libraryPlanQuerySchema } },
    async (request) =>
      planCopy(db, copyViewer(request), request.query.libraryId, request.query.itemId),
  );

  app.post(
    '/library/copy',
    {
      onRequest: requireRole('editor'),
      config: limits.libraryWrite,
      schema: { body: libraryCopySchema },
    },
    async (request, reply) =>
      reply.status(201).send(await copyIntoWorld(db, copyViewer(request), request.body)),
  );
};
