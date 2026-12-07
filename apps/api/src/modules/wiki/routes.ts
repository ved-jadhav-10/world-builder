import type { FastifyReply, FastifyRequest } from 'fastify';
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  idSchema,
  wikiProgressSchema,
  wikiSaveProgressSchema,
  wikiSettingsSchema,
  wikiUnlockSchema,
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
import {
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
      if (request.body.enabled && !env.publicWikis) {
        throw forbidden('Public wikis are switched off on this server');
      }
      return updateWikiSettings(db, currentWorldId(request), request.body);
    },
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
  app.get(
    '/:slug',
    { config: limits.wikiRead, schema: { params: slugParams, querystring: progressQuery } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      return {
        ...(await wikiHome(db, world, request.query.chapter)),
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
      return wikiEntry(db, world, request.params.id, request.query.chapter);
    },
  );

  app.get(
    '/:slug/timeline',
    { config: limits.wikiRead, schema: { params: slugParams, querystring: progressQuery } },
    async (request, reply) => {
      const world = await openWiki(request, reply, request.params.slug);
      if (!world) return reply;
      return wikiTimeline(db, world, request.query.chapter);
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
        await wikiImageWorld(db, world, request.params.id);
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
