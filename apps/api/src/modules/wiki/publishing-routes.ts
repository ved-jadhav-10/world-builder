import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  discoverQuerySchema,
  wikiFollowInputSchema,
  wikiUnsubscribeSchema,
  wikiUpdatesQuerySchema,
} from '@atlas/shared';
import { db } from '../../db/client';
import { limits } from '../../lib/rate-limits';
import { currentUser, requireSession } from '../../plugins/auth-guard';
import { discoverWorlds } from './discover';
import {
  countWikiUnread,
  listWikiUpdates,
  markWikiUpdatesSeen,
  setFollowEmail,
  unfollowWiki,
  unsubscribeByToken,
} from './follow';

const slugParams = z.object({ slug: z.string().min(1).max(200) });

/**
 * The parts of wiki publishing that are not under one wiki's address, mounted at /api:
 * the public discover list, a signed-in person's notifications about the wikis they follow, and
 * the emailed summary's unsubscribe link (which needs no sign-in, only its signed token).
 */
export const wikiPublishingRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/discover',
    { config: limits.wikiRead, schema: { querystring: discoverQuerySchema } },
    async (request, reply) => {
      void reply
        .header('x-robots-tag', 'noai, noimageai')
        .header('cache-control', 'public, max-age=60');
      return discoverWorlds(db, request.query);
    },
  );

  app.post(
    '/wiki-follows/unsubscribe',
    { config: limits.wikiFollow, schema: { body: wikiUnsubscribeSchema } },
    async (request) => unsubscribeByToken(db, request.body.token, request.body.unfollow),
  );

  const signedInRoutes: FastifyPluginAsyncZod = async (signedIn) => {
    signedIn.addHook('onRequest', requireSession);

    signedIn.get(
      '/me/wiki-updates',
      { schema: { querystring: wikiUpdatesQuerySchema } },
      async (request) => listWikiUpdates(db, currentUser(request).id, request.query.limit),
    );

    signedIn.get('/me/wiki-updates/unread-count', async (request) => ({
      count: await countWikiUnread(db, currentUser(request).id),
    }));

    signedIn.post('/me/wiki-updates/read-all', async (request, reply) => {
      await markWikiUpdatesSeen(db, currentUser(request).id);
      return reply.status(204).send();
    });

    signedIn.patch(
      '/me/wiki-follows/:slug',
      {
        config: limits.wikiFollow,
        schema: { params: slugParams, body: wikiFollowInputSchema.required() },
      },
      async (request, reply) => {
        await setFollowEmail(
          db,
          request.params.slug,
          currentUser(request).id,
          request.body.emailDigest,
        );
        return reply.status(204).send();
      },
    );

    signedIn.delete(
      '/me/wiki-follows/:slug',
      { config: limits.wikiFollow, schema: { params: slugParams } },
      async (request, reply) => {
        await unfollowWiki(db, request.params.slug, currentUser(request).id);
        return reply.status(204).send();
      },
    );
  };
  await app.register(signedInRoutes);
};
