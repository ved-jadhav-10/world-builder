import { resolve } from 'node:path';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyServerOptions } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type FastifyPluginAsyncZod,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { env } from './env';
import { errorHandler, HttpError } from './errors';
import { activityRoutes } from './modules/activity/routes';
import { atlasRoutes } from './modules/atlas/routes';
import { calendarRoutes } from './modules/calendar/routes';
import { continuityRoutes } from './modules/continuity/routes';
import { revisionRoutes } from './modules/revisions/routes';
import { eventRoutes } from './modules/events/routes';
import { handoutRoutes } from './modules/handouts/routes';
import { wikiRoutes, wikiSettingsRoutes } from './modules/wiki/routes';
import { wikiPublishingRoutes } from './modules/wiki/publishing-routes';
import { wikiSeoRoutes } from './modules/wiki/seo-routes';
import { webhookRoutes } from './modules/webhooks/routes';
import { variableRoutes } from './modules/variables/routes';
import { systemPackRoutes } from './modules/system-pack/routes';
import { wordCheckRoutes } from './modules/word-check/routes';
import { commentRoutes } from './modules/comments/routes';
import { notificationRoutes } from './modules/notifications/routes';
import { journalRoutes } from './modules/journals/routes';
import { partyBoardRoutes } from './modules/party-board/routes';
import {
  scheduleFeedManageRoutes,
  scheduleFeedRoutes,
  scheduleRoutes,
} from './modules/schedule/routes';
import { templateRoutes } from './modules/templates/routes';
import { diplomacyRoutes } from './modules/diplomacy/routes';
import { todoRoutes } from './modules/todos/routes';
import { boardRoutes } from './modules/boards/routes';
import { writingRoutes } from './modules/writing/routes';
import { entityRoutes } from './modules/entities/routes';
import { entityTypeRoutes } from './modules/entity-types/routes';
import { exportRoutes } from './modules/export/routes';
import { galleryRoutes } from './modules/gallery/routes';
import { graphRoutes } from './modules/graph/routes';
import { gmScreenRoutes } from './modules/gm-screen/routes';
import { importRoutes } from './modules/import/routes';
import { invitationRoutes, inviteRoutes, memberRoutes } from './modules/members/routes';
import { accountRoutes } from './modules/account/routes';
import { manuscriptRoutes } from './modules/manuscript/routes';
import { plotRoutes } from './modules/plot/routes';
import { progressionRoutes } from './modules/progressions/routes';
import { questRoutes } from './modules/quests/routes';
import { relationshipRoutes } from './modules/relationships/routes';
import { sessionRoutes } from './modules/sessions/routes';
import { searchRoutes } from './modules/search/routes';
import { tableRoutes } from './modules/tables/routes';
import { tagRoutes } from './modules/tags/routes';
import { timelineRoutes } from './modules/timeline/routes';
import { worldCollectionRoutes, worldItemRoutes } from './modules/worlds/routes';
import { libraryRoutes, worldLibraryRoutes } from './modules/library/routes';
import {
  createChangeNotes,
  runWithChangeNotes,
  scopesToAnnounce,
  type ChangeNotes,
} from './lib/activity-scope';
import { publishActivityDebounced } from './lib/world-events';
import { requireSession, requireWorldMember } from './plugins/auth-guard';
import { authRoutes } from './plugins/auth-routes';
import { createCollab } from './modules/collab/collab';
import { adminRoutes, challengeRoutes } from './modules/challenges/routes';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** A write that changes nothing in the world (such as marking something read): no activity hint. */
    noActivity?: boolean;
  }
}

/** Everything under /api/worlds/:worldId requires a session and world membership. */
const worldScopedRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', requireSession);
  app.addHook('onRequest', requireWorldMember);
  // Any change made to a world may show in its activity feed, so open pages are told to ask
  // again (a hint with no content; see lib/world-events.ts). Failed requests changed nothing.
  // The hint goes only to the people who could see the change in their own feed: what a request
  // touched is noted while it runs (lib/activity-scope.ts), and a change that notes nothing is
  // GM-side, so players cannot tell from its timing that the GM did something hidden.
  const notesOf = new WeakMap<object, ChangeNotes>();
  app.addHook('onRequest', (request, _reply, done) => {
    const notes = createChangeNotes();
    notesOf.set(request, notes);
    runWithChangeNotes(notes, done);
  });
  app.addHook('onResponse', async (request, reply) => {
    if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS')
      return;
    if (reply.statusCode < 200 || reply.statusCode >= 300 || !request.world) return;
    if (request.routeOptions.config.noActivity) return;
    // People editing a scene or an entry live see a change made some other way (a restore, an
    // import) once it is committed; see modules/collab.
    void app.collab.afterWorldWrite(request.world.id).catch((error: unknown) => {
      request.log.warn({ err: error }, 'Could not update live documents');
    });
    for (const scope of scopesToAnnounce(notesOf.get(request))) {
      publishActivityDebounced(request.world.id, undefined, scope);
    }
  });
  await app.register(eventRoutes);
  await app.register(worldItemRoutes);
  await app.register(entityTypeRoutes);
  await app.register(entityRoutes);
  await app.register(relationshipRoutes);
  await app.register(tagRoutes);
  await app.register(searchRoutes);
  await app.register(exportRoutes);
  await app.register(manuscriptRoutes);
  await app.register(atlasRoutes);
  await app.register(calendarRoutes);
  await app.register(progressionRoutes);
  await app.register(timelineRoutes);
  await app.register(galleryRoutes);
  await app.register(questRoutes);
  await app.register(sessionRoutes);
  await app.register(continuityRoutes);
  await app.register(revisionRoutes);
  await app.register(writingRoutes);
  await app.register(handoutRoutes);
  await app.register(todoRoutes);
  await app.register(boardRoutes);
  await app.register(diplomacyRoutes);
  await app.register(templateRoutes);
  await app.register(commentRoutes);
  await app.register(notificationRoutes);
  await app.register(journalRoutes);
  await app.register(wordCheckRoutes);
  await app.register(plotRoutes);
  await app.register(graphRoutes);
  await app.register(gmScreenRoutes);
  await app.register(tableRoutes);
  await app.register(memberRoutes);
  await app.register(wikiSettingsRoutes);
  await app.register(importRoutes);
  await app.register(activityRoutes);
  await app.register(webhookRoutes);
  await app.register(variableRoutes);
  await app.register(systemPackRoutes);
  await app.register(partyBoardRoutes);
  await app.register(scheduleRoutes);
  await app.register(worldLibraryRoutes);
};

export async function buildApp(
  options: {
    logger?: FastifyServerOptions['logger'];
    /** Per-route request limits (lib/rate-limits.ts). Off while tests run, unless a test asks. */
    rateLimits?: boolean;
  } = {},
) {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: env.TRUST_PROXY,
  }).withTypeProvider<ZodTypeProvider>();

  // Opt-in per route through `config.rateLimit`; routes that don't ask are not counted.
  await app.register(rateLimit, {
    global: false,
    allowList: () => !(options.rateLimits ?? !env.isTest),
    keyGenerator: (request) => request.user?.id ?? request.ip,
    errorResponseBuilder: (_request, context) =>
      new HttpError(429, `Too many requests. Try again in ${context.after}.`),
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(errorHandler);
  // In production one process is the whole site: built pages are served from WEB_DIST, and any
  // address that is not a file or an API route gets the app, which does its own routing.
  const webDist = env.WEB_DIST ? resolve(env.WEB_DIST) : null;
  if (webDist) {
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      maxAge: '1h',
      // robots.txt is answered by wikiSeoRoutes, which adds the sitemap address to it.
      globIgnore: ['robots.txt'],
      // The service worker and the page that names the built files must be asked for every time,
      // or a new version of the app would not be noticed for an hour.
      setHeaders: (reply, path) => {
        if (/[\\/](?:sw\.js|index\.html)$/.test(path)) reply.header('cache-control', 'no-cache');
      },
    });
  }
  app.setNotFoundHandler((request, reply) => {
    if (webDist && request.method === 'GET' && !request.url.startsWith('/api/')) {
      return reply.header('cache-control', 'no-cache').sendFile('index.html');
    }
    return reply.status(404).send({ error: 'Not Found', message: 'Route not found' });
  });
  // Live co-editing of scene and entry text over a web socket at /api/collab.
  app.decorate('collab', createCollab(app));
  app.addHook('preClose', async () => app.collab.close());
  app.decorateRequest('user', null);
  app.decorateRequest('world', null);

  app.get('/api/health', async () => ({ ok: true }));
  await app.register(authRoutes);
  await app.register(inviteRoutes, { prefix: '/api/invites' });
  await app.register(invitationRoutes, { prefix: '/api/invitations' });
  await app.register(accountRoutes, { prefix: '/api/account' });
  // The reader wiki is the one part of the API that needs no account.
  await app.register(wikiRoutes, { prefix: '/api/wiki' });
  await app.register(wikiPublishingRoutes, { prefix: '/api' });
  await app.register(scheduleFeedManageRoutes, { prefix: '/api/schedule' });
  await app.register(scheduleFeedRoutes, { prefix: '/api/schedule-feed' });
  await app.register(libraryRoutes, { prefix: '/api/library' });
  await app.register(worldCollectionRoutes, { prefix: '/api/worlds' });
  await app.register(worldScopedRoutes, { prefix: '/api/worlds/:worldId' });
  // Wiki pages with their content in, for search engines, and the sitemaps (needs WEB_DIST for the pages).
  await app.register(wikiSeoRoutes, { webDist });
  // Writing prompts, challenges and the site administrator's routes (M110).
  await app.register(challengeRoutes, { prefix: '/api' });
  await app.register(adminRoutes, { prefix: '/api/admin' });

  return app;
}
