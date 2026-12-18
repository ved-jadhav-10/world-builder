import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  MAX_LIBRARY_ITEMS,
  MAX_LIBRARY_ITEM_BYTES,
  MAX_SHARED_LIBRARIES,
  type Entity,
  type EntityType,
  type EntryTemplate,
  type LibraryCopyPlan,
  type LibraryCopyResult,
  type LibraryItem,
  type LibraryItemPage,
  type LibraryItemSummary,
  type LibraryMember,
  type LibraryPerson,
  type LibrarySaveResult,
  type LibrarySummary,
  type RollTable,
  type Tag,
  type SystemPackState,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { contentLibraries, contentLibraryItems, user, worlds } from '../src/db/schema';
import { env } from '../src/env';
import { subscribeWorld, type WorldEvent } from '../src/lib/world-events';
import {
  apiClient,
  joinWorld,
  PASSWORD,
  signUp,
  signUpWithWorld,
  type ApiClient,
  type TestApp,
} from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const p = (text: string, marks?: unknown[]) => ({
  type: 'paragraph',
  content: [{ type: 'text', text, ...(marks ? { marks } : {}) }],
});
const secretBlock = (text: string) => ({ type: 'secretBlock', content: [p(text)] });
const doc = (...content: unknown[]) => ({ type: 'doc', content });

const statBlock = {
  size: 'Small',
  kind: 'Fey (Goblinoid)',
  alignment: 'Chaotic Neutral',
  ac: 15,
  acNote: 'leather armor, shield',
  hp: 10,
  hpFormula: '3d6',
  speed: '30 ft.',
  abilities: { str: 8, dex: 15, con: 10, int: 10, wis: 8, cha: 8 },
  cr: '1/4',
};

const idOf = async (email: string) =>
  (await db.select({ id: user.id }).from(user).where(eq(user.email, email)))[0]!.id;

/** A world with a GM, a co-GM, a player and a reader, and a "Spy" type with a GM-only field. */
async function setup() {
  const gm = await signUpWithWorld(app);
  const coGm = await joinWorld(app, gm.world.id, 'editor');
  const player = await joinWorld(app, gm.world.id, 'player');
  const reader = await joinWorld(app, gm.world.id, 'reader');
  const ids = {
    gm: await idOf(gm.email),
    coGm: await idOf(coGm.email),
    player: await idOf(player.email),
    reader: await idOf(reader.email),
  };
  const w = gm.w;
  const typeRes = await gm.api.post(`${w}/entity-types`, {
    name: 'Spy',
    fieldSchema: [
      { key: 'codename', label: 'Codename', type: 'text' },
      { key: 'handler', label: 'Handler', type: 'text', gmOnly: true },
    ],
  });
  expect(typeRes.statusCode, typeRes.body).toBe(201);
  const spyType = typeRes.json<EntityType>();
  const entry = async (name: string, extra: object = {}) => {
    const res = await gm.api.post(`${w}/entities`, {
      typeId: spyType.id,
      name,
      visibility: 'public',
      ...extra,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const spy = await entry('Mira', {
    summary: 'A courier.',
    fields: { codename: 'Sparrow', handler: 'Lord Vane' },
    body: doc(
      p('Seen at the docks.'),
      secretBlock('She sells maps to the enemy.'),
      p('See the captain', [{ type: 'link', attrs: { href: `/w/x/e/${randomUUID()}` } }]),
    ),
  });
  return { gm, coGm, player, reader, ids, w, spyType, spy, entry };
}

const save = (
  api: ApiClient,
  w: string,
  libraryId: string,
  kind: string,
  sourceId: string,
  extra: object = {},
) => api.post(`${w}/library/save`, { libraryId, kind, sourceId, ...extra });

async function personal(api: ApiClient) {
  const list = (await api.get('/library')).json<LibrarySummary[]>();
  return list.find((l) => l.kind === 'personal')!;
}
async function makeShared(api: ApiClient, name = 'Party pool') {
  const res = await api.post('/library', { name });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<LibrarySummary>();
}
async function addPerson(api: ApiClient, libraryId: string, userId: string, role = 'editor') {
  return api.post(`/library/${libraryId}/members`, { userId, role });
}
async function items(api: ApiClient, libraryId: string, query = '') {
  const res = await api.get(`/library/${libraryId}/items${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<LibraryItemPage>();
}
async function snapshotOf(api: ApiClient, libraryId: string, itemId: string) {
  const res = await api.get(`/library/${libraryId}/items/${itemId}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<LibraryItem>();
}
const json = (value: unknown) => JSON.stringify(value);

describe('libraries', () => {
  it('make a personal library on first use, and only one', async () => {
    const { api } = await signUp(app);
    const first = (await api.get('/library')).json<LibrarySummary[]>();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      kind: 'personal',
      role: 'owner',
      memberCount: 0,
      itemCount: 0,
    });
    const again = (await api.get('/library')).json<LibrarySummary[]>();
    expect(again).toHaveLength(1);
    expect(again[0]!.id).toBe(first[0]!.id);
  });

  it('need a session, and keep a person’s libraries to that person', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/library' })).statusCode).toBe(401);
    const a = await signUp(app);
    const b = await signUp(app);
    const mine = await personal(a.api);
    expect((await b.api.get(`/library/${mine.id}/items`)).statusCode).toBe(404);
    expect((await b.api.get(`/library/${mine.id}/members`)).statusCode).toBe(404);
    expect((await b.api.patch(`/library/${mine.id}`, { name: 'x' })).statusCode).toBe(404);
    expect((await b.api.delete(`/library/${mine.id}`)).statusCode).toBe(404);
  });

  it('can be made, renamed and deleted by their owner, and the personal one cannot', async () => {
    const { api } = await signUp(app);
    const lib = await makeShared(api, '  Homebrew  ');
    expect(lib).toMatchObject({ name: 'Homebrew', kind: 'shared', role: 'owner' });
    expect(
      (await api.patch(`/library/${lib.id}`, { name: 'Pool' })).json<LibrarySummary>().name,
    ).toBe('Pool');
    expect((await api.post('/library', { name: '  ' })).statusCode).toBe(400);
    const mine = await personal(api);
    expect((await api.patch(`/library/${mine.id}`, { name: 'x' })).statusCode).toBe(400);
    expect((await api.delete(`/library/${mine.id}`)).statusCode).toBe(400);
    expect((await api.delete(`/library/${lib.id}`)).statusCode).toBe(204);
    expect((await api.get(`/library/${lib.id}/items`)).statusCode).toBe(404);
  });

  it('limit how many shared libraries one person owns', async () => {
    const { api } = await signUp(app);
    for (let i = 0; i < MAX_SHARED_LIBRARIES; i++) await makeShared(api, `Pool ${i}`);
    expect((await api.post('/library', { name: 'One too many' })).statusCode).toBe(409);
  });
});

describe('people in a library', () => {
  it('lists only people who share a world, by name and id alone', async () => {
    const ctx = await setup();
    const stranger = await signUp(app, 'Stranger');
    const people = (await ctx.gm.api.get('/library/people')).json<LibraryPerson[]>();
    expect(people.map((x) => x.id).sort()).toEqual(
      [ctx.ids.coGm, ctx.ids.player, ctx.ids.reader].sort(),
    );
    expect(people.map((x) => x.id)).not.toContain(ctx.ids.gm);
    expect(people.map((x) => x.id)).not.toContain(await idOf(stranger.email));
    expect(Object.keys(people[0]!).sort()).toEqual(['id', 'name']);
    // A player sees the others in the same world too, whatever their roles.
    const forPlayer = (await ctx.player.api.get('/library/people')).json<LibraryPerson[]>();
    expect(forPlayer.map((x) => x.id)).toContain(ctx.ids.gm);
  });

  it('are added by the owner, and only from people who share a world', async () => {
    const ctx = await setup();
    const lib = await makeShared(ctx.gm.api);
    const stranger = await signUp(app);
    const strangerId = await idOf(stranger.email);

    expect((await addPerson(ctx.gm.api, lib.id, strangerId)).statusCode).toBe(400);
    expect((await addPerson(ctx.gm.api, lib.id, 'no-such-user')).statusCode).toBe(400);
    expect((await addPerson(ctx.gm.api, lib.id, ctx.ids.gm)).statusCode).toBe(400);

    const added = await addPerson(ctx.gm.api, lib.id, ctx.ids.player, 'viewer');
    expect(added.statusCode, added.body).toBe(201);
    const members = added.json<LibraryMember[]>();
    expect(members.map((m) => [m.userId, m.role])).toEqual([
      [ctx.ids.gm, 'owner'],
      [ctx.ids.player, 'viewer'],
    ]);
    expect((await addPerson(ctx.gm.api, lib.id, ctx.ids.player)).statusCode).toBe(409);

    // The new member sees the library; others do not; a member cannot add people.
    expect(
      (await ctx.player.api.get('/library')).json<LibrarySummary[]>().map((l) => l.id),
    ).toContain(lib.id);
    expect((await ctx.reader.api.get(`/library/${lib.id}/items`)).statusCode).toBe(404);
    expect((await addPerson(ctx.player.api, lib.id, ctx.ids.reader)).statusCode).toBe(403);
    const mine = await personal(ctx.gm.api);
    expect((await addPerson(ctx.gm.api, mine.id, ctx.ids.player)).statusCode).toBe(400);
  });

  it('can change role, be removed, or leave; the owner cannot leave', async () => {
    const ctx = await setup();
    const lib = await makeShared(ctx.gm.api);
    await addPerson(ctx.gm.api, lib.id, ctx.ids.player, 'viewer');
    await addPerson(ctx.gm.api, lib.id, ctx.ids.reader, 'viewer');

    const changed = await ctx.gm.api.patch(`/library/${lib.id}/members/${ctx.ids.player}`, {
      role: 'editor',
    });
    expect(changed.json<LibraryMember[]>().find((m) => m.userId === ctx.ids.player)!.role).toBe(
      'editor',
    );
    expect(
      (
        await ctx.player.api.patch(`/library/${lib.id}/members/${ctx.ids.reader}`, {
          role: 'editor',
        })
      ).statusCode,
    ).toBe(403);
    // A member cannot remove someone else, but can leave.
    expect(
      (await ctx.player.api.delete(`/library/${lib.id}/members/${ctx.ids.reader}`)).statusCode,
    ).toBe(403);
    expect(
      (await ctx.player.api.delete(`/library/${lib.id}/members/${ctx.ids.player}`)).statusCode,
    ).toBe(204);
    expect((await ctx.player.api.get(`/library/${lib.id}/items`)).statusCode).toBe(404);
    expect(
      (await ctx.gm.api.delete(`/library/${lib.id}/members/${ctx.ids.reader}`)).statusCode,
    ).toBe(204);
    expect((await ctx.gm.api.delete(`/library/${lib.id}/members/${ctx.ids.gm}`)).statusCode).toBe(
      400,
    );
  });
});

describe('saving an entry', () => {
  it('keeps everything when a GM saves into their own library, and the copy is frozen', async () => {
    const ctx = await setup();
    const mine = await personal(ctx.gm.api);
    const res = await save(ctx.gm.api, ctx.w, mine.id, 'entry', ctx.spy.id);
    expect(res.statusCode, res.body).toBe(201);
    const { item, notes } = res.json<LibrarySaveResult>();
    expect(item).toMatchObject({ kind: 'entry', name: 'Mira', gmContent: true, leftOut: false });
    expect(notes).toContain('Pictures are not kept in the library');
    const full = await snapshotOf(ctx.gm.api, mine.id, item.id);
    const snap = full.snapshot;
    if (snap.kind !== 'entry') throw new Error('not an entry');
    expect(snap.fields).toEqual({ codename: 'Sparrow', handler: 'Lord Vane' });
    expect(json(snap.body)).toContain('She sells maps to the enemy.');
    expect(json(snap.body)).toContain('secretBlock');
    // Links to entries are plain names.
    expect(json(snap.body)).toContain('See the captain');
    expect(json(snap.body)).not.toContain('/e/');

    // Editing the source later changes nothing in the library.
    await ctx.gm.api.patch(`${ctx.w}/entities/${ctx.spy.id}`, { name: 'Changed', summary: 'X' });
    const again = await snapshotOf(ctx.gm.api, mine.id, item.id);
    expect(again.name).toBe('Mira');
    expect(again.snapshot).toEqual(snap);
  });

  it('leaves secrets out when a GM saves into a shared library with players in it', async () => {
    const ctx = await setup();
    const lib = await makeShared(ctx.gm.api);
    await addPerson(ctx.gm.api, lib.id, ctx.ids.player, 'viewer');
    const res = await save(ctx.gm.api, ctx.w, lib.id, 'entry', ctx.spy.id);
    expect(res.statusCode, res.body).toBe(201);
    const { item, notes } = res.json<LibrarySaveResult>();
    expect(notes).toContain('Secret blocks and GM-only fields are left out of shared libraries');
    expect(item).toMatchObject({ gmContent: false, leftOut: true });
    const text = json(await snapshotOf(ctx.gm.api, lib.id, item.id));
    expect(text).toContain('Sparrow');
    expect(text).toContain('Seen at the docks.');
    expect(text).not.toContain('Lord Vane');
    expect(text).not.toContain('Handler');
    expect(text).not.toContain('maps to the enemy');
    expect(text).not.toContain('secretBlock');
    // The player in the library is shown the same safe copy.
    expect(json(await snapshotOf(ctx.player.api, lib.id, item.id))).not.toContain('Lord Vane');
  });

  it('judges conditional text by the world’s variables and hides a field that waits for a day', async () => {
    const ctx = await setup();
    await ctx.gm.api.post(`${ctx.w}/variables`, { name: 'war', kind: 'yes_no', value: 'true' });
    const type = (
      await ctx.gm.api.post(`${ctx.w}/entity-types`, {
        name: 'Rumoured',
        fieldSchema: [
          { key: 'rumour', label: 'Rumour', type: 'text', revealDay: 50 },
          { key: 'open', label: 'Open', type: 'text' },
        ],
      })
    ).json<EntityType>();
    const entry = (
      await ctx.gm.api.post(`${ctx.w}/entities`, {
        typeId: type.id,
        name: 'Waits',
        visibility: 'public',
        fields: { rumour: 'The king is ill', open: 'Hello' },
        body: doc(
          p('Start'),
          {
            type: 'conditionalBlock',
            attrs: { condition: 'war' },
            content: [p('Only in war')],
          },
          {
            type: 'conditionalBlock',
            attrs: { condition: 'not war' },
            content: [p('Only in peace')],
          },
        ),
      })
    ).json<Entity>();
    const lib = await makeShared(ctx.gm.api);
    await addPerson(ctx.gm.api, lib.id, ctx.ids.player, 'viewer');
    const { item } = (
      await save(ctx.gm.api, ctx.w, lib.id, 'entry', entry.id)
    ).json<LibrarySaveResult>();
    const text = json((await snapshotOf(ctx.gm.api, lib.id, item.id)).snapshot);
    expect(text).toContain('Only in war');
    expect(text).not.toContain('Only in peace');
    expect(text).not.toContain('conditionalBlock');
    expect(text).not.toContain('The king is ill');
    expect(text).toContain('Hello');

    // The GM's own copy keeps both blocks and the field.
    const mine = await personal(ctx.gm.api);
    const own = (
      await save(ctx.gm.api, ctx.w, mine.id, 'entry', entry.id)
    ).json<LibrarySaveResult>();
    const ownText = json((await snapshotOf(ctx.gm.api, mine.id, own.item.id)).snapshot);
    expect(ownText).toContain('Only in peace');
    expect(ownText).toContain('The king is ill');

    // Once the world's day has come, a player's copy has the field.
    expect((await ctx.gm.api.put(`${ctx.w}/calendar/today`, { day: 60 })).statusCode).toBe(200);
    const later = (
      await save(ctx.player.api, ctx.w, (await personal(ctx.player.api)).id, 'entry', entry.id)
    ).json<LibrarySaveResult>();
    expect(
      json(
        (await snapshotOf(ctx.player.api, (await personal(ctx.player.api)).id, later.item.id))
          .snapshot,
      ),
    ).toContain('The king is ill');
  });

  it('keeps everything for a library only co-GMs are in, and hides it from anyone added later', async () => {
    const ctx = await setup();
    const lib = await makeShared(ctx.gm.api, 'GMs');
    await addPerson(ctx.gm.api, lib.id, ctx.ids.coGm, 'editor');
    const res = await save(ctx.gm.api, ctx.w, lib.id, 'entry', ctx.spy.id);
    const { item, notes } = res.json<LibrarySaveResult>();
    expect(item.gmContent).toBe(true);
    expect(notes).not.toContain(
      'Secret blocks and GM-only fields are left out of shared libraries',
    );
    expect(json((await snapshotOf(ctx.coGm.api, lib.id, item.id)).snapshot)).toContain('Lord Vane');

    // A player added afterwards does not see the item at all: not in the list, not by id, not in the count.
    await addPerson(ctx.gm.api, lib.id, ctx.ids.player, 'viewer');
    expect((await items(ctx.player.api, lib.id)).items).toHaveLength(0);
    expect((await ctx.player.api.get(`/library/${lib.id}/items/${item.id}`)).statusCode).toBe(404);
    const summary = (await ctx.player.api.get('/library')).json<LibrarySummary[]>();
    expect(summary.find((l) => l.id === lib.id)!.itemCount).toBe(0);
    expect(
      (
        await ctx.player.api.post(`/worlds/${ctx.gm.world.id}/library/copy`, {
          libraryId: lib.id,
          itemId: item.id,
        })
      ).statusCode,
    ).toBe(403);
    // The co-GM and the owner still see it.
    expect((await items(ctx.coGm.api, lib.id)).items).toHaveLength(1);
    expect((await items(ctx.gm.api, lib.id)).items).toHaveLength(1);
  });

  it('stops showing GM-only items to a member who is no longer a co-GM of the world', async () => {
    const ctx = await setup();
    const lib = await makeShared(ctx.gm.api, 'GMs');
    await addPerson(ctx.gm.api, lib.id, ctx.ids.coGm, 'viewer');
    const { item } = (
      await save(ctx.gm.api, ctx.w, lib.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    expect((await items(ctx.coGm.api, lib.id)).items).toHaveLength(1);
    const demote = await ctx.gm.api.patch(`${ctx.w}/members/${ctx.ids.coGm}`, { role: 'player' });
    expect(demote.statusCode, demote.body).toBe(204);
    expect((await items(ctx.coGm.api, lib.id)).items).toHaveLength(0);
    expect((await ctx.coGm.api.get(`/library/${lib.id}/items/${item.id}`)).statusCode).toBe(404);
  });

  it('gives a player only what they can see, and a hidden entry does not exist for them', async () => {
    const ctx = await setup();
    const hidden = await ctx.entry('Hidden spy', { visibility: 'gm' });
    const mine = await personal(ctx.player.api);
    expect((await save(ctx.player.api, ctx.w, mine.id, 'entry', hidden.id)).statusCode).toBe(404);
    const heldBack = await ctx.entry('Later', { visibility: 'public', revealDay: 500 });
    expect((await save(ctx.player.api, ctx.w, mine.id, 'entry', heldBack.id)).statusCode).toBe(404);

    const res = await save(ctx.player.api, ctx.w, mine.id, 'entry', ctx.spy.id);
    expect(res.statusCode, res.body).toBe(201);
    const { item } = res.json<LibrarySaveResult>();
    expect(item).toMatchObject({ gmContent: false, leftOut: true });
    const text = json((await snapshotOf(ctx.player.api, mine.id, item.id)).snapshot);
    expect(text).toContain('Sparrow');
    expect(text).not.toContain('Lord Vane');
    expect(text).not.toContain('maps to the enemy');
    expect(text).not.toContain('Handler');
  });

  it('shows a player a GM-only field the GM showed on that entry, and a reader never', async () => {
    const ctx = await setup();
    await ctx.gm.api.patch(`${ctx.w}/entities/${ctx.spy.id}`, { revealedFields: ['handler'] });
    const pMine = await personal(ctx.player.api);
    const rMine = await personal(ctx.reader.api);
    const fromPlayer = (
      await save(ctx.player.api, ctx.w, pMine.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    const fromReader = (
      await save(ctx.reader.api, ctx.w, rMine.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    expect(
      json((await snapshotOf(ctx.player.api, pMine.id, fromPlayer.item.id)).snapshot),
    ).toContain('Lord Vane');
    expect(
      json((await snapshotOf(ctx.reader.api, rMine.id, fromReader.item.id)).snapshot),
    ).not.toContain('Lord Vane');
    // A GM saving for a shared library does not carry the shown field along.
    const shared = await makeShared(ctx.gm.api);
    await addPerson(ctx.gm.api, shared.id, ctx.ids.player, 'viewer');
    const fromGm = (
      await save(ctx.gm.api, ctx.w, shared.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    expect(json((await snapshotOf(ctx.gm.api, shared.id, fromGm.item.id)).snapshot)).not.toContain(
      'Lord Vane',
    );
  });

  it('never saves GM-only stat blocks into a shared library', async () => {
    const ctx = await setup();
    await ctx.gm.api.put(`${ctx.w}/system-pack`, { system: 'dnd5e_2024' });
    const types = (await ctx.gm.api.get(`${ctx.w}/entity-types`)).json<EntityType[]>();
    const creature = types.find((t) => t.key === 'creature')!;
    const goblin = (
      await ctx.gm.api.post(`${ctx.w}/entities`, {
        typeId: creature.id,
        name: 'Goblin',
        visibility: 'public',
        fields: { stat_block: statBlock },
      })
    ).json<Entity>();
    const shared = await makeShared(ctx.gm.api);
    await addPerson(ctx.gm.api, shared.id, ctx.ids.player, 'viewer');
    const a = (
      await save(ctx.gm.api, ctx.w, shared.id, 'entry', goblin.id)
    ).json<LibrarySaveResult>();
    expect(a.item.gameSystem).toBeNull();
    const sharedText = json((await snapshotOf(ctx.gm.api, shared.id, a.item.id)).snapshot);
    expect(sharedText).not.toContain('Chaotic Neutral');
    expect(sharedText).not.toContain('stat_block');
    // And the creature type, saved the same way, does not name the GM-only field.
    const t = (
      await save(ctx.gm.api, ctx.w, shared.id, 'type', creature.id)
    ).json<LibrarySaveResult>();
    expect(json((await snapshotOf(ctx.gm.api, shared.id, t.item.id)).snapshot)).not.toContain(
      'Stat block',
    );
    // Personal: kept, with its game system.
    const mine = await personal(ctx.gm.api);
    const b = (
      await save(ctx.gm.api, ctx.w, mine.id, 'entry', goblin.id)
    ).json<LibrarySaveResult>();
    expect(b.item.gameSystem).toBe('dnd5e_2024');
    expect(json((await snapshotOf(ctx.gm.api, mine.id, b.item.id)).snapshot)).toContain(
      'Chaotic Neutral',
    );
    // A player cannot get the stat block either.
    const pMine = await personal(ctx.player.api);
    const c = (
      await save(ctx.player.api, ctx.w, pMine.id, 'entry', goblin.id)
    ).json<LibrarySaveResult>();
    expect(json((await snapshotOf(ctx.player.api, pMine.id, c.item.id)).snapshot)).not.toContain(
      'Chaotic Neutral',
    );
  });

  it('refuses a "view as" preview, which is read-only', async () => {
    const ctx = await setup();
    const mine = await personal(ctx.gm.api);
    for (const view of ['player', 'reader', 'public']) {
      const preview = apiClient(app, ctx.gm.cookie, { 'x-view-as': view });
      const res = await save(preview, ctx.w, mine.id, 'entry', ctx.spy.id);
      expect(res.statusCode, view).toBe(403);
    }
    expect((await items(ctx.gm.api, mine.id)).total).toBe(0);
    // Copying into the world from a preview is refused too.
    const saved = (
      await save(ctx.gm.api, ctx.w, mine.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    const preview = apiClient(app, ctx.gm.cookie, { 'x-view-as': 'player' });
    expect(
      (await preview.post(`${ctx.w}/library/copy`, { libraryId: mine.id, itemId: saved.item.id }))
        .statusCode,
    ).toBe(403);
    expect(
      (await preview.get(`${ctx.w}/library/plan?libraryId=${mine.id}&itemId=${saved.item.id}`))
        .statusCode,
    ).toBe(403);
  });

  it('needs a library the person can add to, and a source in the world', async () => {
    const ctx = await setup();
    const lib = await makeShared(ctx.gm.api);
    await addPerson(ctx.gm.api, lib.id, ctx.ids.player, 'viewer');
    await addPerson(ctx.gm.api, lib.id, ctx.ids.reader, 'editor');
    // A viewer can only copy.
    expect((await save(ctx.player.api, ctx.w, lib.id, 'entry', ctx.spy.id)).statusCode).toBe(403);
    // An editor who is a reader of the world saves through the reader's eyes.
    const r = await save(ctx.reader.api, ctx.w, lib.id, 'entry', ctx.spy.id);
    expect(r.statusCode, r.body).toBe(201);
    // Someone else's library, and a source from another world, are not found.
    const other = await signUpWithWorld(app);
    const theirs = await personal(other.api);
    expect((await save(ctx.gm.api, ctx.w, theirs.id, 'entry', ctx.spy.id)).statusCode).toBe(404);
    expect((await save(other.api, other.w, theirs.id, 'entry', ctx.spy.id)).statusCode).toBe(404);
    // A signed-out request, and a stranger to the world, get nothing.
    expect(
      (await app.inject({ method: 'POST', url: `/api${ctx.w}/library/save`, payload: {} }))
        .statusCode,
    ).toBe(401);
    expect((await save(other.api, ctx.w, theirs.id, 'entry', ctx.spy.id)).statusCode).toBe(404);
  });

  it('refuses what is too big, and a library that is full', async () => {
    const ctx = await setup();
    const mine = await personal(ctx.gm.api);
    const big = await ctx.entry('Big', {
      body: doc(...Array.from({ length: 40 }, (_, i) => p(`${i} ${'lorem ipsum '.repeat(700)}`))),
    });
    const tooBig = await save(ctx.gm.api, ctx.w, mine.id, 'entry', big.id);
    expect(tooBig.statusCode, tooBig.body).toBe(413);
    expect(tooBig.body).toContain(`${MAX_LIBRARY_ITEM_BYTES / 1024} KB`);

    await db.insert(contentLibraryItems).values(
      Array.from({ length: MAX_LIBRARY_ITEMS }, (_, i) => ({
        libraryId: mine.id,
        kind: 'table',
        name: `T${i}`,
        snapshot: {
          kind: 'table' as const,
          description: '',
          rows: [],
          chained: [],
          gameSystem: null,
        },
        bytes: 10,
      })),
    );
    const full = await save(ctx.gm.api, ctx.w, mine.id, 'entry', ctx.spy.id);
    expect(full.statusCode, full.body).toBe(409);
  });
});

describe('saving tables, types and templates', () => {
  it('saves a table with its rows and the tables it rolls into', async () => {
    const ctx = await setup();
    const table = (
      await ctx.gm.api.post(`${ctx.w}/tables`, {
        name: 'Omens',
        description: 'Strange signs',
        visibility: 'gm',
        rows: [
          { weight: 2, text: 'A crow, then {{Weather}}' },
          { weight: 1, text: 'Nothing' },
        ],
      })
    ).json<RollTable>();
    const mine = await personal(ctx.gm.api);
    const { item } = (
      await save(ctx.gm.api, ctx.w, mine.id, 'table', table.id)
    ).json<LibrarySaveResult>();
    expect(item).toMatchObject({ kind: 'table', name: 'Omens', detail: '2 rows' });
    const snap = (await snapshotOf(ctx.gm.api, mine.id, item.id)).snapshot;
    expect(snap).toMatchObject({
      description: 'Strange signs',
      chained: ['Weather'],
      rows: [
        { weight: 2, text: 'A crow, then {{Weather}}' },
        { weight: 1, text: 'Nothing' },
      ],
    });
  });

  it('shows a player only the tables shared with them', async () => {
    const ctx = await setup();
    const shown = (
      await ctx.gm.api.post(`${ctx.w}/tables`, {
        name: 'Shown',
        visibility: 'player',
        rows: [{ weight: 1, text: 'a' }],
      })
    ).json<RollTable>();
    const secret = (
      await ctx.gm.api.post(`${ctx.w}/tables`, {
        name: 'Secret',
        visibility: 'gm',
        rows: [{ weight: 1, text: 'b' }],
      })
    ).json<RollTable>();
    const mine = await personal(ctx.player.api);
    expect((await save(ctx.player.api, ctx.w, mine.id, 'table', shown.id)).statusCode).toBe(201);
    expect((await save(ctx.player.api, ctx.w, mine.id, 'table', secret.id)).statusCode).toBe(404);
  });

  it('saves an entry type with its fields, and a player gets only the fields they may know', async () => {
    const ctx = await setup();
    const gmMine = await personal(ctx.gm.api);
    const full = (
      await save(ctx.gm.api, ctx.w, gmMine.id, 'type', ctx.spyType.id)
    ).json<LibrarySaveResult>();
    expect(json((await snapshotOf(ctx.gm.api, gmMine.id, full.item.id)).snapshot)).toContain(
      'Handler',
    );
    const pMine = await personal(ctx.player.api);
    const safe = (
      await save(ctx.player.api, ctx.w, pMine.id, 'type', ctx.spyType.id)
    ).json<LibrarySaveResult>();
    const text = json((await snapshotOf(ctx.player.api, pMine.id, safe.item.id)).snapshot);
    expect(text).toContain('Codename');
    expect(text).not.toContain('Handler');
  });

  it('saves a template for the GM only, cut like an entry for a shared library', async () => {
    const ctx = await setup();
    const template = (
      await ctx.gm.api.post(`${ctx.w}/templates`, { entityId: ctx.spy.id, name: 'Spy sheet' })
    ).json<EntryTemplate>();
    const pMine = await personal(ctx.player.api);
    expect((await save(ctx.player.api, ctx.w, pMine.id, 'template', template.id)).statusCode).toBe(
      403,
    );
    const shared = await makeShared(ctx.gm.api);
    await addPerson(ctx.gm.api, shared.id, ctx.ids.player, 'viewer');
    const { item } = (
      await save(ctx.gm.api, ctx.w, shared.id, 'template', template.id)
    ).json<LibrarySaveResult>();
    const text = json((await snapshotOf(ctx.gm.api, shared.id, item.id)).snapshot);
    expect(text).toContain('Sparrow');
    expect(text).not.toContain('Lord Vane');
    expect(text).not.toContain('maps to the enemy');
  });
});

describe('items', () => {
  it('can be searched, filtered, renamed, given a note and deleted', async () => {
    const ctx = await setup();
    const mine = await personal(ctx.gm.api);
    const a = (
      await save(ctx.gm.api, ctx.w, mine.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    const second = await ctx.entry('Orlan');
    await save(ctx.gm.api, ctx.w, mine.id, 'entry', second.id);
    await save(ctx.gm.api, ctx.w, mine.id, 'type', ctx.spyType.id);
    expect((await items(ctx.gm.api, mine.id)).items.map((i) => i.name)).toEqual([
      'Mira',
      'Orlan',
      'Spy',
    ]);
    expect((await items(ctx.gm.api, mine.id, '?q=orl')).items.map((i) => i.name)).toEqual([
      'Orlan',
    ]);
    expect((await items(ctx.gm.api, mine.id, '?q=%25')).total).toBe(0);
    expect((await items(ctx.gm.api, mine.id, '?kind=type')).items.map((i) => i.name)).toEqual([
      'Spy',
    ]);
    const page = await items(ctx.gm.api, mine.id, '?limit=2');
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).toBe(2);
    expect((await items(ctx.gm.api, mine.id, '?limit=2&cursor=2')).nextCursor).toBeNull();

    const renamed = await ctx.gm.api.patch(`/library/${mine.id}/items/${a.item.id}`, {
      name: 'Mira the courier',
      note: 'Use in act two',
    });
    expect(renamed.json<LibraryItem>()).toMatchObject({
      name: 'Mira the courier',
      note: 'Use in act two',
    });
    expect((await ctx.gm.api.patch(`/library/${mine.id}/items/${a.item.id}`, {})).statusCode).toBe(
      400,
    );
    expect((await ctx.gm.api.delete(`/library/${mine.id}/items/${a.item.id}`)).statusCode).toBe(
      204,
    );
    expect((await ctx.gm.api.get(`/library/${mine.id}/items/${a.item.id}`)).statusCode).toBe(404);
  });

  it('can be changed and removed by editors but not viewers', async () => {
    const ctx = await setup();
    const lib = await makeShared(ctx.gm.api);
    await addPerson(ctx.gm.api, lib.id, ctx.ids.player, 'viewer');
    await addPerson(ctx.gm.api, lib.id, ctx.ids.reader, 'editor');
    const { item } = (
      await save(ctx.gm.api, ctx.w, lib.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    expect(
      (await ctx.player.api.patch(`/library/${lib.id}/items/${item.id}`, { name: 'x' })).statusCode,
    ).toBe(403);
    expect((await ctx.player.api.delete(`/library/${lib.id}/items/${item.id}`)).statusCode).toBe(
      403,
    );
    expect(
      (await ctx.reader.api.patch(`/library/${lib.id}/items/${item.id}`, { name: 'Renamed' }))
        .statusCode,
    ).toBe(200);
    expect((await ctx.reader.api.delete(`/library/${lib.id}/items/${item.id}`)).statusCode).toBe(
      204,
    );
  });

  it('survive their world being deleted', async () => {
    const ctx = await setup();
    const mine = await personal(ctx.gm.api);
    const { item } = (
      await save(ctx.gm.api, ctx.w, mine.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    await db.delete(worlds).where(eq(worlds.id, ctx.gm.world.id));
    const kept = await snapshotOf(ctx.gm.api, mine.id, item.id);
    expect(kept.sourceWorldName).toBe('Aerth');
    expect(json(kept.snapshot)).toContain('Sparrow');
  });
});

describe('copying into a world', () => {
  async function seeded() {
    const ctx = await setup();
    const mine = await personal(ctx.gm.api);
    const { item } = (
      await save(ctx.gm.api, ctx.w, mine.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    const target = await signUpWithWorld(app, 'Elsewhere');
    return { ...ctx, mine, item, target };
  }
  const copy = (api: ApiClient, w: string, body: object) => api.post(`${w}/library/copy`, body);

  it('asks which type to use when the world has none like it, then brings it along', async () => {
    const ctx = await seeded();
    // The target world is a different person's world: the GM has to be a co-GM there.
    const gmUser = await joinAs(ctx, 'editor');
    const plan = (
      await gmUser.api.get(
        `${ctx.target.w}/library/plan?libraryId=${ctx.mine.id}&itemId=${ctx.item.id}`,
      )
    ).json<LibraryCopyPlan>();
    expect(plan).toMatchObject({
      kind: 'entry',
      itemType: { key: 'spy', name: 'Spy' },
      matchTypeId: null,
      canBringType: true,
    });
    expect(plan.types.length).toBeGreaterThan(3);

    const missing = await copy(gmUser.api, ctx.target.w, {
      libraryId: ctx.mine.id,
      itemId: ctx.item.id,
    });
    expect(missing.statusCode).toBe(400);

    const made = await copy(gmUser.api, ctx.target.w, {
      libraryId: ctx.mine.id,
      itemId: ctx.item.id,
      bringType: true,
    });
    expect(made.statusCode, made.body).toBe(201);
    const result = made.json<LibraryCopyResult>();
    expect(result.notes.join(' ')).toContain('Made the “Spy” type');
    const entry = (
      await ctx.target.api.get(`${ctx.target.w}${result.path.replace('/e/', '/entities/')}`)
    ).json<Entity>();
    expect(entry).toMatchObject({
      name: 'Mira',
      summary: 'A courier.',
      visibility: 'gm',
      fields: { codename: 'Sparrow', handler: 'Lord Vane' },
    });
    expect(json(entry.body)).toContain('maps to the enemy');
    // A fresh entry with new ids, and nothing in the library changed.
    expect(entry.id).not.toBe(ctx.spy.id);
    expect((await items(ctx.gm.api, ctx.mine.id)).total).toBe(1);
    // The type now exists, so the next copy matches it.
    const second = (
      await copy(gmUser.api, ctx.target.w, { libraryId: ctx.mine.id, itemId: ctx.item.id })
    ).json<LibraryCopyResult>();
    expect(second.id).not.toBe(result.id);
  });

  async function joinAs(ctx: Awaited<ReturnType<typeof seeded>>, role: 'editor' | 'player') {
    // Make the GM (library owner) a member of the target world, signing in as the same person.
    const { worldMembers } = await import('../src/db/schema');
    await db
      .insert(worldMembers)
      .values({ worldId: ctx.target.world.id, userId: ctx.ids.gm, role });
    return ctx.gm;
  }

  it('matches fields by key into a chosen type and says what was left out', async () => {
    const ctx = await seeded();
    const gmUser = await joinAs(ctx, 'editor');
    const character = ctx.target.typeId('character');
    await ctx.target.api.patch(`${ctx.target.w}/entity-types/${character}`, {
      fieldSchema: [{ key: 'codename', label: 'Codename', type: 'text' }],
    });
    const res = await copy(gmUser.api, ctx.target.w, {
      libraryId: ctx.mine.id,
      itemId: ctx.item.id,
      typeId: character,
    });
    expect(res.statusCode, res.body).toBe(201);
    const out = res.json<LibraryCopyResult>();
    expect(out.notes.join(' ')).toContain('Handler');
    const entry = (await ctx.target.api.get(`${ctx.target.w}/entities/${out.id}`)).json<Entity>();
    expect(entry.fields).toEqual({ codename: 'Sparrow' });
    expect(entry.typeId).toBe(character);
  });

  it('puts tags on the copy, making the ones the world lacks', async () => {
    const ctx = await setup();
    const tag = (await ctx.gm.api.post(`${ctx.w}/tags`, { name: 'Courier' })).json<Tag>();
    await ctx.gm.api.put(`${ctx.w}/entities/${ctx.spy.id}/tags/${tag.id}`);
    const mine = await personal(ctx.gm.api);
    const { item } = (
      await save(ctx.gm.api, ctx.w, mine.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    expect((await snapshotOf(ctx.gm.api, mine.id, item.id)).snapshot).toMatchObject({
      tags: ['Courier'],
    });
    const out = (
      await copy(ctx.gm.api, ctx.w, { libraryId: mine.id, itemId: item.id })
    ).json<LibraryCopyResult>();
    const made = (await ctx.gm.api.get(`${ctx.w}/entities/${out.id}`)).json<Entity>();
    expect(made.tags.map((t) => t.name)).toEqual(['Courier']);
    expect(made.id).not.toBe(ctx.spy.id);
    expect((await ctx.gm.api.get(`${ctx.w}/tags`)).json<Tag[]>()).toHaveLength(1);
  });

  it('is for the owner and co-GMs of the world only', async () => {
    const ctx = await seeded();
    const body = { libraryId: ctx.mine.id, itemId: ctx.item.id, bringType: true };
    // A player, even one in the library, cannot copy into the world.
    const lib = await makeShared(ctx.gm.api);
    await addPerson(ctx.gm.api, lib.id, ctx.ids.player, 'editor');
    const shared = (
      await save(ctx.gm.api, ctx.w, lib.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    expect(
      (
        await copy(ctx.player.api, ctx.w, {
          libraryId: lib.id,
          itemId: shared.item.id,
          bringType: true,
        })
      ).statusCode,
    ).toBe(403);
    expect((await copy(ctx.reader.api, ctx.w, body)).statusCode).toBe(403);
    // Someone who is not in the library does not find it, even as the world's GM.
    expect((await copy(ctx.coGm.api, ctx.w, body)).statusCode).toBe(404);
    // Not in the world at all.
    expect((await copy(ctx.gm.api, ctx.target.w, body)).statusCode).toBe(404);
    // A viewer of the library who is a co-GM may copy.
    await addPerson(ctx.gm.api, lib.id, ctx.ids.coGm, 'viewer');
    const ok = await copy(ctx.coGm.api, ctx.w, {
      libraryId: lib.id,
      itemId: shared.item.id,
      typeId: ctx.spyType.id,
    });
    expect(ok.statusCode, ok.body).toBe(201);
  });

  it('tells open pages with hints, to the GMs alone, and saving tells nobody', async () => {
    const ctx = await setup();
    const mine = await personal(ctx.gm.api);
    // Let the window opened by setting the world up close, so the next hint goes out at once.
    await new Promise((resolve) => setTimeout(resolve, 2300));
    const heard: WorldEvent[] = [];
    const stop = subscribeWorld(ctx.gm.world.id, (event) => heard.push(event));
    const { item } = (
      await save(ctx.gm.api, ctx.w, mine.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    expect(heard).toEqual([]);
    const done = await copy(ctx.gm.api, ctx.w, {
      libraryId: mine.id,
      itemId: item.id,
      typeId: ctx.spyType.id,
    });
    expect(done.statusCode, done.body).toBe(201);
    await vi.waitFor(() => expect(heard).toHaveLength(1));
    stop();
    // A hint, with no content, that only GMs hear: the new entry is GM-only.
    expect(heard).toEqual([{ type: 'activity', gmOnly: true, scope: 'gm' }]);
  });

  it('copies a table under a free name and tells which tables it rolls into are missing', async () => {
    const ctx = await setup();
    const table = (
      await ctx.gm.api.post(`${ctx.w}/tables`, {
        name: 'Omens',
        rows: [{ weight: 1, text: 'Then {{Weather}}' }],
      })
    ).json<RollTable>();
    const mine = await personal(ctx.gm.api);
    const { item } = (
      await save(ctx.gm.api, ctx.w, mine.id, 'table', table.id)
    ).json<LibrarySaveResult>();
    const plan = (
      await ctx.gm.api.get(`${ctx.w}/library/plan?libraryId=${mine.id}&itemId=${item.id}`)
    ).json<LibraryCopyPlan>();
    expect(plan).toMatchObject({ nameTaken: true, missingTables: ['Weather'] });
    const out = (
      await copy(ctx.gm.api, ctx.w, { libraryId: mine.id, itemId: item.id })
    ).json<LibraryCopyResult>();
    expect(out.name).toBe('Omens (2)');
    expect(out.notes.join(' ')).toContain('Weather');
    const made = (await ctx.gm.api.get(`${ctx.w}/tables/${out.id}`)).json<RollTable>();
    expect(made.rows.map((r) => r.text)).toEqual(['Then {{Weather}}']);
    expect(made.visibility).toBe('gm');
  });

  it('copies a type and a template, and numbers a type name that is taken', async () => {
    const ctx = await setup();
    const mine = await personal(ctx.gm.api);
    const type = (
      await save(ctx.gm.api, ctx.w, mine.id, 'type', ctx.spyType.id)
    ).json<LibrarySaveResult>();
    const made = (
      await copy(ctx.gm.api, ctx.w, { libraryId: mine.id, itemId: type.item.id })
    ).json<LibraryCopyResult>();
    expect(made.name).toBe('Spy (2)');
    const types = (await ctx.gm.api.get(`${ctx.w}/entity-types`)).json<EntityType[]>();
    expect(types.find((t) => t.id === made.id)!.fieldSchema.map((f) => f.key)).toEqual([
      'codename',
      'handler',
    ]);

    const template = (
      await ctx.gm.api.post(`${ctx.w}/templates`, { entityId: ctx.spy.id, name: 'Spy sheet' })
    ).json<EntryTemplate>();
    const t = (
      await save(ctx.gm.api, ctx.w, mine.id, 'template', template.id)
    ).json<LibrarySaveResult>();
    const copied = await copy(ctx.gm.api, ctx.w, { libraryId: mine.id, itemId: t.item.id });
    expect(copied.statusCode, copied.body).toBe(201);
    const list = (await ctx.gm.api.get(`${ctx.w}/templates`)).json<EntryTemplate[]>();
    expect(list.map((x) => x.name).sort()).toEqual(['Spy sheet', 'Spy sheet']);
    expect(list.find((x) => x.id === copied.json<LibraryCopyResult>().id)!.visibility).toBe('gm');
  });

  it('keeps a stat block’s system and says so when the world has no game system on', async () => {
    const ctx = await setup();
    await ctx.gm.api.put(`${ctx.w}/system-pack`, { system: 'dnd5e_2024' });
    const creature = (await ctx.gm.api.get(`${ctx.w}/entity-types`))
      .json<EntityType[]>()
      .find((t) => t.key === 'creature')!;
    const goblin = (
      await ctx.gm.api.post(`${ctx.w}/entities`, {
        typeId: creature.id,
        name: 'Goblin',
        fields: { stat_block: statBlock },
      })
    ).json<Entity>();
    const mine = await personal(ctx.gm.api);
    const { item } = (
      await save(ctx.gm.api, ctx.w, mine.id, 'entry', goblin.id)
    ).json<LibrarySaveResult>();
    expect(item.gameSystem).toBe('dnd5e_2024');

    // A world with no pack: the creature type is made from the item, the block comes along, and the copy says so.
    const target = await signUpWithWorld(app, 'No pack');
    const { worldMembers } = await import('../src/db/schema');
    await db
      .insert(worldMembers)
      .values({ worldId: target.world.id, userId: ctx.ids.gm, role: 'editor' });
    const plan = (
      await ctx.gm.api.get(`${target.w}/library/plan?libraryId=${mine.id}&itemId=${item.id}`)
    ).json<LibraryCopyPlan>();
    expect(plan.noPackNote).toContain('no game system');
    const out = (
      await copy(ctx.gm.api, target.w, { libraryId: mine.id, itemId: item.id, bringType: true })
    ).json<LibraryCopyResult>();
    expect(out.notes.join(' ')).toContain('no game system');
    const entry = (await target.api.get(`${target.w}/entities/${out.id}`)).json<Entity>();
    expect(entry.fields).toHaveProperty('stat_block');
    expect(entry.visibility).toBe('gm');
    expect((await target.api.get(`${target.w}/system-pack`)).json<SystemPackState>().system).toBe(
      'none',
    );
  });
});

describe('accounts', () => {
  const deleteAccount = (cookie: string) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/delete-user',
      headers: { origin: env.WEB_ORIGIN, cookie },
      payload: { password: PASSWORD },
    });

  it('hand a shared library to the longest-standing editor when its owner leaves, and delete one nobody else is in', async () => {
    const ctx = await setup();
    const lib = await makeShared(ctx.gm.api, 'Pool');
    await addPerson(ctx.gm.api, lib.id, ctx.ids.reader, 'viewer');
    await addPerson(ctx.gm.api, lib.id, ctx.ids.player, 'editor');
    await addPerson(ctx.gm.api, lib.id, ctx.ids.coGm, 'editor');
    const empty = await makeShared(ctx.gm.api, 'Alone');
    const mine = await personal(ctx.gm.api);
    const { item } = (
      await save(ctx.gm.api, ctx.w, lib.id, 'entry', ctx.spy.id)
    ).json<LibrarySaveResult>();
    await save(ctx.gm.api, ctx.w, mine.id, 'entry', ctx.spy.id);
    expect((await ctx.gm.api.get('/library/deletion-preview')).json()).toEqual({
      handedOver: [{ name: 'Pool', to: 'player member' }],
      deleted: ['Alone'],
    });
    const res = await deleteAccount(ctx.gm.cookie);
    expect(res.statusCode, res.body).toBe(200);

    const rows = await db.select().from(contentLibraries);
    const owned = rows.find((r) => r.id === lib.id)!;
    // The player was added first of the editors.
    expect(owned.ownerId).toBe(ctx.ids.player);
    expect(rows.find((r) => r.id === empty.id)).toBeUndefined();
    expect(rows.find((r) => r.id === mine.id)).toBeUndefined();
    // The new owner is the owner (not also a member), and the items stay, no longer credited.
    const list = (await ctx.player.api.get('/library')).json<LibrarySummary[]>();
    const handedOver = list.find((l) => l.id === lib.id)!;
    expect(handedOver.role).toBe('owner');
    expect(handedOver.memberCount).toBe(2);
    const kept = await ctx.player.api.get(`/library/${lib.id}/items`);
    expect(kept.statusCode).toBe(200);
    // The item had the GM's secrets? It was saved into a library with players, so it is the safe copy.
    expect((kept.json<LibraryItemPage>().items as LibraryItemSummary[]).map((i) => i.id)).toEqual([
      item.id,
    ]);
    expect(kept.json<LibraryItemPage>().items[0]!.addedBy).toBeNull();
  });
});

describe('limits', () => {
  it('slow down a script that makes libraries or changes who is in them', async () => {
    const limited = await buildApp({ rateLimits: true });
    try {
      const { api } = await signUp(limited);
      const codes: number[] = [];
      for (let i = 0; i < 41; i++)
        codes.push((await api.post('/library', { name: `L${i}` })).statusCode);
      expect(codes[39]).not.toBe(429);
      expect(codes[40]).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
