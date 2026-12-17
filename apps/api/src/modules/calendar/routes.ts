import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  calendarUpdateSchema,
  currencySetSchema,
  extraCalendarParamsSchema,
  todaySchema,
} from '@atlas/shared';
import { db } from '../../db/client';
import { publishWorldEvent } from '../../lib/world-events';
import { currentAudience, currentWorldId, requireRole } from '../../plugins/auth-guard';
import {
  createExtraCalendar,
  deleteExtraCalendar,
  getCalendar,
  getCurrencies,
  listExtraCalendars,
  saveCalendar,
  saveCurrencies,
  setToday,
  updateExtraCalendar,
} from './service';

export const calendarRoutes: FastifyPluginAsyncZod = async (app) => {
  const write = { onRequest: requireRole('editor') };

  app.get('/calendar', async (request) => getCalendar(db, currentWorldId(request)));

  app.put('/calendar', { ...write, schema: { body: calendarUpdateSchema } }, async (request) =>
    saveCalendar(db, currentWorldId(request), request.body),
  );

  // Moving "today" opens or closes whatever waits for an in-world date (entries, blocks of an
  // article, fields), so every open page is told to ask again (the hint carries no day or name;
  // each page then asks the normal endpoints, which decide what each person may see now).
  app.put('/calendar/today', { ...write, schema: { body: todaySchema } }, async (request) => {
    const worldId = currentWorldId(request);
    const calendar = await setToday(db, worldId, request.body.day);
    publishWorldEvent(worldId, 'today');
    return calendar;
  });

  // Hidden currencies are left out for anyone but the GM's own view.
  app.get('/currencies', async (request) =>
    getCurrencies(db, currentWorldId(request), currentAudience(request)),
  );

  app.put('/currencies', { ...write, schema: { body: currencySetSchema } }, async (request) =>
    saveCurrencies(db, currentWorldId(request), request.body),
  );

  app.get('/calendars', async (request) => listExtraCalendars(db, currentWorldId(request)));

  app.post(
    '/calendars',
    { ...write, schema: { body: calendarUpdateSchema } },
    async (request, reply) => {
      const calendar = await createExtraCalendar(db, currentWorldId(request), request.body);
      return reply.status(201).send(calendar);
    },
  );

  app.put(
    '/calendars/:id',
    { ...write, schema: { params: extraCalendarParamsSchema, body: calendarUpdateSchema } },
    async (request) =>
      updateExtraCalendar(db, currentWorldId(request), request.params.id, request.body),
  );

  app.delete(
    '/calendars/:id',
    { ...write, schema: { params: extraCalendarParamsSchema } },
    async (request, reply) => {
      await deleteExtraCalendar(db, currentWorldId(request), request.params.id);
      return reply.status(204).send();
    },
  );
};
