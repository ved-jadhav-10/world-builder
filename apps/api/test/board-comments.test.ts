import { eq } from 'drizzle-orm';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  commentMentionToken,
  type Board,
  type BoardDocInput,
  type Comment,
  type Entity,
  type InboxThread,
  type MentionablePerson,
  type NotificationPage,
  type WorldExport,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { comments, user } from '../src/db/schema';
import { apiClient, joinWorld, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
let base: string;
beforeAll(async () => {
  app = await buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});
afterAll(() => app.close());

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const box = { x: 0, y: 0, w: 200, h: 120 };
const note = (id: string, text: string, extra: object = {}) => ({
  ...box,
  id,
  type: 'note' as const,
  text,
  ...extra,
});

async function idOf(member: { email: string }) {
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, member.email));
  return row!.id;
}

/** An open event stream, read in the background. */
async function openStream(worldId: string, cookie: string) {
  const abort = new AbortController();
  const response = await fetch(`${base}/api/worlds/${worldId}/events`, {
    headers: { cookie },
    signal: abort.signal,
  });
  let text = '';
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  void (async () => {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
    } catch {
      // Aborted by the test.
    }
  })();
  const types = () =>
    [...text.matchAll(/^data: (.*)$/gm)].map((m) => (JSON.parse(m[1]!) as { type: string }).type);
  const end = Date.now() + 4000;
  while (!text.includes(': connected')) {
    if (Date.now() > end) throw new Error('No stream');
    await sleep(15);
  }
  return { types, text: () => text, close: () => abort.abort() };
}

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w, world } = ctx;
  const coGm = await joinWorld(app, world.id, 'editor');
  const player = await joinWorld(app, world.id, 'player');
  const player2 = await joinWorld(app, world.id, 'player');
  const reader = await joinWorld(app, world.id, 'reader');
  const commenter = await joinWorld(app, world.id, 'commenter');
  const outsider = await signUpWithWorld(app);
  const ids = {
    gm: await idOf(ctx),
    coGm: await idOf(coGm),
    player: await idOf(player),
    player2: await idOf(player2),
    reader: await idOf(reader),
    commenter: await idOf(commenter),
  };
  const entry = async (name: string, visibility = 'gm') =>
    (
      await api.post(`${w}/entities`, { typeId: ctx.typeId('character'), name, visibility })
    ).json<Entity>();
  /** A shared board with a plain note, a GM-only note and a card for a GM-only entry. */
  const makeBoard = async (shared = true) => {
    const secret = await entry('The Pale Hand', 'gm');
    const known = await entry('Captain Orlo', 'player');
    const created = (await api.post(`${w}/boards`, { name: 'Plans' })).json<Board>();
    const doc: BoardDocInput = {
      items: [
        note('open', 'Seen at the docks'),
        note('truth', 'Orlo is the Pale Hand', { gmOnly: true }),
        { ...box, id: 'secret', type: 'entry', entityId: secret.id },
        { ...box, id: 'known', type: 'entry', entityId: known.id },
      ],
      links: [],
    };
    const saved = await api.patch(`${w}/boards/${created.id}`, {
      doc,
      baseVersion: created.version,
      shared,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    return { board: saved.json<Board>(), secret, known, doc };
  };
  const path = (board: Board) => `${w}/boards/${board.id}/comments`;
  const say = async (
    client: typeof api,
    board: Board,
    body: string,
    extra: object = {},
    expected = 201,
  ) => {
    const res = await client.post(path(board), { body, ...extra });
    expect(res.statusCode, res.body).toBe(expected);
    return res.json<Comment>();
  };
  const list = async (client: typeof api, board: Board, expected = 200) => {
    const res = await client.get(path(board));
    expect(res.statusCode, res.body).toBe(expected);
    return res.json<Comment[]>();
  };
  const inbox = async (client: typeof api) =>
    (await client.get(`${w}/notifications`)).json<NotificationPage>();
  const unread = async (client: typeof api) =>
    (await client.get(`${w}/notifications/unread-count`)).json<{ count: number }>().count;
  return {
    ...ctx,
    coGm,
    player,
    player2,
    reader,
    commenter,
    outsider,
    ids,
    entry,
    makeBoard,
    path,
    say,
    list,
    inbox,
    unread,
  };
}

describe('comments on boards: who can see and write', () => {
  it('lets the GM side and players on a shared board talk, and nobody else', async () => {
    const { api, coGm, player, reader, commenter, outsider, cookie, makeBoard, say, list, path } =
      await setup();
    const { board } = await makeBoard();

    const first = await say(api, board, 'Who drew this?');
    expect(first).toMatchObject({ boardId: board.id, itemId: null, entityId: null, nodeId: null });
    await say(player.api, board, 'I think the harbour master did.', { parentId: first.id });
    await say(coGm.api, board, 'A co-GM can write too');

    for (const who of [api, player.api, coGm.api]) expect(await list(who, board)).toHaveLength(3);

    // Readers and commenters have no boards, and nobody outside the world has a world.
    for (const who of [reader.api, commenter.api]) {
      await list(who, board, 404);
      await say(who, board, 'Hello', {}, 404);
    }
    await list(outsider.api, board, 404);
    await say(outsider.api, board, 'Hello', {}, 404);
    expect((await apiClient(app, '').get(path(board))).statusCode).toBe(401);
    expect((await apiClient(app, '').post(path(board), { body: 'x' })).statusCode).toBe(401);

    // A "view as player" preview reads as a player, and cannot post.
    const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
    expect(await list(preview, board)).toHaveLength(3);
    await say(preview, board, 'As a player', {}, 403);
    const asReader = apiClient(app, cookie, { 'x-view-as': 'reader' });
    await list(asReader, board, 404);
    expect(await list(api, board)).toHaveLength(3);
  });

  it('keeps an unshared board to the GM side, and closes it to players when unshared', async () => {
    const { api, w, player, makeBoard, say, list } = await setup();
    const { board } = await makeBoard(false);
    await say(api, board, 'Draft idea');
    await list(player.api, board, 404);
    await say(player.api, board, 'Hello', {}, 404);

    await api.patch(`${w}/boards/${board.id}`, { shared: true });
    expect(await list(player.api, board)).toHaveLength(1);
    await say(player.api, board, 'Now I can');
    await api.patch(`${w}/boards/${board.id}`, { shared: false });
    await list(player.api, board, 404);
    expect(await list(api, board)).toHaveLength(2);
  });

  it('keeps entry and scene comments for the team: a player still cannot use those routes', async () => {
    const { api, w, player, entry } = await setup();
    const open = await entry('Mira', 'player');
    const posted = await api.post(`${w}/entities/${open.id}/comments`, { body: 'For the team' });
    expect(posted.statusCode).toBe(201);
    const root = posted.json<Comment>();
    expect((await player.api.get(`${w}/entities/${open.id}/comments`)).statusCode).toBe(403);
    expect(
      (await player.api.post(`${w}/entities/${open.id}/comments`, { body: 'x' })).statusCode,
    ).toBe(403);
    expect((await player.api.patch(`${w}/comments/${root.id}`, { body: 'x' })).statusCode).toBe(
      403,
    );
    expect(
      (await player.api.patch(`${w}/comments/${root.id}`, { resolved: true })).statusCode,
    ).toBe(403);
    expect((await player.api.delete(`${w}/comments/${root.id}`)).statusCode).toBe(403);
    expect((await player.api.get(`${w}/comments`)).statusCode).toBe(403);
  });

  it('lets people change only their own comments, and the GM side resolve and remove', async () => {
    const { api, w, coGm, player, player2, makeBoard, say, list } = await setup();
    const { board } = await makeBoard();
    const mine = await say(player.api, board, 'My thread');
    const reply = await say(player2.api, board, 'A reply', { parentId: mine.id });

    // Edit: only the author.
    expect(
      (await player.api.patch(`${w}/comments/${mine.id}`, { body: 'Edited' })).statusCode,
    ).toBe(200);
    expect((await api.patch(`${w}/comments/${mine.id}`, { body: 'Rewrite' })).statusCode).toBe(403);
    expect((await player2.api.patch(`${w}/comments/${mine.id}`, { body: 'x' })).statusCode).toBe(
      403,
    );
    // Resolve: the author or a GM, not another player, and not a reply.
    expect(
      (await player2.api.patch(`${w}/comments/${mine.id}`, { resolved: true })).statusCode,
    ).toBe(403);
    expect(
      (await player.api.patch(`${w}/comments/${mine.id}`, { resolved: true })).statusCode,
    ).toBe(200);
    expect((await coGm.api.patch(`${w}/comments/${mine.id}`, { resolved: false })).statusCode).toBe(
      200,
    );
    expect(
      (await player.api.patch(`${w}/comments/${reply.id}`, { resolved: true })).statusCode,
    ).toBe(400);
    // Remove: the author, or a GM.
    expect((await player.api.delete(`${w}/comments/${reply.id}`)).statusCode).toBe(403);
    expect((await player2.api.delete(`${w}/comments/${reply.id}`)).statusCode).toBe(204);
    expect((await coGm.api.delete(`${w}/comments/${mine.id}`)).statusCode).toBe(204);
    expect(await list(api, board)).toEqual([]);
  });

  it('refuses writing in a preview and a comment that is too long or empty', async () => {
    const { api, w, cookie, makeBoard, say } = await setup();
    const { board } = await makeBoard();
    const mine = await say(api, board, 'Mine');
    const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
    expect((await preview.patch(`${w}/comments/${mine.id}`, { body: 'x' })).statusCode).toBe(403);
    expect((await preview.delete(`${w}/comments/${mine.id}`)).statusCode).toBe(403);
    expect((await api.post(`${w}/boards/${board.id}/comments`, { body: '  ' })).statusCode).toBe(
      400,
    );
    expect(
      (await api.post(`${w}/boards/${board.id}/comments`, { body: 'x'.repeat(4001) })).statusCode,
    ).toBe(400);
  });
});

describe('comments pinned to an item', () => {
  it('shows a pinned thread to those who can see the item, and a GM-only one to GMs alone', async () => {
    const { api, w, player, coGm, makeBoard, say, list, cookie } = await setup();
    const { board } = await makeBoard();
    const open = await say(api, board, 'About this note', { itemId: 'open' });
    const hidden = await say(api, board, 'The note the party must not see', { itemId: 'truth' });
    await say(api, board, 'About the whole board');
    expect(open.itemId).toBe('open');

    const gm = await list(api, board);
    expect(gm.map((c) => c.itemId)).toEqual(['open', 'truth', null]);
    expect((await list(coGm.api, board)).map((c) => c.itemId)).toEqual(['open', 'truth', null]);

    const seen = await list(player.api, board);
    expect(seen.map((c) => c.itemId)).toEqual(['open', null]);
    expect(JSON.stringify(seen)).not.toContain('party must not see');
    // The same in a "view as player" preview.
    const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
    expect((await list(preview, board)).map((c) => c.itemId)).toEqual(['open', null]);

    // A player cannot pin to it, reply under it, or change it, and cannot tell it exists.
    await say(player.api, board, 'Psst', { itemId: 'truth' }, 404);
    await say(player.api, board, 'Psst', { parentId: hidden.id }, 404);
    await say(player.api, board, 'Psst', { itemId: 'nothing-here' }, 404);
    expect((await player.api.patch(`${w}/comments/${hidden.id}`, { body: 'x' })).statusCode).toBe(
      404,
    );
  });

  it('follows the cards: an entry hidden from players, an entry shown later, an item taken out', async () => {
    const t = await setup();
    const { api, w, player, say, list, entry } = t;
    const { board, secret, doc } = await t.makeBoard();

    await say(api, board, 'About the secret card', { itemId: 'secret' });
    await say(api, board, 'About the known card', { itemId: 'known' });
    expect((await list(player.api, board)).map((c) => c.itemId)).toEqual(['known']);
    await say(player.api, board, 'Pinning to the hidden card', { itemId: 'secret' }, 404);

    // Showing the entry shows its card, and the thread with it.
    await api.patch(`${w}/entities/${secret.id}`, { visibility: 'player' });
    expect((await list(player.api, board)).map((c) => c.itemId)).toEqual(['secret', 'known']);
    await api.patch(`${w}/entities/${secret.id}`, { visibility: 'gm' });
    expect((await list(player.api, board)).map((c) => c.itemId)).toEqual(['known']);

    // An entry sent to the trash takes its card, and so its thread, from players.
    const extra = await entry('Passing stranger', 'player');
    const fresh = (await api.get(`${w}/boards/${board.id}`)).json<Board>();
    await api.patch(`${w}/boards/${board.id}`, {
      doc: {
        ...doc,
        items: [
          ...(doc.items ?? []),
          { ...box, id: 'stranger', type: 'entry', entityId: extra.id },
        ],
      },
      baseVersion: fresh.version,
    });
    await say(api, board, 'About the stranger', { itemId: 'stranger' });
    expect((await list(player.api, board)).map((c) => c.itemId)).toEqual(['known', 'stranger']);
    await api.delete(`${w}/entities/${extra.id}`);
    expect((await list(player.api, board)).map((c) => c.itemId)).toEqual(['known']);

    // An item taken off the board leaves its thread to the GM side alone.
    await say(api, board, 'About the open note', { itemId: 'open' });
    expect((await list(player.api, board)).map((c) => c.itemId)).toEqual(['known', 'open']);
    const latest = (await api.get(`${w}/boards/${board.id}`)).json<Board>();
    await api.patch(`${w}/boards/${board.id}`, {
      doc: { ...latest.doc, items: latest.doc.items.filter((item) => item.id !== 'open') },
      baseVersion: latest.version,
    });
    expect((await list(player.api, board)).map((c) => c.itemId)).toEqual(['known']);
    expect((await list(api, board)).map((c) => c.itemId)).toContain('open');
  });

  it('keeps a reply with its thread whatever pin the request names', async () => {
    const { api, player, makeBoard, say, list } = await setup();
    const { board } = await makeBoard();
    const thread = await say(api, board, 'About the open note', { itemId: 'open' });
    const reply = await say(player.api, board, 'Reply', { parentId: thread.id, itemId: 'truth' });
    expect(reply.itemId).toBe('open');
    const hiddenThread = await say(api, board, 'Secret thread', { itemId: 'truth' });
    const hiddenReply = await say(api, board, 'GM reply', {
      parentId: hiddenThread.id,
      itemId: 'open',
    });
    expect(hiddenReply.itemId).toBe('truth');
    expect((await list(player.api, board)).map((c) => c.body)).toEqual([
      'About the open note',
      'Reply',
    ]);
  });
});

describe('comments on boards: notifications', () => {
  it('tells the people in a thread and those mentioned, never the writer', async () => {
    const { api, player, player2, ids, makeBoard, say, inbox, unread } = await setup();
    const { board } = await makeBoard();
    const root = await say(player.api, board, 'Where did the ship go?', { itemId: 'open' });
    expect(await unread(api)).toBe(0);

    await say(api, board, 'North, I think.', { parentId: root.id });
    expect(await unread(player.api)).toBe(1);
    expect(await unread(api)).toBe(0);
    const page = await inbox(player.api);
    expect(page.items[0]).toMatchObject({
      kind: 'reply',
      subject: { kind: 'canvas', id: board.id, title: 'Plans' },
      excerpt: 'North, I think.',
    });

    await say(api, board, `Ask ${commentMentionToken(ids.player2, 'p')} too`, {
      parentId: root.id,
    });
    expect(await unread(player2.api)).toBe(1);
    expect((await inbox(player2.api)).items[0]!.kind).toBe('mention');
    // The mention went into the thread, so the person who started it is told once more.
    expect(await unread(player.api)).toBe(2);
  });

  it('turns a mention of someone who cannot see the board or the item into plain words', async () => {
    const { api, player, reader, commenter, ids, makeBoard, say, unread } = await setup();
    const { board } = await makeBoard();
    const named = (id: string) => commentMentionToken(id, 'x');

    const toReader = await say(api, board, `Hi ${named(ids.reader)} and ${named(ids.commenter)}`);
    expect(toReader.body).not.toContain('user:');
    expect(await unread(reader.api)).toBe(0);
    expect(await unread(commenter.api)).toBe(0);

    // On a GM-only item a player is not told either, and the words carry no id.
    const secret = await say(api, board, `Between us ${named(ids.player)}`, { itemId: 'truth' });
    expect(secret.body).not.toContain(ids.player);
    expect(await unread(player.api)).toBe(0);

    // On an item they do see, they are.
    await say(api, board, `Look ${named(ids.player)}`, { itemId: 'open' });
    expect(await unread(player.api)).toBe(1);
  });

  it('stops telling a player once the board or the item is taken from them', async () => {
    const t = await setup();
    const { api, w, player, ids, say, inbox, unread } = t;
    const { board } = await t.makeBoard();
    const mention = commentMentionToken(ids.player, 'p');

    await say(api, board, `Look at this ${mention}`, { itemId: 'open' });
    await say(api, board, `And this ${mention}`);
    expect(await unread(player.api)).toBe(2);
    expect((await inbox(player.api)).items).toHaveLength(2);

    // The item becomes GM-only: the player no longer hears of the thread about it.
    const current = (await api.get(`${w}/boards/${board.id}`)).json<Board>();
    await api.patch(`${w}/boards/${board.id}`, {
      doc: {
        ...current.doc,
        items: current.doc.items.map((item) =>
          item.id === 'open' ? { ...item, gmOnly: true } : item,
        ),
      },
      baseVersion: current.version,
    });
    expect(await unread(player.api)).toBe(1);
    const left = await inbox(player.api);
    expect(left.items).toHaveLength(1);
    expect(left.items[0]!.excerpt).toBe('And this @player member');

    // Unsharing the board takes the rest.
    await api.patch(`${w}/boards/${board.id}`, { shared: false });
    expect(await unread(player.api)).toBe(0);
    expect((await inbox(player.api)).items).toEqual([]);
    // The GM's own are untouched.
    await say(player.api, board, 'x', {}, 404);
  });

  it('does not tell a player of a GM reply in a thread whose item they cannot see', async () => {
    const { api, player, makeBoard, say, unread } = await setup();
    const { board } = await makeBoard();
    const thread = await say(api, board, 'GM only', { itemId: 'truth' });
    await say(api, board, 'Another GM word', { parentId: thread.id });
    expect(await unread(player.api)).toBe(0);
  });

  it('lists who can be mentioned: only those who can see the board and the item', async () => {
    const { api, w, player, ids, makeBoard } = await setup();
    const { board } = await makeBoard();
    const people = async (client: typeof api) =>
      (await client.get(`${w}/boards/${board.id}/comment-people`)).json<MentionablePerson[]>();
    const everyone = [ids.gm, ids.coGm, ids.player, ids.player2].sort();
    expect((await people(api)).map((p) => p.id).sort()).toEqual(everyone);
    expect((await people(player.api)).map((p) => p.id).sort()).toEqual(everyone);
    expect(JSON.stringify(await people(api))).not.toContain('@');
  });

  it('refuses the people list to those who cannot see the board', async () => {
    const { w, reader, commenter, outsider, makeBoard } = await setup();
    const { board } = await makeBoard();
    for (const who of [reader.api, commenter.api, outsider.api]) {
      expect((await who.get(`${w}/boards/${board.id}/comment-people`)).statusCode).toBe(404);
    }
  });
});

describe('comments on boards: live hints', () => {
  it('tells the GM side and players of a comment they can see, and the GM side alone of one they cannot', async () => {
    const t = await setup();
    const { api, cookie, world, player, reader, commenter, coGm, say } = t;
    const { board } = await t.makeBoard();
    // Let the hints of setting up the world settle before listening.
    await sleep(2400);
    const streams = {
      gm: await openStream(world.id, cookie),
      coGm: await openStream(world.id, coGm.cookie),
      player: await openStream(world.id, player.cookie),
      reader: await openStream(world.id, reader.cookie),
      commenter: await openStream(world.id, commenter.cookie),
    };
    try {
      await say(api, board, 'The GM keeps this to the GM', { itemId: 'truth' });
      await sleep(2400);
      expect(streams.gm.types()).toContain('canvas');
      expect(streams.coGm.types()).toContain('canvas');
      for (const other of [streams.player, streams.reader, streams.commenter]) {
        expect(other.types()).not.toContain('canvas');
        expect(other.types()).not.toContain('activity');
      }

      await say(api, board, 'Something for the table', { itemId: 'open' });
      await sleep(2400);
      expect(streams.player.types()).toContain('canvas');
      for (const other of [streams.reader, streams.commenter]) {
        expect(other.types()).not.toContain('canvas');
        expect(other.types()).not.toContain('activity');
      }
      // A hint is a type and nothing else.
      expect(streams.player.text()).not.toContain('Something for the table');
      expect(streams.player.text()).not.toContain(board.id);
    } finally {
      for (const stream of Object.values(streams)) stream.close();
    }
  }, 20_000);
});

describe('comments on boards: inbox, export, activity and copies', () => {
  it('lists board threads in the GM inbox only', async () => {
    const t = await setup();
    const { api, w, commenter, say } = t;
    const { board } = await t.makeBoard();
    await say(api, board, 'On the whole board');
    await say(api, board, 'On a GM-only note', { itemId: 'truth' });
    const threads = (await api.get(`${w}/comments?status=all`)).json<InboxThread[]>();
    expect(threads.map((th) => th.subject)).toEqual([
      { kind: 'board', id: board.id, title: 'Plans', typeId: null },
      { kind: 'board', id: board.id, title: 'Plans', typeId: null },
    ]);
    expect((await commenter.api.get(`${w}/comments?status=all`)).json<InboxThread[]>()).toEqual([]);
  });

  it('keeps comments out of audience exports and the Markdown export, and in the GM JSON', async () => {
    const t = await setup();
    const { api, w, say } = t;
    const { board } = await t.makeBoard();
    await say(api, board, 'Remember the harbour', { itemId: 'open' });
    await say(api, board, 'Orlo is the Pale Hand, really', { itemId: 'truth' });

    const full = (await api.get(`${w}/export`)).json<WorldExport>();
    expect(full.comments.map((c) => [c.boardId, c.itemId])).toEqual([
      [board.id, 'open'],
      [board.id, 'truth'],
    ]);
    for (const audience of ['player', 'reader']) {
      const copy = await api.get(`${w}/export?audience=${audience}`);
      expect(copy.json<WorldExport>().comments).toEqual([]);
      expect(copy.body).not.toContain('Remember the harbour');
      expect(copy.body).not.toContain('Pale Hand, really');
    }
    for (const audience of [undefined, 'player']) {
      const res = await api.get(`${w}/export/markdown${audience ? `?audience=${audience}` : ''}`);
      expect(res.statusCode).toBe(200);
      const files = unzipSync(new Uint8Array(res.rawPayload));
      // The Markdown pages never carry comments (entry comments are not in them either); the
      // zip's own JSON copy is the GM's full export, and a player's holds no comments at all.
      for (const [name, bytes] of Object.entries(files)) {
        if (audience === undefined && !name.endsWith('.md')) continue;
        expect(strFromU8(bytes), name).not.toContain('Remember the harbour');
        expect(strFromU8(bytes), name).not.toContain('Pale Hand, really');
      }
    }
  });

  it('does not put board comments in the activity feed', async () => {
    const t = await setup();
    const { api, w, say } = t;
    const { board } = await t.makeBoard();
    await say(api, board, 'A thought about the board');
    const res = await api.get(`${w}/activity`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain('comment_added');
    expect(res.body).not.toContain('A thought about the board');
  });

  it('removes comments with their board and does not copy them into a copied world', async () => {
    const t = await setup();
    const { api, say, world } = t;
    const { board } = await t.makeBoard();
    await say(api, board, 'Stays here', { itemId: 'open' });
    const copied = await api.post('/worlds/copy', {
      sourceWorldId: world.id,
      name: 'Copy',
      mode: 'everything',
    });
    expect(copied.statusCode, copied.body).toBe(201);
    const copyId = copied.json<{ world: { id: string } }>().world.id;
    expect(await db.select().from(comments).where(eq(comments.worldId, copyId))).toEqual([]);

    expect((await api.delete(`/worlds/${world.id}/boards/${board.id}`)).statusCode).toBe(204);
    expect(await db.select().from(comments).where(eq(comments.boardId, board.id))).toEqual([]);
  });
});
