import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { srdAddSchema, systemPackSetSchema } from '@atlas/shared';
import { db } from '../../db/client';
import {
  currentUser,
  currentWorldId,
  requireAudience,
  requireRole,
} from '../../plugins/auth-guard';
import { addSrdMonsters, getPackState, getRoster, listSrd, setSystemPack } from './service';

/**
 * The game-system pack. All of it is the GM's: the owner and co-GMs, in their own view (never
 * while previewing as someone else). Players and readers get a 403 and are never told whether a
 * pack is on.
 */
export const systemPackRoutes: FastifyPluginAsyncZod = async (app) => {
  const gm = { onRequest: [requireRole('editor'), requireAudience('gm')] };

  app.get('/system-pack', gm, async (request) => getPackState(db, currentWorldId(request)));

  app.put('/system-pack', { ...gm, schema: { body: systemPackSetSchema } }, async (request) =>
    setSystemPack(db, currentWorldId(request), request.body),
  );

  // The creatures and characters the encounter builder picks from.
  app.get('/system-pack/roster', gm, async (request) => getRoster(db, currentWorldId(request)));

  app.get('/system-pack/srd', gm, async (request) => listSrd(db, currentWorldId(request)));

  app.post('/system-pack/srd', { ...gm, schema: { body: srdAddSchema } }, async (request, reply) =>
    reply
      .status(201)
      .send(
        await addSrdMonsters(db, currentWorldId(request), currentUser(request).id, request.body),
      ),
  );
};
