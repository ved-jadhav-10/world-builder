import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActivityPage, Entity, Handout } from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { handouts, manuscriptNodes, revisions, user } from '../src/db/schema';
import {
  scopeReaches,
  scopesToAnnounce,
  createChangeNotes,
  runWithChangeNotes,
  noteTeamChange,
  noteVisibleChange,
} from '../src/lib/activity-scope';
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
  const commenter = await joinWorld(app, ctx.world.id, 'commenter');
  return { ...ctx, player, reader, coGm, commenter };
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

  it('says something changed after a successful change, but not after a refused one', async () => {
    const { world, api, w, typeId, player } = await setup();
    const stream = await openStream(world.id, player.cookie);
    try {
      // A player may not make handouts: refused, so nothing to announce.
      expect((await player.api.post(`${w}/handouts`, { title: 'Nope' })).statusCode).toBe(403);
      await sleep(150);
      expect(stream.types()).toEqual([]);
      // A new public entry is something the player's feed will show.
      const made = await api.post(`${w}/entities`, {
        typeId: typeId('character'),
        name: 'Mira',
        visibility: 'public',
      });
      expect(made.statusCode).toBe(201);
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

describe('the activity hint follows the audience of the change', () => {
  /** Opens a stream for each kind of member of a world. */
  async function openAll(s: Awaited<ReturnType<typeof setup>>) {
    return {
      gm: await openStream(s.world.id, s.cookie),
      coGm: await openStream(s.world.id, s.coGm.cookie),
      commenter: await openStream(s.world.id, s.commenter.cookie),
      player: await openStream(s.world.id, s.player.cookie),
      reader: await openStream(s.world.id, s.reader.cookie),
    };
  }
  const closeAll = (streams: Awaited<ReturnType<typeof openAll>>) =>
    Object.values(streams).forEach((stream) => stream.close());
  const heard = (stream: { types: () => string[] }) =>
    stream.types().filter((type) => type === 'activity').length;

  it('tells no player or reader about a change only the GM side can see', async () => {
    const s = await setup();
    const { api, w, typeId } = s;
    const streams = await openAll(s);
    try {
      const secret = (
        await api.post(`${w}/entities`, { typeId: typeId('character'), name: 'The Spy' })
      ).json<Entity>();
      const changes = [
        // A hidden handout, made and edited.
        () => api.post(`${w}/handouts`, { title: 'Hidden letter' }),
        // A roll kept to the GM.
        () => api.post(`${w}/dice/roll`, { expression: '1d6', visibility: 'gm' }),
        // A GM-only entry, made and edited.
        () => api.patch(`${w}/entities/${secret.id}`, { summary: 'Still secret' }),
        () => api.post(`${w}/entities`, { typeId: typeId('character'), name: 'Another spy' }),
        // A comment on it, by a co-GM.
        () => s.coGm.api.post(`${w}/entities/${secret.id}/comments`, { body: 'Check this' }),
        // The GM's own tools.
        () => api.post(`${w}/todos`, { title: 'Draw the keep' }),
        () => api.post(`${w}/plot`, { name: 'Main arc' }),
        () => api.post(`${w}/manuscript/nodes`, { kind: 'book', title: 'Book one' }),
        () => api.put(`${w}/gm-screen`, { widgets: [] }),
        () => api.post(`${w}/boards`, { name: 'Ideas' }),
      ];
      for (const change of changes) {
        const res = await change();
        expect(res.statusCode, res.body).toBeLessThan(300);
      }
      await streams.gm.waitForType('activity');
      await streams.coGm.waitForType('activity');
      await sleep(200);
      expect(heard(streams.player)).toBe(0);
      expect(heard(streams.reader)).toBe(0);
      // A commenter is on the team but cannot see a GM-only entry, so hears nothing either.
      expect(heard(streams.commenter)).toBe(0);
      expect(streams.player.types()).toEqual([]);
    } finally {
      closeAll(streams);
    }
  });

  it('tells players and readers about what they can see, and the GM side about everything', async () => {
    const s = await setup();
    const { api, w, typeId } = s;
    const streams = await openAll(s);
    try {
      // Public: everybody.
      const open = await api.post(`${w}/entities`, {
        typeId: typeId('character'),
        name: 'Mira',
        visibility: 'public',
      });
      expect(open.statusCode).toBe(201);
      for (const stream of Object.values(streams)) await stream.waitForType('activity', 1);

      // Shared with players only: the GM side and players, not readers.
      const before = {
        reader: heard(streams.reader),
        commenter: heard(streams.commenter),
      };
      const shared = await api.post(`${w}/entities`, {
        typeId: typeId('character'),
        name: 'Torin',
        visibility: 'player',
      });
      expect(shared.statusCode).toBe(201);
      await streams.player.waitForType('activity', 2);
      await streams.gm.waitForType('activity', 2);
      await sleep(150);
      expect(heard(streams.reader)).toBe(before.reader);
      expect(heard(streams.commenter)).toBe(before.commenter);
    } finally {
      closeAll(streams);
    }
  });

  it('tells players when something they could see is hidden, or a handout is shown', async () => {
    const s = await setup();
    const { api, w, typeId } = s;
    const streams = await openAll(s);
    try {
      const open = (
        await api.post(`${w}/entities`, {
          typeId: typeId('character'),
          name: 'Mira',
          visibility: 'public',
        })
      ).json<Entity>();
      await streams.player.waitForType('activity', 1);
      // Hiding it leaves their feed too, so they should ask again (after the window).
      expect((await api.patch(`${w}/entities/${open.id}`, { visibility: 'gm' })).statusCode).toBe(
        200,
      );
      await streams.player.waitForType('activity', 2);
      await streams.reader.waitForType('activity', 2);

      // A handout, shown to players, is theirs to hear about; one kept hidden is not.
      const letter = (await api.post(`${w}/handouts`, { title: 'Letter' })).json<Handout>();
      await sleep(100);
      const quietBefore = heard(streams.player);
      await api.patch(`${w}/handouts/${letter.id}`, { body: 'Hidden edit' });
      await sleep(150);
      expect(heard(streams.player)).toBe(quietBefore);
      await api.patch(`${w}/handouts/${letter.id}`, { visibility: 'player' });
      await streams.player.waitForType('activity', quietBefore + 1);
    } finally {
      closeAll(streams);
    }
  });

  it('tells the team, and nobody else, about a comment on something readers can see', async () => {
    const s = await setup();
    const { api, w, typeId } = s;
    const streams = await openAll(s);
    try {
      const open = (
        await api.post(`${w}/entities`, {
          typeId: typeId('character'),
          name: 'Mira',
          visibility: 'public',
        })
      ).json<Entity>();
      for (const stream of Object.values(streams)) await stream.waitForType('activity', 1);
      // Let the creation's window finish, so the comment's own hint is told apart.
      await sleep(2300);
      const counts = {
        player: heard(streams.player),
        reader: heard(streams.reader),
        commenter: heard(streams.commenter),
      };
      const res = await s.coGm.api.post(`${w}/entities/${open.id}/comments`, { body: 'Nice' });
      expect(res.statusCode, res.body).toBe(201);
      await streams.commenter.waitForType('activity', counts.commenter + 1);
      await streams.gm.waitForType('activity', 2);
      await sleep(200);
      expect(heard(streams.player)).toBe(counts.player);
      expect(heard(streams.reader)).toBe(counts.reader);
    } finally {
      closeAll(streams);
    }
  });

  it('does not let a burst of GM-only changes hold back what players can see', async () => {
    const s = await setup();
    const { api, w, typeId } = s;
    const streams = await openAll(s);
    try {
      for (let i = 0; i < 4; i++) {
        expect((await api.post(`${w}/todos`, { title: `Task ${i}` })).statusCode).toBe(201);
      }
      // The GM side's window is open now; a public change still goes out at once.
      const started = Date.now();
      await api.post(`${w}/entities`, {
        typeId: typeId('character'),
        name: 'Mira',
        visibility: 'public',
      });
      await streams.player.waitForType('activity', 1);
      expect(Date.now() - started).toBeLessThan(1500);
      // And the other way round: players' window being open does not swallow a GM-only change.
      const gmBefore = heard(streams.gm);
      await sleep(2300);
      await api.post(`${w}/entities`, {
        typeId: typeId('character'),
        name: 'Torin',
        visibility: 'public',
      });
      await api.post(`${w}/todos`, { title: 'Later' });
      await streams.gm.waitForType('activity', gmBefore + 1);
    } finally {
      closeAll(streams);
    }
  });

  it('keeps the notes of a player, and anything refused, from everyone else', async () => {
    const s = await setup();
    const { api, w, typeId } = s;
    const streams = await openAll(s);
    try {
      const open = (
        await api.post(`${w}/entities`, {
          typeId: typeId('character'),
          name: 'Mira',
          visibility: 'public',
        })
      ).json<Entity>();
      await streams.reader.waitForType('activity', 1);
      await sleep(2300);
      const readerBefore = heard(streams.reader);
      const gmBefore = heard(streams.gm);
      // Refused: no hint to anyone.
      expect((await s.player.api.patch(`${w}/entities/${open.id}`, { name: 'X' })).statusCode).toBe(
        403,
      );
      // A player's private journal is theirs: only the GM side is nudged, not the other players.
      const saved = await s.player.api.put(`${w}/entities/${open.id}/journal`, { body: 'Mine' });
      expect(saved.statusCode, saved.body).toBe(200);
      await streams.gm.waitForType('activity', gmBefore + 1);
      await sleep(150);
      expect(heard(streams.reader)).toBe(readerBefore);
      expect(heard(streams.player)).toBe(1);
    } finally {
      closeAll(streams);
    }
  });
});

describe('activity scopes', () => {
  it('reaches each role as described', () => {
    const roles = ['owner', 'editor', 'commenter', 'player', 'reader'] as const;
    const who = (scope: Parameters<typeof scopeReaches>[0]) =>
      roles.filter((role) => scopeReaches(scope, role));
    expect(who('gm')).toEqual(['owner', 'editor']);
    expect(who('team')).toEqual(['owner', 'editor', 'commenter']);
    expect(who('player')).toEqual(['owner', 'editor', 'player']);
    expect(who('reader')).toEqual(['owner', 'editor', 'commenter', 'reader']);
    expect(who('public')).toEqual([...roles]);
  });

  const announced = (fn: () => void) => {
    const notes = createChangeNotes();
    runWithChangeNotes(notes, fn);
    return scopesToAnnounce(notes);
  };

  it('treats a change that notes nothing as GM-side', () => {
    expect(announced(() => {})).toEqual(['gm']);
    expect(scopesToAnnounce(undefined)).toEqual(['gm']);
    expect(announced(() => noteVisibleChange('gm', 'hidden'))).toEqual(['gm']);
  });

  it('announces to as few scopes as cover everyone who should hear', () => {
    expect(announced(() => noteVisibleChange('gm', 'public'))).toEqual(['public']);
    expect(announced(() => noteVisibleChange('player', 'reader'))).toEqual(['player', 'reader']);
    expect(announced(() => noteVisibleChange('gm', 'player'))).toEqual(['player']);
    expect(announced(() => noteTeamChange('public'))).toEqual(['team']);
    expect(announced(() => noteTeamChange('reader'))).toEqual(['team']);
    // Players cannot see it, so the team cannot either beyond the GMs.
    expect(announced(() => noteTeamChange('player'))).toEqual(['gm']);
    expect(announced(() => noteTeamChange('gm'))).toEqual(['gm']);
    // Wider scopes already include the team.
    expect(announced(() => (noteTeamChange('public'), noteVisibleChange('reader')))).toEqual([
      'reader',
    ]);
    expect(announced(() => (noteTeamChange('public'), noteVisibleChange('public')))).toEqual([
      'public',
    ]);
  });

  it('notes nothing, and does not fail, outside a request', () => {
    expect(() => noteVisibleChange('public')).not.toThrow();
    expect(() => noteTeamChange('public')).not.toThrow();
  });

  it('keeps a separate debounce window for each scope', async () => {
    const got: string[] = [];
    const off = subscribeWorld('scope-world', (e) => got.push(`${e.scope}`));
    try {
      publishActivityDebounced('scope-world', 60, 'gm');
      publishActivityDebounced('scope-world', 60, 'gm');
      publishActivityDebounced('scope-world', 60, 'gm');
      // A GM-side burst is under way; a public change is not held back by it.
      publishActivityDebounced('scope-world', 60, 'public');
      expect(got).toEqual(['gm', 'public']);
      await sleep(110);
      // Only the burst's own trailing event follows, in its own scope.
      expect(got).toEqual(['gm', 'public', 'gm']);
      await sleep(150);
      expect(got).toHaveLength(3);
    } finally {
      off();
    }
  });
});

describe('the manuscript hint after a restore', () => {
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const doc = (...text: string[]) => ({ type: 'doc', content: text.map(para) });

  /** A chapter with one scene written three hours ago and rewritten since, and a stream each. */
  async function prepared() {
    const s = await setup();
    const { api, w } = s;
    const node = async (kind: string, title: string, parentId?: string) =>
      (await api.post(`${w}/manuscript/nodes`, { kind, title, parentId })).json<{ id: string }>();
    const book = await node('book', 'Book');
    const chapter = await node('chapter', 'Chapter', book.id);
    const scene = await node('scene', 'Scene', chapter.id);
    const write = (text: string) =>
      api.put(`${w}/manuscript/scenes/${scene.id}/body`, { body: doc(text) });
    await write('First draft.');
    const named = await api.post(`${w}/manuscript/scenes/${scene.id}/revisions`, {
      label: 'Draft',
    });
    expect(named.statusCode, named.body).toBe(201);
    const revisionId = named.json<{ id: string }>().id;
    await db
      .update(revisions)
      .set({ createdAt: sql`${revisions.createdAt} - make_interval(hours => 3)` })
      .where(inArray(revisions.nodeId, [scene.id, chapter.id]));
    await db
      .update(manuscriptNodes)
      .set({ createdAt: sql`${manuscriptNodes.createdAt} - make_interval(hours => 3)` })
      .where(inArray(manuscriptNodes.id, [scene.id, chapter.id]));
    await write('Second draft.');
    const streams = {
      gm: await openStream(s.world.id, s.cookie),
      coGm: await openStream(s.world.id, s.coGm.cookie),
      commenter: await openStream(s.world.id, s.commenter.cookie),
      player: await openStream(s.world.id, s.player.cookie),
      reader: await openStream(s.world.id, s.reader.cookie),
    };
    for (const stream of Object.values(streams)) {
      await stream.waitFor(() => stream.text().includes(': connected'));
    }
    // The writes above may still be announcing themselves; start counting from here.
    await sleep(2300);
    const heard = (stream: { types: () => string[] }) =>
      stream.types().filter((type) => type === 'manuscript').length;
    const baseline = Object.fromEntries(
      Object.entries(streams).map(([name, stream]) => [name, heard(stream)]),
    );
    const close = () => Object.values(streams).forEach((stream) => stream.close());
    return { ...s, chapter, scene, revisionId, streams, heard, baseline, close };
  }

  const onlyTheGmSide = async (p: Awaited<ReturnType<typeof prepared>>) => {
    await p.streams.gm.waitFor(() => p.heard(p.streams.gm) > p.baseline.gm!);
    await p.streams.coGm.waitFor(() => p.heard(p.streams.coGm) > p.baseline.coGm!);
    await sleep(200);
    expect(p.heard(p.streams.gm) - p.baseline.gm!).toBe(1);
    expect(p.heard(p.streams.coGm) - p.baseline.coGm!).toBe(1);
    for (const name of ['commenter', 'player', 'reader'] as const) {
      expect(p.heard(p.streams[name]), name).toBe(p.baseline[name]);
    }
    // Only the kind of hint goes over the wire, never what was restored.
    expect(p.streams.gm.text()).not.toContain(p.scene.id);
  };

  it('tells the GM side, and nobody else, when a scene is restored', async () => {
    const p = await prepared();
    try {
      const res = await p.api.post(
        `${p.w}/manuscript/scenes/${p.scene.id}/revisions/${p.revisionId}/restore`,
      );
      expect(res.statusCode, res.body).toBe(200);
      await onlyTheGmSide(p);
    } finally {
      p.close();
    }
  });

  it('tells the GM side, and nobody else, when passages of a scene are brought back', async () => {
    const p = await prepared();
    try {
      const compared = await p.api.get(
        `${p.w}/manuscript/scenes/${p.scene.id}/revisions/${p.revisionId}/compare`,
      );
      expect(compared.statusCode, compared.body).toBe(200);
      const res = await p.api.post(
        `${p.w}/manuscript/scenes/${p.scene.id}/revisions/${p.revisionId}/restore-parts`,
        { base: compared.json<{ base: string }>().base, hunks: [0], parts: [] },
      );
      expect(res.statusCode, res.body).toBe(200);
      await onlyTheGmSide(p);
    } finally {
      p.close();
    }
  });

  it('tells the GM side, and nobody else, when a chapter is restored', async () => {
    const p = await prepared();
    try {
      const at = new Date(Date.now() - 3600_000).toISOString();
      const res = await p.api.post(`${p.w}/manuscript/chapters/${p.chapter.id}/restore`, { at });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<{ restoredScenes: unknown[] }>().restoredScenes).toHaveLength(1);
      await onlyTheGmSide(p);
    } finally {
      p.close();
    }
  });

  it('says nothing when the restore fails or is not allowed', async () => {
    const p = await prepared();
    try {
      const missing = await p.api.post(
        `${p.w}/manuscript/scenes/${p.scene.id}/revisions/${p.scene.id}/restore`,
      );
      expect(missing.statusCode).toBe(404);
      const denied = await p.player.api.post(
        `${p.w}/manuscript/scenes/${p.scene.id}/revisions/${p.revisionId}/restore`,
      );
      expect(denied.statusCode).toBe(403);
      const coGmChapter = await p.coGm.api.post(
        `${p.w}/manuscript/chapters/${p.chapter.id}/restore`,
        { at: 'not a date' },
      );
      expect(coGmChapter.statusCode).toBe(400);
      await sleep(300);
      for (const [name, stream] of Object.entries(p.streams)) {
        expect(p.heard(stream), name).toBe(p.baseline[name]);
      }
    } finally {
      p.close();
    }
  });
});
