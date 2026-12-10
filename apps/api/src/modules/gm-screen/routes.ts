import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { canonicalJson, gmScreenSchema } from '@atlas/shared';
import { db } from '../../db/client';
import { publishWorldEvent } from '../../lib/world-events';
import {
  currentUser,
  currentWorldId,
  requireAudience,
  requireRole,
} from '../../plugins/auth-guard';
import { getGmScreen, getSharedInitiative, saveGmScreen } from './service';

// The screen is the GM's own working space: GM view only, one per person per world.
const gmOnly = [requireRole('editor'), requireAudience('gm')];

export const gmScreenRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/gm-screen', { onRequest: gmOnly }, async (request) =>
    getGmScreen(db, currentWorldId(request), currentUser(request).id),
  );

  app.put(
    '/gm-screen',
    { onRequest: gmOnly, schema: { body: gmScreenSchema } },
    async (request) => {
      const worldId = currentWorldId(request);
      const before = await getSharedInitiative(db, worldId);
      const saved = await saveGmScreen(db, worldId, currentUser(request).id, request.body);
      // Tell the table only when what it can see of the fight changed (a note or a clock on the
      // GM's screen is no business of theirs, not even its timing).
      const after = await getSharedInitiative(db, worldId);
      if (canonicalJson(before) !== canonicalJson(after)) {
        publishWorldEvent(worldId, 'initiative', { scope: 'player' });
      }
      return saved;
    },
  );

  // The order of play the GM chose to share, for the table: the GM and players only (readers
  // have no part in the game). `initiative` is null while nothing is shared.
  app.get('/initiative', { onRequest: requireAudience('gm', 'player') }, async (request) => ({
    initiative: await getSharedInitiative(db, currentWorldId(request)),
  }));
};
