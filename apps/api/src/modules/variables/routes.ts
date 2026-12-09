import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { variableCreateSchema, variableParamsSchema, variableUpdateSchema } from '@atlas/shared';
import { db } from '../../db/client';
import { publishWorldEvent } from '../../lib/world-events';
import { currentWorldId, requireAudience, requireRole } from '../../plugins/auth-guard';
import { createVariable, deleteVariable, listVariables, updateVariable } from './service';

/**
 * A world's variables. Only the owner and co-GMs may see or change them, and not while previewing
 * as someone else. A change sends the pages of everyone in the world a hint (never the variable
 * or its value) so text that depends on it is fetched again; each page then asks the normal,
 * audience-filtered endpoints, where the server has already decided what each person reads.
 */
export const variableRoutes: FastifyPluginAsyncZod = async (app) => {
  const edit = { onRequest: requireRole('editor') };

  app.get('/variables', { onRequest: requireAudience('gm') }, async (request) =>
    listVariables(db, currentWorldId(request)),
  );

  app.post(
    '/variables',
    { ...edit, schema: { body: variableCreateSchema } },
    async (request, reply) => {
      const worldId = currentWorldId(request);
      const created = await createVariable(db, worldId, request.body);
      publishWorldEvent(worldId, 'variables');
      return reply.status(201).send(created);
    },
  );

  app.patch(
    '/variables/:id',
    { ...edit, schema: { params: variableParamsSchema, body: variableUpdateSchema } },
    async (request) => {
      const worldId = currentWorldId(request);
      const updated = await updateVariable(db, worldId, request.params.id, request.body);
      publishWorldEvent(worldId, 'variables');
      return updated;
    },
  );

  app.delete(
    '/variables/:id',
    { ...edit, schema: { params: variableParamsSchema } },
    async (request, reply) => {
      const worldId = currentWorldId(request);
      await deleteVariable(db, worldId, request.params.id);
      publishWorldEvent(worldId, 'variables');
      return reply.status(204).send();
    },
  );
};
