import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { audienceForRole } from '@atlas/shared';
import { HttpError } from '../../errors';
import { scopeReaches } from '../../lib/activity-scope';
import { eventPayload, subscribeWorld } from '../../lib/world-events';
import { currentUser, currentWorldId } from '../../plugins/auth-guard';

/** Tunable so tests need not wait half a minute. */
export const eventStreamSettings = {
  /** A comment line this often keeps proxies and browsers from deciding the stream is dead. */
  heartbeatMs: 25_000,
  /** Open streams per person, across all their tabs, so a tab storm cannot exhaust the process. */
  maxPerUser: 6,
  /** How long a browser waits before it reconnects by itself. */
  retryMs: 5000,
};

const openByUser = new Map<string, number>();

/**
 * GET /api/worlds/:worldId/events: a server-sent event stream for one world. Behind the world
 * guards, so it is for signed-in members only. It carries hints to ask again (see
 * lib/world-events.ts), never content, so it needs no audience rules of its own beyond not
 * announcing GM-only changes to everyone else.
 *
 * Not rate limited by count: it is one long request, and the per-person cap above is its limit.
 * There is no response compression in this app, so nothing buffers the stream; the
 * `X-Accel-Buffering` header tells nginx the same.
 */
export const eventRoutes: FastifyPluginAsyncZod = async (app) => {
  const streams = new Set<() => void>();
  // Closing the server ends the streams first, or it would wait on them forever.
  app.addHook('preClose', async () => {
    for (const end of [...streams]) end();
  });

  app.get('/events', async (request, reply) => {
    const worldId = currentWorldId(request);
    const userId = currentUser(request).id;
    // Counts the real membership: a GM previewing as a player still gets the GM's stream.
    const role = request.world!.role;
    const isGm = audienceForRole(role) === 'gm';

    const open = openByUser.get(userId) ?? 0;
    if (open >= eventStreamSettings.maxPerUser) {
      throw new HttpError(429, 'Too many pages are open on this world. Close one and try again.');
    }
    openByUser.set(userId, open + 1);

    const raw = reply.raw;
    reply.hijack();
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    raw.write(`retry: ${eventStreamSettings.retryMs}\n: connected\n\n`);

    let ended = false;
    const unsubscribe = subscribeWorld(worldId, (event) => {
      if (event.gmOnly && !isGm) return;
      if (event.scope && !scopeReaches(event.scope, role)) return;
      if (event.userIds && !event.userIds.includes(userId)) return;
      raw.write(`data: ${JSON.stringify(eventPayload(event))}\n\n`);
    });
    const heartbeat = setInterval(
      () => raw.write(': keep-alive\n\n'),
      eventStreamSettings.heartbeatMs,
    );
    const end = () => {
      if (ended) return;
      ended = true;
      clearInterval(heartbeat);
      unsubscribe();
      streams.delete(end);
      const left = (openByUser.get(userId) ?? 1) - 1;
      if (left > 0) openByUser.set(userId, left);
      else openByUser.delete(userId);
      if (!raw.writableEnded) raw.end();
    };
    streams.add(end);
    raw.on('close', end);
    raw.on('error', end);
  });
};
