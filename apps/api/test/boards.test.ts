import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import type {
  Board,
  BoardDocInput,
  BoardSummary,
  Entity,
  GalleryImage,
  WorldExport,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { apiClient, joinWorld, multipartForm, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const box = { x: 0, y: 0, w: 200, h: 120 };

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w } = ctx;
  const make = async (name: string, kind?: 'canvas' | 'mood') => {
    const res = await api.post(`${w}/boards`, { name, ...(kind ? { kind } : {}) });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Board>();
  };
  const save = async (board: Board, doc: BoardDocInput) => {
    const res = await api.patch(`${w}/boards/${board.id}`, { doc, baseVersion: board.version });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Board>();
  };
  const entry = async (name: string, visibility = 'gm') =>
    (
      await api.post(`${w}/entities`, { typeId: ctx.typeId('character'), name, visibility })
    ).json<Entity>();
  const picture = async (fields: Record<string, string> = {}) => {
    const data = await sharp({
      create: { width: 60, height: 40, channels: 3, background: '#335577' },
    })
      .png()
      .toBuffer();
    const form = multipartForm(fields, { name: 'p.png', type: 'image/png', data });
    const res = await app.inject({
      method: 'POST',
      url: `/api${w}/images`,
      headers: { cookie: ctx.cookie, ...form.headers },
      payload: form.payload,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<GalleryImage>();
  };
  return { ...ctx, make, save, entry, picture };
}

describe('boards', () => {
  it('creates, lists, renames and deletes boards', async () => {
    const { api, w, make } = await setup();
    const canvas = await make('  Conspiracy  ');
    expect(canvas).toMatchObject({
      name: 'Conspiracy',
      kind: 'canvas',
      shared: false,
      version: 0,
      doc: { items: [], links: [] },
    });
    const mood = await make('Harbour at dusk', 'mood');
    expect(mood.kind).toBe('mood');

    const renamed = await api.patch(`${w}/boards/${canvas.id}`, { name: 'The conspiracy' });
    expect(renamed.json<Board>()).toMatchObject({ name: 'The conspiracy', version: 0 });

    const list = (await api.get(`${w}/boards`)).json<BoardSummary[]>();
    // The board changed last comes first.
    expect(list.map((b) => b.name)).toEqual(['The conspiracy', 'Harbour at dusk']);

    expect((await api.delete(`${w}/boards/${mood.id}`)).statusCode).toBe(204);
    expect((await api.get(`${w}/boards/${mood.id}`)).statusCode).toBe(404);
    expect((await api.post(`${w}/boards`, { name: ' ' })).statusCode).toBe(400);
  });

  it('saves the arrangement and gives each card its entry and picture', async () => {
    const { w, api, make, save, entry, picture } = await setup();
    const mira = await entry('Mira Vale');
    const portrait = await picture({ entityId: mira.id, portrait: 'true' });
    const view = await picture({ caption: 'The quay' });
    const board = await make('Cast');

    const saved = await save(board, {
      items: [
        { ...box, id: 'a', type: 'entry', entityId: mira.id },
        { ...box, id: 'b', type: 'image', imageId: view.id },
        { ...box, id: 'c', type: 'note', text: 'Who paid her?' },
        { ...box, id: 'd', type: 'swatch', color: '#335577' },
        { ...box, id: 'e', type: 'embed', url: 'https://youtu.be/dQw4w9WgXcQ' },
        { ...box, id: 'f', type: 'frame', title: 'Act one', w: 900, h: 600 },
      ],
      links: [{ id: 'l', from: 'a', to: 'c', label: 'hides' }],
    });
    expect(saved.version).toBe(1);
    expect(saved.doc.items).toHaveLength(6);
    expect(saved.entries[mira.id]).toMatchObject({ name: 'Mira Vale', portraitId: portrait.id });
    expect(saved.images[view.id]).toMatchObject({ width: 60, height: 40, caption: 'The quay' });

    const [summary] = (await api.get(`${w}/boards`)).json<BoardSummary[]>();
    expect(summary).toMatchObject({ itemCount: 6, previewImageIds: [view.id] });

    // A trashed entry leaves its card behind, without the entry.
    await api.delete(`${w}/entities/${mira.id}`);
    const after = (await api.get(`${w}/boards/${board.id}`)).json<Board>();
    expect(after.entries).toEqual({});
    expect(after.doc.items).toHaveLength(6);
  });

  it('refuses a save made on an old version, and a broken document', async () => {
    const { api, w, make, save } = await setup();
    const board = await make('Two editors');
    const first = await save(board, { items: [{ ...box, id: 'a', type: 'note', text: 'one' }] });
    expect(first.version).toBe(1);

    const stale = await api.patch(`${w}/boards/${board.id}`, {
      doc: { items: [] },
      baseVersion: 0,
    });
    expect(stale.statusCode).toBe(409);
    expect((await api.get(`${w}/boards/${board.id}`)).json<Board>().doc.items).toHaveLength(1);

    const noVersion = await api.patch(`${w}/boards/${board.id}`, { doc: { items: [] } });
    expect(noVersion.statusCode).toBe(400);
    const dangling = await api.patch(`${w}/boards/${board.id}`, {
      doc: { items: [], links: [{ id: 'l', from: 'x', to: 'y' }] },
      baseVersion: 1,
    });
    expect(dangling.statusCode).toBe(400);
  });

  it('shows players only shared boards, without what is hidden from them', async () => {
    const { api, w, world, cookie, make, save, entry, picture } = await setup();
    const player = await joinWorld(app, world.id, 'player');
    const reader = await joinWorld(app, world.id, 'reader');

    const known = await entry('Captain Orlo', 'player');
    const secret = await entry('The Pale Hand', 'gm');
    const open = await picture({ visibility: 'player' });
    const hidden = await picture({ visibility: 'gm' });

    const board = await save(await make('What the party knows'), {
      items: [
        { ...box, id: 'known', type: 'entry', entityId: known.id },
        { ...box, id: 'secret', type: 'entry', entityId: secret.id },
        { ...box, id: 'open', type: 'image', imageId: open.id },
        { ...box, id: 'hidden', type: 'image', imageId: hidden.id },
        { ...box, id: 'note', type: 'note', text: 'Seen at the docks' },
        { ...box, id: 'truth', type: 'note', text: 'Orlo is the Pale Hand', gmOnly: true },
      ],
      links: [
        { id: 'l1', from: 'known', to: 'note' },
        { id: 'l2', from: 'known', to: 'secret', label: 'is' },
        { id: 'l3', from: 'truth', to: 'known' },
      ],
    });
    await make('GM scratch');

    // Not shared yet: players see nothing.
    expect((await player.api.get(`${w}/boards`)).json()).toEqual([]);
    expect((await player.api.get(`${w}/boards/${board.id}`)).statusCode).toBe(404);

    await api.patch(`${w}/boards/${board.id}`, { shared: true });
    const list = (await player.api.get(`${w}/boards`)).json<BoardSummary[]>();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ itemCount: 3, previewImageIds: [open.id] });

    const seen = (await player.api.get(`${w}/boards/${board.id}`)).json<Board>();
    expect(seen.doc.items.map((item) => item.id)).toEqual(['known', 'open', 'note']);
    expect(seen.doc.links.map((link) => link.id)).toEqual(['l1']);
    expect(Object.keys(seen.entries)).toEqual([known.id]);
    expect(Object.keys(seen.images)).toEqual([open.id]);
    expect(JSON.stringify(seen)).not.toContain('Pale Hand');

    // A GM previewing as a player gets the same.
    const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
    const previewed = (await preview.get(`${w}/boards/${board.id}`)).json<Board>();
    expect(previewed.doc.items.map((item) => item.id)).toEqual(['known', 'open', 'note']);

    // Readers have no boards, and nobody but a GM can change one.
    expect((await reader.api.get(`${w}/boards`)).json()).toEqual([]);
    expect((await reader.api.get(`${w}/boards/${board.id}`)).statusCode).toBe(404);
    expect((await player.api.post(`${w}/boards`, { name: 'Mine' })).statusCode).toBe(403);
    expect((await player.api.patch(`${w}/boards/${board.id}`, { name: 'x' })).statusCode).toBe(403);
    expect((await player.api.delete(`${w}/boards/${board.id}`)).statusCode).toBe(403);
    expect((await preview.patch(`${w}/boards/${board.id}`, { name: 'x' })).statusCode).toBe(403);
  });

  it('keeps boards inside their world', async () => {
    const one = await setup();
    const two = await setup();
    const board = await one.make('Private');
    const foreign = await one.entry('Elsewhere');
    expect((await two.api.get(`${two.w}/boards/${board.id}`)).statusCode).toBe(404);
    expect((await two.api.get(`${one.w}/boards/${board.id}`)).statusCode).toBe(404);

    // A card naming another world's entry shows nothing of it.
    const mine = await two.save(await two.make('Mine'), {
      items: [{ ...box, id: 'a', type: 'entry', entityId: foreign.id }],
    });
    expect(mine.entries).toEqual({});
  });

  it('puts boards in the world export, and a player export holds only theirs', async () => {
    const { api, w, make, save, entry } = await setup();
    const secret = await entry('The Pale Hand', 'gm');
    const shared = await save(await make('Shared'), {
      items: [
        { ...box, id: 'a', type: 'entry', entityId: secret.id },
        { ...box, id: 'b', type: 'note', text: 'Rumour' },
      ],
    });
    await api.patch(`${w}/boards/${shared.id}`, { shared: true });
    await make('Private');

    const full = (await api.get(`${w}/export`)).json<WorldExport>();
    expect(full.boards.map((b) => b.name)).toEqual(['Shared', 'Private']);
    expect(full.boards[0]!.doc.items).toHaveLength(2);

    const forPlayers = (await api.get(`${w}/export?audience=player`)).json<WorldExport>();
    expect(forPlayers.boards).toHaveLength(1);
    expect(forPlayers.boards[0]!.doc.items.map((item) => item.id)).toEqual(['b']);
    const forReaders = (await api.get(`${w}/export?audience=reader`)).json<WorldExport>();
    expect(forReaders.boards).toEqual([]);
  });

  describe('freehand drawings', () => {
    const stroke = (id: string, extra: Record<string, unknown> = {}) =>
      ({
        ...box,
        id,
        type: 'drawing',
        w: 80,
        h: 50,
        points: [
          [3, 3],
          [40, 25],
          [77, 47],
        ],
        color: '#b3392f',
        width: 4,
        ...extra,
      }) as unknown as NonNullable<BoardDocInput['items']>[number];

    it('saves strokes and gives them back as they were', async () => {
      const { make, save } = await setup();
      const board = await save(await make('Sketch'), {
        items: [stroke('a'), stroke('b', { color: 'ink', width: 8, gmOnly: true })],
      });
      expect(board.doc.items).toHaveLength(2);
      expect(board.doc.items[0]).toMatchObject({
        type: 'drawing',
        color: '#b3392f',
        width: 4,
        points: [
          [3, 3],
          [40, 25],
          [77, 47],
        ],
      });
      expect(board.doc.items[1]).toMatchObject({ color: 'ink', width: 8, gmOnly: true });
    });

    it('refuses bad strokes with a clear reason', async () => {
      const { api, w, make } = await setup();
      const board = await make('Bad strokes');
      const attempt = async (item: unknown) =>
        api.patch(`${w}/boards/${board.id}`, { doc: { items: [item] }, baseVersion: 0 });
      const refused = async (item: unknown, reason: string) => {
        const res = await attempt(item);
        expect(res.statusCode, res.body).toBe(400);
        expect(res.body).toContain(reason);
      };

      await refused(stroke('a', { width: 5 }), 'pen width');
      await refused(stroke('a', { color: 'red' }), 'hex colour');
      await refused(stroke('a', { color: '#abc' }), 'hex colour');
      await refused(stroke('a', { points: [] }), 'at least one point');
      await refused(stroke('a', { points: [[1, 'two']] }), 'expected number');
      await refused(stroke('a', { points: [[1, 2, 3]] }), 'points');
      await refused(stroke('a', { points: [[900, 2]] }), 'outside its box');
      await refused(
        stroke('a', { points: Array.from({ length: 2_001 }, () => [5, 5]) }),
        'up to 2000 points',
      );
      // JSON turns NaN and Infinity into null, which is not a number either.
      await refused(stroke('a', { points: [[Infinity, 2]] }), 'points');
      expect((await attempt(stroke('a'))).statusCode).toBe(200);
    });

    it('caps strokes and points on one board', async () => {
      const { api, w, make } = await setup();
      const board = await make('Too much');
      const send = (items: unknown[]) =>
        api.patch(`${w}/boards/${board.id}`, { doc: { items }, baseVersion: 0 });

      const tooMany = Array.from({ length: 201 }, (_, i) => stroke(`s${i}`, { points: [[5, 5]] }));
      const many = await send(tooMany);
      expect(many.statusCode).toBe(400);
      expect(many.body).toContain('up to 200 drawn strokes');

      const heavy = Array.from({ length: 21 }, (_, i) =>
        stroke(`h${i}`, { points: Array.from({ length: 2_000 }, () => [5, 5]) }),
      );
      const detailed = await send(heavy);
      expect(detailed.statusCode).toBe(400);
      expect(detailed.body).toContain('too detailed');

      expect((await send(tooMany.slice(1))).statusCode).toBe(200);
    });

    it('never shows players a stroke the GM has kept back', async () => {
      const { api, w, world, cookie, make, save } = await setup();
      const player = await joinWorld(app, world.id, 'player');
      const board = await save(await make('Map of the heist'), {
        items: [
          stroke('route'),
          stroke('trap', { gmOnly: true, color: '#112233' }),
          { ...box, id: 'note', type: 'note', text: 'Meet at dusk' },
        ],
      });

      // Not shared yet: nothing at all.
      expect((await player.api.get(`${w}/boards/${board.id}`)).statusCode).toBe(404);
      await api.patch(`${w}/boards/${board.id}`, { shared: true });

      const list = (await player.api.get(`${w}/boards`)).json<BoardSummary[]>();
      expect(list[0]!.itemCount).toBe(2);
      const seen = (await player.api.get(`${w}/boards/${board.id}`)).json<Board>();
      expect(seen.doc.items.map((item) => item.id)).toEqual(['route', 'note']);
      expect(JSON.stringify(seen)).not.toContain('#112233');

      const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
      const previewed = (await preview.get(`${w}/boards/${board.id}`)).json<Board>();
      expect(previewed.doc.items.map((item) => item.id)).toEqual(['route', 'note']);

      const gm = (await api.get(`${w}/boards/${board.id}`)).json<Board>();
      expect(gm.doc.items.map((item) => item.id)).toEqual(['route', 'trap', 'note']);

      // A player's export leaves it out too; the GM's keeps everything.
      const forPlayers = (await api.get(`${w}/export?audience=player`)).json<WorldExport>();
      expect(forPlayers.boards[0]!.doc.items.map((item) => item.id)).toEqual(['route', 'note']);
      expect(JSON.stringify(forPlayers)).not.toContain('#112233');
      const full = (await api.get(`${w}/export`)).json<WorldExport>();
      expect(full.boards[0]!.doc.items.map((item) => item.id)).toEqual(['route', 'trap', 'note']);

      // Players cannot add strokes to a board.
      const added = await player.api.patch(`${w}/boards/${board.id}`, {
        doc: { items: [stroke('mine')] },
        baseVersion: gm.version,
      });
      expect(added.statusCode).toBe(403);
    });
  });

  describe('expanded entry cards', () => {
    const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
    const article = (...blocks: object[]) => ({ type: 'doc', content: blocks });

    async function withArticle(
      visibility: string,
      body: object,
      extra: Record<string, unknown> = {},
    ) {
      const ctx = await setup();
      const created = await ctx.api.post(`${ctx.w}/entities`, {
        typeId: ctx.typeId('character'),
        name: 'Captain Orlo',
        summary: 'A harbour master',
        visibility,
        body,
        ...extra,
      });
      expect(created.statusCode, created.body).toBe(201);
      return { ...ctx, orlo: created.json<Entity>() };
    }

    it('saves the open state and both sizes, and sends the start of the article', async () => {
      const { api, w, orlo, make, save } = await withArticle(
        'player',
        article(para('Orlo keeps the harbour ledger.'), para('He trusts no one.')),
      );
      const board = await save(await make('Harbour'), {
        items: [
          {
            ...box,
            id: 'orlo',
            type: 'entry',
            entityId: orlo.id,
            expanded: true,
            w: 340,
            h: 380,
            collapsedSize: { w: 280, h: 116 },
          },
          { ...box, id: 'closed', type: 'entry', entityId: orlo.id },
        ],
      });
      expect(board.doc.items[0]).toMatchObject({
        expanded: true,
        w: 340,
        h: 380,
        collapsedSize: { w: 280, h: 116 },
      });
      expect(board.doc.items[1]).toMatchObject({ expanded: false });
      expect(Object.keys(board.excerpts)).toEqual([orlo.id]);
      expect(board.excerpts[orlo.id]).toMatchObject({
        summary: 'A harbour master',
        truncated: false,
      });
      expect(JSON.stringify(board.excerpts[orlo.id]!.body)).toContain('harbour ledger');

      // The same state comes back on a reload; a board with nothing open sends no excerpts.
      const again = (await api.get(`${w}/boards/${board.id}`)).json<Board>();
      expect(again.doc.items[0]).toMatchObject({
        expanded: true,
        collapsedSize: { w: 280, h: 116 },
      });
      const closed = await save(again, {
        items: [{ ...box, id: 'c', type: 'entry', entityId: orlo.id }],
      });
      expect(closed.excerpts).toEqual({});

      // A card that was just opened asks for its own excerpt.
      const one = (await api.get(`${w}/boards/${board.id}/entries/${orlo.id}/excerpt`)).json<
        Board['excerpts'][string]
      >();
      expect(one.entityId).toBe(orlo.id);
      expect(JSON.stringify(one.body)).toContain('He trusts no one');
    });

    it('cuts a long article and says so', async () => {
      const long = article(
        ...Array.from({ length: 12 }, (_, i) => para(`Paragraph ${i} ${'x'.repeat(200)}`)),
      );
      const { orlo, make, save } = await withArticle('player', long);
      const board = await save(await make('Long'), {
        items: [{ ...box, id: 'a', type: 'entry', entityId: orlo.id, expanded: true }],
      });
      const excerpt = board.excerpts[orlo.id]!;
      expect(excerpt.truncated).toBe(true);
      expect(JSON.stringify(excerpt.body).length).toBeLessThan(2_500);
      expect(JSON.stringify(excerpt.body)).not.toContain('Paragraph 11');
    });

    it('never gives players secret or spoiler text, or the entry of a card they cannot have', async () => {
      const body = article(
        para('Known to all.'),
        { type: 'secretBlock', content: [para('Secretly a spy.')] },
        {
          type: 'spoilerBlock',
          attrs: { chapterId: '99999999-9999-4999-8999-999999999999' },
          content: [para('Dies in chapter nine.')],
        },
        para('Ends here.'),
      );
      const ctx = await withArticle('player', body);
      const { api, w, world, cookie, orlo, make, save } = ctx;
      const hidden = await ctx.api.post(`${w}/entities`, {
        typeId: ctx.typeId('character'),
        name: 'The Pale Hand',
        summary: 'Unknown',
        visibility: 'gm',
        body: article(para('Pale body text.')),
      });
      const pale = hidden.json<Entity>();
      const player = await joinWorld(app, world.id, 'player');
      const reader = await joinWorld(app, world.id, 'reader');

      const board = await save(await make('Open cards'), {
        items: [
          { ...box, id: 'orlo', type: 'entry', entityId: orlo.id, expanded: true },
          { ...box, id: 'pale', type: 'entry', entityId: pale.id, expanded: true },
          { ...box, id: 'gmcard', type: 'entry', entityId: orlo.id, expanded: true, gmOnly: true },
        ],
      });
      await api.patch(`${w}/boards/${board.id}`, { shared: true });

      // The GM's copy keeps the words of a spoiler block, but never a secret block.
      const gmBoard = (await api.get(`${w}/boards/${board.id}`)).json<Board>();
      const gmText = JSON.stringify(gmBoard.excerpts);
      expect(gmText).toContain('Dies in chapter nine');
      expect(gmText).not.toContain('Secretly a spy');
      expect(gmText).toContain('Pale body text');

      // A player gets neither, and nothing of the entry they cannot see.
      const seen = (await player.api.get(`${w}/boards/${board.id}`)).json<Board>();
      expect(Object.keys(seen.excerpts)).toEqual([orlo.id]);
      const text = JSON.stringify(seen);
      expect(text).toContain('Known to all');
      expect(text).toContain('Ends here');
      for (const leak of ['Secretly a spy', 'Dies in chapter nine', 'Pale', 'chapterId', '9999']) {
        expect(text).not.toContain(leak);
      }
      // A GM previewing as a player gets the same.
      const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
      const previewed = JSON.stringify((await preview.get(`${w}/boards/${board.id}`)).json());
      expect(previewed).not.toContain('Secretly a spy');
      expect(previewed).not.toContain('Dies in chapter nine');

      // The one-card route holds to the same rules.
      const url = (id: string) => `${w}/boards/${board.id}/entries/${id}/excerpt`;
      const one = await player.api.get(url(orlo.id));
      expect(one.statusCode).toBe(200);
      expect(one.body).not.toContain('Secretly a spy');
      expect(one.body).not.toContain('Dies in chapter nine');
      expect((await player.api.get(url(pale.id))).statusCode).toBe(404);
      expect((await api.get(url(pale.id))).statusCode).toBe(200);
      expect((await reader.api.get(url(orlo.id))).statusCode).toBe(404);
      // An entry that is not on the board cannot be read through it.
      expect((await api.get(url('00000000-0000-4000-8000-000000000000'))).statusCode).toBe(404);

      // Unshared again: players lose the route altogether.
      await api.patch(`${w}/boards/${board.id}`, { shared: false });
      expect((await player.api.get(url(orlo.id))).statusCode).toBe(404);
    });

    it('does not let a card that only the GM has give players its entry', async () => {
      const { api, w, world, orlo, make, save } = await withArticle(
        'player',
        article(para('Public text.')),
      );
      const player = await joinWorld(app, world.id, 'player');
      const board = await save(await make('Hidden card'), {
        items: [
          { ...box, id: 'g', type: 'entry', entityId: orlo.id, expanded: true, gmOnly: true },
        ],
      });
      await api.patch(`${w}/boards/${board.id}`, { shared: true });
      const url = `${w}/boards/${board.id}/entries/${orlo.id}/excerpt`;
      expect((await player.api.get(url)).statusCode).toBe(404);
      expect((await player.api.get(`${w}/boards/${board.id}`)).json<Board>().excerpts).toEqual({});
    });

    it('leaves out an entry that was trashed, and other worlds', async () => {
      const { api, w, orlo, make, save } = await withArticle('player', article(para('Alive.')));
      const board = await save(await make('Trash'), {
        items: [{ ...box, id: 'a', type: 'entry', entityId: orlo.id, expanded: true }],
      });
      await api.delete(`${w}/entities/${orlo.id}`);
      expect((await api.get(`${w}/boards/${board.id}`)).json<Board>().excerpts).toEqual({});
      expect((await api.get(`${w}/boards/${board.id}/entries/${orlo.id}/excerpt`)).statusCode).toBe(
        404,
      );
    });
  });

  describe('in the Markdown export', () => {
    const zip = async (api: ReturnType<typeof apiClient>, w: string, audience?: string) => {
      const res = await api.get(`${w}/export/markdown${audience ? `?audience=${audience}` : ''}`);
      expect(res.statusCode, res.body).toBe(200);
      const files = unzipSync(new Uint8Array(res.rawPayload));
      return Object.fromEntries(
        Object.entries(files)
          .filter(([path]) => path.endsWith('.md'))
          .map(([path, bytes]) => [path.slice(path.indexOf('/') + 1), strFromU8(bytes)]),
      );
    };

    it('writes an outline per board, and a player copy holds only what they may see', async () => {
      const { api, w, make, save, entry } = await setup();
      const known = await entry('Captain Orlo', 'player');
      const secret = await entry('The Pale Hand', 'gm');
      const shared = await save(await make('What the party knows'), {
        items: [
          { ...box, id: 'f', type: 'frame', title: 'Docks', w: 600, h: 400 },
          { ...box, id: 'known', type: 'entry', entityId: known.id, x: 20, y: 40 },
          { ...box, id: 'secret', type: 'entry', entityId: secret.id, x: 20, y: 200 },
          {
            ...box,
            id: 'truth',
            type: 'note',
            text: 'Orlo is the Pale Hand',
            gmOnly: true,
            x: 200,
            y: 40,
          },
          {
            ...box,
            id: 'swatch',
            type: 'swatch',
            color: '#336699',
            label: 'Harbour',
            x: 200,
            y: 200,
          },
        ],
        links: [
          { id: 'l1', from: 'known', to: 'swatch', label: 'works at' },
          { id: 'l2', from: 'known', to: 'secret', label: 'is' },
        ],
      });
      await api.patch(`${w}/boards/${shared.id}`, { shared: true });
      await save(await make('GM only plans'), {
        items: [{ ...box, id: 'plan', type: 'note', text: 'Burn the docks' }],
      });

      const gm = await zip(api, w);
      const board = gm['Boards/What the party knows.md']!;
      expect(board).toContain('## Docks');
      expect(board).toContain('Captain Orlo]] (Character)');
      expect(board).toContain('The Pale Hand]] (Character)');
      expect(board).toContain('- Orlo is the Pale Hand *(GM only)*');
      expect(board).toContain('Colour #336699 (Harbour)');
      expect(board).toContain('→ colour #336699 (Harbour) (works at)');
      expect(gm['Boards/GM only plans.md']).toContain('Burn the docks');

      const player = await zip(api, w, 'player');
      expect(Object.keys(player).filter((path) => path.startsWith('Boards/'))).toEqual([
        'Boards/What the party knows.md',
      ]);
      const text = player['Boards/What the party knows.md']!;
      expect(text).toContain('Captain Orlo');
      expect(text).toContain('works at');
      for (const leak of ['Pale Hand', 'GM only', 'Burn the docks', 'shared:']) {
        expect(Object.values(player).join('\n')).not.toContain(leak);
      }

      // Readers and the public have no boards at all.
      for (const audience of ['reader', 'public']) {
        const copy = await zip(api, w, audience);
        expect(Object.keys(copy).some((path) => path.startsWith('Boards/'))).toBe(false);
      }
    });
  });
});
