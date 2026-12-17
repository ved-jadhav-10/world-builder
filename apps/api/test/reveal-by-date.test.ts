import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ActivityPage,
  Calendar,
  Entity,
  EntitySummary,
  EntityType,
  GraphData,
  ManuscriptNode,
  Page,
  RichTextDoc,
  SearchResult,
  TimelineData,
  WikiEntry,
  WikiHome,
  WorldCopyResult,
  WorldExport,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { entities } from '../src/db/schema';
import { subscribeWorld, type WorldEvent } from '../src/lib/world-events';
import { apiClient, joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const DAY = 100;
const LATE_WORDS = 'The duke was never loyal.';
const SECRET = 'is a spy for the north';
const PLAN = 'will flee at dawn';

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

/**
 * A world with a Person type (Role always shown, Plan waiting for day 100, Secret GM-only), a
 * public Duke whose article has a block waiting for day 100, a public Future King who waits for
 * day 100 himself and is linked to the Duke, and one member of every kind.
 */
async function build() {
  const gm = await signUpWithWorld(app, `Dates ${Math.random().toString(36).slice(2, 8)}`);
  const { api, w, world } = gm;
  const made = await api.post(`${w}/entity-types`, {
    name: 'Person',
    fieldSchema: [
      { key: 'role', label: 'Role', type: 'text' },
      { key: 'plan', label: 'Plan', type: 'text', revealDay: DAY },
      { key: 'secret', label: 'Secret', type: 'text', gmOnly: true },
    ],
  });
  expect(made.statusCode, made.body).toBe(201);
  const type = made.json<EntityType>();

  const body: RichTextDoc = {
    type: 'doc',
    content: [
      p('A loyal servant.'),
      {
        type: 'spoilerBlock',
        attrs: { chapterId: '', revealDay: DAY },
        content: [p(LATE_WORDS)],
      },
    ],
  };
  const entity = async (name: string, extra: object = {}) => {
    const res = await api.post(`${w}/entities`, {
      typeId: type.id,
      name,
      visibility: 'public',
      startDay: 20,
      ...extra,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const duke = await entity('Duke Orrin', {
    summary: 'The royal adviser.',
    fields: { role: 'Chancellor', plan: PLAN, secret: SECRET },
    body,
  });
  const king = await entity('Pretender Vael', {
    summary: 'Waits in the wings.',
    revealDay: DAY,
    fields: { role: 'Heir' },
  });
  const rels = (await api.get(`${w}/relationship-types`)).json<{ id: string; key: string }[]>();
  const link = await api.post(`${w}/relationships`, {
    sourceId: duke.id,
    targetId: king.id,
    typeId: rels[0]!.id,
  });
  expect(link.statusCode, link.body).toBe(201);

  const coGm = await joinWorld(app, world.id, 'editor');
  const player = await joinWorld(app, world.id, 'player');
  const reader = await joinWorld(app, world.id, 'reader');
  const commenter = await joinWorld(app, world.id, 'commenter');
  const stranger = await signUp(app);
  const preview = (audience: string) => apiClient(app, gm.cookie, { 'x-view-as': audience });
  const setToday = async (day: number | null) => {
    const res = await api.put(`${w}/calendar/today`, { day });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Calendar>();
  };
  return {
    gm,
    w,
    world,
    type,
    duke,
    king,
    coGm: coGm.api,
    player: player.api,
    reader: reader.api,
    commenter: commenter.api,
    stranger: stranger.api,
    previewPlayer: preview('player'),
    previewReader: preview('reader'),
    previewPublic: preview('public'),
    setToday,
  };
}
type Table = Awaited<ReturnType<typeof build>>;
type Client = Table['player'];

const names = (items: { name: string }[]) => items.map((i) => i.name).sort();
const listNames = async (t: Table, api: Client) =>
  names((await api.get(`${t.w}/entities?limit=100`)).json<Page<EntitySummary>>().items);

/** Every audience that is shown only what is open at the table, and the two that see it all. */
const tableViews = (t: Table) => ({
  player: t.player,
  reader: t.reader,
  commenter: t.commenter,
  previewPlayer: t.previewPlayer,
  previewReader: t.previewReader,
  previewPublic: t.previewPublic,
});
const gmViews = (t: Table) => ({ gm: t.gm.api, coGm: t.coGm });

describe('an entry revealed on an in-world date', () => {
  it('is kept by the GM, who is shown the date, and cleared again with null', async () => {
    const t = await build();
    const got = (await t.gm.api.get(`${t.w}/entities/${t.king.id}`)).json<Entity>();
    expect(got.revealDay).toBe(DAY);
    const cleared = await t.gm.api.patch(`${t.w}/entities/${t.king.id}`, { revealDay: null });
    expect(cleared.json<Entity>().revealDay).toBeNull();
    const bad = await t.gm.api.patch(`${t.w}/entities/${t.king.id}`, { revealDay: 1.5 });
    expect(bad.statusCode).toBe(400);
    // Only an editor can change it.
    expect(
      (await t.player.patch(`${t.w}/entities/${t.king.id}`, { revealDay: 1 })).statusCode,
    ).toBe(403);
  });

  it('stays hidden from everyone but the GM while the world has no today', async () => {
    const t = await build();
    for (const [who, api] of Object.entries(gmViews(t))) {
      expect(await listNames(t, api), who).toEqual(['Duke Orrin', 'Pretender Vael']);
    }
    for (const [who, api] of Object.entries(tableViews(t))) {
      const seen = await listNames(t, api);
      expect(seen, who).not.toContain('Pretender Vael');
      if (who !== 'player' && who !== 'previewPlayer') continue;
      expect(seen, who).toEqual(['Duke Orrin']);
    }
    // A non-member and a signed-out visitor see nothing of the world at all.
    expect((await t.stranger.get(`${t.w}/entities`)).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api${t.w}/entities` })).statusCode).toBe(401);
  });

  it('is a plain "not found" for the detail, the search and the index', async () => {
    const t = await build();
    for (const [who, api] of Object.entries(tableViews(t))) {
      expect((await api.get(`${t.w}/entities/${t.king.id}`)).statusCode, who).toBe(404);
      const found = (await api.get(`${t.w}/search?q=pretender`)).json<SearchResult[]>();
      expect(found, who).toEqual([]);
      // Even its summary words are not findable.
      expect((await api.get(`${t.w}/search?q=wings`)).json<SearchResult[]>(), who).toEqual([]);
      const index = (await api.get(`${t.w}/entities/index`)).json<{ id: string }[]>();
      expect(
        index.map((i) => i.id),
        who,
      ).not.toContain(t.king.id);
    }
    for (const [who, api] of Object.entries(gmViews(t))) {
      expect((await api.get(`${t.w}/entities/${t.king.id}`)).statusCode, who).toBe(200);
      expect((await api.get(`${t.w}/search?q=pretender`)).json<SearchResult[]>(), who).toHaveLength(
        1,
      );
    }
  });

  it('is left out of links, the graph, the timeline, the type counts and the activity feed', async () => {
    const t = await build();
    for (const [who, api] of Object.entries(tableViews(t))) {
      const links = (await api.get(`${t.w}/entities/${t.duke.id}/relationships`)).json<
        { other: { name: string } }[]
      >();
      expect(links, who).toEqual([]);
      const graph = (await api.get(`${t.w}/graph`)).json<GraphData>();
      expect(names(graph.nodes), who).not.toContain('Pretender Vael');
      expect(graph.edges, who).toEqual([]);
      const timeline = (await api.get(`${t.w}/timeline`)).json<TimelineData>();
      expect(names(timeline.entities), who).not.toContain('Pretender Vael');
      const types = (await api.get(`${t.w}/entity-types`)).json<EntityType[]>();
      expect(types.find((x) => x.id === t.type.id)!.entityCount, who).toBe(1);
      const feed = (await api.get(`${t.w}/activity`)).json<ActivityPage>();
      expect(JSON.stringify(feed), who).not.toContain('Pretender Vael');
      expect(JSON.stringify(feed), who).not.toContain(t.king.id);
    }
    const gmGraph = (await t.gm.api.get(`${t.w}/graph`)).json<GraphData>();
    expect(names(gmGraph.nodes)).toContain('Pretender Vael');
    const gmTypes = (await t.gm.api.get(`${t.w}/entity-types`)).json<EntityType[]>();
    expect(gmTypes.find((x) => x.id === t.type.id)!.entityCount).toBe(2);
  });

  it('appears once the GM moves today to its day, and goes again if today moves back', async () => {
    const t = await build();
    await t.setToday(DAY - 1);
    expect(await listNames(t, t.player)).toEqual(['Duke Orrin']);
    await t.setToday(DAY);
    for (const [who, api] of Object.entries(tableViews(t))) {
      if (who === 'previewPublic') continue;
      expect(await listNames(t, api), who).toContain('Pretender Vael');
    }
    const seen = (await t.player.get(`${t.w}/entities/${t.king.id}`)).json<Entity>();
    // The day it waited for is the GM's business: a player is sent nothing about it.
    expect(seen.revealDay).toBeNull();
    const graph = (await t.player.get(`${t.w}/graph`)).json<GraphData>();
    expect(names(graph.nodes)).toContain('Pretender Vael');
    expect(graph.edges).toHaveLength(1);
    const feed = (await t.player.get(`${t.w}/activity`)).json<ActivityPage>();
    expect(JSON.stringify(feed)).toContain('Pretender Vael');
    expect((await t.player.get(`${t.w}/search?q=pretender`)).json<SearchResult[]>()).toHaveLength(
      1,
    );
    await t.setToday(DAY - 50);
    expect(await listNames(t, t.player)).toEqual(['Duke Orrin']);
    await t.setToday(null);
    expect(await listNames(t, t.reader)).toEqual(['Duke Orrin']);
  });

  it('is judged the same for a link made before and for the type list of a hidden day', async () => {
    const t = await build();
    // The GM can still link to it, and what players see of the link follows the entry.
    await t.setToday(DAY);
    const links = (await t.player.get(`${t.w}/entities/${t.duke.id}/relationships`)).json<
      { other: { name: string } }[]
    >();
    expect(links.map((l) => l.other.name)).toEqual(['Pretender Vael']);
    await t.setToday(5);
    expect(
      (await t.player.get(`${t.w}/entities/${t.duke.id}/relationships`)).json<unknown[]>(),
    ).toEqual([]);
  });

  it('is told to every open page by a hint with no content when today moves', async () => {
    const t = await build();
    const heard: WorldEvent[] = [];
    const stop = subscribeWorld(t.world.id, (event) => heard.push(event));
    await t.setToday(DAY);
    stop();
    expect(heard.filter((e) => e.type === 'today')).toEqual([{ type: 'today', gmOnly: false }]);
  });

  it('stays out of a player copy of the export until its day, and out of a reader copy too', async () => {
    const t = await build();
    const copy = async (audience: string) =>
      (await t.gm.api.get(`${t.w}/export?audience=${audience}`)).json<WorldExport>();
    for (const audience of ['player', 'reader']) {
      expect(names((await copy(audience)).entities), audience).toEqual(['Duke Orrin']);
    }
    await t.setToday(DAY);
    expect(names((await copy('player')).entities)).toEqual(['Duke Orrin', 'Pretender Vael']);
    // The GM's own copy always holds it, with the day it waits for.
    const own = (await t.gm.api.get(`${t.w}/export`)).json<WorldExport>();
    expect(own.entities.find((e) => e.name === 'Pretender Vael')!.revealDay).toBe(DAY);
    expect(JSON.stringify(await copy('player'))).not.toContain('revealDay');
    // Markdown and game-dev copies for an audience come from the same redacted data.
    await t.setToday(null);
    const md = await t.gm.api.get(`${t.w}/export/markdown?audience=player`);
    expect(md.statusCode, md.body.slice(0, 200)).toBe(200);
    expect(md.rawPayload.toString('latin1')).not.toContain('Pretender');
  });

  it('cannot be posted to Discord before its day', async () => {
    const t = await build();
    const post = () => t.gm.api.post(`${t.w}/entities/${t.king.id}/post-to-discord`, {});
    const before = await post();
    expect(before.statusCode).toBe(400);
    expect(before.json<{ message: string }>().message).toContain('in-world date');
    // Once its day has come the date is no longer the reason it is refused.
    await t.setToday(DAY);
    expect((await post()).json<{ message: string }>().message).not.toContain('in-world date');
  });
});

describe('article blocks that wait for a date', () => {
  it('are sent to a player only from their day', async () => {
    const t = await build();
    const text = async (api: Client) =>
      JSON.stringify((await api.get(`${t.w}/entities/${t.duke.id}`)).json<Entity>().body);
    for (const [who, api] of Object.entries(tableViews(t))) {
      const body = await text(api);
      expect(body, who).toContain('A loyal servant');
      expect(body, who).not.toContain(LATE_WORDS);
      expect(body, who).not.toMatch(/spoilerBlock|revealDay/);
    }
    // The GM gets the block as it is stored, with its day.
    const own = await text(t.gm.api);
    expect(own).toContain(LATE_WORDS);
    expect(own).toContain('"revealDay":100');
    await t.setToday(DAY);
    for (const [who, api] of Object.entries(tableViews(t))) {
      if (who === 'previewPublic') continue;
      const body = await text(api);
      expect(body, who).toContain(LATE_WORDS);
      expect(body, who).not.toMatch(/spoilerBlock|revealDay/);
    }
  });

  it('are not in the search text for anyone but the GM, whatever the day', async () => {
    const t = await build();
    await t.setToday(DAY + 10);
    for (const api of [t.player, t.previewPlayer, t.reader, t.gm.api]) {
      expect((await api.get(`${t.w}/search?q=loyal`)).json<SearchResult[]>()).toHaveLength(1);
    }
    for (const api of [t.player, t.previewPlayer, t.reader]) {
      expect((await api.get(`${t.w}/search?q=never`)).json<SearchResult[]>()).toEqual([]);
    }
    // The GM can still find the entry by the words of its date block.
    expect((await t.gm.api.get(`${t.w}/search?q=never`)).json<SearchResult[]>()).toHaveLength(1);
  });
});

describe('fields that wait for a date, and fields shown at the table', () => {
  const fieldsOf = async (api: Client, t: Table) =>
    (await api.get(`${t.w}/entities/${t.duke.id}`)).json<Entity>();
  const typeKeys = async (api: Client, t: Table) =>
    (await api.get(`${t.w}/entity-types`))
      .json<EntityType[]>()
      .find((x) => x.id === t.type.id)!
      .fieldSchema.map((f) => f.key);

  it('hides a date field (value and name) until its day, and never the GM-only one', async () => {
    const t = await build();
    for (const [who, api] of Object.entries(tableViews(t))) {
      if (who === 'previewPublic') continue;
      expect((await fieldsOf(api, t)).fields, who).toEqual({ role: 'Chancellor' });
      expect(await typeKeys(api, t), who).toEqual(['role']);
    }
    expect(await typeKeys(t.gm.api, t)).toEqual(['role', 'plan', 'secret']);
    await t.setToday(DAY);
    for (const [who, api] of Object.entries(tableViews(t))) {
      if (who === 'previewPublic') continue;
      expect((await fieldsOf(api, t)).fields, who).toEqual({ role: 'Chancellor', plan: PLAN });
      expect(await typeKeys(api, t), who).toEqual(['role', 'plan']);
    }
    // The day itself is never in what a player is sent.
    const types = JSON.stringify((await t.player.get(`${t.w}/entity-types`)).json());
    expect(types).not.toContain('revealDay');
  });

  it('shows a GM-only field to players on one entry, and hides it again', async () => {
    const t = await build();
    const beforeShow = await fieldsOf(t.player, t);
    expect(beforeShow.fields).toEqual({ role: 'Chancellor' });
    expect(beforeShow.extraFields).toEqual([]);

    const shown = await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, {
      revealedFields: ['secret'],
    });
    expect(shown.statusCode, shown.body).toBe(200);
    expect(shown.json<Entity>().revealedFields).toEqual(['secret']);

    for (const [who, api] of Object.entries({ player: t.player, previewPlayer: t.previewPlayer })) {
      const seen = await fieldsOf(api, t);
      expect(seen.fields, who).toEqual({ role: 'Chancellor', secret: SECRET });
      expect(seen.revealedFields, who).toEqual(['secret']);
      expect(seen.extraFields, who).toEqual([{ key: 'secret', label: 'Secret', type: 'text' }]);
    }
    // The type's own list still does not name it, so other entries give nothing away.
    expect(await typeKeys(t.player, t)).toEqual(['role']);
    // Readers, commenters and the public are not "at the table".
    for (const api of [t.reader, t.commenter, t.previewReader]) {
      const seen = await fieldsOf(api, t);
      expect(seen.fields).toEqual({ role: 'Chancellor' });
      expect(seen.extraFields).toEqual([]);
      expect(seen.revealedFields).toEqual([]);
    }
    // The GM still sees the plain field and the list of what was shown.
    const own = await fieldsOf(t.gm.api, t);
    expect(own.fields.secret).toBe(SECRET);
    expect(own.revealedFields).toEqual(['secret']);

    const hidden = await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, { revealedFields: [] });
    expect(hidden.json<Entity>().revealedFields).toEqual([]);
    expect((await fieldsOf(t.player, t)).fields).toEqual({ role: 'Chancellor' });
  });

  it('opens only GM-only fields: anything else in the list is dropped', async () => {
    const t = await build();
    const res = await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, {
      revealedFields: ['role', 'plan', 'nope', 'secret', 'secret'],
    });
    expect(res.json<Entity>().revealedFields).toEqual(['secret']);
    // A player cannot show fields to themselves.
    const own = await t.player.patch(`${t.w}/entities/${t.duke.id}`, {
      revealedFields: ['secret'],
    });
    expect(own.statusCode).toBe(403);
  });

  it('keeps an encounter and a date-held GM-only field shut after they are listed', async () => {
    const t = await build();
    const made = await t.gm.api.post(`${t.w}/entity-types`, {
      name: 'Scheme',
      fieldSchema: [
        { key: 'fight', label: 'Fight', type: 'encounter' },
        { key: 'twist', label: 'Twist', type: 'text', gmOnly: true, revealDay: DAY },
      ],
    });
    const scheme = made.json<EntityType>();
    const entry = (
      await t.gm.api.post(`${t.w}/entities`, {
        typeId: scheme.id,
        name: 'Plot',
        visibility: 'public',
        fields: { twist: 'the heir is a fake' },
      })
    ).json<Entity>();
    const shown = await t.gm.api.patch(`${t.w}/entities/${entry.id}`, {
      revealedFields: ['fight', 'twist'],
    });
    expect(shown.json<Entity>().revealedFields).toEqual(['twist']);
    const seen = (await t.player.get(`${t.w}/entities/${entry.id}`)).json<Entity>();
    expect(seen.fields).toEqual({});
    await t.setToday(DAY);
    const later = (await t.player.get(`${t.w}/entities/${entry.id}`)).json<Entity>();
    expect(later.fields).toEqual({ twist: 'the heir is a fake' });
  });

  it('never lets a search find a value a player may not read', async () => {
    const t = await build();
    // Hidden now, shown at the table, and open by date: none of them is in the shared search text.
    await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, { revealedFields: ['secret'] });
    await t.setToday(DAY + 5);
    for (const api of [t.player, t.previewPlayer, t.reader]) {
      expect((await api.get(`${t.w}/search?q=spy`)).json<SearchResult[]>()).toEqual([]);
      expect((await api.get(`${t.w}/search?q=flee`)).json<SearchResult[]>()).toEqual([]);
    }
    for (const api of [t.player, t.previewPlayer, t.reader, t.gm.api]) {
      expect((await api.get(`${t.w}/search?q=chancellor`)).json<SearchResult[]>()).toHaveLength(1);
    }
    // The GM's own search still finds both.
    for (const word of ['spy', 'flee']) {
      expect((await t.gm.api.get(`${t.w}/search?q=${word}`)).json<SearchResult[]>()).toHaveLength(
        1,
      );
    }
  });

  it('rebuilds the search text when a field becomes date-held', async () => {
    const t = await build();
    const type = await t.gm.api.patch(`${t.w}/entity-types/${t.type.id}`, {
      fieldSchema: [
        { key: 'role', label: 'Role', type: 'text', revealDay: 500 },
        { key: 'plan', label: 'Plan', type: 'text', revealDay: DAY },
        { key: 'secret', label: 'Secret', type: 'text', gmOnly: true },
      ],
    });
    expect(type.statusCode, type.body).toBe(200);
    expect((await t.player.get(`${t.w}/search?q=chancellor`)).json<SearchResult[]>()).toEqual([]);
    // The GM can still find it by the held-back words.
    expect((await t.gm.api.get(`${t.w}/search?q=chancellor`)).json<SearchResult[]>()).toHaveLength(
      1,
    );
    await t.setToday(DAY);
    expect((await fieldsOf(t.player, t)).fields).toEqual({ plan: PLAN });
  });

  it('keeps the shown fields and the dates in a player copy of the export', async () => {
    const t = await build();
    await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, { revealedFields: ['secret'] });
    const copy = async (audience: string) =>
      (await t.gm.api.get(`${t.w}/export?audience=${audience}`)).json<WorldExport>();
    const player = await copy('player');
    expect(player.entities[0]!.fields).toEqual({ role: 'Chancellor', secret: SECRET });
    expect(
      player.entityTypes.find((x) => x.id === t.type.id)!.fieldSchema.map((f) => f.key),
    ).toEqual(['role', 'secret']);
    const reader = await copy('reader');
    expect(reader.entities[0]!.fields).toEqual({ role: 'Chancellor' });
    expect(JSON.stringify(reader)).not.toContain(SECRET);
    expect(JSON.stringify(player)).not.toContain(PLAN);
    await t.setToday(DAY);
    expect((await copy('player')).entities.find((e) => e.name === 'Duke Orrin')!.fields).toEqual({
      role: 'Chancellor',
      plan: PLAN,
      secret: SECRET,
    });
    expect(JSON.stringify(await copy('player'))).not.toContain('revealDay');
  });
});

describe('a copy of the world', () => {
  it('carries the dates and the shown fields across with everything', async () => {
    const t = await build();
    await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, { revealedFields: ['secret'] });
    await t.setToday(DAY);
    const res = await t.gm.api.post('/worlds/copy', {
      sourceWorldId: t.world.id,
      name: 'Copy of dates',
      mode: 'everything',
    });
    expect(res.statusCode, res.body).toBe(201);
    const copy = res.json<WorldCopyResult>();
    const w = `/worlds/${copy.world.id}`;
    const entries = (await t.gm.api.get(`${w}/entities?limit=100`)).json<Page<EntitySummary>>();
    const get = async (name: string) =>
      (
        await t.gm.api.get(`${w}/entities/${entries.items.find((i) => i.name === name)!.id}`)
      ).json<Entity>();
    expect((await get('Pretender Vael')).revealDay).toBe(DAY);
    const duke = await get('Duke Orrin');
    expect(duke.revealedFields).toEqual(['secret']);
    const types = (await t.gm.api.get(`${w}/entity-types`)).json<EntityType[]>();
    expect(
      types.find((x) => x.name === 'Person')!.fieldSchema.find((f) => f.key === 'plan')!.revealDay,
    ).toBe(DAY);
    // The new world keeps its own today.
    expect((await t.gm.api.get(`${w}/calendar`)).json<Calendar>().today).toBe(DAY);
  });
});

describe('the public wiki', () => {
  const visit = (url: string) => app.inject({ method: 'GET', url: `/api/wiki/${url}` });

  /** Two chapters: the first ends on day 50, the second on day 150. */
  async function book() {
    const t = await build();
    const node = async (kind: string, title: string, parentId: string | null, extra = {}) => {
      const res = await t.gm.api.post(`${t.w}/manuscript/nodes`, { kind, title, parentId });
      expect(res.statusCode, res.body).toBe(201);
      const created = res.json<ManuscriptNode>();
      if (Object.keys(extra).length > 0) {
        const patched = await t.gm.api.patch(`${t.w}/manuscript/nodes/${created.id}`, extra);
        expect(patched.statusCode, patched.body).toBe(200);
      }
      return created;
    };
    const b = await node('book', 'The Book', null);
    const c1 = await node('chapter', 'One', b.id);
    await node('scene', 'S1', c1.id, { inWorldDay: 50 });
    const c2 = await node('chapter', 'Two', b.id);
    await node('scene', 'S2', c2.id, { inWorldDay: 150 });
    const on = await t.gm.api.patch(`${t.w}/wiki-settings`, { enabled: true });
    expect(on.statusCode, on.body).toBe(200);
    return { ...t, c1, c2, slug: t.world.slug };
  }

  it('shows an entry, a block and a field once the reader has reached their date', async () => {
    const t = await book();
    const entries = async (chapter: string) =>
      names((await visit(`${t.slug}?chapter=${chapter}`)).json<WikiHome>().entries);
    expect(await entries('start')).toEqual(['Duke Orrin']);
    expect(await entries(t.c1.id)).toEqual(['Duke Orrin']);
    expect(await entries(t.c2.id)).toEqual(['Duke Orrin', 'Pretender Vael']);
    expect(await entries('end')).toEqual(['Duke Orrin', 'Pretender Vael']);

    const duke = async (chapter: string) => {
      const res = await visit(`${t.slug}/entries/${t.duke.id}?chapter=${chapter}`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json<WikiEntry>();
    };
    const early = await duke(t.c1.id);
    expect(early.fields.map((f) => f.key)).toEqual(['role']);
    expect(JSON.stringify(early.body)).not.toContain(LATE_WORDS);
    const late = await duke(t.c2.id);
    expect(late.fields.map((f) => f.key)).toEqual(['role', 'plan']);
    expect(JSON.stringify(late.body)).toContain(LATE_WORDS);
    expect(JSON.stringify(late)).not.toMatch(/spoilerBlock|revealDay|secret|spy/);

    // A hidden entry is the same "not found" as one that does not exist.
    expect((await visit(`${t.slug}/entries/${t.king.id}?chapter=${t.c1.id}`)).statusCode).toBe(404);
    expect((await visit(`${t.slug}/entries/${t.king.id}?chapter=${t.c2.id}`)).statusCode).toBe(200);
  });

  it('does not use the world today, and never shows GM-only fields shown at the table', async () => {
    const t = await book();
    await t.setToday(DAY + 1000);
    await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, { revealedFields: ['secret'] });
    expect(names((await visit(`${t.slug}?chapter=${t.c1.id}`)).json<WikiHome>().entries)).toEqual([
      'Duke Orrin',
    ]);
    const late = (await visit(`${t.slug}/entries/${t.duke.id}?chapter=end`)).json<WikiEntry>();
    expect(late.fields.map((f) => f.key)).toEqual(['role', 'plan']);
    expect(JSON.stringify(late)).not.toContain(SECRET);
  });

  it('keeps date gates shut in a book with no dated scenes', async () => {
    const t = await build();
    const b = (
      await t.gm.api.post(`${t.w}/manuscript/nodes`, { kind: 'book', title: 'B', parentId: null })
    ).json<ManuscriptNode>();
    const c = (
      await t.gm.api.post(`${t.w}/manuscript/nodes`, {
        kind: 'chapter',
        title: 'C',
        parentId: b.id,
      })
    ).json<ManuscriptNode>();
    await t.gm.api.post(`${t.w}/manuscript/nodes`, { kind: 'scene', title: 'S', parentId: c.id });
    await t.gm.api.patch(`${t.w}/wiki-settings`, { enabled: true });
    for (const chapter of [c.id, 'end']) {
      const home = (await visit(`${t.world.slug}?chapter=${chapter}`)).json<WikiHome>();
      expect(names(home.entries)).toEqual(['Duke Orrin']);
      const entry = (
        await visit(`${t.world.slug}/entries/${t.duke.id}?chapter=${chapter}`)
      ).json<WikiEntry>();
      expect(entry.fields.map((f) => f.key)).toEqual(['role']);
      expect(JSON.stringify(entry.body)).not.toContain(LATE_WORDS);
    }
  });
});

describe('the people at the table', () => {
  it('is the same story for a stranger and a signed-out visitor: nothing at all', async () => {
    const t = await build();
    await t.setToday(DAY);
    for (const url of [`/entities/${t.king.id}`, '/entities', '/graph', '/timeline']) {
      expect((await t.stranger.get(`${t.w}${url}`)).statusCode, url).toBe(404);
      const out = await app.inject({ method: 'GET', url: `/api${t.w}${url}` });
      expect(out.statusCode, url).toBe(401);
    }
  });
});

describe('a date block with no date picked yet', () => {
  const NOT_YET = 'Words of a block with no date.';
  const unset = (...content: object[]) => ({
    type: 'spoilerBlock',
    attrs: { chapterId: '', byDate: true, revealDay: null },
    content,
  });
  const withUnset = async () => {
    const t = await build();
    const res = await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, {
      body: { type: 'doc', content: [p('A loyal servant.'), unset(p(NOT_YET))] },
    });
    expect(res.statusCode, res.body).toBe(200);
    return t;
  };

  it('is shut for players, readers and previews, whatever today is, and open to the GMs', async () => {
    const t = await withUnset();
    for (const today of [null, DAY, 1_000_000]) {
      await t.setToday(today);
      for (const [who, api] of Object.entries(tableViews(t))) {
        const body = JSON.stringify((await api.get(`${t.w}/entities/${t.duke.id}`)).json<Entity>());
        expect(body, `${who} ${today}`).toContain('A loyal servant');
        expect(body, `${who} ${today}`).not.toContain(NOT_YET);
      }
      for (const [who, api] of Object.entries(gmViews(t))) {
        const body = JSON.stringify((await api.get(`${t.w}/entities/${t.duke.id}`)).json<Entity>());
        expect(body, who).toContain(NOT_YET);
      }
    }
  });

  it('is not in a player copy of the export, and not in any search but the GM’s', async () => {
    const t = await withUnset();
    await t.setToday(1_000_000);
    for (const audience of ['player', 'reader', 'public']) {
      const res = await t.gm.api.get(`${t.w}/export?audience=${audience}`);
      expect(res.body, audience).not.toContain(NOT_YET);
    }
    for (const api of Object.values(tableViews(t))) {
      expect((await api.get(`${t.w}/search?q=Words`)).json<SearchResult[]>()).toEqual([]);
    }
    for (const api of Object.values(gmViews(t))) {
      expect((await api.get(`${t.w}/search?q=Words`)).json<SearchResult[]>()).toHaveLength(1);
    }
  });

  it('stays out of the wiki at every chapter, and opens in the app once a date is picked', async () => {
    const t = await withUnset();
    const b = (
      await t.gm.api.post(`${t.w}/manuscript/nodes`, { kind: 'book', title: 'B', parentId: null })
    ).json<ManuscriptNode>();
    const c = (
      await t.gm.api.post(`${t.w}/manuscript/nodes`, {
        kind: 'chapter',
        title: 'C',
        parentId: b.id,
      })
    ).json<ManuscriptNode>();
    const s = (
      await t.gm.api.post(`${t.w}/manuscript/nodes`, { kind: 'scene', title: 'S', parentId: c.id })
    ).json<ManuscriptNode>();
    await t.gm.api.patch(`${t.w}/manuscript/nodes/${s.id}`, { inWorldDay: 500 });
    await t.gm.api.patch(`${t.w}/wiki-settings`, { enabled: true });
    for (const chapter of [c.id, 'end']) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/wiki/${t.world.slug}/entries/${t.duke.id}?chapter=${chapter}`,
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.body, chapter).not.toContain(NOT_YET);
    }
    // Picking a day makes it an ordinary date block.
    await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, {
      body: {
        type: 'doc',
        content: [
          {
            type: 'spoilerBlock',
            attrs: { chapterId: '', byDate: true, revealDay: 200 },
            content: [p(NOT_YET)],
          },
        ],
      },
    });
    await t.setToday(200);
    const open = JSON.stringify(
      (await t.player.get(`${t.w}/entities/${t.duke.id}`)).json<Entity>(),
    );
    expect(open).toContain(NOT_YET);
  });
});

describe('the GM’s own search', () => {
  const FIELD_WORD = 'Zarathustra';
  const HELD_WORD = 'Mandragora';
  const BLOCK_WORD = 'Ouroboros';

  async function world() {
    const t = await build();
    const res = await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, {
      fields: { role: 'Chancellor', plan: HELD_WORD, secret: FIELD_WORD },
      body: {
        type: 'doc',
        content: [
          p('A loyal servant.'),
          {
            type: 'spoilerBlock',
            attrs: { chapterId: '', revealDay: 500 },
            content: [p(`The ${BLOCK_WORD} awaits.`)],
          },
        ],
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    return t;
  }
  const found = async (api: Client, w: string, word: string) =>
    (await api.get(`${w}/search?q=${word}`)).json<SearchResult[]>().map((r) => r.name);

  it('finds an entry by a GM-only field, a date-held field and a date block', async () => {
    const t = await world();
    for (const word of [FIELD_WORD, HELD_WORD, BLOCK_WORD]) {
      for (const [who, api] of Object.entries(gmViews(t))) {
        expect(await found(api, t.w, word), `${who} ${word}`).toEqual(['Duke Orrin']);
      }
    }
    // The ordinary words still work, and a word can be combined with a hidden one.
    expect(await found(t.gm.api, t.w, 'loyal')).toEqual(['Duke Orrin']);
    expect(await found(t.gm.api, t.w, `Orrin ${FIELD_WORD}`)).toEqual(['Duke Orrin']);
    expect(await found(t.coGm, t.w, `chancellor ${BLOCK_WORD}`)).toEqual(['Duke Orrin']);
  });

  it('finds nothing hidden for anyone else, even once the date has passed and the field is shown', async () => {
    const t = await world();
    const check = async () => {
      for (const word of [FIELD_WORD, HELD_WORD, BLOCK_WORD, `Orrin ${FIELD_WORD}`]) {
        for (const [who, api] of Object.entries(tableViews(t))) {
          expect(await found(api, t.w, word), `${who} ${word}`).toEqual([]);
        }
        expect((await t.stranger.get(`${t.w}/search?q=${word}`)).statusCode).toBe(404);
      }
    };
    await check();
    await t.setToday(1000);
    await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, { revealedFields: ['secret'] });
    await check();
  });

  it('forgets the words when the field or block changes, and when the field stops being hidden', async () => {
    const t = await world();
    await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, {
      fields: { role: 'Chancellor', plan: 'Something else', secret: 'Another secret' },
    });
    expect(await found(t.gm.api, t.w, FIELD_WORD)).toEqual([]);
    expect(await found(t.gm.api, t.w, 'another')).toEqual(['Duke Orrin']);
    expect(await found(t.gm.api, t.w, BLOCK_WORD)).toEqual(['Duke Orrin']);
    await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, {
      body: { type: 'doc', content: [p('Plain now.')] },
    });
    expect(await found(t.gm.api, t.w, BLOCK_WORD)).toEqual([]);

    // The type stops holding "plan" back: everyone finds its words by the shared text.
    const type = await t.gm.api.patch(`${t.w}/entity-types/${t.type.id}`, {
      fieldSchema: [
        { key: 'role', label: 'Role', type: 'text' },
        { key: 'plan', label: 'Plan', type: 'text' },
        { key: 'secret', label: 'Secret', type: 'text', gmOnly: true },
      ],
    });
    expect(type.statusCode, type.body).toBe(200);
    expect(await found(t.player, t.w, 'Something')).toEqual(['Duke Orrin']);
    expect(await found(t.gm.api, t.w, 'another')).toEqual(['Duke Orrin']);
    expect(await found(t.player, t.w, 'another')).toEqual([]);
  });

  it('is filled in for entries that existed before, by the migration’s own SQL', async () => {
    const t = await world();
    await db.update(entities).set({ gmSearchText: null }).where(eq(entities.id, t.duke.id));
    expect(await found(t.gm.api, t.w, FIELD_WORD)).toEqual([]);
    const file = readFileSync(
      fileURLToPath(new URL('../drizzle/0046_gm_search.sql', import.meta.url)),
      'utf8',
    );
    const backfill = file.split('--> statement-breakpoint').pop()!;
    expect(backfill).toContain('UPDATE "entities"');
    await db.execute(sql.raw(backfill));
    for (const word of [FIELD_WORD, HELD_WORD, BLOCK_WORD]) {
      expect(await found(t.gm.api, t.w, word), word).toEqual(['Duke Orrin']);
    }
    // Nothing that was there for everyone is lost, and nothing leaks to the others.
    expect(await found(t.player, t.w, 'loyal')).toEqual(['Duke Orrin']);
    for (const word of [FIELD_WORD, HELD_WORD, BLOCK_WORD]) {
      expect(await found(t.player, t.w, word), word).toEqual([]);
    }
    // The King, who has no hidden words, ends up with an empty one rather than none.
    const [king] = await db.select().from(entities).where(eq(entities.id, t.king.id));
    expect(king!.gmSearchText).toBe('');
  });

  it('is kept by a world copy, and a copy’s GM can search by it', async () => {
    const t = await world();
    const copy = await t.gm.api.post('/worlds/copy', {
      sourceWorldId: t.world.id,
      name: 'Copy of it',
      mode: 'everything',
    });
    expect(copy.statusCode, copy.body).toBe(201);
    const id = copy.json<{ world: { id: string } }>().world.id;
    expect(await found(t.gm.api, `/worlds/${id}`, FIELD_WORD)).toEqual(['Duke Orrin']);
  });
});
