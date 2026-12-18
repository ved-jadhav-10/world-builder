import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { fromNodeHeaders } from 'better-auth/node';
import { z } from 'zod';
import {
  challengeAnswerSchema,
  challengeCreateSchema,
  challengeJoinSchema,
  challengeUpdateSchema,
  featuredInputSchema,
  promptInputSchema,
} from '@atlas/shared';
import { auth } from '../../auth';
import { db } from '../../db/client';
import { refusePreview, requireAdmin } from '../../lib/admin';
import { limits } from '../../lib/rate-limits';
import { currentUser, requireSession } from '../../plugins/auth-guard';
import {
  clearAnswer,
  createChallenge,
  createPrompt,
  deleteChallenge,
  deletePrompt,
  featureWorld,
  getChallenge,
  joinChallenge,
  leaveChallenge,
  listChallenges,
  listFeatured,
  myChallenges,
  promptsPayload,
  setAnswer,
  unfeatureWorld,
  updateChallenge,
} from './service';

const idParams = z.object({ id: z.uuid() });
const answerParams = z.object({ id: z.uuid(), promptId: z.uuid() });
const slugParams = z.object({ slug: z.string().min(1).max(200) });

/** The signed-in person asking, if any: prompts and challenges are readable without an account. */
async function viewerOf(request: FastifyRequest): Promise<string | null> {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
  return session?.user.id ?? null;
}

/**
 * Prompts and challenges, mounted at /api. Reading needs no account (what a challenge page may
 * name is decided in public-answers.ts); joining and answering need one, and refuse a GM's
 * "view as" preview like every other write.
 */
export const challengeRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/prompts', { config: limits.wikiRead }, async (_request, reply) => {
    void reply.header('cache-control', 'no-cache');
    return promptsPayload(db);
  });

  app.get('/challenges', { config: limits.wikiRead }, async (request, reply) => {
    // The list says whether the signed-in person joined, so it must not be shared between people.
    void reply
      .header('cache-control', 'private, no-cache')
      .header('x-robots-tag', 'noai, noimageai');
    return { items: await listChallenges(db, await viewerOf(request)) };
  });

  app.get(
    '/challenges/:id',
    { config: limits.wikiRead, schema: { params: idParams } },
    async (request, reply) => {
      void reply
        .header('cache-control', 'private, no-cache')
        .header('x-robots-tag', 'noai, noimageai');
      return getChallenge(db, request.params.id, await viewerOf(request));
    },
  );

  const signedIn: FastifyPluginAsyncZod = async (scope) => {
    scope.addHook('onRequest', requireSession);

    scope.get('/me/challenges', async (request) => ({
      items: await myChallenges(db, currentUser(request).id),
    }));

    scope.post(
      '/challenges/:id/join',
      {
        config: limits.challengeWrite,
        onRequest: refusePreview,
        schema: { params: idParams, body: challengeJoinSchema },
      },
      async (request, reply) => {
        await joinChallenge(db, request.params.id, currentUser(request).id, request.body.worldId);
        return reply.status(204).send();
      },
    );

    scope.delete(
      '/challenges/:id/join',
      { config: limits.challengeWrite, onRequest: refusePreview, schema: { params: idParams } },
      async (request, reply) => {
        await leaveChallenge(db, request.params.id, currentUser(request).id);
        return reply.status(204).send();
      },
    );

    scope.put(
      '/challenges/:id/answers/:promptId',
      {
        config: limits.challengeWrite,
        onRequest: refusePreview,
        schema: { params: answerParams, body: challengeAnswerSchema },
      },
      async (request, reply) => {
        await setAnswer(
          db,
          request.params.id,
          request.params.promptId,
          currentUser(request).id,
          request.body.entityId,
        );
        return reply.status(204).send();
      },
    );

    scope.delete(
      '/challenges/:id/answers/:promptId',
      {
        config: limits.challengeWrite,
        onRequest: refusePreview,
        schema: { params: answerParams },
      },
      async (request, reply) => {
        await clearAnswer(db, request.params.id, request.params.promptId, currentUser(request).id);
        return reply.status(204).send();
      },
    );
  };
  await app.register(signedIn);
};

/**
 * Administrator routes, mounted at /api/admin. Everyone who is not an administrator, signed in or
 * not, gets "not found", so the routes cannot be found by trying them. Writes refuse a preview.
 */
export const adminRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', requireAdmin);
  app.addHook('onRequest', async (request) => {
    if (request.method !== 'GET') await refusePreview(request);
  });

  app.get('/featured-worlds', async () => ({ items: await listFeatured(db) }));

  app.put(
    '/featured-worlds/:slug',
    { config: limits.adminWrite, schema: { params: slugParams, body: featuredInputSchema } },
    async (request, reply) => {
      await featureWorld(db, request.params.slug, request.body.note, currentUser(request).id);
      return reply.status(204).send();
    },
  );

  app.delete(
    '/featured-worlds/:slug',
    { config: limits.adminWrite, schema: { params: slugParams } },
    async (request, reply) => {
      await unfeatureWorld(db, request.params.slug);
      return reply.status(204).send();
    },
  );

  app.post(
    '/prompts',
    { config: limits.adminWrite, schema: { body: promptInputSchema } },
    async (request, reply) => {
      const prompt = await createPrompt(db, request.body, currentUser(request).id);
      return reply.status(201).send(prompt);
    },
  );

  app.delete(
    '/prompts/:id',
    { config: limits.adminWrite, schema: { params: idParams } },
    async (request, reply) => {
      await deletePrompt(db, request.params.id);
      return reply.status(204).send();
    },
  );

  app.post(
    '/challenges',
    { config: limits.adminWrite, schema: { body: challengeCreateSchema } },
    async (request, reply) => {
      const created = await createChallenge(db, request.body, currentUser(request).id);
      return reply.status(201).send(created);
    },
  );

  app.patch(
    '/challenges/:id',
    { config: limits.adminWrite, schema: { params: idParams, body: challengeUpdateSchema } },
    async (request) => updateChallenge(db, request.params.id, request.body),
  );

  app.delete(
    '/challenges/:id',
    { config: limits.adminWrite, schema: { params: idParams } },
    async (request, reply) => {
      await deleteChallenge(db, request.params.id);
      return reply.status(204).send();
    },
  );
};
