import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { wordCheckQuerySchema, wordHighlightsQuerySchema } from '@atlas/shared';
import { db } from '../../db/client';
import { currentWorldId, requireAudience } from '../../plugins/auth-guard';
import { sceneBreakdown, wordCheck, wordHighlights } from './service';

/**
 * The manuscript is the GM side's, so its word check is too: the report, the words to mark in the
 * editor and the breakdown by scene all quote the manuscript's text.
 */
export const wordCheckRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/manuscript/word-check',
    { onRequest: requireAudience('gm'), schema: { querystring: wordCheckQuerySchema } },
    async (request) => wordCheck(db, currentWorldId(request), request.query),
  );

  app.get(
    '/manuscript/word-check/highlights',
    { onRequest: requireAudience('gm'), schema: { querystring: wordHighlightsQuerySchema } },
    async (request) => wordHighlights(db, currentWorldId(request), request.query),
  );

  app.get(
    '/manuscript/word-check/breakdown',
    { onRequest: requireAudience('gm'), schema: { querystring: wordCheckQuerySchema } },
    async (request) => sceneBreakdown(db, currentWorldId(request), request.query),
  );
};
