import { inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ActivityItem,
  ActivityPage,
  Comment,
  Entity,
  Handout,
  ManuscriptNode,
  RichTextDoc,
  Visibility,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { entities, worldMemberEvents } from '../src/db/schema';
import { apiClient, joinWorld, signUpWithWorld, type ApiClient, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const doc = (text: string): RichTextDoc => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

/** A world with something at every visibility, and one of each kind of member. */
async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w, world } = ctx;
  const coGm = await joinWorld(app, world.id, 'editor');
  const commenter = await joinWorld(app, world.id, 'commenter');
  const player = await joinWorld(app, world.id, 'player');
  const reader = await joinWorld(app, world.id, 'reader');

  const entity = async (name: string, visibility: Visibility = 'public') => {
    const res = await api.post(`${w}/entities`, {
      typeId: ctx.typeId('character'),
      name,
      visibility,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const edit = (id: string, summary: string, client: ApiClient = api) =>
    client.patch(`${w}/entities/${id}`, { summary });
  /** Makes an entry look a day old, so the "updated" rule (not just created) can apply. */
  const age = (...ids: string[]) =>
    db
      .update(entities)
      .set({ createdAt: sql`${entities.createdAt} - interval '1 day'` })
      .where(inArray(entities.id, ids));

  const book = (
    await api.post(`${w}/manuscript/nodes`, { kind: 'book', title: 'Book' })
  ).json<ManuscriptNode>();
  const chapter = (
    await api.post(`${w}/manuscript/nodes`, { kind: 'chapter', title: 'Ch', parentId: book.id })
  ).json<ManuscriptNode>();
  const scene = async (title: string) =>
    (
      await api.post(`${w}/manuscript/nodes`, { kind: 'scene', title, parentId: chapter.id })
    ).json<ManuscriptNode>();

  const feed = async (client: ApiClient, query = '', worldPath = w) => {
    const res = await client.get(`${worldPath}/activity${query}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<ActivityPage>();
  };
  const items = async (client: ApiClient, query = '?limit=100') =>
    (await feed(client, query)).items;
  const kinds = (list: ActivityItem[]) => list.map((i) => i.kind);
  const names = (list: ActivityItem[], kind: string) =>
    list.filter((i) => i.kind === kind).map((i) => i.subject.name);

  return {
    ...ctx,
    coGm,
    commenter,
    player,
    reader,
    entity,
    edit,
    age,
    scene,
    feed,
    items,
    kinds,
    names,
  };
}

describe('activity feed for the GM', () => {
  it('names who created and edited entries, one item per saved version', async () => {
    const { api, coGm, entity, edit, items, names } = await setup();
    const mira = await entity('Mira');
    const tamsin = await entity('Tamsin', 'gm');
    expect((await edit(mira.id, 'A fisher.')).statusCode).toBe(200);
    expect((await edit(tamsin.id, 'A spy.', coGm.api)).statusCode).toBe(200);

    const list = await items(api);
    expect(names(list, 'entry_created').sort()).toEqual(['Mira', 'Tamsin']);
    const edits = list.filter((i) => i.kind === 'entry_edited');
    // The copy kept before a first edit is not an edit: one item each.
    expect(edits.map((i) => [i.subject.name, i.actor?.name, i.summary])).toEqual(
      expect.arrayContaining([
        ['Mira', 'Test User', 'Test User edited Mira'],
        ['Tamsin', 'editor member', 'editor member edited Tamsin'],
      ]),
    );
    expect(edits).toHaveLength(2);
    expect(edits[0]!.subject).toMatchObject({ kind: 'entity', typeKey: 'character' });
    // Newest first.
    const times = list.map((i) => i.at);
    expect(times).toEqual([...times].sort().reverse());
  });

  it('folds quick saves into one version, as the history does', async () => {
    const { api, entity, edit, items } = await setup();
    const mira = await entity('Mira');
    await edit(mira.id, 'One.');
    await edit(mira.id, 'Two.');
    await edit(mira.id, 'Three.');
    expect((await items(api)).filter((i) => i.kind === 'entry_edited')).toHaveLength(1);
  });

  it('shows scenes, comments on them, handouts, maps and boards, trashed entries and the trail', async () => {
    const { api, w, world, entity, scene, items, kinds, coGm } = await setup();
    const mira = await entity('Mira', 'gm');
    const ford = await scene('The ford');
    expect(
      (await api.put(`${w}/manuscript/scenes/${ford.id}/body`, { body: doc('Rain.') })).statusCode,
    ).toBe(200);
    expect((await api.post(`${w}/entities/${mira.id}/comments`, { body: 'Hmm' })).statusCode).toBe(
      201,
    );
    const onScene = await api.post(`${w}/manuscript/scenes/${ford.id}/comments`, { body: 'Cut?' });
    expect(onScene.statusCode).toBe(201);
    const handout = (await api.post(`${w}/handouts`, { title: 'Letter' })).json<Handout>();
    await api.patch(`${w}/handouts/${handout.id}`, { visibility: 'player' });
    expect((await api.post(`${w}/boards`, { name: 'Ideas' })).statusCode).toBe(201);
    const gone = await entity('Gone');
    expect((await api.delete(`${w}/entities/${gone.id}`)).statusCode).toBe(204);
    await db.insert(worldMemberEvents).values({
      worldId: world.id,
      kind: 'role_changed',
      userName: 'Pippa',
      role: 'reader',
      detail: 'Player to Reader',
      actorName: 'Test User',
    });

    const list = await items(api);
    const have = new Set(kinds(list));
    for (const kind of [
      'entry_created',
      'scene_created',
      'scene_edited',
      'comment_added',
      'handout_shown',
      'board_created',
      'entry_trashed',
      'member_role_changed',
    ]) {
      expect(have, kind).toContain(kind);
    }
    // The trashed entry shows only as trashed, not as created or edited.
    expect(list.filter((i) => i.subject.name === 'Gone').map((i) => i.kind)).toEqual([
      'entry_trashed',
    ]);
    const sceneComment = list.find((i) => i.kind === 'comment_added' && i.subject.kind === 'scene');
    expect(sceneComment?.summary).toBe('Test User commented on the scene The ford');
    expect(list.find((i) => i.kind === 'member_role_changed')?.summary).toBe(
      "Pippa's role changed (Player to Reader)",
    );
    // A co-GM sees the same feed.
    expect((await items(coGm.api)).map((i) => i.id).sort()).toEqual(list.map((i) => i.id).sort());
  });
});

describe('activity feed for players and readers', () => {
  it('never shows a GM-only entry, scenes, comments or names', async () => {
    const { api, w, player, reader, entity, edit, age, scene, items, kinds } = await setup();
    const open = await entity('Open', 'public');
    const secret = await entity('Secret', 'gm');
    const hidden = await entity('Hidden', 'hidden');
    const ford = await scene('Secret scene');
    await age(open.id, secret.id, hidden.id);
    await edit(open.id, 'Tweaked.');
    await edit(secret.id, 'Tweaked.');
    await edit(hidden.id, 'Tweaked.');
    await api.put(`${w}/manuscript/scenes/${ford.id}/body`, { body: doc('Plot twist.') });
    await api.post(`${w}/entities/${open.id}/comments`, { body: 'GM chatter' });
    await api.post(`${w}/entities/${secret.id}/comments`, { body: 'More chatter' });
    await api.post(`${w}/manuscript/scenes/${ford.id}/comments`, { body: 'Scene chatter' });
    await api.post(`${w}/boards`, { name: 'Secret board' });

    for (const member of [player, reader]) {
      const list = await items(member.api);
      expect(list.map((i) => [i.kind, i.subject.name, i.actor])).toEqual([
        ['entry_updated', 'Open', null],
        ['entry_created', 'Open', null],
      ]);
      const text = JSON.stringify(list);
      for (const leak of ['Secret', 'Hidden', 'Test User', 'chatter', 'Plot twist', 'Ideas']) {
        expect(text).not.toContain(leak);
      }
      expect(kinds(list)).not.toContain('scene_edited');
      expect(list[0]!.summary).toBe('Open was updated');
    }
  });

  it('follows visibility: player-only entries go to players, reader-only to readers', async () => {
    const { player, reader, entity, items, names } = await setup();
    await entity('For players', 'player');
    await entity('For readers', 'reader');
    await entity('For all', 'public');
    expect(names(await items(player.api), 'entry_created').sort()).toEqual([
      'For all',
      'For players',
    ]);
    expect(names(await items(reader.api), 'entry_created').sort()).toEqual([
      'For all',
      'For readers',
    ]);
  });

  it('drops an entry from the feed when it is trashed, or hidden again', async () => {
    const { api, w, player, entity, items, names } = await setup();
    const trashed = await entity('Soon trashed');
    const hiding = await entity('Soon hidden');
    await entity('Stays');
    expect(names(await items(player.api), 'entry_created')).toContain('Soon trashed');
    expect((await api.delete(`${w}/entities/${trashed.id}`)).statusCode).toBe(204);
    await api.patch(`${w}/entities/${hiding.id}`, { visibility: 'gm' });
    const after = await items(player.api);
    expect(names(after, 'entry_created')).toEqual(['Stays']);
    expect(JSON.stringify(after)).not.toContain('Soon');
    // The GM still hears of the trashing.
    const gm = await items(api);
    expect(gm.find((i) => i.kind === 'entry_trashed')?.subject.name).toBe('Soon trashed');
  });

  it('shows a handout only once it is revealed to their audience', async () => {
    const { api, w, player, reader, items, names } = await setup();
    const make = async (title: string, visibility?: Visibility) => {
      const h = (await api.post(`${w}/handouts`, { title })).json<Handout>();
      if (visibility) await api.patch(`${w}/handouts/${h.id}`, { visibility });
      return h;
    };
    await make('Unrevealed');
    await make('For players', 'player');
    await make('For readers', 'reader');
    await make('For everyone', 'public');
    expect(names(await items(player.api), 'handout_shown').sort()).toEqual([
      'For everyone',
      'For players',
    ]);
    expect(names(await items(reader.api), 'handout_shown').sort()).toEqual([
      'For everyone',
      'For readers',
    ]);
    // Hidden again, it is gone from the feed.
    const h = await make('Short lived', 'player');
    await api.patch(`${w}/handouts/${h.id}`, { visibility: 'gm' });
    expect(names(await items(player.api), 'handout_shown')).not.toContain('Short lived');
  });

  it('tells them who joined by name only', async () => {
    const { world, player, items } = await setup();
    await db.insert(worldMemberEvents).values([
      {
        worldId: world.id,
        kind: 'joined',
        userName: 'Pippa',
        role: 'editor',
        detail: 'secret co-GM link',
      },
      { worldId: world.id, kind: 'role_changed', userName: 'Wren', role: 'reader', detail: 'x' },
      { worldId: world.id, kind: 'removed', userName: 'Ash', actorName: 'Test User' },
    ]);
    const list = await items(player.api);
    expect(list.map((i) => i.summary)).toEqual(['Pippa joined']);
    expect(JSON.stringify(list)).not.toMatch(/co-GM|secret|Wren|Ash|Test User/);
  });

  it('gives a GM previewing as a player exactly the player feed', async () => {
    const { cookie, api, player, w, entity, edit, age, items, scene } = await setup();
    const open = await entity('Open');
    await entity('Secret', 'gm');
    await scene('Scene');
    await age(open.id);
    await edit(open.id, 'Tweaked.');
    await api.post(`${w}/entities/${open.id}/comments`, { body: 'Chatter' });
    const asPlayer = await items(apiClient(app, cookie, { 'x-view-as': 'player' }));
    expect(asPlayer).toEqual(await items(player.api));
    expect(asPlayer.map((i) => i.kind)).toEqual(['entry_updated', 'entry_created']);
    const asPublic = await items(apiClient(app, cookie, { 'x-view-as': 'public' }));
    expect(asPublic.map((i) => i.kind)).toEqual(['entry_updated', 'entry_created']);
    // Without the header it is the GM's own again.
    expect((await items(api)).length).toBeGreaterThan(asPlayer.length);
  });
});

describe('comments in the feed', () => {
  it('reach commenters only for what readers can see, and never players or readers', async () => {
    const { api, w, commenter, player, reader, entity, scene, items } = await setup();
    const open = await entity('Open', 'reader');
    const secret = await entity('Secret', 'gm');
    const ford = await scene('Secret scene');
    const say = async (path: string, client: ApiClient = api) => {
      const res = await client.post(`${w}/${path}/comments`, { body: 'A remark' });
      expect(res.statusCode, res.body).toBe(201);
      return res.json<Comment>();
    };
    const first = await say(`entities/${open.id}`);
    await say(`entities/${secret.id}`);
    await say(`manuscript/scenes/${ford.id}`);
    await say(`entities/${open.id}`, commenter.api);

    const seen = (await items(commenter.api)).filter((i) => i.kind === 'comment_added');
    expect(seen.map((i) => i.subject.name)).toEqual(['Open', 'Open']);
    expect(seen.map((i) => i.actor?.name).sort()).toEqual(['Test User', 'commenter member']);
    expect(first.id).toBeTruthy();
    for (const other of [player, reader]) {
      expect((await items(other.api)).filter((i) => i.kind === 'comment_added')).toEqual([]);
    }
    // A GM sees all three subjects.
    expect((await items(api)).filter((i) => i.kind === 'comment_added')).toHaveLength(4);
  });
});

describe('paging', () => {
  it('walks every item once, in order, even when many share a timestamp', async () => {
    const { api, entity, items, feed } = await setup();
    const made = [];
    for (let i = 0; i < 7; i++) made.push(await entity(`Entry ${i}`));
    // The very same instant, to the microsecond.
    await db
      .update(entities)
      .set({ createdAt: sql`'2026-01-02T03:04:05.123456Z'::timestamptz` })
      .where(
        inArray(
          entities.id,
          made.map((m) => m.id),
        ),
      );
    const all = await items(api);
    expect(all).toHaveLength(7);

    const walked: ActivityItem[] = [];
    let before: string | undefined;
    let pages = 0;
    do {
      const page = await feed(
        api,
        `?limit=3${before ? `&before=${encodeURIComponent(before)}` : ''}`,
      );
      expect(page.items.length).toBeLessThanOrEqual(3);
      walked.push(...page.items);
      before = page.nextCursor ?? undefined;
      pages += 1;
    } while (before && pages < 10);
    expect(pages).toBe(3);
    expect(walked.map((i) => i.id)).toEqual(all.map((i) => i.id));
    expect(new Set(walked.map((i) => i.id)).size).toBe(7);
  });

  it('is stable when new things happen between pages', async () => {
    const { api, entity, feed } = await setup();
    for (let i = 0; i < 4; i++) await entity(`Old ${i}`);
    const first = await feed(api, '?limit=2');
    await entity('Brand new');
    const second = await feed(api, `?limit=2&before=${encodeURIComponent(first.nextCursor!)}`);
    const ids = [...first.items, ...second.items].map((i) => i.id);
    expect(new Set(ids).size).toBe(4);
    expect(second.items.map((i) => i.subject.name)).not.toContain('Brand new');
  });

  it('has no cursor on the last page, and rejects bad limits and cursors', async () => {
    const { api, w, entity, feed } = await setup();
    await entity('Only');
    expect((await feed(api, '?limit=50')).nextCursor).toBeNull();
    expect((await feed(api)).items).toHaveLength(1);
    expect((await api.get(`${w}/activity?limit=101`)).statusCode).toBe(400);
    expect((await api.get(`${w}/activity?limit=0`)).statusCode).toBe(400);
    expect((await api.get(`${w}/activity?before=nonsense`)).statusCode).toBe(400);
    expect((await api.get(`${w}/activity?before=1;drop table entities`)).statusCode).toBe(400);
  });
});

describe('isolation', () => {
  it("never shows another world's activity, and refuses non-members", async () => {
    const a = await setup();
    const b = await setup();
    await a.entity('Alpha');
    await b.entity('Beta');
    expect(a.names(await a.items(a.api), 'entry_created')).toEqual(['Alpha']);
    expect(b.names(await b.items(b.api), 'entry_created')).toEqual(['Beta']);
    // A member of one world cannot read the other's feed, and a player of A sees only A.
    expect((await a.api.get(`${b.w}/activity`)).statusCode).toBe(404);
    expect((await a.player.api.get(`${b.w}/activity`)).statusCode).toBe(404);
    expect(JSON.stringify(await a.items(a.player.api))).not.toContain('Beta');
  });
});

describe('ids', () => {
  it('are unique across kinds, and match the entries they are about', async () => {
    const { api, entity, edit, items } = await setup();
    const mira = await entity('Mira');
    await edit(mira.id, 'x');
    const list = await items(api);
    expect(new Set(list.map((i) => i.id)).size).toBe(list.length);
    expect(list.every((i) => i.subject.id === mira.id)).toBe(true);
  });
});
