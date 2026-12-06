import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { activityQuerySchema, activityViewer } from '@atlas/shared';
import { db } from '../../db/client';
import { forbidden } from '../../errors';
import { currentAudience, currentWorldId } from '../../plugins/auth-guard';
import { listActivity } from './service';

/**
 * What changed in the world, newest first. Everyone in the world may ask; each audience is told
 * only what it may see (see `shapeActivity`), and a GM previewing as a player gets the player's.
 */
export const activityRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/activity', { schema: { querystring: activityQuerySchema } }, async (request) => {
    if (!request.world) throw forbidden();
    const viewer = activityViewer({
      role: request.world.role,
      audience: currentAudience(request),
      previewing: request.world.previewing,
    });
    return listActivity(db, currentWorldId(request), viewer, request.query);
  });
};
