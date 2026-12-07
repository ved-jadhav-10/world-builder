import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ManuscriptNode,
  SceneBreakdown,
  WordCheckResult,
  WordHighlights,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { joinWorld, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w } = ctx;
  const node = async (kind: string, title: string, parentId?: string) =>
    (await api.post(`${w}/manuscript/nodes`, { kind, title, parentId })).json<ManuscriptNode>();
  const book = await node('book', 'Book One');
  const ch1 = await node('chapter', 'Chapter One', book.id);
  const ch2 = await node('chapter', 'Chapter Two', book.id);
  const write = async (parent: ManuscriptNode, title: string, text: string) => {
    const scene = await node('scene', title, parent.id);
    const res = await api.put(`${w}/manuscript/scenes/${scene.id}/body`, { body: doc(text) });
    expect(res.statusCode, res.body).toBe(200);
    return scene;
  };
  const check = async (query = '', client = api) => {
    const res = await client.get(`${w}/manuscript/word-check${query}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<WordCheckResult>();
  };
  return { ...ctx, book, ch1, ch2, write, check };
}

describe('word check', () => {
  it('checks the whole manuscript, or one part of it', async () => {
    const { ch1, ch2, book, write, check } = await setup();
    await write(ch1, 'Opening', 'The lantern swung. The lantern glowed. The lantern died.');
    await write(ch2, 'Middle', 'A harbour. A harbour at dawn. A harbour again.');

    const all = await check();
    expect(all.scope).toMatchObject({ id: null, title: 'Whole manuscript', scenes: 2 });
    expect(all.check.totalWords).toBe(18);
    expect(all.check.topWords.map((w) => w.word).sort()).toEqual(['harbour', 'lantern']);

    const first = await check(`?nodeId=${ch1.id}`);
    expect(first.scope).toMatchObject({
      id: ch1.id,
      title: 'Chapter One',
      kind: 'chapter',
      scenes: 1,
    });
    expect(first.check.topWords.map((w) => w.word)).toEqual(['lantern']);

    const bookWide = await check(`?nodeId=${book.id}`);
    expect(bookWide.scope.scenes).toBe(2);
    expect(bookWide.check.totalWords).toBe(all.check.totalWords);
  });

  it('checks a single scene', async () => {
    const { ch1, write, check } = await setup();
    const scene = await write(ch1, 'Opening', 'She just really wanted it, quietly, quietly.');
    const result = await check(`?nodeId=${scene.id}`);
    expect(result.scope.kind).toBe('scene');
    expect(result.check.crutchWords.map((w) => w.word).sort()).toEqual(['just', 'really']);
    expect(result.check.adverbs.total).toBe(2);
  });

  it('leaves the names of entries out of the word lists, aliases included', async () => {
    const { api, w, typeId, ch1, write, check } = await setup();
    await api.post(`${w}/entities`, {
      typeId: typeId('character'),
      name: 'Mira Vael',
      aliases: ['Swift'],
    });
    await write(ch1, 'Opening', 'Mira ran. Mira hid. Mira wept. Swift ran. Swift hid. Swift fell.');
    const result = await check();
    expect(result.check.topWords).toEqual([]);
    expect(result.check.totalWords).toBe(12);
  });

  it('counts watched words, and reads the order they were asked in', async () => {
    const { ch1, write, check } = await setup();
    await write(ch1, 'Opening', 'The sun rose over the sun-lit sea.');
    const result = await check('?watch=sun,%20moon');
    expect(result.check.watched.map((w) => [w.word, w.count])).toEqual([
      ['sun', 2],
      ['moon', 0],
    ]);
  });

  it('works on an empty manuscript, and refuses a missing node', async () => {
    const { api, w, check } = await setup();
    const empty = await check();
    expect(empty.scope.scenes).toBe(0);
    expect(empty.check.totalWords).toBe(0);
    const bogus = await api.get(
      `${w}/manuscript/word-check?nodeId=00000000-0000-4000-8000-000000000000`,
    );
    expect(bogus.statusCode).toBe(404);
    expect((await api.get(`${w}/manuscript/word-check?nodeId=nope`)).statusCode).toBe(400);
  });

  it('keeps to its own world', async () => {
    const { ch1, write, check, w } = await setup();
    await write(ch1, 'Mine', 'secret secret secret');
    const other = await setup();
    expect((await other.api.get(`${w}/manuscript/word-check`)).statusCode).toBe(404);
    expect((await check()).check.topWords.map((x) => x.word)).toEqual(['secret']);
    const foreign = await other.api.get(`${other.w}/manuscript/word-check?nodeId=${ch1.id}`);
    expect(foreign.statusCode).toBe(404);
  });

  it('is for the GM side only', async () => {
    const { world, w, ch1, write } = await setup();
    await write(ch1, 'Opening', 'text');
    for (const role of ['player', 'reader', 'commenter'] as const) {
      const member = await joinWorld(app, world.id, role);
      expect((await member.api.get(`${w}/manuscript/word-check`)).statusCode, role).toBe(403);
    }
    const editor = await joinWorld(app, world.id, 'editor');
    expect((await editor.api.get(`${w}/manuscript/word-check`)).statusCode).toBe(200);
  });
});

describe('word highlights', () => {
  const highlights = async (
    ctx: Awaited<ReturnType<typeof setup>>,
    nodeId: string,
    query = '',
    client = ctx.api,
  ) => {
    const res = await client.get(
      `${ctx.w}/manuscript/word-check/highlights?nodeId=${nodeId}${query}`,
    );
    expect(res.statusCode, res.body).toBe(200);
    return res.json<WordHighlights>();
  };

  it('counts over the scene’s book, not just the scene', async () => {
    const ctx = await setup();
    const { ch1, ch2, book, write } = ctx;
    const mine = await write(ch1, 'Opening', 'The lantern swung. The lantern glowed.');
    await write(ch2, 'Middle', 'The lantern died. Nothing else.');
    const result = await highlights(ctx, mine.id);
    expect(result.scope).toMatchObject({ id: book.id, title: 'Book One', label: 'this book' });
    expect(result.terms.find((t) => t.term === 'lantern')).toMatchObject({
      categories: ['overused'],
      count: 3,
    });
  });

  it('adds watched words and the Style Guide’s words to avoid, with suggestions', async () => {
    const ctx = await setup();
    const { api, w, typeId, ch1, write } = ctx;
    const scene = await write(ch1, 'Opening', 'Suddenly, all of a sudden, she just ran.');
    const guide = await api.post(`${w}/entities`, {
      typeId: typeId('style_guide'),
      name: 'House style',
      fields: { avoid: 'suddenly -> at once\nall of a sudden, just' },
    });
    expect(guide.statusCode, guide.body).toBe(201);
    const result = await highlights(ctx, scene.id, '&watch=ran,moon');
    const byTerm = new Map(result.terms.map((t) => [t.term, t]));
    // "suddenly" is also a crutch word; the Style Guide reason comes first.
    expect(byTerm.get('suddenly')).toMatchObject({
      categories: ['avoid', 'crutch'],
      source: 'House style',
      suggestion: 'at once',
      count: 1,
    });
    expect(byTerm.get('all of a sudden')).toMatchObject({ categories: ['avoid'], count: 1 });
    // "just" is both a Style Guide word and a crutch word; the Style Guide wins.
    expect(byTerm.get('just')?.categories).toEqual(['avoid', 'crutch']);
    expect(byTerm.get('ran')).toMatchObject({ categories: ['watched'], count: 1 });
    expect(byTerm.get('moon')).toMatchObject({ categories: ['watched'], count: 0 });
  });

  it('uses a Style Guide made for other books only in those books', async () => {
    const ctx = await setup();
    const { api, w, typeId, book, ch1, write } = ctx;
    const scene = await write(ch1, 'Opening', 'Some text.');
    const other = (
      await api.post(`${w}/manuscript/nodes`, { kind: 'book', title: 'Book Two' })
    ).json<ManuscriptNode>();
    const make = (name: string, scopeBookIds: string[], avoid: string) =>
      api.post(`${w}/entities`, {
        typeId: typeId('style_guide'),
        name,
        scopeBookIds,
        fields: { avoid },
      });
    expect((await make('Shared', [], 'alpha')).statusCode).toBe(201);
    expect((await make('Book one only', [book.id], 'beta')).statusCode).toBe(201);
    expect((await make('Book two only', [other.id], 'gamma')).statusCode).toBe(201);
    const terms = (await highlights(ctx, scene.id)).terms.map((t) => t.term).sort();
    expect(terms).toEqual(['alpha', 'beta']);
  });

  it('ignores trashed Style Guide entries and entries that are not Style Guides', async () => {
    const ctx = await setup();
    const { api, w, typeId, ch1, write } = ctx;
    const scene = await write(ch1, 'Opening', 'Some text.');
    const gone = (
      await api.post(`${w}/entities`, {
        typeId: typeId('style_guide'),
        name: 'Old',
        fields: { avoid: 'gone' },
      })
    ).json<{ id: string }>();
    expect((await api.delete(`${w}/entities/${gone.id}`)).statusCode).toBeLessThan(300);
    await api.post(`${w}/entities`, {
      typeId: typeId('character'),
      name: 'Mira',
      fields: { avoid: 'notaterm' },
    });
    expect((await highlights(ctx, scene.id)).terms).toEqual([]);
  });

  it('needs a real node of this world, and is for the GM side only', async () => {
    const ctx = await setup();
    const { api, w, world, ch1, write } = ctx;
    const scene = await write(ch1, 'Opening', 'text');
    const missing = '00000000-0000-4000-8000-000000000000';
    expect(
      (await api.get(`${w}/manuscript/word-check/highlights?nodeId=${missing}`)).statusCode,
    ).toBe(404);
    expect((await api.get(`${w}/manuscript/word-check/highlights`)).statusCode).toBe(400);
    const other = await setup();
    expect(
      (await other.api.get(`${other.w}/manuscript/word-check/highlights?nodeId=${scene.id}`))
        .statusCode,
    ).toBe(404);
    for (const role of ['player', 'reader', 'commenter'] as const) {
      const member = await joinWorld(app, world.id, role);
      const res = await member.api.get(`${w}/manuscript/word-check/highlights?nodeId=${scene.id}`);
      expect(res.statusCode, role).toBe(403);
    }
    const editor = await joinWorld(app, world.id, 'editor');
    expect(await highlights(ctx, scene.id, '', editor.api)).toHaveProperty('terms');
    const signedOut = await app.inject({
      method: 'GET',
      url: `/api/worlds/${world.id}/manuscript/word-check/highlights?nodeId=${scene.id}`,
    });
    expect(signedOut.statusCode).toBe(401);
  });
});

describe('word check breakdown by scene', () => {
  const breakdown = async (
    ctx: Awaited<ReturnType<typeof setup>>,
    query = '',
    client = ctx.api,
  ) => {
    const res = await client.get(`${ctx.w}/manuscript/word-check/breakdown${query}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<SceneBreakdown>();
  };

  it('lists the flagged words, chapters and scenes in reading order with counts', async () => {
    const ctx = await setup();
    const { ch1, ch2, write } = ctx;
    await write(ch1, 'Opening', 'The lantern swung. The lantern glowed. She just ran.');
    await write(ch1, 'Quiet', 'Nothing at all here.');
    await write(ch2, 'Storm', 'A lantern. The lantern. Just once more, just twice.');
    const result = await breakdown(ctx);
    expect(result.scope).toMatchObject({ id: null, scenes: 3, totalWords: 22 });
    expect(result.groups.map((g) => g.title)).toEqual(['Chapter One', 'Chapter Two']);
    expect(result.scenes.map((s) => [s.title, s.groupId === ch1.id, s.words])).toEqual([
      ['Opening', true, 9],
      ['Quiet', true, 4],
      ['Storm', false, 9],
    ]);
    const words = new Map(result.words.map((w) => [w.term, w]));
    expect(words.get('lantern')).toMatchObject({ count: 4, categories: ['overused'] });
    expect(words.get('just')).toMatchObject({ count: 3, categories: ['crutch', 'overused'] });
    // The words are most used first, and the scenes' counts add up to the totals.
    expect(result.words[0]!.term).toBe('lantern');
    for (const word of result.words) {
      const sum = result.scenes.reduce((n, s) => n + (s.counts[word.term] ?? 0), 0);
      expect(sum, word.term).toBe(word.count);
    }
    expect(result.scenes[1]!.counts).toEqual({});
    expect(result.scenes[2]!.counts).toMatchObject({ lantern: 2, just: 2 });
  });

  it('counts Style Guide phrases and checks one part of the manuscript', async () => {
    const ctx = await setup();
    const { api, w, typeId, ch1, ch2, write } = ctx;
    await write(ch1, 'One', 'All of a sudden the door opened.');
    await write(ch2, 'Two', 'All of a sudden it closed. All of a sudden again.');
    await api.post(`${w}/entities`, {
      typeId: typeId('style_guide'),
      name: 'Guide',
      fields: { avoid: 'all of a sudden' },
    });
    const all = await breakdown(ctx);
    expect(all.words.find((x) => x.term === 'all of a sudden')).toMatchObject({
      count: 3,
      categories: ['avoid'],
    });
    const second = await breakdown(ctx, `?nodeId=${ch2.id}`);
    expect(second.scope).toMatchObject({ id: ch2.id, title: 'Chapter Two', scenes: 1 });
    expect(second.scenes).toHaveLength(1);
    expect(second.words.find((x) => x.term === 'all of a sudden')?.count).toBe(2);
  });

  it('includes watched words that are used, and leaves out ones that are not', async () => {
    const ctx = await setup();
    await ctx.write(ctx.ch1, 'One', 'The moon rose.');
    const result = await breakdown(ctx, '?watch=moon,sun');
    expect(result.words.map((w) => w.term)).toEqual(['moon']);
  });

  it('works on an empty manuscript, and refuses a missing node', async () => {
    const ctx = await setup();
    const empty = await breakdown(ctx);
    expect(empty).toMatchObject({ words: [], groups: [], scenes: [] });
    const missing = '00000000-0000-4000-8000-000000000000';
    expect(
      (await ctx.api.get(`${ctx.w}/manuscript/word-check/breakdown?nodeId=${missing}`)).statusCode,
    ).toBe(404);
  });

  it('is for the GM side only, and keeps to its own world', async () => {
    const ctx = await setup();
    const { world, w, ch1, write } = ctx;
    await write(ch1, 'One', 'secret secret secret');
    for (const role of ['player', 'reader', 'commenter'] as const) {
      const member = await joinWorld(app, world.id, role);
      expect((await member.api.get(`${w}/manuscript/word-check/breakdown`)).statusCode, role).toBe(
        403,
      );
    }
    const editor = await joinWorld(app, world.id, 'editor');
    expect((await breakdown(ctx, '', editor.api)).words.map((x) => x.term)).toEqual(['secret']);
    const other = await setup();
    expect((await other.api.get(`${w}/manuscript/word-check/breakdown`)).statusCode).toBe(404);
    const signedOut = await app.inject({
      method: 'GET',
      url: `/api/worlds/${world.id}/manuscript/word-check/breakdown`,
    });
    expect(signedOut.statusCode).toBe(401);
  });
});
