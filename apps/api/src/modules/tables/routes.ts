import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  TABLE_EXAMPLES,
  diceRollSchema,
  exampleParamsSchema,
  playerRollSchema,
  rollLogQuerySchema,
  rollParamsSchema,
  rollToEntrySchema,
  rollTableCreateSchema,
  rollTableUpdateSchema,
  tableParamsSchema,
  tableRollSchema,
  worldParamsSchema,
  type RollLogEntry,
} from '@atlas/shared';
import { db } from '../../db/client';
import { limits } from '../../lib/rate-limits';
import { publishWorldEvent } from '../../lib/world-events';
import { postRollShared } from '../webhooks/service';
import {
  currentAudience,
  currentUser,
  currentWorldId,
  requireAudience,
  requireRole,
} from '../../plugins/auth-guard';
import {
  addTableExample,
  clearRolls,
  createTable,
  deleteTable,
  getTable,
  getTableQuestions,
  listRolls,
  listTables,
  rollDiceExpression,
  rollTableById,
  saveRollAsEntry,
  updateTable,
} from './service';

/** Open pages ask for the roll log again; a roll kept to the GM is announced to GMs only. */
const announceRoll = (worldId: string, roll: RollLogEntry) =>
  publishWorldEvent(worldId, 'rolls', { gmOnly: roll.visibility !== 'player' });

export const tableRoutes: FastifyPluginAsyncZod = async (app) => {
  // Tables are filtered by visibility like everything else; a player sees the ones shared with them.
  app.get('/tables', async (request) =>
    listTables(db, currentWorldId(request), currentAudience(request)),
  );

  app.get('/tables/:id', { schema: { params: tableParamsSchema } }, async (request) =>
    getTable(db, currentWorldId(request), request.params.id, currentAudience(request)),
  );

  // The ready-made tables: a short list for the GM, and one click to add one.
  app.get(
    '/tables/examples',
    { onRequest: [requireRole('editor'), requireAudience('gm')] },
    async () =>
      TABLE_EXAMPLES.map((example) => ({
        key: example.key,
        title: example.title,
        summary: example.summary,
        tables: example.tables.map((table) => table.name),
      })),
  );

  app.post(
    '/tables/examples/:key',
    {
      onRequest: [requireRole('editor'), requireAudience('gm')],
      schema: { params: exampleParamsSchema },
    },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await addTableExample(
            db,
            currentWorldId(request),
            currentUser(request).id,
            request.params.key,
          ),
        ),
  );

  app.post(
    '/tables',
    { onRequest: requireRole('editor'), schema: { body: rollTableCreateSchema } },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await createTable(db, currentWorldId(request), currentUser(request).id, request.body),
        ),
  );

  app.patch(
    '/tables/:id',
    {
      onRequest: requireRole('editor'),
      schema: { params: tableParamsSchema, body: rollTableUpdateSchema },
    },
    async (request) => updateTable(db, currentWorldId(request), request.params.id, request.body),
  );

  app.delete(
    '/tables/:id',
    { onRequest: requireRole('editor'), schema: { params: tableParamsSchema } },
    async (request, reply) => {
      await deleteTable(db, currentWorldId(request), request.params.id);
      return reply.status(204).send();
    },
  );

  // What a table asks before it is rolled (its ask: tokens), with the choices it offers.
  app.get(
    '/tables/:id/questions',
    {
      onRequest: [requireRole('editor'), requireAudience('gm')],
      schema: { params: tableParamsSchema },
    },
    async (request) => getTableQuestions(db, currentWorldId(request), request.params.id),
  );

  // Rolling is the GM's. The result goes in the log, and the GM chooses whether the table sees it.
  app.post(
    '/tables/:id/roll',
    {
      onRequest: [requireRole('editor'), requireAudience('gm')],
      config: limits.roll,
      schema: { params: tableParamsSchema, body: tableRollSchema },
    },
    async (request) => {
      const worldId = currentWorldId(request);
      const roll = await rollTableById(
        db,
        worldId,
        currentUser(request).id,
        request.params.id,
        request.body,
      );
      postRollShared(db, worldId, roll);
      announceRoll(worldId, roll);
      return roll;
    },
  );

  app.post(
    '/dice/roll',
    {
      onRequest: [requireRole('editor'), requireAudience('gm')],
      config: limits.roll,
      schema: { body: diceRollSchema },
    },
    async (request) => {
      const worldId = currentWorldId(request);
      const roll = await rollDiceExpression(db, worldId, currentUser(request).id, request.body);
      postRollShared(db, worldId, roll);
      announceRoll(worldId, roll);
      return roll;
    },
  );

  // A player rolls dice for the table: the roll goes in the log, shared by default or for the GM
  // alone. Dice only (never a table, which can hold GM-only rows). Only the player audience: the
  // GM has the route above, readers and commenters have no part in the game, and a GM previewing
  // as a player is refused by the role guard.
  app.post(
    '/dice/player-roll',
    {
      onRequest: [requireRole('player'), requireAudience('player')],
      config: limits.roll,
      schema: { body: playerRollSchema },
    },
    async (request) => {
      const worldId = currentWorldId(request);
      const roll = await rollDiceExpression(db, worldId, currentUser(request).id, request.body);
      postRollShared(db, worldId, roll);
      announceRoll(worldId, roll);
      return roll;
    },
  );

  app.get('/rolls', { schema: { querystring: rollLogQuerySchema } }, async (request) =>
    listRolls(db, currentWorldId(request), currentAudience(request), request.query.limit),
  );

  // A table roll becomes a new entry (GM-only, like every new entry). Only the GM's own view.
  app.post(
    '/rolls/:rollId/entry',
    {
      onRequest: [requireRole('editor'), requireAudience('gm')],
      schema: { params: rollParamsSchema, body: rollToEntrySchema },
    },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await saveRollAsEntry(
            db,
            currentWorldId(request),
            currentUser(request).id,
            request.params.rollId,
            request.body,
          ),
        ),
  );

  app.delete(
    '/rolls',
    { onRequest: requireRole('editor'), schema: { params: worldParamsSchema } },
    async (request, reply) => {
      await clearRolls(db, currentWorldId(request));
      publishWorldEvent(currentWorldId(request), 'rolls');
      return reply.status(204).send();
    },
  );
};
