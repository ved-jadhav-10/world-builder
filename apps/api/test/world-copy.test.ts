import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CALENDAR,
  type AtlasMap,
  type Entity,
  type EntityIndexItem,
  type WorldVariable,
  type ManuscriptNode,
  type MapFeature,
  type RollTable,
  type Todo,
  type World,
  type WorldCopyResult,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db, sql as pg } from '../src/db/client';
import * as schema from '../src/db/schema';
import { env } from '../src/env';
import { mapDir, removeWorldMapFiles } from '../src/modules/atlas/files';
import { tilingIdle } from '../src/modules/atlas/tiling';
import { imageDir, removeWorldImageFiles } from '../src/modules/gallery/files';
import { copyWorld } from '../src/modules/worlds/copy';
import * as copyFiles from '../src/modules/worlds/copy-files';
import {
  apiClient,
  joinWorld,
  multipartForm,
  signUp,
  type ApiClient,
  type TestApp,
} from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(async () => {
  await tilingIdle();
  await app.close();
});

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#335577' } })
    .png()
    .toBuffer();

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Tables the copy fills in, tables it must leave empty, and tables that belong to accounts. */
const COPIED = [
  'worlds',
  'entity_types',
  'relationship_types',
  'tags',
  'calendars',
  'extra_calendars',
  'world_variables',
  'entry_templates',
  'plot_boards',
  'plot_beats',
  'plot_threads',
  'entities',
  'entity_tags',
  'relationships',
  'manuscript_nodes',
  'scene_mentions',
  'maps',
  'map_layers',
  'map_features',
  'progressions',
  'images',
  'roll_tables',
  'roll_table_rows',
  'handouts',
  'todos',
  'boards',
  'plot_cards',
  'diplomacy_scores',
];
const NEVER_COPIED = [
  'world_invites',
  'world_member_events',
  'comments',
  'notifications',
  'entity_journals',
  'board_threads',
  'board_follows',
  'board_posts',
  'board_reads',
  'world_webhooks',
  'revisions',
  'rolls',
  'gm_screens',
  'saved_filters',
  'writing_goals',
  'writing_days',
  'writing_sprints',
  'continuity_dismissals',
  'reader_progress',
  'wiki_views',
  'wiki_visitors',
  'wiki_follows',
  'wiki_updates',
  'wiki_page_passwords',
  'session_polls',
  'session_poll_options',
  'session_poll_answers',
  'session_reminder_optins',
  'challenge_participants',
  'challenge_answers',
  'featured_worlds',
];
const ACCOUNT_TABLES = [
  'user',
  'session',
  'account',
  'verification',
  'session_calendar_feeds',
  // Site-wide, not in any world: prompts and challenges an administrator set up (M110).
  'writing_prompts',
  'challenges',
  'challenge_prompts',
  // The content library belongs to people, not worlds; its items are snapshots.
  'content_libraries',
  'content_library_members',
  'content_library_items',
];

/** How a table that has no world column of its own reaches its world, through its parent. */
const BELONGS: Record<string, string> = {
  entity_tags: 'entity_id in (select id from entities where world_id = $1)',
  scene_mentions: 'scene_id in (select id from manuscript_nodes where world_id = $1)',
  roll_table_rows: 'table_id in (select id from roll_tables where world_id = $1)',
  plot_beats: 'board_id in (select id from plot_boards where world_id = $1)',
  plot_threads: 'board_id in (select id from plot_boards where world_id = $1)',
  plot_cards: 'board_id in (select id from plot_boards where world_id = $1)',
  session_poll_options: 'poll_id in (select id from session_polls where world_id = $1)',
  session_poll_answers: 'poll_id in (select id from session_polls where world_id = $1)',
};

/** Every row of a table that belongs to a world, each as JSON text (every column, JSON inside too). */
async function rowsOf(table: string, worldId: string): Promise<string[]> {
  const where = table === 'worlds' ? 'id = $1' : (BELONGS[table] ?? 'world_id = $1');
  const rows = await pg.unsafe(`select to_jsonb(t)::text as j from "${table}" t where ${where}`, [
    worldId,
  ]);
  return rows.map((r) => r.j as string);
}

async function idsInWorld(worldId: string): Promise<Set<string>> {
  const found = new Set<string>();
  for (const table of COPIED) {
    for (const json of await rowsOf(table, worldId)) {
      for (const id of json.match(UUID) ?? []) found.add(id);
    }
  }
  return found;
}

/** Ids of `forbidden` found anywhere in a world's copied-kind rows: empty after a good copy. */
async function leftovers(worldId: string, forbidden: Set<string>): Promise<string[]> {
  const bad: string[] = [];
  for (const table of COPIED) {
    for (const json of await rowsOf(table, worldId)) {
      for (const id of json.match(UUID) ?? []) {
        if (forbidden.has(id))
          bad.push(
            `${table}: ${id} in ${json.slice(Math.max(0, json.indexOf(id) - 120), json.indexOf(id) + 60)}`,
          );
      }
    }
  }
  return bad;
}

const count = async (table: string, worldId: string) => (await rowsOf(table, worldId)).length;

/** Every row the world holds in every table that has rows of its own, as text, keyed by table. */
async function snapshotOf(worldId: string): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const table of [...COPIED, ...NEVER_COPIED, 'world_members']) {
    out[table] = (await rowsOf(table, worldId)).sort();
  }
  return out;
}

type Member = Awaited<ReturnType<typeof joinWorld>>;
interface Source {
  api: ApiClient;
  cookie: string;
  world: World;
  w: string;
  mapId: string;
  childMapId: string;
  coGm: Member;
  coOwner: Member;
  player: Member;
  reader: Member;
  entities: Record<string, EntityIndexItem>;
  /** Every row the old world holds, as text, taken once it was built. */
  before: Record<string, string[]>;
}

/** A source world with something in every part, including the parts that must never be copied. */
async function buildSource(): Promise<Source> {
  const user = await signUp(app, 'Source owner');
  const { api, cookie } = user;
  const created = await api.post('/worlds', { name: 'Source', template: 'sample' });
  expect(created.statusCode, created.body).toBe(201);
  const world = created.json<World>();
  const w = `/worlds/${world.id}`;
  await tilingIdle();

  const list = (await api.get(`${w}/entities/index`)).json<EntityIndexItem[]>();
  const entities = Object.fromEntries(list.map((e) => [e.name, e]));
  const maps = (await api.get(`${w}/maps`)).json<AtlasMap[]>();
  const mapId = maps[0]!.id;
  const tables = (await api.get(`${w}/tables`)).json<RollTable[]>();
  const nodes = (await api.get(`${w}/manuscript`)).json<ManuscriptNode[]>();
  const chapter = nodes.find((n) => n.kind === 'chapter')!;
  const mira = entities['Mira Vey']!;
  const odo = entities['Odo Karr']!;
  const types = (await api.get(`${w}/entity-types`)).json<{ id: string; key: string }[]>();
  const typeId = (key: string) => types.find((t) => t.key === key)!.id;

  // Variables belong to the shape of the world, so both modes carry them.
  for (const variable of [
    { name: 'war_started', kind: 'yes_no', value: 'yes', note: 'The border fell' },
    { name: 'year', kind: 'number', value: '3' },
  ]) {
    expect((await api.post(`${w}/variables`, variable)).statusCode).toBe(201);
  }

  // A nested map that is really tiled, with a pin that opens it.
  const form = multipartForm(
    { name: 'Vesh streets', parentId: mapId, entityId: entities['Vesh']!.id },
    { name: 'm.png', type: 'image/png', data: await png(600, 400) },
  );
  const child = await app.inject({
    method: 'POST',
    url: `/api${w}/maps`,
    headers: { cookie, ...form.headers },
    payload: form.payload,
  });
  expect(child.statusCode, child.body).toBe(201);
  const childMapId = child.json<AtlasMap>().id;
  await tilingIdle();
  const features = (await api.get(`${w}/maps/${mapId}/features`)).json<MapFeature[]>();
  const pin = features.find((f) => f.entityId === entities['Vesh']!.id)!;
  const linked = await api.patch(`${w}/maps/${mapId}/features/${pin.id}`, {
    linkMapId: childMapId,
  });
  expect(linked.statusCode, linked.body).toBe(200);
  // A layer holding one of the pins.
  const layer = await api.post(`${w}/maps/${mapId}/layers`, { name: 'Trade' });
  expect(layer.statusCode, layer.body).toBe(201);
  const other = features.find((f) => f.id !== pin.id)!;
  const layered = await api.patch(`${w}/maps/${mapId}/features/${other.id}`, {
    layerId: layer.json<{ id: string }>().id,
  });
  expect(layered.statusCode, layered.body).toBe(200);
  // A map that never finished: it has no tiles, so it cannot be copied.
  await db.insert(schema.maps).values({
    worldId: world.id,
    name: 'Stuck',
    width: 10,
    height: 10,
    status: 'processing',
  });

  // Words that point at other things: embeds, a spoiler block, a ware that links to an entry.
  const body = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'See the chart.' }] },
      { type: 'mapEmbed', attrs: { mapId } },
      { type: 'tableRoll', attrs: { tableId: tables[0]!.id } },
      { type: 'timelineEmbed', attrs: { typeId: typeId('event') } },
      { type: 'spoilerBlock', attrs: { chapterId: chapter.id }, content: [{ type: 'paragraph' }] },
    ],
  };
  const patched = await api.patch(`${w}/entities/${odo.id}`, { body });
  expect(patched.statusCode, patched.body).toBe(200);
  const eel = entities['The Gilded Eel']!;
  const eelNow = (await api.get(`${w}/entities/${eel.id}`)).json<Entity>();
  const wares = await api.patch(`${w}/entities/${eel.id}`, {
    fields: {
      wares: [
        ...(eelNow.fields as { wares: object[] }).wares,
        { name: 'A chart', price: '1 gp', stock: 1, entityId: mira.id },
      ],
    },
  });
  expect(wares.statusCode, wares.body).toBe(200);

  // A picture in the gallery and one for an entry, a board that uses both, a handout with a picture.
  const upload = async (fields: Record<string, string>) => {
    const f = multipartForm(fields, { name: 'p.png', type: 'image/png', data: await png(80, 60) });
    const res = await app.inject({
      method: 'POST',
      url: `/api${w}/images`,
      headers: { cookie, ...f.headers },
      payload: f.payload,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ id: string }>();
  };
  const portrait = await upload({ entityId: mira.id, portrait: 'true' });
  const gallery = await upload({ caption: 'A harbour' });
  const [board] = await db.select().from(schema.boards).where(eq(schema.boards.worldId, world.id));
  await db
    .update(schema.boards)
    .set({
      doc: {
        items: [
          ...board!.doc.items,
          { id: 'i-pic', type: 'image', imageId: gallery.id, x: 0, y: 0, w: 100, h: 100 },
          { id: 'i-portrait', type: 'image', imageId: portrait.id, x: 0, y: 0, w: 100, h: 100 },
        ],
        links: [...board!.doc.links, { id: 'l-pic', from: 'i-pic', to: 'e-mira' }],
      } as never,
    })
    .where(eq(schema.boards.id, board!.id));
  const handout = (await api.post(`${w}/handouts`, { title: 'A letter', body: 'Dear Mira' })).json<{
    id: string;
  }>();
  const hf = multipartForm({}, { name: 'h.png', type: 'image/png', data: await png(50, 50) });
  const withImage = await app.inject({
    method: 'POST',
    url: `/api${w}/handouts/${handout.id}/image`,
    headers: { cookie, ...hf.headers },
    payload: hf.payload,
  });
  expect(withImage.statusCode, withImage.body).toBe(200);
  await db
    .update(schema.handouts)
    .set({ entityId: mira.id, mapFeatureId: pin.id })
    .where(eq(schema.handouts.id, handout.id));

  // Scores between entries, a plot board with a card on a scene, a template, a second calendar.
  const scored = await api.put(`${w}/diplomacy`, {
    aId: mira.id,
    bId: entities['The Tide Guild']!.id,
    score: 20,
  });
  expect(scored.statusCode, scored.body).toBe(200);
  const plot = await api.post(`${w}/plot`, { name: 'Three acts', template: 'three_act' });
  expect(plot.statusCode, plot.body).toBe(201);
  const board2 = plot.json<{ id: string; beats: { id: string }[]; threads: { id: string }[] }>();
  const scene = nodes.find((n) => n.kind === 'scene')!;
  const card = await api.post(`${w}/plot/${board2.id}/cards`, {
    beatId: board2.beats[0]!.id,
    threadId: board2.threads[0]!.id,
    title: 'Opening',
    sceneId: scene.id,
  });
  expect(card.statusCode, card.body).toBe(201);
  const tpl = await api.post(`${w}/templates`, { entityId: mira.id, name: 'A pilot' });
  expect(tpl.statusCode, tpl.body).toBe(201);
  await db
    .insert(schema.calendars)
    .values({ worldId: world.id, name: 'Aerth reckoning', definition: DEFAULT_CALENDAR });
  await db
    .insert(schema.extraCalendars)
    .values({ worldId: world.id, name: 'Guild reckoning', definition: DEFAULT_CALENDAR });
  // A trashed entry, with a link to it, is not copied.
  const gone = (
    await api.post(`${w}/entities`, { typeId: typeId('character'), name: 'Trashed one' })
  ).json<Entity>();
  const linkKinds = (await api.get(`${w}/relationship-types`)).json<{ id: string }[]>();
  await api.post(`${w}/relationships`, {
    sourceId: gone.id,
    targetId: mira.id,
    typeId: linkKinds[0]!.id,
  });
  expect((await api.delete(`${w}/entities/${gone.id}`)).statusCode).toBe(204);
  await db.update(schema.worlds).set({ currentDay: 99_000 }).where(eq(schema.worlds.id, world.id));

  // A field held back until a chapter, a currency, an expanded entry card and an entry that
  // waits for a chapter: pointers into the manuscript and the entries.
  const relic = await api.post(`${w}/entity-types`, {
    name: 'Relic',
    fieldSchema: [
      { key: 'origin', label: 'Origin', type: 'text' },
      { key: 'fate', label: 'Fate', type: 'text', revealChapterId: chapter.id },
    ],
  });
  expect(relic.statusCode, relic.body).toBe(201);
  const relicEntry = await api.post(`${w}/entities`, {
    typeId: relic.json<{ id: string }>().id,
    name: 'The Lamp Key',
    visibility: 'public',
    fields: { origin: 'Forged', fate: 'Lost' },
    revealNodeId: scene.id,
  });
  expect(relicEntry.statusCode, relicEntry.body).toBe(201);
  entities['The Lamp Key'] = (await api.get(`${w}/entities/index`))
    .json<EntityIndexItem[]>()
    .find((e) => e.name === 'The Lamp Key')!;
  const currencies = {
    currencies: [
      {
        id: 'gold',
        name: 'Gold',
        rate: 1,
        hidden: false,
        units: [{ name: 'gold piece', abbreviation: 'gp', value: 1 }],
      },
      {
        id: 'secret-coin',
        name: 'Secret coin',
        rate: 5,
        hidden: true,
        units: [{ name: 'secret piece', abbreviation: 'xp', value: 1 }],
      },
    ],
  };
  expect((await api.put(`${w}/currencies`, currencies)).statusCode).toBe(200);
  const [boardNow] = await db
    .select()
    .from(schema.boards)
    .where(eq(schema.boards.worldId, world.id));
  await db
    .update(schema.boards)
    .set({
      doc: {
        ...boardNow!.doc,
        items: boardNow!.doc.items.map((item) =>
          item.type === 'entry' && item.entityId === mira.id
            ? { ...item, expanded: true, collapsedSize: { w: 120, h: 60 } }
            : item,
        ),
      },
    })
    .where(eq(schema.boards.id, boardNow!.id));

  // Everything personal or social, which must stay behind.
  const coGm = await joinWorld(app, world.id, 'editor');
  const coOwner = await joinWorld(app, world.id, 'owner');
  const player = await joinWorld(app, world.id, 'player');
  const reader = await joinWorld(app, world.id, 'reader');
  const userId = async (email: string) =>
    (
      await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, email))
    )[0]!.id;
  const playerId = await userId(player.email);
  const me = await userId(user.email);
  const [comment] = await db
    .insert(schema.comments)
    .values({ worldId: world.id, entityId: mira.id, authorId: playerId, body: 'hello' })
    .returning();
  await db.insert(schema.notifications).values({
    worldId: world.id,
    userId: me,
    kind: 'mention',
    commentId: comment!.id,
  });
  await db
    .insert(schema.entityJournals)
    .values({ worldId: world.id, entityId: mira.id, userId: playerId, body: 'my notes' });
  await db
    .insert(schema.worldWebhooks)
    .values({ worldId: world.id, label: 'Table', urlCiphertext: 'secret-ciphertext' });
  await db
    .insert(schema.worldInvites)
    .values({ worldId: world.id, role: 'player', tokenHash: randomUUID() });
  await db
    .insert(schema.worldMemberEvents)
    .values({ worldId: world.id, kind: 'joined', userName: 'Someone' });
  await db.insert(schema.revisions).values({
    worldId: world.id,
    entityId: mira.id,
    kind: 'auto',
    content: { name: 'Mira' },
    contentHash: 'x',
  });
  await db.insert(schema.rolls).values({
    worldId: world.id,
    kind: 'dice',
    label: '1d20',
    summary: '12',
    detail: { total: 12 },
  });
  await db.insert(schema.gmScreens).values({ worldId: world.id, userId: me, widgets: [] });
  await db.insert(schema.savedFilters).values({
    worldId: world.id,
    userId: me,
    typeId: typeId('character'),
    name: 'Mine',
  });
  await db.insert(schema.writingGoals).values({ worldId: world.id, userId: me, dailyWords: 5 });
  await db
    .insert(schema.writingDays)
    .values({ worldId: world.id, userId: me, day: '2026-01-01', words: 10 });
  await db
    .insert(schema.writingSprints)
    .values({ worldId: world.id, userId: me, minutes: 10, words: 100 });
  await db
    .insert(schema.readerProgress)
    .values({ userId: playerId, worldId: world.id, chapter: chapter.id });
  await db
    .insert(schema.continuityDismissals)
    .values({ worldId: world.id, key: `after_end:${mira.id}:abc`, dismissedBy: me });
  await db
    .update(schema.worlds)
    .set({
      wikiEnabled: true,
      wikiPasswordHash: 'scrypt-hash',
      wikiIntro: 'Welcome',
      wikiShowChapterTitles: true,
    })
    .where(eq(schema.worlds.id, world.id));

  const before = await snapshotOf(world.id);
  return {
    api,
    cookie,
    world,
    w,
    mapId,
    childMapId,
    coGm,
    coOwner,
    player,
    reader,
    entities,
    before,
  };
}

let source: Source;
let everything: WorldCopyResult;
let elapsedMs = 0;
/** The old world's rows right after the full copy. */
let afterCopy: Record<string, string[]>;
const copy = (as: ApiClient, sourceWorldId: string, mode: string, name = 'Copy') =>
  as.post('/worlds/copy', { sourceWorldId, name, mode });

describe('starting a world from one of your own', () => {
  beforeAll(async () => {
    source = await buildSource();
    const started = Date.now();
    const res = await copy(source.api, source.world.id, 'everything', 'Full copy');
    elapsedMs = Date.now() - started;
    expect(res.statusCode, res.body).toBe(201);
    everything = res.json<WorldCopyResult>();
    afterCopy = await snapshotOf(source.world.id);
  }, 120_000);

  it('leaves the old world exactly as it was, every row of every table and every file', async () => {
    expect(afterCopy).toEqual(source.before);
    expect(existsSync(mapDir(source.world.id, source.mapId))).toBe(true);
    expect(existsSync(mapDir(source.world.id, source.childMapId))).toBe(true);
  });

  it('copies everything and leaves no id of the old world behind', async () => {
    console.log(`copy of the sample world (with extras) took ${elapsedMs} ms`);
    const oldWorldId = source.world.id;
    const newWorldId = everything.world.id;
    expect(everything.world).toMatchObject({ name: 'Full copy', role: 'owner' });
    expect(everything.skipped).toEqual({ maps: 1, images: 0 });

    // The scanner finds what it is told to look for: the old world holds its own ids.
    const oldIds = await idsInWorld(oldWorldId);
    expect(oldIds.size).toBeGreaterThan(100);
    expect((await leftovers(oldWorldId, oldIds)).length).toBeGreaterThan(100);
    // Rows that were left behind (the trashed entry, the stuck map) count as old ids too.
    for (const table of ['entities', 'maps', 'relationships']) {
      const rows = await pg.unsafe(`select id::text from "${table}" where world_id = $1`, [
        oldWorldId,
      ]);
      for (const row of rows) oldIds.add(row.id as string);
    }

    // The key test: nothing in any column of any copied row, in text or inside JSON, is an old id.
    expect(await leftovers(newWorldId, oldIds)).toEqual([]);
    // And the copy did take rows from every part.
    for (const table of COPIED.filter((t) => t !== 'worlds')) {
      expect(await count(table, newWorldId), table).toBeGreaterThan(0);
    }
    // Same amount of data, apart from what was trashed or unfinished.
    for (const table of ['entities', 'manuscript_nodes', 'maps', 'map_features', 'todos']) {
      const before = await count(table, oldWorldId);
      const left = table === 'entities' || table === 'maps' ? 1 : 0;
      expect(await count(table, newWorldId), table).toBe(before - left);
    }
  });

  it('keeps entries as they were and makes the copier the author', async () => {
    const api = source.api;
    const w2 = `/worlds/${everything.world.id}`;
    const entries = (await api.get(`${w2}/entities/index`)).json<EntityIndexItem[]>();
    expect(entries.map((e) => e.name).sort()).toEqual(
      Object.keys(source.entities)
        .filter((n) => n !== 'Trashed one')
        .sort(),
    );
    const mira = entries.find((e) => e.name === 'Mira Vey')!;
    const old = source.entities['Mira Vey']!;
    expect(mira.id).not.toBe(old.id);
    const was = (await api.get(`${source.w}/entities/${old.id}`)).json<Entity>();
    const now = (await api.get(`${w2}/entities/${mira.id}`)).json<Entity>();
    expect(now.visibility).toBe(was.visibility);
    expect(now.body).toEqual(was.body);
    expect(now.fields).toEqual(was.fields);
    const rows = await db
      .select()
      .from(schema.entities)
      .where(eq(schema.entities.worldId, everything.world.id));
    expect(new Set(rows.map((r) => r.createdBy)).size).toBe(1);
    const [world] = await db
      .select()
      .from(schema.worlds)
      .where(eq(schema.worlds.id, everything.world.id));
    expect(world!.description).toContain('archipelago');
    expect(world!.currentDay).toBe(99_000);
  });

  it('leaves everything personal or social empty, and the wiki off', async () => {
    const newWorldId = everything.world.id;
    for (const table of NEVER_COPIED) {
      expect(await count(table, newWorldId), table).toBe(0);
    }
    const members = await db
      .select()
      .from(schema.worldMembers)
      .where(eq(schema.worldMembers.worldId, newWorldId));
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ role: 'owner' });
    const [row] = await db.select().from(schema.worlds).where(eq(schema.worlds.id, newWorldId));
    expect(row).toMatchObject({
      wikiEnabled: false,
      wikiPasswordHash: null,
      wikiIntro: '',
      wikiShowChapterTitles: false,
      deletedAt: null,
    });
    const wiki = await app.inject({ method: 'GET', url: `/api/wiki/${everything.world.slug}` });
    expect(wiki.statusCode).toBe(404);
    const hooks = await db
      .select()
      .from(schema.worldWebhooks)
      .where(eq(schema.worldWebhooks.worldId, newWorldId));
    expect(JSON.stringify(hooks)).not.toContain('secret-ciphertext');
    const names = (await source.api.get(`/worlds/${newWorldId}/entities/index`))
      .json<EntityIndexItem[]>()
      .map((e) => e.name);
    expect(names).not.toContain('Trashed one');
  });

  it('points mentions, embeds, links and wares at the new entries', async () => {
    const api = source.api;
    const newWorldId = everything.world.id;
    const w2 = `/worlds/${newWorldId}`;
    const entries = (await api.get(`${w2}/entities/index`)).json<EntityIndexItem[]>();
    const byName = Object.fromEntries(entries.map((e) => [e.name, e]));
    const newMaps = (await api.get(`${w2}/maps`)).json<AtlasMap[]>();
    const top = newMaps.find((m) => m.name === 'The Shattered Reach')!;
    const nested = newMaps.find((m) => m.name === 'Vesh streets')!;
    expect(newMaps).toHaveLength(2); // the stuck one stayed behind
    expect(nested.parentId).toBe(top.id);
    expect(nested.entityId).toBe(byName['Vesh']!.id);
    expect(top.entityId).toBe(byName['Kaldor']!.id);

    // A pin that opens another map, and the pins that open entries.
    const features = (await api.get(`${w2}/maps/${top.id}/features`)).json<MapFeature[]>();
    expect(features.find((f) => f.entityId === byName['Vesh']!.id)!.linkMapId).toBe(nested.id);
    expect(features.every((f) => !f.entityId || entries.some((e) => e.id === f.entityId))).toBe(
      true,
    );

    // Scene mentions follow the new entries and scenes.
    const mentions = await pg.unsafe(
      `select m.entity_id::text, m.scene_id::text from scene_mentions m
         join manuscript_nodes n on n.id = m.scene_id where n.world_id = $1`,
      [newWorldId],
    );
    expect(mentions.length).toBeGreaterThan(3);
    expect(mentions.some((m) => m.entity_id === byName['Mira Vey']!.id)).toBe(true);
    const nodes = (await api.get(`${w2}/manuscript`)).json<ManuscriptNode[]>();
    expect(mentions.every((m) => nodes.some((n) => n.id === m.scene_id))).toBe(true);

    // The point of view and place of a scene, and the held-back entry's chapter.
    const scene = nodes.find((n) => n.title === 'At the docks')!;
    expect(scene.povId).toBe(byName['Mira Vey']!.id);
    expect(scene.locationId).toBe(byName['Vesh']!.id);
    const king = (await api.get(`${w2}/entities/${byName['The Drowned King']!.id}`)).json<Entity>();
    expect(nodes.find((n) => n.id === king.revealNodeId)?.title).toBe('What the Lamp Hides');

    // Embeds in a written article.
    const odo = (await api.get(`${w2}/entities/${byName['Odo Karr']!.id}`)).json<Entity>();
    const content = (odo.body as { content: { type: string; attrs?: Record<string, string> }[] })
      .content;
    const tables = (await api.get(`${w2}/tables`)).json<RollTable[]>();
    expect(content.find((n) => n.type === 'mapEmbed')!.attrs!.mapId).toBe(top.id);
    expect(content.find((n) => n.type === 'tableRoll')!.attrs!.tableId).toBe(tables[0]!.id);
    const eventType = (await api.get(`${w2}/entity-types`))
      .json<{ id: string; key: string }[]>()
      .find((t) => t.key === 'event')!;
    expect(content.find((n) => n.type === 'timelineEmbed')!.attrs!.typeId).toBe(eventType.id);
    expect(content.find((n) => n.type === 'spoilerBlock')!.attrs!.chapterId).toBe(
      nodes.find((n) => n.kind === 'chapter')!.id,
    );

    // A ware that links to an entry, a board with its entries and pictures, a handout.
    const eel = (await api.get(`${w2}/entities/${byName['The Gilded Eel']!.id}`)).json<Entity>();
    const wares = (eel.fields as { wares: { entityId?: string }[] }).wares;
    expect(wares.find((x) => x.entityId)!.entityId).toBe(byName['Mira Vey']!.id);
    const [boardRow] = await db
      .select()
      .from(schema.boards)
      .where(eq(schema.boards.worldId, newWorldId));
    const newImages = await db
      .select()
      .from(schema.images)
      .where(eq(schema.images.worldId, newWorldId));
    for (const item of boardRow!.doc.items) {
      if (item.type === 'entry') expect(entries.some((e) => e.id === item.entityId)).toBe(true);
      if (item.type === 'image') expect(newImages.some((i) => i.id === item.imageId)).toBe(true);
    }
    expect(boardRow!.doc.items.filter((i) => i.type === 'image')).toHaveLength(2);
    const [handout] = await db
      .select()
      .from(schema.handouts)
      .where(eq(schema.handouts.worldId, newWorldId));
    expect(handout!.entityId).toBe(byName['Mira Vey']!.id);
    expect(features.some((f) => f.id === handout!.mapFeatureId)).toBe(true);

    // Plot cards sit on the copied scenes; the pair of scores is stored in id order.
    const cards = await db
      .select({ sceneId: schema.plotCards.sceneId })
      .from(schema.plotCards)
      .innerJoin(schema.plotBoards, eq(schema.plotBoards.id, schema.plotCards.boardId))
      .where(eq(schema.plotBoards.worldId, newWorldId));
    expect(cards).toHaveLength(1);
    expect(nodes.some((n) => n.id === cards[0]!.sceneId)).toBe(true);
    const [score] = await db
      .select()
      .from(schema.diplomacyScores)
      .where(eq(schema.diplomacyScores.worldId, newWorldId));
    expect(score!.lowId < score!.highId).toBe(true);
    expect([score!.lowId, score!.highId].sort()).toEqual(
      [byName['Mira Vey']!.id, byName['The Tide Guild']!.id].sort(),
    );
    const todos = (await api.get(`${w2}/todos`)).json<Todo[]>();
    expect(todos.every((t) => !t.entity || entries.some((e) => e.id === t.entity!.id))).toBe(true);
  });

  it('copies map and picture files, so the copy stands on its own', async () => {
    const api = source.api;
    const w2 = `/worlds/${everything.world.id}`;
    const newMaps = (await api.get(`${w2}/maps`)).json<AtlasMap[]>();
    const top = newMaps.find((m) => m.name === 'The Shattered Reach')!;
    expect(top.status).toBe('ready');
    expect(existsSync(mapDir(everything.world.id, top.id))).toBe(true);
    const get = (url: string) =>
      app.inject({ method: 'GET', url: `/api${w2}${url}`, headers: { cookie: source.cookie } });
    const tile = await get(`/maps/${top.id}/tiles/0/0/0`);
    expect(tile.statusCode, tile.body).toBe(200);
    expect(tile.headers['content-type']).toBe('image/webp');
    // The height field (relief) came too.
    expect(top.heightVersion).toBe(1);
    expect((await get(`/maps/${top.id}/height`)).statusCode).toBe(200);
    // Pictures and the handout's picture.
    const pics = await db
      .select()
      .from(schema.images)
      .where(eq(schema.images.worldId, everything.world.id));
    expect(pics).toHaveLength(2);
    for (const pic of pics) {
      expect(existsSync(imageDir(everything.world.id, pic.id))).toBe(true);
      expect((await get(`/images/${pic.id}/thumbnail`)).statusCode).toBe(200);
    }
    const [handout] = await db
      .select()
      .from(schema.handouts)
      .where(eq(schema.handouts.worldId, everything.world.id));
    expect((await get(`/handouts/${handout!.id}/image`)).statusCode).toBe(200);
    // The source's files stay where they were.
    expect(existsSync(mapDir(source.world.id, source.mapId))).toBe(true);
  });

  it('survives the old world going away', async () => {
    const secondRes = await copy(source.api, source.world.id, 'everything', 'Middle');
    const second = secondRes.json<WorldCopyResult>().world;
    const thirdRes = await copy(source.api, second.id, 'everything', 'Grandchild');
    expect(thirdRes.statusCode, thirdRes.body).toBe(201);
    const third = thirdRes.json<WorldCopyResult>().world;
    expect((await source.api.delete(`/worlds/${second.id}`)).statusCode).toBe(204);
    await Promise.all([removeWorldMapFiles(second.id), removeWorldImageFiles(second.id)]);
    const maps = (await source.api.get(`/worlds/${third.id}/maps`)).json<AtlasMap[]>();
    const top = maps.find((m) => m.name === 'The Shattered Reach')!;
    const tile = await app.inject({
      method: 'GET',
      url: `/api/worlds/${third.id}/maps/${top.id}/tiles/0/0/0`,
      headers: { cookie: source.cookie },
    });
    expect(tile.statusCode, tile.body).toBe(200);
    // A deleted world cannot be copied.
    expect((await copy(source.api, second.id, 'everything')).statusCode).toBe(404);
  });

  it('copies the variables with new ids, so conditional text works in the copy', async () => {
    const { api, world } = source;
    const read = async (worldId: string) =>
      (await api.get(`/worlds/${worldId}/variables`)).json<{ variables: WorldVariable[] }>()
        .variables;
    const before = await read(world.id);
    const after = await read(everything.world.id);
    expect(after.map((v) => [v.name, v.kind, v.value, v.note])).toEqual(
      before.map((v) => [v.name, v.kind, v.value, v.note]),
    );
    expect(after.map((v) => v.name)).toEqual(['war_started', 'year']);
    for (const variable of after) expect(before.map((v) => v.id)).not.toContain(variable.id);
    // Changing a variable in the copy leaves the original alone.
    await api.patch(`/worlds/${everything.world.id}/variables/${after[1]!.id}`, { value: '9' });
    expect((await read(world.id)).map((v) => v.value)).toEqual(before.map((v) => v.value));
    await api.patch(`/worlds/${everything.world.id}/variables/${after[1]!.id}`, { value: '3' });
  });

  it('structure only copies the shape and nothing else', async () => {
    const res = await copy(source.api, source.world.id, 'structure', 'Shape only');
    expect(res.statusCode, res.body).toBe(201);
    const { world, skipped } = res.json<WorldCopyResult>();
    expect(skipped).toEqual({ maps: 0, images: 0 });
    expect(await leftovers(world.id, await idsInWorld(source.world.id))).toEqual([]);
    const w2 = `/worlds/${world.id}`;

    type Kind = { key: string; fieldSchema: unknown; name: string; entityCount: number };
    const oldTypes = (await source.api.get(`${source.w}/entity-types`)).json<Kind[]>();
    const newTypes = (await source.api.get(`${w2}/entity-types`)).json<Kind[]>();
    // A field held back until a chapter loses the chapter: there is no manuscript to point into.
    const plain = (fields: unknown) =>
      (fields as Record<string, unknown>[]).map(
        ({ revealChapterId: _chapter, ...field }: Record<string, unknown>) => field,
      );
    const shape = (list: Kind[]) => list.map((t) => [t.key, t.name, plain(t.fieldSchema)]);
    expect(shape(newTypes)).toEqual(shape(oldTypes));
    const relic = newTypes.find((t) => t.key === 'relic')!;
    expect((relic.fieldSchema as { key: string }[]).map((f) => f.key)).toEqual(['origin', 'fate']);
    expect(JSON.stringify(relic.fieldSchema)).not.toContain('revealChapterId');
    expect(newTypes.find((t) => t.key === 'character')!.entityCount).toBe(0);
    for (const table of [
      'entity_types',
      'relationship_types',
      'tags',
      'entry_templates',
      'calendars',
      'extra_calendars',
      'world_variables',
      'plot_boards',
      'plot_beats',
      'plot_threads',
    ]) {
      expect(await count(table, world.id), table).toBe(await count(table, source.world.id));
    }
    const contents = COPIED.filter(
      (t) =>
        ![
          'worlds',
          'entity_types',
          'relationship_types',
          'tags',
          'entry_templates',
          'calendars',
          'extra_calendars',
          'world_variables',
          'plot_boards',
          'plot_beats',
          'plot_threads',
        ].includes(t),
    );
    for (const table of [...contents, ...NEVER_COPIED]) {
      expect(await count(table, world.id), table).toBe(0);
    }
    const [row] = await db.select().from(schema.worlds).where(eq(schema.worlds.id, world.id));
    expect(row!.currentDay).toBeNull();
    expect(existsSync(mapDir(world.id, source.mapId))).toBe(false);
  });

  it('structure only brings the style guide entries, with their tags', async () => {
    const { api, world } = source;
    const types = (await api.get(`/worlds/${world.id}/entity-types`)).json<
      { id: string; key: string }[]
    >();
    const guide = await api.post(`/worlds/${world.id}/entities`, {
      typeId: types.find((t) => t.key === 'style_guide')!.id,
      name: 'House style',
      fields: { tense: 'Past' },
    });
    expect(guide.statusCode, guide.body).toBe(201);
    const tag = await api.post(`/worlds/${world.id}/tags`, { name: 'rules' });
    expect(tag.statusCode, tag.body).toBe(201);
    const attached = await api.put(
      `/worlds/${world.id}/entities/${guide.json<Entity>().id}/tags/${tag.json<{ id: string }>().id}`,
    );
    expect(attached.statusCode, attached.body).toBeLessThan(300);
    const res = await copy(api, world.id, 'structure', 'With style');
    const copied = res.json<WorldCopyResult>().world;
    const entries = (await api.get(`/worlds/${copied.id}/entities/index`)).json<
      EntityIndexItem[]
    >();
    expect(entries.map((e) => e.name)).toEqual(['House style']);
    const detail = (
      await api.get(`/worlds/${copied.id}/entities/${entries[0]!.id}`)
    ).json<Entity>();
    expect(detail.fields).toMatchObject({ tense: 'Past' });
    expect(await count('entity_tags', copied.id)).toBe(1);
    expect(await leftovers(copied.id, await idsInWorld(world.id))).toEqual([]);
  });

  it('shows the copy among your worlds, with its own slug', async () => {
    const worlds = (await source.api.get('/worlds')).json<World[]>();
    const slugs = worlds.map((x) => x.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(worlds.find((x) => x.id === everything.world.id)).toMatchObject({
      name: 'Full copy',
      role: 'owner',
    });
  });

  it('keeps the description you give, else takes the old one', async () => {
    const res = await source.api.post('/worlds/copy', {
      sourceWorldId: source.world.id,
      name: 'Described',
      description: 'My own words',
      mode: 'structure',
    });
    const [row] = await db
      .select()
      .from(schema.worlds)
      .where(eq(schema.worlds.id, res.json<WorldCopyResult>().world.id));
    expect(row!.description).toBe('My own words');
  });

  it('moves chapters, currencies, expanded cards and held-back entries onto the copy', async () => {
    const api = source.api;
    const newWorldId = everything.world.id;
    const w2 = `/worlds/${newWorldId}`;
    const nodes = (await api.get(`${w2}/manuscript`)).json<ManuscriptNode[]>();
    const entries = (await api.get(`${w2}/entities/index`)).json<EntityIndexItem[]>();
    const byName = Object.fromEntries(entries.map((e) => [e.name, e]));

    // A field that waits for a chapter waits for the same chapter of the copy.
    const oldNodes = (await api.get(`${source.w}/manuscript`)).json<ManuscriptNode[]>();
    const oldChapter = oldNodes.find((n) => n.kind === 'chapter')!;
    const newChapter = nodes.find((n) => n.kind === 'chapter' && n.title === oldChapter.title)!;
    expect(newChapter.id).not.toBe(oldChapter.id);
    const types = (await api.get(`${w2}/entity-types`)).json<
      { key: string; fieldSchema: { key: string; revealChapterId?: string }[] }[]
    >();
    const relic = types.find((t) => t.key === 'relic')!;
    expect(relic.fieldSchema.find((f) => f.key === 'fate')!.revealChapterId).toBe(newChapter.id);
    expect(relic.fieldSchema.find((f) => f.key === 'origin')).not.toHaveProperty('revealChapterId');
    // The same for an entry held back until a scene.
    const key = await db
      .select()
      .from(schema.entities)
      .where(eq(schema.entities.id, byName['The Lamp Key']!.id));
    expect(nodes.map((n) => n.id)).toContain(key[0]!.revealNodeId);

    // The world's currencies, hidden ones included, come over untouched, inside the calendar.
    const money = (await api.get(`${w2}/currencies`)).json<{ currencies: { id: string }[] }>();
    const oldMoney = (await api.get(`${source.w}/currencies`)).json<object>();
    expect(money).toEqual(oldMoney);
    expect(money.currencies.map((c) => c.id)).toEqual(['gold', 'secret-coin']);
    const [calendar] = await db
      .select()
      .from(schema.calendars)
      .where(eq(schema.calendars.worldId, newWorldId));
    expect((calendar!.definition as { currencies?: unknown[] }).currencies).toHaveLength(2);

    // A card that was opened out stays open, on the copy's own entry.
    const [board] = await db
      .select()
      .from(schema.boards)
      .where(eq(schema.boards.worldId, newWorldId));
    const card = board!.doc.items.find(
      (i) => i.type === 'entry' && i.entityId === byName['Mira Vey']!.id,
    );
    expect(card).toMatchObject({ expanded: true, collapsedSize: { w: 120, h: 60 } });

    // Reader progress belongs to a reader, not to the world's contents.
    expect(await count('reader_progress', newWorldId)).toBe(0);
  });
});

describe('who may copy a world', () => {
  it('lets owners and co-owners, and nobody else', async () => {
    expect((await copy(source.api, source.world.id, 'structure', 'By the owner')).statusCode).toBe(
      201,
    );
    // Another owner (a world can have several) takes a copy that is theirs.
    const second = await copy(source.coOwner.api, source.world.id, 'structure', 'By a co-owner');
    expect(second.statusCode, second.body).toBe(201);
    const made = second.json<WorldCopyResult>().world;
    const [row] = await db.select().from(schema.worlds).where(eq(schema.worlds.id, made.id));
    const [original] = await db
      .select()
      .from(schema.worlds)
      .where(eq(schema.worlds.id, source.world.id));
    expect(row!.ownerId).not.toBe(original!.ownerId);
    // Everyone else is refused, and the refusal makes nothing.
    const before = (await db.select().from(schema.worlds)).length;
    for (const member of [source.coGm, source.player, source.reader]) {
      const res = await copy(member.api, source.world.id, 'structure');
      expect(res.statusCode, res.body).toBe(403);
    }
    const stranger = await signUp(app, 'Stranger');
    const hidden = await copy(stranger.api, source.world.id, 'everything');
    expect(hidden.statusCode).toBe(404);
    // Not telling a stranger the world exists: the same answer as for a world that does not.
    expect(hidden.body).toBe((await copy(stranger.api, randomUUID(), 'everything')).body);
    const anon = await app.inject({
      method: 'POST',
      url: '/api/worlds/copy',
      payload: { sourceWorldId: source.world.id, name: 'x', mode: 'structure' },
    });
    expect(anon.statusCode).toBe(401);
    expect((await db.select().from(schema.worlds)).length).toBe(before);
  });

  it('refuses a bad request', async () => {
    const bad = async (payload: object) =>
      (await source.api.post('/worlds/copy', payload)).statusCode;
    expect(await bad({ sourceWorldId: source.world.id, name: 'x', mode: 'some' })).toBe(400);
    expect(await bad({ sourceWorldId: 'nope', name: 'x', mode: 'structure' })).toBe(400);
    expect(await bad({ sourceWorldId: source.world.id, name: ' ', mode: 'structure' })).toBe(400);
  });

  it('works for an owner who is previewing as a player, since it is about who they are', async () => {
    const preview = apiClient(app, source.cookie, { 'x-view-as': 'player' });
    expect((await copy(preview, source.world.id, 'structure', 'Preview')).statusCode).toBe(201);
  });
});

describe('a copy that fails', () => {
  it('leaves no world, no rows and no files', async () => {
    const worldsBefore = (await db.select().from(schema.worlds)).length;
    const mapsBefore = (await db.select().from(schema.maps)).length;
    const real = copyFiles.copyTree;
    let calls = 0;
    const spy = vi.spyOn(copyFiles, 'copyTree').mockImplementation(async (from, to) => {
      calls++;
      if (calls === 3) throw new Error('disk full');
      await real(from, to);
    });
    const res = await copy(source.api, source.world.id, 'everything', 'Doomed');
    spy.mockRestore();
    expect(calls).toBe(3);
    expect(res.statusCode).toBe(500);
    expect((await db.select().from(schema.worlds)).length).toBe(worldsBefore);
    expect((await db.select().from(schema.maps)).length).toBe(mapsBefore);
    const names = (await source.api.get('/worlds')).json<World[]>().map((x) => x.name);
    expect(names).not.toContain('Doomed');
    // The two files copied before the failure are gone again: every world folder in storage
    // belongs to a world that exists.
    const known = new Set(
      (await db.select({ id: schema.worlds.id }).from(schema.worlds)).map((r) => r.id),
    );
    for (const kind of ['maps', 'images']) {
      const dirs = await readdir(`${env.storageDir}/${kind}`).catch(() => []);
      for (const dir of dirs) expect(known.has(dir), `${kind}/${dir}`).toBe(true);
    }
  });

  it('leaves nothing when it fails after every file is copied', async () => {
    const worldsBefore = (await db.select().from(schema.worlds)).length;
    const [original] = await db
      .select()
      .from(schema.worlds)
      .where(eq(schema.worlds.id, source.world.id));
    await expect(
      copyWorld(
        db,
        original!.ownerId,
        {
          sourceWorldId: source.world.id,
          name: 'Late failure',
          description: '',
          mode: 'everything',
        },
        {
          beforeCommit: () => {
            throw new Error('late');
          },
        },
      ),
    ).rejects.toThrow('late');
    expect((await db.select().from(schema.worlds)).length).toBe(worldsBefore);
    const known = new Set(
      (await db.select({ id: schema.worlds.id }).from(schema.worlds)).map((r) => r.id),
    );
    for (const kind of ['maps', 'images']) {
      const dirs = await readdir(`${env.storageDir}/${kind}`).catch(() => []);
      for (const dir of dirs) expect(known.has(dir), `${kind}/${dir}`).toBe(true);
    }
  });
});

describe('the coverage of the copy', () => {
  it('names every table of the schema as copied, never copied, or part of an account', () => {
    const tables = Object.values(schema)
      .filter((v) => v instanceof PgTable)
      .map((t) => getTableConfig(t as PgTable).name);
    const known = new Set([...COPIED, ...NEVER_COPIED, ...ACCOUNT_TABLES, 'world_members']);
    // A table added later has to be decided here, and in modules/worlds/copy.ts.
    expect(tables.filter((t) => !known.has(t))).toEqual([]);
  });
});
