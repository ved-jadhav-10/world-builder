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

  it('are not in the search text, whatever the day', async () => {
    const t = await build();
    await t.setToday(DAY + 10);
    for (const api of [t.player, t.gm.api]) {
      expect((await api.get(`${t.w}/search?q=loyal`)).json<SearchResult[]>()).toHaveLength(1);
      expect((await api.get(`${t.w}/search?q=never`)).json<SearchResult[]>()).toEqual([]);
    }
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
    // Hidden now, shown at the table, and open by date: none of them is in the search text.
    await t.gm.api.patch(`${t.w}/entities/${t.duke.id}`, { revealedFields: ['secret'] });
    await t.setToday(DAY + 5);
    for (const api of [t.player, t.previewPlayer, t.reader, t.gm.api]) {
      expect((await api.get(`${t.w}/search?q=spy`)).json<SearchResult[]>()).toEqual([]);
      expect((await api.get(`${t.w}/search?q=flee`)).json<SearchResult[]>()).toEqual([]);
      expect((await api.get(`${t.w}/search?q=chancellor`)).json<SearchResult[]>()).toHaveLength(1);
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
    for (const api of [t.player, t.gm.api]) {
      expect((await api.get(`${t.w}/search?q=chancellor`)).json<SearchResult[]>()).toEqual([]);
    }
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
