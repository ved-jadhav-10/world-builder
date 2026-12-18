import type { FastifyReply, FastifyRequest } from 'fastify';
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  idSchema,
  wikiFollowInputSchema,
  wikiProgressSchema,
  wikiSaveProgressSchema,
  wikiPagePasswordSchema,
  wikiSettingsSchema,
  wikiStatsQuerySchema,
  wikiUnlockSchema,
  wikiViewSchema,
  type WikiLocked,
} from '@atlas/shared';
import { auth } from '../../auth';
import { db } from '../../db/client';
import type { worlds } from '../../db/schema';
import { env } from '../../env';
import { forbidden, unauthorized } from '../../errors';
import { limits } from '../../lib/rate-limits';
import { currentWorldId, requireRole } from '../../plugins/auth-guard';
import { readTile, readThumbnail } from '../atlas/service';
import { readImage } from '../gallery/service';
import { countWikiView, wikiStats, wikiViewBuffer } from './analytics';
import { followState, followWiki } from './follow';
import { getPageLock, setPageLock, unlockPage } from './page-locks';
import {
  addPagePass,
  checkWikiPassword,
  getSavedProgress,
  getWikiSettings,
  saveProgress,
  signWikiPass,
  updateWikiSettings,
  wikiEntry,
  wikiHome,
  wikiImageWorld,
  wikiPassSeconds,
  wikiPassValid,
  wikiTimeline,
  wikiWorld,
} from './service';
import { wikiConnections } from './graph';
import { wikiMapView, wikiMaps } from './maps';

type WorldRow = typeof worlds.$inferSelect;

/** World settings › Reader wiki, for the owner and co-GMs. Lives under /api/worlds/:worldId. */
export const wikiSettingsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/wiki-settings', { onRequest: requireRole('editor') }, async (request) =>
    getWikiSettings(db, currentWorldId(request)),
  );

  app.patch(
    '/wiki-settings',
    { onRequest: requireRole('editor'), schema: { body: wikiSettingsSchema } },
    async (request) => {
      if (
        (request.body.enabled || request.body.listed || request.body.searchEngines) &&
        !env.publicWikis
      ) {
        throw forbidden('Public wikis are switched off on this server');
      }
      return updateWikiSettings(db, currentWorldId(request), request.body);
    },
  );

  // A password on one page of the wiki, set from the entry (beta readers need it to read the page).
  // Only whether there is one is ever sent back.
  const entryParams = z.object({ id: idSchema });
  app.get(
    '/entities/:id/wiki-password',
    { onRequest: requireRole('editor'), schema: { params: entryParams } },
    async (request) => getPageLock(db, currentWorldId(request), request.params.id),
  );
  app.put(
    '/entities/:id/wiki-password',
    {
      onRequest: requireRole('editor'),
      schema: { params: entryParams, body: wikiPagePasswordSchema },
    },
    async (request) =>
      setPageLock(db, currentWorldId(request), request.params.id, request.body.password),
  );

  // World settings › Reader wiki › Readers. Counts only, never anything about a reader.
  app.get(
    '/wiki-stats',
    { onRequest: requireRole('editor'), schema: { querystring: wikiStatsQuerySchema } },
    async (request) => wikiStats(db, currentWorldId(request), request.query.days),
  );
};

const slugParams = z.object({ slug: z.string().min(1).max(200) });
const mapParams = slugParams.extend({ mapId: idSchema });
const tileParams = mapParams.extend({
  z: z.coerce.number().int().min(0).max(32),
  x: z.coerce.number().int().min(0).max(1_000_000),
  y: z.coerce.number().int().min(0).max(1_000_000),
});
const progressQuery = z.object({ chapter: wikiProgressSchema });

/** The signed-in person asking, if any: the wiki itself needs no account. */
async function readerId(request: FastifyRequest): Promise<string | null> {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
  return session?.user.id ?? null;
}

const cookieName = (world: WorldRow) => `wiki_${world.id}`;
/** One cookie holds the passes for every page of this wiki that has its own password. */
const pageCookieName = (world: WorldRow) => `wikip_${world.id}`;
const pagePass = (request: FastifyRequest, world: WorldRow) =>
  readCookie(request, pageCookieName(world));

function readCookie(request: FastifyRequest, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/**
 * Finds the wiki and, when it has a password, checks the visitor's pass. A locked wiki answers
 * 401 with only the world's name, so the page can ask for the password.
 */
async function openWiki(request: FastifyRequest, reply: FastifyReply, slug: string) {
  const world = await wikiWorld(db, slug);
  // Ask crawlers that train or answer from AI models to stay out, and never cache a reader's view.
  void reply.header('x-robots-tag', 'noai, noimageai').header('cache-control', 'private, no-store');
  if (world.wikiPasswordHash && !wikiPassValid(world, readCookie(request, cookieName(world)))) {
    const locked: WikiLocked = { locked: true, world: { name: world.name } };
    void reply.status(401).send(locked);
    return null;
  }
  return world;
}

/**
 * How long a browser may keep a map picture. A map can be made private or fogged at any time, so
 * nothing is kept for long; a fogged picture changes as areas are revealed, so it is not kept.
 */
const mapCache = (world: WorldRow, fogged: boolean) =>
  fogged
    ? 'private, no-cache'
    : world.wikiPasswordHash
      ? 'private, max-age=3600'
      : 'public, max-age=3600';

/** The public reader wiki. No session: anyone with the address (and the password, if set). */
export const wikiRoutes: FastifyPluginAsyncZod = async (app) => {
  // Page views are counted in memory and written every few seconds; stopping writes what is left.
  wikiViewBuffer.start();
  app.addHook('onClose', async () => wikiViewBuffer.stop());

  app.get(
    '/:slug',
    { config: limits.wikiRead, schema: { params: slugParams, querystring: progressQuery } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      return {
        ...(await wikiHome(db, world, request.query.chapter, pagePass(request, world))),
        reportTo: env.ABUSE_EMAIL ?? null,
      };
    },
  );

  app.get(
    '/:slug/entries/:id',
    {
      config: limits.wikiRead,
      schema: { params: slugParams.extend({ id: idSchema }), querystring: progressQuery },
    },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      return wikiEntry(
        db,
        world,
        request.params.id,
        request.query.chapter,
        pagePass(request, world),
      );
    },
  );

  app.get(
    '/:slug/timeline',
    { config: limits.wikiRead, schema: { params: slugParams, querystring: progressQuery } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      return wikiTimeline(db, world, request.query.chapter, pagePass(request, world));
    },
  );

  app.get(
    '/:slug/graph',
    { config: limits.wikiRead, schema: { params: slugParams, querystring: progressQuery } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      return wikiConnections(db, world, request.query.chapter);
    },
  );

  app.get(
    '/:slug/maps',
    { config: limits.wikiRead, schema: { params: slugParams, querystring: progressQuery } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      return wikiMaps(db, world, request.query.chapter);
    },
  );

  app.get(
    '/:slug/maps/:mapId',
    { config: limits.wikiRead, schema: { params: mapParams, querystring: progressQuery } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      return wikiMapView(db, world, request.params.mapId, request.query.chapter);
    },
  );

  // Tiles are the atlas module's own, for the public audience: a map that is not public is a 404
  // and fog of war is painted over what has not been revealed, exactly as in the app.
  app.get(
    '/:slug/maps/:mapId/tiles/:z/:x/:y',
    { config: limits.wikiTile, schema: { params: tileParams } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      const { mapId, z, x, y } = request.params;
      const tile = await readTile(db, world.id, mapId, z, x, y, 'public');
      return reply
        .header('content-type', 'image/webp')
        .header('cache-control', mapCache(world, tile.fogged))
        .send(tile.data);
    },
  );

  app.get(
    '/:slug/maps/:mapId/thumbnail',
    { config: limits.wikiTile, schema: { params: mapParams } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      const image = await readThumbnail(db, world.id, request.params.mapId, 'public');
      return reply
        .header('content-type', 'image/webp')
        .header('cache-control', mapCache(world, true))
        .send(image);
    },
  );

  // A page of the wiki says it was shown. Nothing is stored about the reader; see analytics.ts.
  // It always answers 204 (even when the visit is not counted), so the answer tells nothing.
  app.post(
    '/:slug/view',
    { config: limits.wikiView, schema: { params: slugParams, body: wikiViewSchema } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      await countWikiView(db, world, request.body, {
        ip: request.ip,
        userAgent: request.headers['user-agent'],
        userId: await readerId(request),
        optedOut: request.headers.dnt === '1' || request.headers['sec-gpc'] === '1',
      });
      return reply.status(204).send();
    },
  );

  // Following the wiki, for a signed-in person who is not in the world. Unfollowing, and the
  // emailed summary's switch, are under /api/me/wiki-follows so they work at any time.
  app.get(
    '/:slug/follow',
    { config: limits.wikiRead, schema: { params: slugParams } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      return followState(db, world, await readerId(request));
    },
  );

  app.put(
    '/:slug/follow',
    { config: limits.wikiFollow, schema: { params: slugParams, body: wikiFollowInputSchema } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      const userId = await readerId(request);
      if (!userId) throw unauthorized();
      return followWiki(db, world, userId, request.body);
    },
  );

  // A signed-in reader's saved place, for any device. The wiki needs no account: signed out, the
  // answer is "not signed in" and the page keeps the place on the device as before. Anyone with an
  // account may save one (a reader need not be a member of the world), and it is only ever theirs.
  app.get(
    '/:slug/progress',
    { config: limits.wikiRead, schema: { params: slugParams } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      return getSavedProgress(db, world, await readerId(request));
    },
  );

  app.put(
    '/:slug/progress',
    { config: limits.wikiRead, schema: { params: slugParams, body: wikiSaveProgressSchema } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      const userId = await readerId(request);
      if (!userId) throw unauthorized();
      return saveProgress(db, world, userId, request.body.chapter);
    },
  );

  app.post(
    '/:slug/unlock',
    { config: limits.wikiUnlock, schema: { params: slugParams, body: wikiUnlockSchema } },
    async (request, reply) => {
      const world = await wikiWorld(db, request.params.slug);
      if (!world.wikiPasswordHash) return { ok: true };
      if (!(await checkWikiPassword(request.body.password, world.wikiPasswordHash))) {
        throw forbidden('That is not the password');
      }
      const secure = env.isProduction ? '; Secure' : '';
      void reply.header(
        'set-cookie',
        `${cookieName(world)}=${signWikiPass(world)}; Path=/api/wiki; Max-Age=${wikiPassSeconds}; HttpOnly; SameSite=Lax${secure}`,
      );
      return { ok: true };
    },
  );

  // The password of one page, for a reader who already has the wiki open. The pass joins the
  // others in one cookie and works for that page alone. Counted as an attempt, right or wrong.
  app.post(
    '/:slug/entries/:id/unlock',
    {
      config: limits.wikiUnlock,
      schema: { params: slugParams.extend({ id: idSchema }), body: wikiUnlockSchema },
    },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      const pass = await unlockPage(db, world, request.params.id, request.body.password);
      if (pass) {
        const secure = env.isProduction ? '; Secure' : '';
        const value = addPagePass(pagePass(request, world), request.params.id, pass);
        void reply.header(
          'set-cookie',
          `${pageCookieName(world)}=${value}; Path=/api/wiki; Max-Age=${wikiPassSeconds}; HttpOnly; SameSite=Lax${secure}`,
        );
      }
      return { ok: true };
    },
  );

  for (const [path, which] of [
    ['file', 'full'],
    ['thumbnail', 'thumb'],
  ] as const) {
    app.get(
      `/:slug/images/:id/${path}`,
      { config: limits.wikiRead, schema: { params: slugParams.extend({ id: idSchema }) } },
      async (request, reply) => {
        const world = await openWiki(request, reply, request.params.slug);
        if (!world) return reply;
        await wikiImageWorld(db, world, request.params.id, pagePass(request, world));
        const file = await readImage(db, world.id, request.params.id, which, 'public');
        return reply
          .header('content-type', 'image/webp')
          .header(
            'cache-control',
            world.wikiPasswordHash ? 'private, max-age=3600' : 'public, max-age=3600',
          )
          .send(file);
      },
    );
  }
};
