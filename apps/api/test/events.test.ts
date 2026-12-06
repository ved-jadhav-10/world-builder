import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActivityPage, Handout } from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { handouts, user } from '../src/db/schema';
import {
  createMemoryBus,
  eventPayload,
  publishActivityDebounced,
  subscribeWorld,
  type WorldEvent,
} from '../src/lib/world-events';
import { eventStreamSettings } from '../src/modules/events/routes';
import { apiClient, joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
let base: string;
beforeAll(async () => {
  app = await buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});
afterAll(() => app.close());

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** An open event stream, read in the background so a test can wait for what it expects. */
async function openStream(worldId: string, cookie?: string, origin = base) {
  const abort = new AbortController();
  const response = await fetch(`${origin}/api/worlds/${worldId}/events`, {
    headers: cookie ? { cookie } : {},
    signal: abort.signal,
  });
  let text = '';
  let done = false;
  if (response.ok && response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    void (async () => {
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          text += decoder.decode(chunk.value, { stream: true });
        }
      } catch {
        // Aborted by the test.
      }
      done = true;
    })();
  } else {
    await response.body?.cancel();
  }
  const types = () =>
    [...text.matchAll(/^data: (.*)$/gm)].map((m) => (JSON.parse(m[1]!) as { type: string }).type);
  const waitFor = async (check: () => boolean, ms = 4000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error(`Timed out. Stream so far: ${JSON.stringify(text)}`);
      await sleep(15);
    }
  };
  return {
    response,
    text: () => text,
    types,
    ended: () => done,
    waitFor,
    waitForType: (type: string, count = 1) =>
      waitFor(() => types().filter((t) => t === type).length >= count),
    close: () => abort.abort(),
  };
}

async function setup() {
  const ctx = await signUpWithWorld(app);
  const player = await joinWorld(app, ctx.world.id, 'player');
  const reader = await joinWorld(app, ctx.world.id, 'reader');
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  return { ...ctx, player, reader, coGm };
}

describe('GET /api/worlds/:id/events', () => {
  it('refuses signed-out callers and non-members, like the other world routes', async () => {
    const { world } = await setup();
    const outsider = await signUp(app);

    const signedOut = await openStream(world.id);
    expect(signedOut.response.status).toBe(401);
    const stranger = await openStream(world.id, outsider.cookie);
    expect(stranger.response.status).toBe(404);
    const notAWorld = await openStream('not-a-uuid', outsider.cookie);
    expect(notAWorld.response.status).toBe(404);
  });

  it('opens an event stream that is not cached or buffered', async () => {
    const { world, cookie } = await setup();
    const stream = await openStream(world.id, cookie);
    try {
      expect(stream.response.status).toBe(200);
      expect(stream.response.headers.get('content-type')).toContain('text/event-stream');
      expect(stream.response.headers.get('cache-control')).toContain('no-cache');
      expect(stream.response.headers.get('x-accel-buffering')).toBe('no');
      expect(stream.response.headers.get('content-encoding')).toBeNull();
      await stream.waitFor(() => stream.text().includes(': connected'));
    } finally {
      stream.close();
    }
  });

  it('sends a comment heartbeat so the connection is not given up on', async () => {
    const { world, cookie } = await setup();
    const was = eventStreamSettings.heartbeatMs;
    eventStreamSettings.heartbeatMs = 40;
    const stream = await openStream(world.id, cookie);
    try {
      await stream.waitFor(() => stream.text().includes(': keep-alive'));
    } finally {
      stream.close();
      eventStreamSettings.heartbeatMs = was;
    }
  });

  it('sends hints with a type and nothing else, never what changed', async () => {
    const { world, api, w, cookie, player } = await setup();
    const stream = await openStream(world.id, cookie);
    const playerStream = await openStream(world.id, player.cookie);
    try {
      const made = await api.post(`${w}/handouts`, {
        title: 'The secret letter',
        body: 'Meet at midnight',
        visibility: 'player',
      });
      const handout = made.json<Handout>();
      await stream.waitForType('handouts');
      await playerStream.waitForType('handouts');
      for (const open of [stream, playerStream]) {
        const lines = open.text().match(/^data: .*$/gm) ?? [];
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) {
          const payload = JSON.parse(line.slice('data: '.length)) as object;
          expect(Object.keys(payload)).toEqual(['type']);
        }
        expect(open.text()).not.toContain('secret letter');
        expect(open.text()).not.toContain('midnight');
        expect(open.text()).not.toContain(handout.id);
        expect(open.text()).not.toContain('gmOnly');
      }
    } finally {
      stream.close();
      playerStream.close();
    }
  });

  it('puts only the type on the wire, whatever the event carries', () => {
    const event = { type: 'rolls', gmOnly: true, title: 'Secret', id: 'x' } as WorldEvent;
    expect(eventPayload(event)).toEqual({ type: 'rolls' });
  });

  it('tells a member when a handout is shown, hidden and deleted', async () => {
    const { world, api, w, player } = await setup();
    const stream = await openStream(world.id, player.cookie);
    try {
      const made = (await api.post(`${w}/handouts`, { title: 'Map scrap' })).json<Handout>();
      await api.patch(`${w}/handouts/${made.id}`, { visibility: 'player' });
      await stream.waitForType('handouts', 1);
      await api.patch(`${w}/handouts/${made.id}`, { visibility: 'gm' });
      await stream.waitForType('handouts', 2);
      await api.patch(`${w}/handouts/${made.id}`, { visibility: 'player' });
      await stream.waitForType('handouts', 3);
      expect((await api.delete(`${w}/handouts/${made.id}`)).statusCode).toBe(204);
      await stream.waitForType('handouts', 4);
    } finally {
      stream.close();
    }
  });

  it('does not announce a change only the GM can see to players', async () => {
    const { world, api, w, cookie, player, coGm } = await setup();
    const gmStream = await openStream(world.id, cookie);
    const coGmStream = await openStream(world.id, coGm.cookie);
    const playerStream = await openStream(world.id, player.cookie);
    try {
      // Made hidden, edited while hidden: nothing for players.
      const made = (await api.post(`${w}/handouts`, { title: 'Hidden' })).json<Handout>();
      await api.patch(`${w}/handouts/${made.id}`, { body: 'Still hidden' });
      await gmStream.waitForType('handouts', 2);
      await coGmStream.waitForType('handouts', 2);
      // Now shown: the first thing players hear.
      await api.patch(`${w}/handouts/${made.id}`, { visibility: 'player' });
      await gmStream.waitForType('handouts', 3);
      await playerStream.waitForType('handouts', 1);
      await sleep(100);
      expect(playerStream.types().filter((t) => t === 'handouts')).toHaveLength(1);
    } finally {
      gmStream.close();
      coGmStream.close();
      playerStream.close();
    }
  });

  it('announces shared rolls to everyone and private rolls to GMs only', async () => {
    const { world, api, w, cookie, player } = await setup();
    const gmStream = await openStream(world.id, cookie);
    const playerStream = await openStream(world.id, player.cookie);
    try {
      expect(
        (await api.post(`${w}/dice/roll`, { expression: '1d6', visibility: 'gm' })).statusCode,
      ).toBe(200);
      await gmStream.waitForType('rolls', 1);
      expect(
        (await api.post(`${w}/dice/roll`, { expression: '1d6', visibility: 'player' })).statusCode,
      ).toBe(200);
      await gmStream.waitForType('rolls', 2);
      await playerStream.waitForType('rolls', 1);
      await sleep(100);
      expect(playerStream.types().filter((t) => t === 'rolls')).toHaveLength(1);
    } finally {
      gmStream.close();
      playerStream.close();
    }
  });

  it('says something changed after any successful change, but not after a refused one', async () => {
    const { world, api, w, player } = await setup();
    const stream = await openStream(world.id, player.cookie);
    try {
      // A player may not make handouts: refused, so nothing to announce.
      expect((await player.api.post(`${w}/handouts`, { title: 'Nope' })).statusCode).toBe(403);
      await sleep(150);
      expect(stream.types()).toEqual([]);
      expect((await api.post(`${w}/boards`, { name: 'Ideas' })).statusCode).toBe(201);
      await stream.waitForType('activity');
    } finally {
      stream.close();
    }
  });

  it('refuses a seventh stream for one person, and frees the place when one closes', async () => {
    const { world, cookie, player } = await setup();
    const open = [];
    try {
      for (let i = 0; i < eventStreamSettings.maxPerUser; i++) {
        const stream = await openStream(world.id, cookie);
        expect(stream.response.status).toBe(200);
        open.push(stream);
      }
      const extra = await openStream(world.id, cookie);
      expect(extra.response.status).toBe(429);
      // Someone else is not held back by it.
      const other = await openStream(world.id, player.cookie);
      expect(other.response.status).toBe(200);
      other.close();
      // Closing one makes room.
      open.pop()!.close();
      let again = await openStream(world.id, cookie);
      for (let i = 0; i < 40 && again.response.status === 429; i++) {
        await sleep(25);
        again = await openStream(world.id, cookie);
      }
      expect(again.response.status).toBe(200);
      open.push(again);
    } finally {
      for (const stream of open) stream.close();
    }
  });

  it('ends open streams when the server closes', async () => {
    const other = await buildApp();
    await other.listen({ port: 0, host: '127.0.0.1' });
    const address = other.server.address();
    const origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    const { world, cookie } = await setup();
    const stream = await openStream(world.id, cookie, origin);
    expect(stream.response.status).toBe(200);
    await stream.waitFor(() => stream.text().includes(': connected'));
    await other.close();
    await stream.waitFor(() => stream.ended());
  });
});

describe('the event bus', () => {
  it('delivers to the world it was published for, and stops after unsubscribe', () => {
    const bus = createMemoryBus();
    const mine: string[] = [];
    const theirs: string[] = [];
    const off = bus.subscribe('world-a', (e) => mine.push(e.type));
    const offOther = bus.subscribe('world-b', (e) => theirs.push(e.type));
    bus.publish('world-a', { type: 'rolls', gmOnly: false });
    expect(mine).toEqual(['rolls']);
    expect(theirs).toEqual([]);
    off();
    bus.publish('world-a', { type: 'rolls', gmOnly: false });
    expect(mine).toEqual(['rolls']);
    offOther();
  });

  it('keeps going when one listener throws', () => {
    const bus = createMemoryBus();
    const heard: string[] = [];
    bus.subscribe('w', () => {
      throw new Error('broken stream');
    });
    bus.subscribe('w', (e) => heard.push(e.type));
    bus.publish('w', { type: 'handouts', gmOnly: false });
    expect(heard).toEqual(['handouts']);
  });

  it('sends the first activity hint at once and folds a burst into one more', async () => {
    const got: string[] = [];
    const off = subscribeWorld('burst-world', (e) => got.push(e.type));
    try {
      publishActivityDebounced('burst-world', 60);
      publishActivityDebounced('burst-world', 60);
      publishActivityDebounced('burst-world', 60);
      expect(got).toEqual(['activity']);
      await sleep(110);
      expect(got).toEqual(['activity', 'activity']);
      await sleep(150);
      expect(got).toHaveLength(2);
      // Quiet again: the next change goes out at once.
      publishActivityDebounced('burst-world', 60);
      expect(got).toHaveLength(3);
      await sleep(150);
    } finally {
      off();
    }
  });
});

describe('who showed a handout', () => {
  const feed = async (client: { get: (url: string) => Promise<{ json: <T>() => T }> }, w: string) =>
    (await client.get(`${w}/activity?limit=50`)).json<ActivityPage>().items;

  it('records who shows a handout and tells only the GM', async () => {
    const { api, w, cookie, coGm, player, reader } = await setup();
    const made = (await api.post(`${w}/handouts`, { title: 'Letter' })).json<Handout>();
    const [hidden] = await db.select().from(handouts).where(eq(handouts.id, made.id));
    expect(hidden!.revealedBy).toBeNull();

    // The co-GM shows it to everyone, so players and readers can both see it in the feed.
    await coGm.api.patch(`${w}/handouts/${made.id}`, { visibility: 'public' });
    const [shown] = await db.select().from(handouts).where(eq(handouts.id, made.id));
    const [coRow] = await db.select().from(user).where(eq(user.email, coGm.email));
    expect(shown!.revealedBy).toBe(coRow!.id);

    const gmItem = (await feed(api, w)).find((i) => i.kind === 'handout_shown');
    expect(gmItem?.actor).toEqual({ id: coRow!.id, name: coRow!.name });
    expect(gmItem?.summary).toBe(`${coRow!.name} revealed the handout Letter`);

    // Nobody else is told who: players and readers see no actor, and not the name either.
    for (const member of [player, reader]) {
      const items = await feed(member.api, w);
      const item = items.find((i) => i.kind === 'handout_shown');
      expect(item?.actor).toBeNull();
      expect(item?.summary).toBe('The handout Letter was revealed');
      expect(JSON.stringify(items)).not.toContain(coRow!.id);
    }
    // A GM previewing as a player is told what the player is told.
    const previewing = apiClient(app, cookie, { 'x-view-as': 'player' });
    const seen = await feed(previewing, w);
    expect(seen.find((i) => i.kind === 'handout_shown')?.actor).toBeNull();
  });

  it('keeps the latest person who showed it, and clears it when hidden', async () => {
    const { api, w, coGm } = await setup();
    const made = (await api.post(`${w}/handouts`, { title: 'Letter' })).json<Handout>();
    await api.patch(`${w}/handouts/${made.id}`, { visibility: 'player' });
    const row = async () => (await db.select().from(handouts).where(eq(handouts.id, made.id)))[0]!;
    const first = (await row()).revealedBy;
    expect(first).not.toBeNull();
    // Showing to a wider audience while already shown is not a new reveal.
    await coGm.api.patch(`${w}/handouts/${made.id}`, { visibility: 'public' });
    expect((await row()).revealedBy).toBe(first);
    await api.patch(`${w}/handouts/${made.id}`, { visibility: 'gm' });
    expect((await row()).revealedBy).toBeNull();
    expect((await row()).revealedAt).toBeNull();
    await coGm.api.patch(`${w}/handouts/${made.id}`, { visibility: 'player' });
    const [coRow] = await db.select().from(user).where(eq(user.email, coGm.email));
    expect((await row()).revealedBy).toBe(coRow!.id);
  });

  it('records the maker of a handout that is made already shown, and forgets a removed user', async () => {
    const { w, coGm } = await setup();
    const made = (
      await coGm.api.post(`${w}/handouts`, { title: 'Open letter', visibility: 'player' })
    ).json<Handout>();
    const [row] = await db.select().from(handouts).where(eq(handouts.id, made.id));
    expect(row!.revealedBy).not.toBeNull();
    await db.delete(user).where(eq(user.id, row!.revealedBy!));
    const [after] = await db.select().from(handouts).where(eq(handouts.id, made.id));
    expect(after!.revealedBy).toBeNull();
  });
});
