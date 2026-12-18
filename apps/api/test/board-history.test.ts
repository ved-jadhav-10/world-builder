import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MAX_BOARD_AUTO_REVISIONS,
  MAX_BOARD_NAMED_REVISIONS,
  type Board,
  type BoardDocInput,
  type BoardRevisionDetail,
  type Entity,
  type RevisionSummary,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { subscribeWorld, type WorldEvent } from '../src/lib/world-events';
import { boards, revisions } from '../src/db/schema';
import { apiClient, joinWorld, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const box = { x: 0, y: 0, w: 200, h: 120 };
const note = (id: string, text: string, extra: object = {}) => ({
  ...box,
  id,
  type: 'note' as const,
  text,
  ...extra,
});

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w } = ctx;
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  const player = await joinWorld(app, ctx.world.id, 'player');
  const reader = await joinWorld(app, ctx.world.id, 'reader');
  const commenter = await joinWorld(app, ctx.world.id, 'commenter');
  const outsider = await signUpWithWorld(app);
  const make = async (name = 'Plans') => (await api.post(`${w}/boards`, { name })).json<Board>();
  /** Saves an arrangement on the version the board was last seen at. */
  const save = async (board: Board, doc: BoardDocInput, client = api) => {
    const res = await client.patch(`${w}/boards/${board.id}`, { doc, baseVersion: board.version });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Board>();
  };
  const history = async (id: string, client = api) => {
    const res = await client.get(`${w}/boards/${id}/revisions`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<RevisionSummary[]>();
  };
  /** Pretends the newest versions are old, so the next save starts a new one. */
  const age = (id: string) =>
    db
      .update(revisions)
      .set({ createdAt: sql`${revisions.createdAt} - interval '1 hour'` })
      .where(eq(revisions.boardId, id));
  const entry = async (name: string, visibility = 'gm') =>
    (
      await api.post(`${w}/entities`, { typeId: ctx.typeId('character'), name, visibility })
    ).json<Entity>();
  return { ...ctx, coGm, player, reader, commenter, outsider, make, save, history, age, entry };
}

describe('version history of boards', () => {
  it('keeps the board as it was before the first save, and the save after it', async () => {
    const { make, save, history } = await setup();
    const board = await make();
    expect(await history(board.id)).toEqual([]);

    await save(board, { items: [note('a', 'First thought')], links: [] });
    const versions = await history(board.id);
    expect(versions).toHaveLength(2);
    expect(versions[0]).toMatchObject({ kind: 'auto', title: 'Plans', words: 1, label: '' });
    expect(versions[0]!.author).toBeTruthy();
    // What it said before the first save has no author, and no items.
    expect(versions[1]).toMatchObject({ author: null, words: 0 });
  });

  it('folds a burst of saves into one version, so a drag never makes one per save', async () => {
    const { make, save, history, api, w } = await setup();
    let board = await make();
    board = await save(board, { items: [note('a', 'one')], links: [] });
    for (let step = 1; step <= 12; step++) {
      board = await save(board, {
        items: [{ ...note('a', 'one'), x: step * 10 }],
        links: [],
      });
    }
    // The board before the first save, and one version for the whole burst.
    expect(await history(board.id)).toHaveLength(2);

    // The version holds where the drag ended.
    const [latest] = await history(board.id);
    const detail = (
      await api.get(`${w}/boards/${board.id}/revisions/${latest!.id}`)
    ).json<BoardRevisionDetail>();
    expect(detail.board.doc.items[0]).toMatchObject({ x: 120 });
  });

  it('adds nothing for a save that changes nothing, a rename or sharing', async () => {
    const { make, save, history, api, w } = await setup();
    let board = await make();
    board = await save(board, { items: [note('a', 'one')], links: [] });
    expect(await history(board.id)).toHaveLength(2);
    board = await save(board, { items: [note('a', 'one')], links: [] });
    await api.patch(`${w}/boards/${board.id}`, { name: 'Renamed', shared: true });
    expect(await history(board.id)).toHaveLength(2);
  });

  it('starts a new version when a save comes after the window has passed', async () => {
    const { make, save, history, age } = await setup();
    let board = await make();
    board = await save(board, { items: [note('a', 'one')], links: [] });
    await age(board.id);
    board = await save(board, { items: [note('a', 'two')], links: [] });
    const versions = await history(board.id);
    expect(versions).toHaveLength(3);
    expect(versions.map((v) => v.words)).toEqual([1, 1, 0]);
  });

  it('starts a new version for another person even inside the window', async () => {
    const { make, save, history, coGm } = await setup();
    let board = await make();
    board = await save(board, { items: [note('a', 'one')], links: [] });
    board = await save(board, { items: [note('a', 'one'), note('b', 'two')], links: [] }, coGm.api);
    expect(await history(board.id)).toHaveLength(3);
  });

  it('keeps only the newest automatic versions', async () => {
    const { make, save, history, age } = await setup();
    let board = await make();
    for (let round = 0; round < MAX_BOARD_AUTO_REVISIONS + 5; round++) {
      board = await save(board, { items: [note('a', `thought ${round}`)], links: [] });
      await age(board.id);
    }
    const versions = await history(board.id);
    expect(versions).toHaveLength(MAX_BOARD_AUTO_REVISIONS);
    expect(versions.every((v) => v.kind === 'auto')).toBe(true);
  });

  it('keeps named versions apart from the automatic ones, up to a limit', async () => {
    const { make, save, history, api, w, age } = await setup();
    let board = await make();
    board = await save(board, { items: [note('a', 'one')], links: [] });
    const named = await api.post(`${w}/boards/${board.id}/revisions`, {
      label: 'Before the heist',
    });
    expect(named.statusCode, named.body).toBe(201);
    expect(named.json<RevisionSummary>()).toMatchObject({
      kind: 'manual',
      label: 'Before the heist',
      title: 'Plans',
      words: 1,
    });
    expect((await api.post(`${w}/boards/${board.id}/revisions`, { label: '  ' })).statusCode).toBe(
      400,
    );
    // Automatic versions rolling over never push a named one out.
    for (let round = 0; round < MAX_BOARD_AUTO_REVISIONS + 3; round++) {
      await age(board.id);
      board = await save(board, { items: [note('a', `thought ${round}`)], links: [] });
    }
    const versions = await history(board.id);
    expect(versions.filter((v) => v.kind === 'manual')).toHaveLength(1);

    for (let i = 1; i < MAX_BOARD_NAMED_REVISIONS; i++) {
      expect(
        (await api.post(`${w}/boards/${board.id}/revisions`, { label: `Name ${i}` })).statusCode,
      ).toBe(201);
    }
    const over = await api.post(`${w}/boards/${board.id}/revisions`, { label: 'One too many' });
    expect(over.statusCode).toBe(400);

    const [one] = versions.filter((v) => v.kind === 'manual');
    expect((await api.delete(`${w}/boards/${board.id}/revisions/${one!.id}`)).statusCode).toBe(204);
    expect((await api.get(`${w}/boards/${board.id}/revisions/${one!.id}`)).statusCode).toBe(404);
  });

  it('shows an old version laid out like the board, GM-only items included, cards resolved', async () => {
    const { make, save, history, api, w, entry, age } = await setup();
    const orlo = await entry('Captain Orlo');
    let board = await make();
    board = await save(board, {
      items: [
        { ...box, id: 'card', type: 'entry', entityId: orlo.id },
        note('truth', 'Orlo is the Pale Hand', { gmOnly: true }),
      ],
      links: [],
    });
    await age(board.id);
    await save(board, { items: [], links: [] });
    const versions = await history(board.id);
    const detail = (
      await api.get(`${w}/boards/${board.id}/revisions/${versions[0]!.id}`)
    ).json<BoardRevisionDetail>();
    expect(detail.board.doc.items).toEqual([]);
    const older = versions.find((v) => v.words === 2)!;
    const old = (
      await api.get(`${w}/boards/${board.id}/revisions/${older.id}`)
    ).json<BoardRevisionDetail>();
    expect(old.board.doc.items.map((i) => i.id)).toEqual(['card', 'truth']);
    expect(old.board.entries[orlo.id]).toMatchObject({ name: 'Captain Orlo' });
    expect(old.author).toBeTruthy();
  });

  it('brings a version back after keeping the present one, and tells stale editors to reload', async () => {
    const { make, save, history, api, w, age } = await setup();
    let board = await make('Plans');
    board = await save(board, { items: [note('a', 'old idea')], links: [] });
    await age(board.id);
    const staleBoard = await save(board, { items: [note('a', 'new idea')], links: [] });
    await api.patch(`${w}/boards/${board.id}`, { name: 'Renamed', shared: true });

    const before = await history(board.id);
    const target = before.find((v) => v.words === 1 && v.kind === 'auto')!;
    const older = before[before.length - 2]!;
    const res = await api.post(`${w}/boards/${board.id}/revisions/${older.id}/restore`);
    expect(res.statusCode, res.body).toBe(200);
    const restored = res.json<Board>();
    expect(target).toBeTruthy();
    expect(restored.doc.items[0]).toMatchObject({ id: 'a', text: 'old idea' });
    // The name and sharing are not part of a version.
    expect(restored).toMatchObject({ name: 'Renamed', shared: true });
    expect(restored.version).toBeGreaterThan(staleBoard.version);

    const after = await history(board.id);
    // What it said just before, and what the restore made, both kept as their own versions.
    const copies = after.filter((v) => v.kind === 'restore');
    expect(copies.map((c) => c.label)).toEqual(['Restored an older version']);
    // What it said just before is still there as the version it already was.
    const kept = await Promise.all(
      after.map(async (v) =>
        (await api.get(`${w}/boards/${board.id}/revisions/${v.id}`)).json<BoardRevisionDetail>(),
      ),
    );
    expect(kept.some((v) => (v.board.doc.items[0] as { text?: string }).text === 'new idea')).toBe(
      true,
    );

    // An editor still holding the old arrangement cannot save over the restore.
    const stale = await api.patch(`${w}/boards/${board.id}`, {
      doc: { items: [], links: [] },
      baseVersion: staleBoard.version,
    });
    expect(stale.statusCode).toBe(409);

    // And the next save starts its own version rather than overwriting the restore's.
    await save(restored, { items: [note('a', 'old idea, edited')], links: [] });
    const final = await history(board.id);
    expect(final.filter((v) => v.kind === 'restore')).toHaveLength(1);
    expect(final[0]!.kind).toBe('auto');
  });

  it('announces a restore to the GM side only, and the board then reads at the new version', async () => {
    const { make, save, history, api, w, world } = await setup();
    let board = await make();
    board = await save(board, { items: [note('a', 'one')], links: [] });
    const first = (await history(board.id)).at(-1);
    const heard: WorldEvent[] = [];
    const stop = subscribeWorld(world.id, (event) => heard.push(event));
    try {
      const res = await api.post(`${w}/boards/${board.id}/revisions/${first!.id}/restore`);
      expect(res.statusCode, res.body).toBe(200);
    } finally {
      stop();
    }
    // One hint, kept from players and readers (the open editors ask for the board again).
    const hints = heard.filter((event) => event.type === 'canvas');
    expect(hints).toHaveLength(1);
    expect(hints[0]).toMatchObject({ gmOnly: true, scope: 'gm' });
    // What an editor reads when the hint arrives: a version past the one it holds.
    const now = (await api.get(`${w}/boards/${board.id}`)).json<Board>();
    expect(now.version).toBeGreaterThan(board.version);
  });

  it('restoring with nothing changed since adds only the restore itself', async () => {
    const { make, save, history, api, w } = await setup();
    let board = await make();
    board = await save(board, { items: [note('a', 'one')], links: [] });
    const [latest] = await history(board.id);
    const res = await api.post(`${w}/boards/${board.id}/revisions/${latest!.id}/restore`);
    expect(res.statusCode).toBe(200);
    const after = await history(board.id);
    expect(after.filter((v) => v.kind === 'restore')).toHaveLength(1);
  });

  it('removes the history with the board, and keeps boards apart', async () => {
    const { make, save, api, w } = await setup();
    const one = await make('One');
    const two = await make('Two');
    await save(one, { items: [note('a', 'x')], links: [] });
    const [mine] = (await api.get(`${w}/boards/${one.id}/revisions`)).json<RevisionSummary[]>();
    // A version of one board cannot be read through another.
    expect((await api.get(`${w}/boards/${two.id}/revisions/${mine!.id}`)).statusCode).toBe(404);
    expect((await api.post(`${w}/boards/${two.id}/revisions/${mine!.id}/restore`)).statusCode).toBe(
      404,
    );
    expect((await api.delete(`${w}/boards/${one.id}`)).statusCode).toBe(204);
    const left = await db.select().from(revisions).where(eq(revisions.boardId, one.id));
    expect(left).toEqual([]);
    const rows = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, one.id));
    expect(rows).toEqual([]);
  });

  it('is for editors only: the GM and a co-GM, nobody else and no preview', async () => {
    const { api, w, make, save, history, coGm, player, reader, commenter, outsider, cookie } =
      await setup();
    let board = await make();
    board = await save(board, {
      items: [note('a', 'one'), note('s', 'secret', { gmOnly: true })],
      links: [],
    });
    await api.patch(`${w}/boards/${board.id}`, { shared: true });
    const [version] = await history(board.id);
    const base = `${w}/boards/${board.id}/revisions`;
    const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
    const gmPreview = apiClient(app, cookie, { 'x-view-as': 'gm' });
    const signedOut = apiClient(app, '');

    // A co-GM can use all of it.
    expect((await coGm.api.get(base)).statusCode).toBe(200);
    expect((await coGm.api.get(`${base}/${version!.id}`)).statusCode).toBe(200);
    const named = await coGm.api.post(base, { label: 'By the co-GM' });
    expect(named.statusCode).toBe(201);
    expect((await coGm.api.post(`${base}/${version!.id}/restore`)).statusCode).toBe(200);
    expect((await gmPreview.get(base)).statusCode).toBe(200);

    const calls = (client: ReturnType<typeof apiClient>) => [
      client.get(base),
      client.get(`${base}/${version!.id}`),
      client.post(base, { label: 'Mine' }),
      client.post(`${base}/${version!.id}/restore`),
      client.delete(`${base}/${version!.id}`),
    ];
    for (const who of [player.api, reader.api, commenter.api, preview]) {
      for (const res of await Promise.all(calls(who))) {
        expect(res.statusCode, res.body).toBe(403);
        expect(res.body).not.toContain('secret');
      }
    }
    for (const res of await Promise.all(calls(outsider.api))) expect(res.statusCode).toBe(404);
    for (const res of await Promise.all(calls(signedOut))) expect(res.statusCode).toBe(401);

    // Nothing changed through any of that.
    const rows = await db.select().from(revisions).where(eq(revisions.boardId, board.id));
    expect(rows.some((row) => row.label === 'Mine')).toBe(false);
  });

  it('does not copy history into a copied world', async () => {
    const { make, save, api, world } = await setup();
    const board = await make('Plans');
    await save(board, { items: [note('a', 'x')], links: [] });
    const res = await api.post('/worlds/copy', {
      sourceWorldId: world.id,
      name: 'Copy',
      mode: 'everything',
    });
    expect(res.statusCode, res.body).toBe(201);
    const copy = res.json<{ world: { id: string } }>().world;
    const copied = (await api.get(`/worlds/${copy.id}/boards`)).json<{ id: string }[]>();
    expect(copied).toHaveLength(1);
    expect((await api.get(`/worlds/${copy.id}/boards/${copied[0]!.id}/revisions`)).json()).toEqual(
      [],
    );
  });
});
