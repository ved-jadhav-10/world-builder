import { rm } from 'node:fs/promises';
import multipart from '@fastify/multipart';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  handoutCreateSchema,
  handoutListQuerySchema,
  handoutParamsSchema,
  handoutUpdateSchema,
  isRevealed,
  MAX_HANDOUT_BYTES,
  type Handout,
} from '@atlas/shared';
import { db } from '../../db/client';
import { noteVisibleChange } from '../../lib/activity-scope';
import { limits } from '../../lib/rate-limits';
import { publishWorldEvent } from '../../lib/world-events';
import { postHandoutShown } from '../webhooks/service';
import { receiveUpload } from '../../lib/upload';
import {
  currentAudience,
  currentUser,
  currentWorldId,
  requireRole,
} from '../../plugins/auth-guard';
import {
  createHandout,
  deleteHandout,
  getHandout,
  listHandouts,
  readHandoutImage,
  removeHandoutImage,
  setHandoutImage,
  updateHandout,
} from './service';

// A handout's picture changes only when its version does, and it is private to the world.
const CACHE = 'private, max-age=31536000, immutable';

/**
 * Tells open pages to ask for the handouts again. A change nobody but the GM can see (it was and
 * is hidden) is announced to GMs only. The activity feed hears of it from the world-wide hook,
 * which is told here who can see the handout, before and after.
 */
function announce(worldId: string, ...states: Handout[]) {
  noteVisibleChange(...states.map((state) => state.visibility));
  publishWorldEvent(worldId, 'handouts', {
    gmOnly: !states.some((state) => isRevealed(state.visibility)),
  });
}

export const handoutRoutes: FastifyPluginAsyncZod = async (app) => {
  await app.register(multipart, {
    limits: { fileSize: MAX_HANDOUT_BYTES, files: 1, fields: 4, parts: 6 },
  });
  const edit = { onRequest: requireRole('editor') };

  // Everyone in the world can ask; each audience is told only about what it may see.
  // Optionally only those tied to one entry, scene or map pin (see handoutListQuerySchema).
  app.get('/handouts', { schema: { querystring: handoutListQuerySchema } }, async (request) =>
    listHandouts(db, currentWorldId(request), currentAudience(request), request.query),
  );

  app.get('/handouts/:id', { schema: { params: handoutParamsSchema } }, async (request) =>
    getHandout(db, currentWorldId(request), request.params.id, currentAudience(request)),
  );

  app.post(
    '/handouts',
    { ...edit, schema: { body: handoutCreateSchema } },
    async (request, reply) => {
      const handout = await createHandout(
        db,
        currentWorldId(request),
        currentUser(request).id,
        request.body,
      );
      // Made already shown to players: the channel hears of it like any other reveal.
      if (handout.revealedAt) postHandoutShown(db, currentWorldId(request), handout.id);
      announce(currentWorldId(request), handout);
      return reply.status(201).send(handout);
    },
  );

  app.patch(
    '/handouts/:id',
    { ...edit, schema: { params: handoutParamsSchema, body: handoutUpdateSchema } },
    async (request) => {
      const worldId = currentWorldId(request);
      const previous = await getHandout(db, worldId, request.params.id);
      const before = previous.revealedAt;
      const handout = await updateHandout(
        db,
        worldId,
        request.params.id,
        request.body,
        currentUser(request).id,
      );
      announce(worldId, previous, handout);
      // A fresh reveal (hidden before, shown now) is what the channel is told about.
      if (handout.revealedAt && handout.revealedAt !== before) {
        postHandoutShown(db, worldId, handout.id);
      }
      return handout;
    },
  );

  app.delete(
    '/handouts/:id',
    { ...edit, schema: { params: handoutParamsSchema } },
    async (request, reply) => {
      const worldId = currentWorldId(request);
      const previous = await getHandout(db, worldId, request.params.id);
      await deleteHandout(db, worldId, request.params.id);
      announce(worldId, previous);
      return reply.status(204).send();
    },
  );

  app.post(
    '/handouts/:id/image',
    { ...edit, schema: { params: handoutParamsSchema }, config: limits.upload },
    async (request) => {
      const upload = await receiveUpload(request, MAX_HANDOUT_BYTES);
      try {
        const worldId = currentWorldId(request);
        const handout = await setHandoutImage(db, worldId, request.params.id, upload.imagePath);
        announce(worldId, handout);
        return handout;
      } finally {
        await rm(upload.imagePath, { force: true });
      }
    },
  );

  app.delete(
    '/handouts/:id/image',
    { ...edit, schema: { params: handoutParamsSchema } },
    async (request) => {
      const worldId = currentWorldId(request);
      const handout = await removeHandoutImage(db, worldId, request.params.id);
      announce(worldId, handout);
      return handout;
    },
  );

  for (const [path, which] of [
    ['image', 'full'],
    ['thumbnail', 'thumb'],
  ] as const) {
    app.get(
      `/handouts/:id/${path}`,
      { schema: { params: handoutParamsSchema } },
      async (request, reply) => {
        const file = await readHandoutImage(
          db,
          currentWorldId(request),
          request.params.id,
          which,
          currentAudience(request),
        );
        return reply.header('content-type', 'image/webp').header('cache-control', CACHE).send(file);
      },
    );
  }
};
