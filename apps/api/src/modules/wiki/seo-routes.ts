import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { db } from '../../db/client';
import { env } from '../../env';
import { limits } from '../../lib/rate-limits';
import {
  etagOf,
  searchableWiki,
  seoPageFor,
  siteOrigin,
  sitemapIndex,
  withNoindex,
  withPage,
  wikiSitemap,
} from './seo';

/*
 * The wiki for search engines, over HTTP (see seo.ts for what goes in a page). The addresses of the
 * wiki's own pages answer with the built app's index.html carrying the page's content, instead of
 * the bare page the not-found fallback sends. Pages are kept for a minute by browsers and shared
 * caches and carry a content tag, so an unchanged page costs a "not modified" answer; a wiki that
 * is turned off or made private is gone from them within that minute.
 */

const slugParams = z.object({ slug: z.string().min(1).max(200) });
const restParams = slugParams.extend({ '*': z.string().max(500) });

const PAGE_CACHE = 'public, max-age=60';
const AI_CRAWLERS = 'noai, noimageai';

export const wikiSeoRoutes: FastifyPluginAsyncZod<{ webDist: string | null }> = async (
  app,
  { webDist },
) => {
  /** Answers a sitemap (or its index), kept for an hour, with a content tag. */
  const sendXml = (request: FastifyRequest, reply: FastifyReply, xml: string) => {
    const etag = etagOf(xml);
    void reply
      .header('x-robots-tag', AI_CRAWLERS)
      .header('cache-control', 'public, max-age=3600')
      .header('etag', etag);
    if (request.headers['if-none-match'] === etag) return reply.status(304).send();
    return reply.type('application/xml; charset=utf-8').send(xml);
  };

  app.get('/sitemap.xml', { config: limits.wikiRead }, async (request, reply) =>
    sendXml(request, reply, await sitemapIndex(db)),
  );

  app.get(
    '/wiki/:slug/sitemap.xml',
    { config: limits.wikiRead, schema: { params: slugParams } },
    async (request, reply) => {
      const world = await searchableWiki(db, request.params.slug);
      if (!world) {
        return reply.status(404).send({ error: 'Not Found', message: 'Route not found' });
      }
      return sendXml(request, reply, await wikiSitemap(db, world));
    },
  );

  if (!webDist) return;
  const dist = webDist;

  // The file in the built app lists who may not read the wiki; this adds where the sitemaps are.
  app.get('/robots.txt', async (_request, reply) => {
    const fixed = await readFile(join(dist, 'robots.txt'), 'utf8').catch(() => '');
    const sitemap = env.publicWikis ? `\nSitemap: ${siteOrigin()}/sitemap.xml\n` : '';
    return reply
      .header('cache-control', 'public, max-age=3600')
      .type('text/plain; charset=utf-8')
      .send(`${fixed.trimEnd()}\n${sitemap}`);
  });

  async function sendPage(
    request: FastifyRequest,
    reply: FastifyReply,
    slug: string,
    rest: string,
  ) {
    const template = await readFile(join(dist, 'index.html'), 'utf8').catch(() => null);
    if (template === null) return reply.callNotFound();
    void reply.header('x-robots-tag', AI_CRAWLERS).type('text/html; charset=utf-8');
    const world = await searchableWiki(db, slug);
    const page = world ? await seoPageFor(db, world, rest) : null;
    const html = world && page && page !== 'missing' ? withPage(template, page, world.name) : null;
    if (!world || html === null) {
      // Not for search engines, not a page of the wiki, or not a page this reader can see: the
      // app alone, told not to be indexed, so nothing of the world is in it. Never kept.
      void reply.header('cache-control', 'no-cache');
      if (page === 'missing') void reply.status(404);
      return reply.send(withNoindex(template));
    }
    const etag = etagOf(html);
    void reply.header('cache-control', PAGE_CACHE).header('etag', etag);
    if (request.headers['if-none-match'] === etag) return reply.status(304).send();
    return reply.send(html);
  }

  app.get(
    '/wiki/:slug',
    { config: limits.wikiRead, schema: { params: slugParams } },
    async (request, reply) => sendPage(request, reply, request.params.slug, ''),
  );
  app.get(
    '/wiki/:slug/*',
    { config: limits.wikiRead, schema: { params: restParams } },
    async (request, reply) => sendPage(request, reply, request.params.slug, request.params['*']),
  );
};
