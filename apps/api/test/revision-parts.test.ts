import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  topLevelBlocks,
  blockText,
  type ActivityPage,
  type ChapterComparison,
  type ChapterHistoryEntry,
  type ChapterRestoreResult,
  type Entity,
  type ManuscriptNode,
  type RevisionComparison,
  type RevisionSummary,
  type RichTextDoc,
  type Scene,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { entities, manuscriptNodes, revisions } from '../src/db/schema';
import { apiClient, joinWorld, signUpWithWorld, type ApiClient, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const secret = (text: string) => ({ type: 'secretBlock', content: [para(text)] });
const doc = (...content: unknown[]): RichTextDoc => ({ type: 'doc', content });
const lines = (body: RichTextDoc | null) => topLevelBlocks(body).map(blockText);

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w } = ctx;
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  const player = await joinWorld(app, ctx.world.id, 'player');
  const reader = await joinWorld(app, ctx.world.id, 'reader');

  const entity = async (name: string, extra: object = {}) =>
    (
      await api.post(`${w}/entities`, { typeId: ctx.typeId('character'), name, ...extra })
    ).json<Entity>();
  const edit = (id: string, body: object) => api.patch(`${w}/entities/${id}`, body);
  const get = async (id: string) => (await api.get(`${w}/entities/${id}`)).json<Entity>();
  const history = async (id: string, base = 'entities') => {
    const res = await api.get(`${w}/${base}/${id}/revisions`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<RevisionSummary[]>();
  };

  const node = async (kind: string, title: string, parentId?: string) =>
    (await api.post(`${w}/manuscript/nodes`, { kind, title, parentId })).json<ManuscriptNode>();
  const book = await node('book', 'Book');
  const chapter = await node('chapter', 'Chapter one', book.id);
  const scene = (title: string, parent = chapter) => node('scene', title, parent.id);
  const write = (id: string, body: RichTextDoc) =>
    api.put(`${w}/manuscript/scenes/${id}/body`, { body });
  const getScene = async (id: string) =>
    (await api.get(`${w}/manuscript/scenes/${id}`)).json<Scene>();
  /** Makes nodes and everything kept of them look `hours` older, so a moment can fall between. */
  const shift = async (ids: string[], hours: number) => {
    await db
      .update(revisions)
      .set({ createdAt: sql`${revisions.createdAt} - make_interval(hours => ${hours})` })
      .where(inArray(revisions.nodeId, ids));
    await db
      .update(manuscriptNodes)
      .set({ createdAt: sql`${manuscriptNodes.createdAt} - make_interval(hours => ${hours})` })
      .where(inArray(manuscriptNodes.id, ids));
  };
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
  return {
    ...ctx,
    coGm,
    player,
    reader,
    entity,
    edit,
    get,
    history,
    book,
    chapter,
    scene,
    write,
    getScene,
    shift,
    hoursAgo,
    node,
  };
}

const compareOf = async (api: ApiClient, url: string) => {
  const res = await api.get(url);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<RevisionComparison>();
};

describe('partial restore of an entry', () => {
  const original = doc(para('Intro'), para('The harbour.'), para('Shared'), para('Her boat.'));
  const rewritten = doc(para('Intro'), para('The big harbour.'), para('Shared'), para('Her ship.'));

  async function prepared() {
    const ctx = await setup();
    const mira = await ctx.entity('Mira', { summary: 'A fisher.', body: original });
    await ctx.edit(mira.id, { summary: 'A smuggler.', body: rewritten, name: 'Mira Vey' });
    // The version holding the original text is the earliest one.
    const versions = await ctx.history(mira.id);
    const first = versions[versions.length - 1]!;
    const base = `${ctx.w}/entities/${mira.id}/revisions/${first.id}`;
    return { ...ctx, mira, first, base };
  }

  it('compares a version with the present text, change by change', async () => {
    const { api, base } = await prepared();
    const comparison = await compareOf(api, `${base}/compare`);
    expect(comparison.sameType).toBe(true);
    expect(comparison.parts.map((p) => p.key)).toEqual(['name', 'summary']);
    const hunks = comparison.segments.filter((s) => s.kind === 'hunk');
    expect(hunks).toHaveLength(2);
    expect(comparison.base).toBeTruthy();
  });

  it('brings back only the chosen passage, as a version of its own', async () => {
    const { api, base, mira, get, history } = await prepared();
    const { base: stamp } = await compareOf(api, `${base}/compare`);
    const res = await api.post(`${base}/restore-parts`, { base: stamp, hunks: [1], parts: [] });
    expect(res.statusCode, res.body).toBe(200);
    const now = await get(mira.id);
    expect(lines(now.body)).toEqual(['Intro', 'The big harbour.', 'Shared', 'Her boat.']);
    // Nothing else came back.
    expect(now).toMatchObject({ name: 'Mira Vey', summary: 'A smuggler.' });

    const versions = await history(mira.id);
    expect(versions[0]).toMatchObject({ kind: 'restore' });
    expect(versions[0]!.label).toMatch(/^Restored 1 passage from the version of /);
    // What it replaced was already the newest saved version, so it is still there to go back to.
    expect(versions[1]).toMatchObject({ kind: 'auto', title: 'Mira Vey' });
  });

  it('keeps the present text first when it was never saved as a version', async () => {
    const { api, base, mira, history, w } = await prepared();
    // A change that did not go through the editor (a script, an import).
    await db
      .update(entities)
      .set({ summary: 'Changed behind its back' })
      .where(eq(entities.id, mira.id));
    const { base: stamp } = await compareOf(api, `${base}/compare`);
    const res = await api.post(`${base}/restore-parts`, { base: stamp, hunks: [1], parts: [] });
    expect(res.statusCode, res.body).toBe(200);
    const kept = (await history(mira.id)).find(
      (v) => v.label === 'Before restoring part of an older version',
    )!;
    expect(kept).toMatchObject({ kind: 'restore' });
    const detail = (await api.get(`${w}/entities/${mira.id}/revisions/${kept.id}`)).json<{
      content: { summary: string };
    }>();
    expect(detail.content.summary).toBe('Changed behind its back');
  });

  it('brings back one value alone, and names it in the version', async () => {
    const { api, base, mira, get, history } = await prepared();
    const { base: stamp } = await compareOf(api, `${base}/compare`);
    await api.post(`${base}/restore-parts`, { base: stamp, hunks: [], parts: ['summary'] });
    const now = await get(mira.id);
    expect(now).toMatchObject({ name: 'Mira Vey', summary: 'A fisher.' });
    expect(lines(now.body)).toEqual(lines(rewritten));
    expect((await history(mira.id))[0]!.label).toMatch(/^Restored the summary from /);
  });

  it('dates the label in the writer’s time zone when they send one, and in UTC otherwise', async () => {
    const { api, base, mira, history } = await prepared();
    const first = await compareOf(api, `${base}/compare`);
    const created = new Date((await history(mira.id)).at(-1)!.createdAt);
    const local = (zone: string) =>
      created.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: zone });

    const res = await api.post(`${base}/restore-parts`, {
      base: first.base,
      hunks: [],
      parts: ['summary'],
      timeZone: 'Asia/Kolkata',
    });
    expect(res.statusCode, res.body).toBe(200);
    const label = (await history(mira.id))[0]!.label;
    expect(label).toBe(
      `Restored the summary from the version of ${local('Asia/Kolkata')} GMT+5:30`,
    );

    const second = await compareOf(api, `${base}/compare`);
    await api.post(`${base}/restore-parts`, { base: second.base, hunks: [], parts: ['name'] });
    expect((await history(mira.id))[0]!.label).toBe(
      `Restored the name from the version of ${local('UTC')} UTC`,
    );

    const refused = await api.post(`${base}/restore-parts`, {
      base: second.base,
      hunks: [],
      parts: ['name'],
      timeZone: 'Mars/Olympus_Mons',
    });
    expect(refused.statusCode).toBe(400);
  });

  it('brings back passages and values together', async () => {
    const { api, base, mira, get, history } = await prepared();
    const { base: stamp } = await compareOf(api, `${base}/compare`);
    const res = await api.post(`${base}/restore-parts`, {
      base: stamp,
      hunks: [0, 1],
      parts: ['name', 'summary'],
    });
    expect(res.statusCode, res.body).toBe(200);
    const now = await get(mira.id);
    expect(now).toMatchObject({ name: 'Mira', summary: 'A fisher.' });
    expect(lines(now.body)).toEqual(lines(original));
    expect((await history(mira.id))[0]!.label).toMatch(
      /^Restored 2 passages and 2 values from the version of /,
    );
  });

  it('restores one field at a time, and leaves the others as they are', async () => {
    const ctx = await setup();
    const { api, w } = ctx;
    const mira = await ctx.entity('Mira', { fields: { goals: 'Freedom', fears: 'Fire' } });
    await ctx.edit(mira.id, { fields: { goals: 'Power', fears: 'Water' } });
    const first = (await ctx.history(mira.id)).at(-1)!;
    const base = `${w}/entities/${mira.id}/revisions/${first.id}`;
    const comparison = await compareOf(api, `${base}/compare`);
    expect(comparison.parts.map((p) => p.key)).toEqual(['field:fears', 'field:goals']);
    expect(comparison.parts[1]).toMatchObject({ current: 'Power', old: 'Freedom' });

    const res = await api.post(`${base}/restore-parts`, {
      base: comparison.base,
      hunks: [],
      parts: ['field:goals'],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await ctx.get(mira.id)).fields).toMatchObject({ goals: 'Freedom', fears: 'Water' });
    expect((await ctx.history(mira.id))[0]!.label).toMatch(/^Restored the goals field from /);
  });

  it('brings back only text from a version of another type', async () => {
    const ctx = await setup();
    const { api, w } = ctx;
    const mira = await ctx.entity('Mira', { summary: 'Before', fields: { goals: 'Freedom' } });
    const moved = await api.post(`${w}/entities/move`, {
      targetTypeId: ctx.typeId('faction'),
      ids: [mira.id],
      mapping: {},
      keepLeftOut: false,
    });
    expect(moved.statusCode, moved.body).toBe(200);
    await ctx.edit(mira.id, { summary: 'After the move', name: 'Mira Vey' });
    const old = (await ctx.history(mira.id)).find((v) => v.label.startsWith('Before moving'))!;
    const base = `${w}/entities/${mira.id}/revisions/${old.id}`;
    const comparison = await compareOf(api, `${base}/compare`);
    expect(comparison.sameType).toBe(false);
    expect(comparison.parts.some((p) => p.key.startsWith('field:'))).toBe(false);

    const refused = await api.post(`${base}/restore-parts`, {
      base: comparison.base,
      hunks: [],
      parts: ['field:goals'],
    });
    expect(refused.statusCode).toBe(400);
    const ok = await api.post(`${base}/restore-parts`, {
      base: comparison.base,
      hunks: [],
      parts: ['summary'],
    });
    expect(ok.statusCode, ok.body).toBe(200);
    const now = await ctx.get(mira.id);
    expect(now).toMatchObject({ summary: 'Before', name: 'Mira Vey' });
    expect(now.typeId).toBe(ctx.typeId('faction'));
  });

  it('keeps secret blocks and what was added since', async () => {
    const ctx = await setup();
    const { api, w } = ctx;
    const mira = await ctx.entity('Mira', {
      body: doc(para('Open'), para('s1'), secret('The king lives'), para('s2'), para('Close')),
    });
    await ctx.edit(mira.id, {
      body: doc(
        para('Open now'),
        para('s1'),
        secret('The king is dead'),
        para('s2'),
        para('Close now'),
        para('Added since'),
      ),
    });
    const first = (await ctx.history(mira.id)).at(-1)!;
    const base = `${w}/entities/${mira.id}/revisions/${first.id}`;
    const comparison = await compareOf(api, `${base}/compare`);
    const hunks = comparison.segments.flatMap((s) => (s.kind === 'hunk' ? [s.index] : []));
    expect(hunks).toEqual([0, 1, 2]);
    // Only the opening passage.
    await api.post(`${base}/restore-parts`, { base: comparison.base, hunks: [0], parts: [] });
    const now = await ctx.get(mira.id);
    const blocks = topLevelBlocks(now.body);
    expect(blocks[0]).toEqual(para('Open'));
    expect(blocks[2]).toEqual(secret('The king is dead'));
    expect(lines(now.body).slice(-2)).toEqual(['Close now', 'Added since']);
  });

  it('refuses a pick made on text that has changed since', async () => {
    const { api, base, mira, edit, get } = await prepared();
    const { base: stamp } = await compareOf(api, `${base}/compare`);
    await edit(mira.id, { summary: 'Changed meanwhile' });
    const res = await api.post(`${base}/restore-parts`, { base: stamp, hunks: [0], parts: [] });
    expect(res.statusCode).toBe(409);
    expect((await get(mira.id)).summary).toBe('Changed meanwhile');
  });

  it('refuses a change that does not exist, an unknown value and an empty pick', async () => {
    const { api, base, mira, get } = await prepared();
    const { base: stamp } = await compareOf(api, `${base}/compare`);
    const before = await get(mira.id);
    const post = (body: object) => api.post(`${base}/restore-parts`, body);
    expect((await post({ base: stamp, hunks: [9], parts: [] })).statusCode).toBe(400);
    expect((await post({ base: stamp, hunks: [], parts: ['visibility'] })).statusCode).toBe(400);
    expect((await post({ base: stamp, hunks: [], parts: [] })).statusCode).toBe(400);
    expect((await post({ hunks: [0], parts: [] })).statusCode).toBe(400);
    expect(await get(mira.id)).toEqual(before);
  });

  it('is the GM’s alone and private to the world', async () => {
    const { api, base, player, reader, coGm, cookie, w, mira } = await prepared();
    const { base: stamp } = await compareOf(api, `${base}/compare`);
    const pick = { base: stamp, hunks: [0], parts: [] };
    for (const client of [player.api, reader.api]) {
      expect((await client.get(`${base}/compare`)).statusCode).toBe(403);
      expect((await client.post(`${base}/restore-parts`, pick)).statusCode).toBe(403);
    }
    const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
    expect((await preview.get(`${base}/compare`)).statusCode).toBe(403);
    expect((await preview.post(`${base}/restore-parts`, pick)).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/api${base}/compare` })).statusCode).toBe(401);
    const other = await signUpWithWorld(app, 'Elsewhere');
    expect((await other.api.get(`${base}/compare`)).statusCode).toBe(404);
    expect(
      (await api.get(`${w}/entities/${mira.id}/revisions/${crypto.randomUUID()}/compare`))
        .statusCode,
    ).toBe(404);
    // A co-GM may.
    expect((await coGm.api.post(`${base}/restore-parts`, pick)).statusCode).toBe(200);
  });
});

describe('partial restore of a scene', () => {
  async function prepared() {
    const ctx = await setup();
    const s = await ctx.scene('Docks');
    await ctx.write(s.id, doc(para('Dawn.'), para('The tide came in.'), para('Gulls.')));
    await ctx.api.patch(`${ctx.w}/manuscript/nodes/${s.id}`, { summary: 'First summary' });
    const first = (await ctx.history(s.id, 'manuscript/scenes'))[0]!;
    await db
      .update(revisions)
      .set({ createdAt: sql`${revisions.createdAt} - interval '1 hour'` })
      .where(eq(revisions.nodeId, s.id));
    await ctx.write(s.id, doc(para('Dusk.'), para('The tide went out.'), para('Gulls.')));
    await ctx.api.patch(`${ctx.w}/manuscript/nodes/${s.id}`, {
      title: 'Docks at dusk',
      summary: 'Second summary',
    });
    const base = `${ctx.w}/manuscript/scenes/${s.id}/revisions/${first.id}`;
    return { ...ctx, s, base, first };
  }

  it('brings back chosen passages and the title, keeping the rest', async () => {
    const { api, base, s, getScene, history } = await prepared();
    const comparison = await compareOf(api, `${base}/compare`);
    expect(comparison.parts.map((p) => p.key)).toEqual(['title', 'summary']);
    expect(comparison.segments.filter((x) => x.kind === 'hunk')).toHaveLength(1);

    const res = await api.post(`${base}/restore-parts`, {
      base: comparison.base,
      hunks: [0],
      parts: ['title'],
    });
    expect(res.statusCode, res.body).toBe(200);
    const scene = res.json<Scene>();
    expect(scene.title).toBe('Docks');
    expect(scene.summary).toBe('Second summary');
    expect(lines(scene.body)).toEqual(['Dawn.', 'The tide came in.', 'Gulls.']);
    expect(scene.wordCount).toBe(6);
    expect(await getScene(s.id)).toMatchObject({ title: 'Docks', summary: 'Second summary' });
    const latest = (await history(s.id, 'manuscript/scenes'))[0]!;
    expect(latest).toMatchObject({ kind: 'restore' });
    expect(latest.label).toMatch(/^Restored 1 passage and the title from /);
  });

  it('is refused on stale text, and for players', async () => {
    const { api, base, s, write, player } = await prepared();
    const comparison = await compareOf(api, `${base}/compare`);
    await write(s.id, doc(para('Midnight.')));
    const pick = { base: comparison.base, hunks: [0], parts: [] };
    expect((await api.post(`${base}/restore-parts`, pick)).statusCode).toBe(409);
    expect((await player.api.get(`${base}/compare`)).statusCode).toBe(403);
    expect((await player.api.post(`${base}/restore-parts`, pick)).statusCode).toBe(403);
  });
});

describe('chapter history', () => {
  /**
   * A chapter with two scenes written a few hours ago, then rewritten, and a third scene made
   * after that. `then` is a moment between the first writing and the rewrite.
   */
  async function prepared() {
    const ctx = await setup();
    const { api, w, chapter } = ctx;
    const s1 = await ctx.scene('Docks');
    const s2 = await ctx.scene('Market');
    await api.patch(`${w}/manuscript/nodes/${chapter.id}`, {
      title: 'The Arrival',
      summary: 'They come to port.',
    });
    await ctx.write(s1.id, doc(para('Docks one.'), para('Docks two.')));
    await ctx.write(s2.id, doc(para('Market one.')));
    await ctx.shift([chapter.id, s1.id, s2.id], 3);
    const then = ctx.hoursAgo(1);
    await api.patch(`${w}/manuscript/nodes/${chapter.id}`, {
      title: 'The Return',
      summary: 'They go home.',
    });
    await ctx.write(s1.id, doc(para('Docks one.'), para('Docks CHANGED.'), para('Docks three.')));
    await ctx.write(s2.id, doc(para('Market REWRITTEN.')));
    const s3 = await ctx.scene('Harbour');
    await ctx.write(s3.id, doc(para('A later scene.')));
    const compareUrl = (at = then) => `${w}/manuscript/chapters/${chapter.id}/compare?at=${at}`;
    return { ...ctx, s1, s2, s3, then, compareUrl };
  }

  it('puts the chapter’s own versions and its scenes’ on one timeline', async () => {
    const { api, w, chapter, s1, s2, s3 } = await prepared();
    const res = await api.get(`${w}/manuscript/chapters/${chapter.id}/history`);
    expect(res.statusCode, res.body).toBe(200);
    const entries = res.json<ChapterHistoryEntry[]>();
    const nodes = new Set(entries.map((e) => `${e.nodeKind}:${e.nodeId}`));
    expect(nodes).toEqual(
      new Set([`chapter:${chapter.id}`, `scene:${s1.id}`, `scene:${s2.id}`, `scene:${s3.id}`]),
    );
    const times = entries.map((e) => e.createdAt);
    expect(times).toEqual([...times].sort().reverse());
    const own = entries.filter((e) => e.nodeKind === 'chapter');
    expect(own[0]).toMatchObject({ title: 'The Return', nodeTitle: 'The Return' });
    expect(own.map((e) => e.title)).toContain('Chapter one');
  });

  it('keeps a chapter’s title and synopsis, but nothing for books', async () => {
    const { api, w, chapter, book } = await prepared();
    const titles = (await api.get(`${w}/manuscript/chapters/${chapter.id}/history`))
      .json<ChapterHistoryEntry[]>()
      .filter((e) => e.nodeKind === 'chapter')
      .map((e) => e.title);
    expect(titles).toEqual(expect.arrayContaining(['The Return', 'The Arrival', 'Chapter one']));
    await api.patch(`${w}/manuscript/nodes/${book.id}`, { title: 'Renamed book' });
    expect(await db.select().from(revisions).where(eq(revisions.nodeId, book.id))).toEqual([]);
    expect((await api.get(`${w}/manuscript/chapters/${book.id}/history`)).statusCode).toBe(404);
  });

  it('shows what the chapter looked like then against now', async () => {
    const { api, then, compareUrl, s1, s2, s3 } = await prepared();
    const res = await api.get(compareUrl());
    expect(res.statusCode, res.body).toBe(200);
    const comparison = res.json<ChapterComparison>();
    expect(comparison.chapter?.comparison.parts.map((p) => [p.key, p.old])).toEqual([
      ['title', 'The Arrival'],
      ['summary', 'They come to port.'],
    ]);
    expect(comparison.scenes.map((s) => s.sceneId)).toEqual([s1.id, s2.id]);
    expect(comparison.createdLater).toEqual([{ id: s3.id, title: 'Harbour' }]);
    expect(comparison.unchanged).toBe(0);
    expect(comparison.at).toBe(then);
    const docks = comparison.scenes[0]!.comparison;
    expect(docks.segments.some((s) => s.kind === 'hunk')).toBe(true);
  });

  it('counts scenes that read the same, and moments before anything existed', async () => {
    const { api, w, chapter, scene, shift, compareUrl } = await prepared();
    const quiet = await scene('Never edited');
    await shift([quiet.id], 3);
    const comparison = (await api.get(compareUrl())).json<ChapterComparison>();
    expect(comparison.unchanged).toBe(1);
    expect(comparison.createdLater).toHaveLength(1);
    // Long before any of it existed: nothing is part of the chapter yet.
    const ancient = (
      await api.get(compareUrl('2001-01-01T00:00:00.000Z'))
    ).json<ChapterComparison>();
    expect(ancient.scenes).toEqual([]);
    expect(ancient.chapter).toBeNull();
    expect(ancient.createdLater).toHaveLength(4);
    expect(
      (await api.get(`${w}/manuscript/chapters/${chapter.id}/compare?at=yesterday`)).statusCode,
    ).toBe(400);
  });

  it('restores the whole chapter to that moment in one go', async () => {
    const { api, w, chapter, s1, s2, s3, then, getScene, history } = await prepared();
    const res = await api.post(`${w}/manuscript/chapters/${chapter.id}/restore`, { at: then });
    expect(res.statusCode, res.body).toBe(200);
    const result = res.json<ChapterRestoreResult>();
    expect(result.chapterRestored).toBe(true);
    expect(result.restoredScenes.map((s) => s.id)).toEqual([s1.id, s2.id]);
    expect(result.createdLater).toEqual([{ id: s3.id, title: 'Harbour' }]);

    expect(lines((await getScene(s1.id)).body)).toEqual(['Docks one.', 'Docks two.']);
    expect(lines((await getScene(s2.id)).body)).toEqual(['Market one.']);
    // The scene made later is left exactly as it was.
    expect(lines((await getScene(s3.id)).body)).toEqual(['A later scene.']);
    const nodes = (await api.get(`${w}/manuscript`)).json<ManuscriptNode[]>();
    expect(nodes.find((n) => n.id === chapter.id)).toMatchObject({
      title: 'The Arrival',
      summary: 'They come to port.',
    });
    expect(nodes.some((n) => n.id === s3.id)).toBe(true);

    // Every scene that changed has a restore version of its own, and the text it replaced.
    for (const id of [s1.id, s2.id]) {
      const versions = await history(id, 'manuscript/scenes');
      expect(versions[0]).toMatchObject({ kind: 'restore' });
      expect(versions[0]!.label).toMatch(/^Restored with its chapter to /);
      // The text it replaced was already the newest saved version.
      expect(versions[1]).toMatchObject({ kind: 'auto' });
    }
    expect(await history(s3.id, 'manuscript/scenes')).toHaveLength(2);
    // Compared again, nothing is left to bring back.
    const after = (
      await api.get(`${w}/manuscript/chapters/${chapter.id}/compare?at=${then}`)
    ).json<ChapterComparison>();
    expect(after.scenes).toEqual([]);
    expect(after.chapter).toBeNull();
  });

  it('can be undone: the text it replaced is a version', async () => {
    const { api, w, chapter, s1, then, getScene, history } = await prepared();
    await api.post(`${w}/manuscript/chapters/${chapter.id}/restore`, { at: then });
    const before = (await history(s1.id, 'manuscript/scenes'))[1]!;
    const res = await api.post(`${w}/manuscript/scenes/${s1.id}/revisions/${before.id}/restore`);
    expect(res.statusCode, res.body).toBe(200);
    expect(lines((await getScene(s1.id)).body)).toEqual([
      'Docks one.',
      'Docks CHANGED.',
      'Docks three.',
    ]);
  });

  it('is all or nothing: a failure part-way leaves every scene as it was', async () => {
    const { api, w, chapter, s1, s2, then, getScene, history } = await prepared();
    // Make the second scene's restore fail inside the database.
    await db.execute(sql`
      create or replace function test_refuse_boom() returns trigger language plpgsql as $$
      begin
        if new.title = 'BOOM' then raise exception 'refused'; end if;
        return new;
      end $$`);
    await db.execute(sql`
      create trigger test_refuse_boom before update on manuscript_nodes
      for each row execute function test_refuse_boom()`);
    try {
      const old = (
        await api.get(`${w}/manuscript/chapters/${chapter.id}/compare?at=${then}`)
      ).json<ChapterComparison>();
      const marketVersion = old.scenes.find((s) => s.sceneId === s2.id)!.versionId;
      await db
        .update(revisions)
        .set({ content: sql`jsonb_set(${revisions.content}, '{title}', '"BOOM"')` })
        .where(eq(revisions.id, marketVersion));
      const countBefore = (await db.select().from(revisions)).length;
      const res = await api.post(`${w}/manuscript/chapters/${chapter.id}/restore`, { at: then });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      expect(lines((await getScene(s1.id)).body)).toEqual([
        'Docks one.',
        'Docks CHANGED.',
        'Docks three.',
      ]);
      expect(lines((await getScene(s2.id)).body)).toEqual(['Market REWRITTEN.']);
      expect((await db.select().from(revisions)).length).toBe(countBefore);
      expect((await history(s1.id, 'manuscript/scenes')).some((v) => v.kind === 'restore')).toBe(
        false,
      );
      const nodes = (await api.get(`${w}/manuscript`)).json<ManuscriptNode[]>();
      expect(nodes.find((n) => n.id === chapter.id)!.title).toBe('The Return');
    } finally {
      await db.execute(sql`drop trigger if exists test_refuse_boom on manuscript_nodes`);
      await db.execute(sql`drop function if exists test_refuse_boom()`);
    }
  });

  it('dates a whole-chapter restore in the writer’s time zone, or UTC without one', async () => {
    const { api, w, chapter, s1, then, history } = await prepared();
    const local = (zone: string) =>
      new Date(then).toLocaleString('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: zone,
      });
    const url = `${w}/manuscript/chapters/${chapter.id}/restore`;

    const bad = await api.post(url, { at: then, timeZone: 'Not/AZone' });
    expect(bad.statusCode).toBe(400);

    const res = await api.post(url, { at: then, timeZone: 'America/Los_Angeles' });
    expect(res.statusCode, res.body).toBe(200);
    const label = (await history(s1.id, 'manuscript/scenes'))[0]!.label;
    expect(label).toMatch(/^Restored with its chapter to .+ P[SD]T$/);
    expect(label).toBe(
      `Restored with its chapter to ${local('America/Los_Angeles')} ${label.slice(-3)}`,
    );

    // The scenes are back as they were, so a second restore needs them changed again first.
    await api.put(`${w}/manuscript/scenes/${s1.id}/body`, { body: doc(para('Changed again.')) });
    await api.post(url, { at: then });
    expect((await history(s1.id, 'manuscript/scenes'))[0]!.label).toBe(
      `Restored with its chapter to ${local('UTC')} UTC`,
    );
  });

  it('brings back picked passages of one scene and leaves the rest of the chapter alone', async () => {
    const { api, w, chapter, s1, s2, then, getScene, compareUrl } = await prepared();
    const comparison = (await api.get(compareUrl())).json<ChapterComparison>();
    const docks = comparison.scenes.find((s) => s.sceneId === s1.id)!;
    const hunks = docks.comparison.segments.flatMap((s) => (s.kind === 'hunk' ? [s.index] : []));
    const res = await api.post(`${w}/manuscript/chapters/${chapter.id}/restore-parts`, {
      at: then,
      selections: [{ nodeId: s1.id, base: docks.comparison.base, hunks, parts: [] }],
    });
    expect(res.statusCode, res.body).toBe(200);
    const result = res.json<ChapterRestoreResult>();
    expect(result.restoredScenes.map((s) => s.id)).toEqual([s1.id]);
    expect(result.chapterRestored).toBe(false);
    expect(lines((await getScene(s1.id)).body)).toEqual(['Docks one.', 'Docks two.']);
    expect(lines((await getScene(s2.id)).body)).toEqual(['Market REWRITTEN.']);
    const nodes = (await api.get(`${w}/manuscript`)).json<ManuscriptNode[]>();
    expect(nodes.find((n) => n.id === chapter.id)!.title).toBe('The Return');
  });

  it('brings back the chapter’s title alone, and refuses passages for a chapter', async () => {
    const { api, w, chapter, then, compareUrl } = await prepared();
    const own = (await api.get(compareUrl())).json<ChapterComparison>().chapter!;
    const url = `${w}/manuscript/chapters/${chapter.id}/restore-parts`;
    const bad = await api.post(url, {
      at: then,
      selections: [{ nodeId: chapter.id, base: own.comparison.base, hunks: [0], parts: [] }],
    });
    expect(bad.statusCode).toBe(400);
    const res = await api.post(url, {
      at: then,
      selections: [{ nodeId: chapter.id, base: own.comparison.base, hunks: [], parts: ['title'] }],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<ChapterRestoreResult>().chapterRestored).toBe(true);
    const node = (await api.get(`${w}/manuscript`))
      .json<ManuscriptNode[]>()
      .find((n) => n.id === chapter.id)!;
    expect(node).toMatchObject({ title: 'The Arrival', summary: 'They go home.' });
  });

  it('refuses a scene made later, a scene from elsewhere and stale picks', async () => {
    const { api, w, chapter, s1, s3, node, book, then, write, compareUrl } = await prepared();
    const comparison = (await api.get(compareUrl())).json<ChapterComparison>();
    const docks = comparison.scenes.find((s) => s.sceneId === s1.id)!;
    const url = `${w}/manuscript/chapters/${chapter.id}/restore-parts`;
    const pick = (nodeId: string, base: string) => ({
      at: then,
      selections: [{ nodeId, base, hunks: [], parts: ['title'] }],
    });
    expect((await api.post(url, pick(s3.id, 'x'))).statusCode).toBe(400);
    const other = await node('chapter', 'Other', book.id);
    const elsewhere = await node('scene', 'Elsewhere', other.id);
    expect((await api.post(url, pick(elsewhere.id, 'x'))).statusCode).toBe(404);
    await write(s1.id, doc(para('Edited since comparing.')));
    expect((await api.post(url, pick(s1.id, docks.comparison.base))).statusCode).toBe(409);
    expect((await api.post(url, { at: then, selections: [] })).statusCode).toBe(400);
  });

  it('uses the chapter a scene is in now', async () => {
    const { api, w, chapter, s1, s2, then, node, book, getScene } = await prepared();
    const other = await node('chapter', 'Other chapter', book.id);
    await api.post(`${w}/manuscript/nodes/${s1.id}/move`, { parentId: other.id, index: 0 });
    // Docks has left the first chapter: restoring that one does not touch it.
    const first = (
      await api.post(`${w}/manuscript/chapters/${chapter.id}/restore`, { at: then })
    ).json<ChapterRestoreResult>();
    expect(first.restoredScenes.map((s) => s.id)).toEqual([s2.id]);
    expect(lines((await getScene(s1.id)).body)).toContain('Docks CHANGED.');
    // It is part of the other chapter, with the history it brought along.
    const history = (await api.get(`${w}/manuscript/chapters/${other.id}/history`)).json<
      ChapterHistoryEntry[]
    >();
    expect(history.some((e) => e.nodeId === s1.id)).toBe(true);
    const second = (
      await api.post(`${w}/manuscript/chapters/${other.id}/restore`, { at: then })
    ).json<ChapterRestoreResult>();
    expect(second.restoredScenes.map((s) => s.id)).toEqual([s1.id]);
    expect(lines((await getScene(s1.id)).body)).toEqual(['Docks one.', 'Docks two.']);
  });

  it('does nothing, and says so, when nothing differs', async () => {
    const { api, w, chapter, then, hoursAgo } = await prepared();
    await api.post(`${w}/manuscript/chapters/${chapter.id}/restore`, { at: then });
    const again = (
      await api.post(`${w}/manuscript/chapters/${chapter.id}/restore`, { at: hoursAgo(1) })
    ).json<ChapterRestoreResult>();
    expect(again.restoredScenes).toEqual([]);
    expect(again.chapterRestored).toBe(false);
  });

  it('is the GM’s alone, private to the world, and only for chapters', async () => {
    const { api, w, chapter, s1, then, player, reader, coGm, cookie } = await prepared();
    const base = `${w}/manuscript/chapters/${chapter.id}`;
    for (const client of [player.api, reader.api]) {
      expect((await client.get(`${base}/history`)).statusCode).toBe(403);
      expect((await client.get(`${base}/compare?at=${then}`)).statusCode).toBe(403);
      expect((await client.post(`${base}/restore`, { at: then })).statusCode).toBe(403);
      expect(
        (
          await client.post(`${base}/restore-parts`, {
            at: then,
            selections: [{ nodeId: s1.id, base: 'x', hunks: [0], parts: [] }],
          })
        ).statusCode,
      ).toBe(403);
    }
    const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
    expect((await preview.get(`${base}/history`)).statusCode).toBe(403);
    expect((await preview.post(`${base}/restore`, { at: then })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/api${base}/history` })).statusCode).toBe(401);
    const other = await signUpWithWorld(app, 'Elsewhere');
    expect((await other.api.get(`${base}/history`)).statusCode).toBe(404);
    expect((await other.api.post(`${base}/restore`, { at: then })).statusCode).toBe(404);
    // A scene is not a chapter.
    expect((await api.get(`${w}/manuscript/chapters/${s1.id}/history`)).statusCode).toBe(404);
    expect(
      (await api.post(`${w}/manuscript/chapters/${s1.id}/restore`, { at: then })).statusCode,
    ).toBe(404);
    // A co-GM may.
    expect((await coGm.api.get(`${base}/history`)).statusCode).toBe(200);
    expect((await coGm.api.post(`${base}/restore`, { at: then })).statusCode).toBe(200);
  });

  it('does not show a chapter’s edits in the activity feed as a scene’s', async () => {
    const { api, w, chapter } = await prepared();
    const feed = (await api.get(`${w}/activity`)).json<ActivityPage>();
    expect(feed.items.some((item) => item.subject.id === chapter.id)).toBe(false);
  });
});
