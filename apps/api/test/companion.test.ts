import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Entity, MyJournal, RollLogEntry, SharedInitiative } from '@atlas/shared';
import { buildApp } from '../src/app';
import { apiClient, joinWorld, signUpWithWorld, type TestApp } from './helpers';
import { subscribeWorld, type WorldEvent } from '../src/lib/world-events';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

async function setup() {
  const ctx = await signUpWithWorld(app);
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  const player = await joinWorld(app, ctx.world.id, 'player');
  const other = await joinWorld(app, ctx.world.id, 'player');
  const reader = await joinWorld(app, ctx.world.id, 'reader');
  const commenter = await joinWorld(app, ctx.world.id, 'commenter');
  const outsider = await signUpWithWorld(app, 'Elsewhere');
  const entry = async (name: string, visibility: string) =>
    (
      await ctx.api.post(`${ctx.w}/entities`, {
        typeId: ctx.typeId('character'),
        name,
        visibility,
      })
    ).json<Entity>();
  return { ...ctx, coGm, player, other, reader, commenter, outsider, entry };
}

describe('a player rolls dice for the table', () => {
  it('logs a shared roll that the GM and every player can read', async () => {
    const s = await setup();
    const res = await s.player.api.post(`${s.w}/dice/player-roll`, { expression: '2d6+3' });
    expect(res.statusCode, res.body).toBe(200);
    const roll = res.json<RollLogEntry>();
    expect(roll.visibility).toBe('player');
    expect(roll.kind).toBe('dice');
    expect(roll.rolledBy?.name).toBe('player member');
    for (const who of [s.api, s.other.api, s.player.api]) {
      const log = (await who.get(`${s.w}/rolls`)).json<RollLogEntry[]>();
      expect(log.map((r) => r.id)).toContain(roll.id);
    }
  });

  it('keeps a roll for the GM alone when the player asks, and tells only the GMs', async () => {
    const s = await setup();
    const heard: WorldEvent[] = [];
    const stop = subscribeWorld(s.world.id, (event) => heard.push(event));
    const res = await s.player.api.post(`${s.w}/dice/player-roll`, {
      expression: 'd20',
      visibility: 'gm',
    });
    stop();
    expect(res.statusCode, res.body).toBe(200);
    const id = res.json<RollLogEntry>().id;
    expect((await s.api.get(`${s.w}/rolls`)).json<RollLogEntry[]>().map((r) => r.id)).toContain(id);
    for (const other of [s.other.api, s.player.api]) {
      expect(
        (await other.get(`${s.w}/rolls`)).json<RollLogEntry[]>().map((r) => r.id),
      ).not.toContain(id);
    }
    expect(heard.some((event) => event.type === 'rolls' && event.gmOnly)).toBe(true);
    expect(heard.some((event) => event.type === 'rolls' && !event.gmOnly)).toBe(false);
  });

  it('refuses bad dice, readers, commenters, strangers and signed-out callers', async () => {
    const s = await setup();
    const url = `${s.w}/dice/player-roll`;
    expect((await s.player.api.post(url, { expression: 'not dice' })).statusCode).toBe(400);
    expect((await s.player.api.post(url, { expression: '' })).statusCode).toBe(400);
    expect((await s.reader.api.post(url, { expression: 'd6' })).statusCode).toBe(403);
    expect((await s.commenter.api.post(url, { expression: 'd6' })).statusCode).toBe(403);
    // The GM has their own route, and a preview as a player may not change anything.
    expect((await s.api.post(url, { expression: 'd6' })).statusCode).toBe(403);
    const preview = apiClient(app, s.cookie, { 'x-view-as': 'player' });
    expect((await preview.post(url, { expression: 'd6' })).statusCode).toBe(403);
    expect((await s.outsider.api.post(url, { expression: 'd6' })).statusCode).toBe(404);
    expect((await apiClient(app, '').post(url, { expression: 'd6' })).statusCode).toBe(401);
    // Nothing was logged by any refused call.
    expect((await s.api.get(`${s.w}/rolls`)).json<RollLogEntry[]>()).toEqual([]);
  });

  it('cannot reach tables or the GM roll route', async () => {
    const s = await setup();
    expect((await s.player.api.post(`${s.w}/dice/roll`, { expression: 'd6' })).statusCode).toBe(
      403,
    );
  });
});

describe('the initiative order shared with players', () => {
  const combatants = [
    { id: 'a', name: 'Mira', initiative: 18, hp: 30, maxHp: 30, conditions: ['Prone'] },
    { id: 'b', name: 'Goblin', initiative: 12, hp: 7, maxHp: 7, conditions: [] },
    { id: 'c', name: 'Ambusher', initiative: 9, hp: 11, maxHp: 11, conditions: [], hidden: true },
  ];
  const widget = (over: object = {}) => ({
    id: 'fight',
    type: 'initiative',
    title: '',
    combatants,
    round: 2,
    turn: 1,
    ...over,
  });

  it('shows nothing until the GM shares it', async () => {
    const s = await setup();
    await s.api.put(`${s.w}/gm-screen`, { widgets: [widget()] });
    for (const who of [s.player.api, s.api]) {
      const res = await who.get(`${s.w}/initiative`);
      expect(res.statusCode).toBe(200);
      expect(res.json<{ initiative: SharedInitiative | null }>().initiative).toBeNull();
    }
  });

  it('shows names, rolls and the turn to players, but never HP, conditions or hidden ones', async () => {
    const s = await setup();
    const saved = await s.api.put(`${s.w}/gm-screen`, {
      widgets: [widget({ shareWithPlayers: true })],
    });
    expect(saved.statusCode, saved.body).toBe(200);
    for (const who of [s.player.api, s.other.api, s.coGm.api, s.api]) {
      const res = await who.get(`${s.w}/initiative`);
      expect(res.statusCode).toBe(200);
      const { initiative } = res.json<{ initiative: SharedInitiative }>();
      expect(initiative.round).toBe(2);
      expect(initiative.combatants).toEqual([
        { id: 'a', name: 'Mira', initiative: 18, active: false },
        { id: 'b', name: 'Goblin', initiative: 12, active: true },
      ]);
      expect(res.body).not.toMatch(/Ambusher|hp|maxHp|Prone|conditions/i);
    }
  });

  it('is refused to readers, commenters, strangers and signed-out callers', async () => {
    const s = await setup();
    await s.api.put(`${s.w}/gm-screen`, { widgets: [widget({ shareWithPlayers: true })] });
    const url = `${s.w}/initiative`;
    expect((await s.reader.api.get(url)).statusCode).toBe(403);
    expect((await s.commenter.api.get(url)).statusCode).toBe(403);
    expect((await s.outsider.api.get(url)).statusCode).toBe(404);
    expect((await apiClient(app, '').get(url)).statusCode).toBe(401);
    // A GM previewing as a player sees what a player would, and as a reader is refused.
    const asPlayer = await apiClient(app, s.cookie, { 'x-view-as': 'player' }).get(url);
    expect(asPlayer.statusCode).toBe(200);
    expect(asPlayer.body).not.toMatch(/Ambusher|hp/i);
    expect((await apiClient(app, s.cookie, { 'x-view-as': 'reader' }).get(url)).statusCode).toBe(
      403,
    );
  });

  it('does not tell players about a GM screen change that is not the shared fight', async () => {
    const s = await setup();
    const heard: WorldEvent[] = [];
    const stop = subscribeWorld(s.world.id, (event) => {
      if (event.type === 'initiative') heard.push(event);
    });
    try {
      // Nothing shared: a note, a clock or a private fight is nobody else's business.
      await s.api.put(`${s.w}/gm-screen`, {
        widgets: [{ id: 'n', type: 'notes', title: '', text: 'secret plan' }, widget()],
      });
      expect(heard).toEqual([]);
      // Sharing it announces it to the GMs and players only.
      await s.api.put(`${s.w}/gm-screen`, {
        widgets: [
          { id: 'n', type: 'notes', title: '', text: 'secret plan' },
          widget({ shareWithPlayers: true }),
        ],
      });
      expect(heard).toHaveLength(1);
      expect(heard[0]).toMatchObject({ type: 'initiative', scope: 'player', gmOnly: false });
      // Editing the notes alone, or a hidden combatant's HP, changes nothing players can see.
      await s.api.put(`${s.w}/gm-screen`, {
        widgets: [
          { id: 'n', type: 'notes', title: '', text: 'a different plan' },
          widget({
            shareWithPlayers: true,
            combatants: combatants.map((c) => (c.id === 'c' ? { ...c, hp: 1 } : { ...c })),
          }),
        ],
      });
      expect(heard).toHaveLength(1);
      // The next turn is something they can see.
      await s.api.put(`${s.w}/gm-screen`, {
        widgets: [widget({ shareWithPlayers: true, turn: 0 })],
      });
      expect(heard).toHaveLength(2);
      // Stopping the share is announced too, so their view empties.
      await s.api.put(`${s.w}/gm-screen`, { widgets: [widget({ shareWithPlayers: false })] });
      expect(heard).toHaveLength(3);
    } finally {
      stop();
    }
  });
});

describe('a person’s own notes, listed', () => {
  it('lists only my notes, on entries I can still see, newest first', async () => {
    const s = await setup();
    const seen = await s.entry('Known Face', 'player');
    const later = await s.entry('Second Face', 'public');
    const secret = await s.entry('Hidden Face', 'gm');
    await s.player.api.put(`${s.w}/entities/${seen.id}/journal`, { body: 'First note' });
    await s.player.api.put(`${s.w}/entities/${later.id}/journal`, { body: 'Second note' });
    await s.other.api.put(`${s.w}/entities/${seen.id}/journal`, { body: 'Someone else’s' });

    const mine = (await s.player.api.get(`${s.w}/journals`)).json<MyJournal[]>();
    expect(mine.map((n) => n.body)).toEqual(['Second note', 'First note']);
    expect(mine[0]).toMatchObject({ entityId: later.id, entityName: 'Second Face' });
    expect(JSON.stringify(mine)).not.toContain('Someone else');

    // The GM wrote a note while the entry was theirs alone, then a player never could. A GM's
    // own list includes a GM-only entry; a player's list has no way to include one.
    await s.api.put(`${s.w}/entities/${secret.id}/journal`, { body: 'GM thoughts' });
    expect((await s.api.get(`${s.w}/journals`)).json<MyJournal[]>().map((n) => n.body)).toEqual([
      'GM thoughts',
    ]);
    expect(
      (await s.other.api.get(`${s.w}/journals`)).json<MyJournal[]>().map((n) => n.body),
    ).toEqual(['Someone else’s']);
  });

  it('drops a note when the entry is hidden from the player or trashed, and brings it back with it', async () => {
    const s = await setup();
    const face = await s.entry('Known Face', 'player');
    await s.player.api.put(`${s.w}/entities/${face.id}/journal`, { body: 'Remember this' });
    const list = async () => (await s.player.api.get(`${s.w}/journals`)).json<MyJournal[]>();
    expect(await list()).toHaveLength(1);

    await s.api.patch(`${s.w}/entities/${face.id}`, { visibility: 'gm' });
    expect(await list()).toEqual([]);
    await s.api.patch(`${s.w}/entities/${face.id}`, { visibility: 'player' });
    expect(await list()).toHaveLength(1);

    await s.api.delete(`${s.w}/entities/${face.id}`);
    expect(await list()).toEqual([]);
  });

  it('is refused to readers, strangers and signed-out callers, and from a preview', async () => {
    const s = await setup();
    const url = `${s.w}/journals`;
    expect((await s.reader.api.get(url)).statusCode).toBe(403);
    expect((await s.outsider.api.get(url)).statusCode).toBe(404);
    expect((await apiClient(app, '').get(url)).statusCode).toBe(401);
    expect((await apiClient(app, s.cookie, { 'x-view-as': 'player' }).get(url)).statusCode).toBe(
      403,
    );
  });
});

describe('what a player is sent of a character', () => {
  it('serves a shared character with its visible fields, and 404s a hidden one', async () => {
    const s = await setup();
    const shared = await s.entry('Mira', 'player');
    const hidden = await s.entry('The Spy', 'gm');
    const one = await s.player.api.get(`${s.w}/entities/${shared.id}`);
    expect(one.statusCode).toBe(200);
    expect(one.json<Entity>().name).toBe('Mira');
    expect((await s.player.api.get(`${s.w}/entities/${hidden.id}`)).statusCode).toBe(404);
    const list = (await s.player.api.get(`${s.w}/entities?typeId=${s.typeId('character')}`)).json<{
      items: { name: string }[];
    }>();
    expect(list.items.map((i) => i.name)).toEqual(['Mira']);
  });
});
