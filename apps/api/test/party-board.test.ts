import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  boardEntryToken,
  commentMentionToken,
  type ActivityPage,
  type BoardPost,
  type BoardThreadDetail,
  type BoardThreadPage,
  type BoardUnread,
  type Entity,
  type NotificationPage,
  type Visibility,
  type WorldExport,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { boardPosts, notifications, user } from '../src/db/schema';
import {
  apiClient,
  joinWorld,
  signUp,
  signUpWithWorld,
  type ApiClient,
  type TestApp,
} from './helpers';

let app: TestApp;
let base: string;
beforeAll(async () => {
  app = await buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});
afterAll(() => app.close());

type Member = Awaited<ReturnType<typeof joinWorld>>;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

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
    if (Date.now() > end) throw new Error('The stream did not open');
    await sleep(15);
  }
  return { text: () => text, types, close: () => abort.abort() };
}

/** A world with one of each kind of member, and a visible and a hidden entry. */
async function setup() {
  const gm = await signUpWithWorld(app);
  const coGm = await joinWorld(app, gm.world.id, 'editor');
  const player = await joinWorld(app, gm.world.id, 'player');
  const player2 = await joinWorld(app, gm.world.id, 'player');
  const commenter = await joinWorld(app, gm.world.id, 'commenter');
  const reader = await joinWorld(app, gm.world.id, 'reader');
  const stranger = await signUp(app, 'Stranger');
  const entry = async (name: string, visibility: Visibility) => {
    const res = await gm.api.post(`${gm.w}/entities`, {
      typeId: gm.typeId('character'),
      name,
      visibility,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const known = await entry('Known Face', 'player');
  const hidden = await entry('Secret Duke', 'gm');
  const as = (member: Member | typeof gm, view: 'player' | 'reader' | 'public') =>
    apiClient(app, member.cookie, { 'x-view-as': view });
  const url = `${gm.w}/party-board`;
  /** Starts a thread and returns its detail. */
  const start = async (
    api: ApiClient,
    body: Record<string, unknown> = {},
    expected = 201,
  ): Promise<BoardThreadDetail> => {
    const res = await api.post(`${url}/threads`, {
      title: 'Plans for Saturday',
      body: 'Who can come?',
      ...body,
    });
    expect(res.statusCode, res.body).toBe(expected);
    return res.json<BoardThreadDetail>();
  };
  const list = async (api: ApiClient, query = '') => {
    const res = await api.get(`${url}/threads${query}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<BoardThreadPage>().items;
  };
  const unread = async (api: ApiClient) => (await api.get(`${url}/unread`)).json<BoardUnread>();
  const notes = async (api: ApiClient) =>
    (await api.get(`${gm.w}/notifications`)).json<NotificationPage>().items;
  return {
    gm,
    coGm,
    player,
    player2,
    commenter,
    reader,
    stranger,
    known,
    hidden,
    as,
    url,
    start,
    list,
    unread,
    notes,
  };
}

const mention = (id: string, name: string) => commentMentionToken(id, name);

describe('who can use the board', () => {
  it('lets the GM, co-GM, player and commenter start threads and reply; readers only read', async () => {
    const s = await setup();
    for (const who of [s.gm, s.coGm, s.player, s.commenter]) {
      const thread = await s.start(who.api, { title: 'Hello' });
      const reply = await who.api.post(`${s.url}/threads/${thread.thread.id}/posts`, {
        body: 'A reply',
      });
      expect(reply.statusCode, reply.body).toBe(201);
    }
    const open = await s.start(s.gm.api);
    const id = open.thread.id;
    expect((await s.reader.api.get(`${s.url}/threads/${id}`)).statusCode).toBe(200);
    expect((await s.reader.api.get(`${s.url}/unread`)).statusCode).toBe(200);
    expect(
      (await s.reader.api.post(`${s.url}/threads/${id}/posts`, { body: 'Hi' })).statusCode,
    ).toBe(403);
    expect(
      (await s.reader.api.post(`${s.url}/threads`, { title: 'T', body: 'B' })).statusCode,
    ).toBe(403);
    expect((await s.reader.api.delete(`${s.url}/threads/${id}`)).statusCode).toBe(403);
    // A reader can mark what they have read.
    expect((await s.reader.api.post(`${s.url}/threads/${id}/read`)).statusCode).toBe(204);
  });

  it('is a 404 for people outside the world and a 401 when signed out', async () => {
    const s = await setup();
    const thread = await s.start(s.gm.api);
    expect((await s.stranger.api.get(`${s.url}/threads`)).statusCode).toBe(404);
    expect((await s.stranger.api.get(`${s.url}/threads/${thread.thread.id}`)).statusCode).toBe(404);
    expect(
      (await s.stranger.api.post(`${s.url}/threads`, { title: 'T', body: 'B' })).statusCode,
    ).toBe(404);
    expect((await s.stranger.api.get(`${s.url}/unread`)).statusCode).toBe(404);
    const out = await app.inject({ method: 'GET', url: `/api${s.url}/threads` });
    expect(out.statusCode).toBe(401);
    const outPost = await app.inject({
      method: 'POST',
      url: `/api${s.url}/threads`,
      payload: { title: 'T', body: 'B' },
    });
    expect(outPost.statusCode).toBe(401);
  });

  it('shows a preview what that audience sees, and refuses every change', async () => {
    const s = await setup();
    const open = await s.start(s.player.api);
    const secret = await s.start(s.gm.api, { title: 'Prep', gmOnly: true });
    const asPlayer = s.as(s.gm, 'player');
    const titles = (await s.list(asPlayer)).map((t) => t.title);
    expect(titles).toEqual([open.thread.title]);
    expect((await asPlayer.get(`${s.url}/threads/${secret.thread.id}`)).statusCode).toBe(404);
    // The GM's own view still has both.
    expect(await s.list(s.gm.api)).toHaveLength(2);
    // Nothing can be written, and opening a thread does not mark it read for the GM.
    for (const res of [
      await asPlayer.post(`${s.url}/threads`, { title: 'T', body: 'B' }),
      await asPlayer.post(`${s.url}/threads/${open.thread.id}/posts`, { body: 'B' }),
      await asPlayer.patch(`${s.url}/threads/${open.thread.id}`, { pinned: true }),
      await asPlayer.delete(`${s.url}/threads/${open.thread.id}`),
      await asPlayer.patch(`${s.url}/posts/${open.posts[0]!.id}`, { body: 'x' }),
    ]) {
      expect(res.statusCode, res.body).toBe(403);
    }
    expect((await asPlayer.post(`${s.url}/threads/${open.thread.id}/read`)).statusCode).toBe(204);
    expect((await s.list(s.gm.api)).find((t) => t.id === open.thread.id)!.unread).toBe(1);
    // The public has nothing here at all.
    const asPublic = s.as(s.gm, 'public');
    expect(await s.list(asPublic)).toEqual([]);
    expect((await asPublic.get(`${s.url}/threads/${open.thread.id}`)).statusCode).toBe(404);
  });

  it('checks titles, bodies and categories', async () => {
    const s = await setup();
    expect((await s.gm.api.post(`${s.url}/threads`, { title: ' ', body: 'x' })).statusCode).toBe(
      400,
    );
    expect((await s.gm.api.post(`${s.url}/threads`, { title: 'T', body: ' ' })).statusCode).toBe(
      400,
    );
    expect(
      (await s.gm.api.post(`${s.url}/threads`, { title: 'T', body: 'x'.repeat(6001) })).statusCode,
    ).toBe(400);
    expect(
      (await s.gm.api.post(`${s.url}/threads`, { title: 'T', body: 'x', category: 'chat' }))
        .statusCode,
    ).toBe(400);
    const made = await s.start(s.gm.api, { category: 'theories' });
    expect(made.thread.category).toBe('theories');
    expect(await s.list(s.gm.api, '?category=general')).toEqual([]);
    expect(await s.list(s.gm.api, '?category=theories')).toHaveLength(1);
  });
});

describe('GM-only threads', () => {
  it('can be started only by the GMs, and are 404 for everyone else', async () => {
    const s = await setup();
    expect(
      (await s.player.api.post(`${s.url}/threads`, { title: 'T', body: 'B', gmOnly: true }))
        .statusCode,
    ).toBe(403);
    expect(
      (await s.commenter.api.post(`${s.url}/threads`, { title: 'T', body: 'B', gmOnly: true }))
        .statusCode,
    ).toBe(403);
    const prep = await s.start(s.coGm.api, { title: 'Prep', gmOnly: true, body: 'The twist' });
    expect(prep.thread.gmOnly).toBe(true);
    const id = prep.thread.id;
    expect((await s.gm.api.get(`${s.url}/threads/${id}`)).statusCode).toBe(200);
    for (const who of [s.player, s.commenter, s.reader, s.stranger]) {
      expect((await who.api.get(`${s.url}/threads/${id}`)).statusCode).toBe(404);
      expect((await who.api.get(`${s.url}/threads/${id}/people`)).statusCode).toBe(404);
      expect((await who.api.post(`${s.url}/threads/${id}/read`)).statusCode).toBe(404);
    }
    for (const who of [s.player, s.commenter, s.reader]) {
      expect((await who.api.post(`${s.url}/threads/${id}/posts`, { body: 'Hi' })).statusCode).toBe(
        who === s.reader ? 403 : 404,
      );
      expect((await who.api.patch(`${s.url}/threads/${id}`, { title: 'x' })).statusCode).toBe(
        who === s.reader ? 403 : 404,
      );
      expect((await who.api.delete(`${s.url}/threads/${id}`)).statusCode).toBe(
        who === s.reader ? 403 : 404,
      );
      expect(
        (await who.api.patch(`${s.url}/posts/${prep.posts[0]!.id}`, { body: 'x' })).statusCode,
      ).toBe(who === s.reader ? 403 : 404);
      const people = await who.api.get(`${s.url}/people?gmOnly=true`);
      expect(people.statusCode).toBe(403);
    }
  });

  it('never reach a list, a count or an unread badge of anyone but the GMs', async () => {
    const s = await setup();
    const open = await s.start(s.gm.api, { title: 'Open' });
    await s.start(s.gm.api, { title: 'Prep', gmOnly: true });
    for (const who of [s.player, s.commenter, s.reader]) {
      expect((await s.list(who.api)).map((t) => t.title)).toEqual(['Open']);
      expect(await s.unread(who.api)).toEqual({ threads: 1, posts: 1 });
    }
    expect((await s.list(s.coGm.api)).map((t) => t.title).sort()).toEqual(['Open', 'Prep']);
    expect(await s.unread(s.coGm.api)).toEqual({ threads: 2, posts: 2 });
    expect(open.thread.postCount).toBe(1);
  });

  it('keep mentions of players as plain words and notify only GMs', async () => {
    const s = await setup();
    const playerId = await idOf(s.player);
    const coGmId = await idOf(s.coGm);
    const prep = await s.start(s.gm.api, {
      title: 'Prep',
      gmOnly: true,
      body: `${mention(playerId, 'Pip')} and ${mention(coGmId, 'Co')} look`,
    });
    // The player cannot read this thread, so the mention stays plain words.
    expect(prep.posts[0]!.body).toBe(`@Pip and ${mention(coGmId, 'editor member')} look`);
    expect(await s.notes(s.player.api)).toEqual([]);
    const forCoGm = await s.notes(s.coGm.api);
    expect(forCoGm).toHaveLength(1);
    expect(forCoGm[0]).toMatchObject({
      kind: 'mention',
      commentId: null,
      postId: prep.posts[0]!.id,
      subject: { kind: 'board', id: prep.thread.id, title: 'Prep' },
    });
    // Turning the thread into an open one later shows it to the player, but their mention
    // was never made, and what the GMs said stays plain.
    await s.gm.api.patch(`${s.url}/threads/${prep.thread.id}`, { gmOnly: false });
    expect(await s.notes(s.player.api)).toEqual([]);
  });

  it('hide a thread and its notices from players when it is made GM-only later', async () => {
    const s = await setup();
    const playerId = await idOf(s.player);
    const thread = await s.start(s.gm.api, {
      title: 'Open',
      body: `Hey ${mention(playerId, 'Pip')}`,
    });
    expect(await s.notes(s.player.api)).toHaveLength(1);
    expect((await s.player.api.get(`${s.gm.w}/notifications/unread-count`)).json()).toEqual({
      count: 1,
    });
    const hidden = await s.gm.api.patch(`${s.url}/threads/${thread.thread.id}`, { gmOnly: true });
    expect(hidden.statusCode, hidden.body).toBe(200);
    expect(await s.notes(s.player.api)).toEqual([]);
    expect((await s.player.api.get(`${s.gm.w}/notifications/unread-count`)).json()).toEqual({
      count: 0,
    });
    expect(await s.list(s.player.api)).toEqual([]);
    await s.gm.api.patch(`${s.url}/threads/${thread.thread.id}`, { gmOnly: false });
    expect(await s.notes(s.player.api)).toHaveLength(1);
  });

  it('are left out of the activity feed, and an open thread shows to everyone but the public', async () => {
    const s = await setup();
    await s.start(s.player.api, { title: 'Open thread' });
    await s.start(s.gm.api, { title: 'Prep thread', gmOnly: true });
    const kinds = async (api: ApiClient) =>
      (await api.get(`${s.gm.w}/activity?limit=100`))
        .json<ActivityPage>()
        .items.filter((i) => i.kind === 'board_thread_started');
    for (const who of [s.gm, s.coGm, s.player, s.commenter, s.reader]) {
      const items = await kinds(who.api);
      expect(
        items.map((i) => i.subject.name),
        'a viewer',
      ).toEqual(['Open thread']);
      expect(items[0]!.actor?.name).toBe('player member');
    }
    expect((await kinds(s.as(s.gm, 'player'))).map((i) => i.subject.name)).toEqual(['Open thread']);
    expect(await kinds(s.as(s.gm, 'public'))).toEqual([]);
    // Nothing of the prep thread, by name or otherwise, in any audience's whole feed.
    for (const who of [s.player, s.commenter, s.reader]) {
      expect((await who.api.get(`${s.gm.w}/activity?limit=100`)).body).not.toContain('Prep thread');
    }
  });

  it('are in the GM export, and in no audience copy', async () => {
    const s = await setup();
    await s.start(s.player.api, { title: 'Open thread' });
    await s.start(s.gm.api, { title: 'Prep thread', gmOnly: true });
    const gmCopy = (await s.gm.api.get(`${s.gm.w}/export`)).json<WorldExport>();
    expect(gmCopy.partyBoard?.map((t) => t.title).sort()).toEqual(['Open thread', 'Prep thread']);
    expect(gmCopy.partyBoard?.find((t) => t.gmOnly)?.posts).toHaveLength(1);
    for (const audience of ['player', 'reader', 'public']) {
      const res = await s.gm.api.get(`${s.gm.w}/export?audience=${audience}`);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<WorldExport>().partyBoard).toEqual([]);
      expect(res.body).not.toContain('Prep thread');
      expect(res.body).not.toContain('Open thread');
    }
    // Players and commenters cannot ask for an export at all.
    expect((await s.player.api.get(`${s.gm.w}/export`)).statusCode).toBe(403);
  });

  it('send their live hints to the GMs only, and the open ones to every member', async () => {
    const s = await setup();
    const gmStream = await openStream(s.gm.world.id, s.gm.cookie);
    const coStream = await openStream(s.gm.world.id, s.coGm.cookie);
    const playerStream = await openStream(s.gm.world.id, s.player.cookie);
    const readerStream = await openStream(s.gm.world.id, s.reader.cookie);
    try {
      const prep = await s.start(s.gm.api, { title: 'Prep', gmOnly: true });
      await s.gm.api.post(`${s.url}/threads/${prep.thread.id}/posts`, { body: 'More prep' });
      await sleep(300);
      expect(gmStream.types()).toContain('board');
      expect(coStream.types()).toContain('board');
      // Neither a board hint nor an activity hint reached anyone who cannot see it.
      expect(playerStream.types()).toEqual([]);
      expect(readerStream.types()).toEqual([]);

      await s.start(s.player.api, { title: 'Open' });
      await sleep(300);
      for (const stream of [gmStream, coStream, playerStream, readerStream]) {
        expect(stream.types()).toContain('board');
      }
      // A hint is only its kind: no title, id or text.
      expect(playerStream.text()).not.toContain('Open');
      expect(playerStream.text()).not.toContain('Prep');
    } finally {
      for (const stream of [gmStream, coStream, playerStream, readerStream]) stream.close();
    }
  });
});

describe('mentions', () => {
  it('notify members who can read the thread, once, and never the writer', async () => {
    const s = await setup();
    const [playerId, readerId, gmId] = await Promise.all([
      idOf(s.player),
      idOf(s.reader),
      idOf(s.gm),
    ]);
    const thread = await s.start(s.gm.api, {
      body: `${mention(playerId, 'x')} ${mention(readerId, 'x')} ${mention(gmId, 'x')} ${mention(playerId, 'x')}`,
    });
    // Names are set by the server, so a made-up name cannot be attached to a real person.
    expect(thread.posts[0]!.body).toContain(`@[player member](user:${playerId})`);
    const forPlayer = await s.notes(s.player.api);
    expect(forPlayer).toHaveLength(1);
    expect(forPlayer[0]).toMatchObject({
      excerpt: expect.stringContaining('@player member'),
      readAt: null,
      actor: { name: 'Test User' },
    });
    expect(await s.notes(s.reader.api)).toHaveLength(1);
    expect(await s.notes(s.gm.api)).toEqual([]);
    // The bell counts it, and reading it clears the count.
    expect((await s.player.api.get(`${s.gm.w}/notifications/unread-count`)).json()).toEqual({
      count: 1,
    });
    await s.player.api.post(`${s.gm.w}/notifications/${forPlayer[0]!.id}/read`);
    expect((await s.player.api.get(`${s.gm.w}/notifications/unread-count`)).json()).toEqual({
      count: 0,
    });
  });

  it('turn mentions of people outside the world into plain words', async () => {
    const s = await setup();
    const strangerId = await idOf(s.stranger);
    const thread = await s.start(s.gm.api, { body: `Hi ${mention(strangerId, 'Stranger')}` });
    expect(thread.posts[0]!.body).toBe('Hi @Stranger');
    const rows = await db.select().from(notifications).where(eq(notifications.userId, strangerId));
    expect(rows).toEqual([]);
  });

  it('tell only the people an edit adds, and drop the notice when the post is removed', async () => {
    const s = await setup();
    const [playerId, player2Id] = await Promise.all([idOf(s.player), idOf(s.player2)]);
    const thread = await s.start(s.gm.api, { body: `Hi ${mention(playerId, 'x')}` });
    const postId = thread.posts[0]!.id;
    const edit = await s.gm.api.patch(`${s.url}/posts/${postId}`, {
      body: `Hi ${mention(playerId, 'x')} and ${mention(player2Id, 'x')}`,
    });
    expect(edit.statusCode, edit.body).toBe(200);
    expect(await s.notes(s.player.api)).toHaveLength(1);
    expect(await s.notes(s.player2.api)).toHaveLength(1);
    expect((await s.gm.api.delete(`${s.url}/posts/${postId}`)).statusCode).toBe(204);
    expect(await s.notes(s.player.api)).toEqual([]);
    expect((await s.player2.api.get(`${s.gm.w}/notifications/unread-count`)).json()).toEqual({
      count: 0,
    });
  });

  it('are shown in the right people picker for the thread', async () => {
    const s = await setup();
    const open = await s.start(s.gm.api);
    const all = (await s.player.api.get(`${s.url}/threads/${open.thread.id}/people`)).json<
      { id: string; name: string }[]
    >();
    expect(all).toHaveLength(6);
    expect(JSON.stringify(all)).not.toContain('@test.local');
    const gmsOnly = (await s.gm.api.get(`${s.url}/people?gmOnly=true`)).json<unknown[]>();
    expect(gmsOnly).toHaveLength(2);
  });
});

describe('entry links and posting as a character', () => {
  it('shows a linked entry by name only to those who can see it', async () => {
    const s = await setup();
    const thread = await s.start(s.gm.api, {
      body: `Look at ${boardEntryToken(s.known.id)} and ${boardEntryToken(s.hidden.id)}`,
    });
    // The stored text holds ids only; no name is written into it.
    expect(thread.posts[0]!.body).toBe(
      `Look at ${boardEntryToken(s.known.id)} and ${boardEntryToken(s.hidden.id)}`,
    );
    expect(Object.keys(thread.entries).sort()).toEqual([s.hidden.id, s.known.id].sort());
    for (const who of [s.player, s.commenter]) {
      const res = await who.api.get(`${s.url}/threads/${thread.thread.id}`);
      const seen = res.json<BoardThreadDetail>();
      expect(Object.keys(seen.entries)).toEqual(who === s.player ? [s.known.id] : []);
      expect(res.body).not.toContain('Secret Duke');
      if (who === s.commenter) expect(res.body).not.toContain('Known Face');
    }
    // A GM's preview as a player is the player's view too.
    const preview = await s.as(s.gm, 'player').get(`${s.url}/threads/${thread.thread.id}`);
    expect(preview.body).not.toContain('Secret Duke');
    expect(preview.body).toContain('Known Face');
  });

  it('renames follow the entry, and a hidden entry later hides its name', async () => {
    const s = await setup();
    const thread = await s.start(s.gm.api, { body: boardEntryToken(s.known.id) });
    await s.gm.api.patch(`${s.gm.w}/entities/${s.known.id}`, { name: 'Renamed Face' });
    const seen = (
      await s.player.api.get(`${s.url}/threads/${thread.thread.id}`)
    ).json<BoardThreadDetail>();
    expect(seen.entries[s.known.id]!.name).toBe('Renamed Face');
    await s.gm.api.patch(`${s.gm.w}/entities/${s.known.id}`, { visibility: 'gm' });
    const after = await s.player.api.get(`${s.url}/threads/${thread.thread.id}`);
    expect(after.json<BoardThreadDetail>().entries).toEqual({});
    expect(after.body).not.toContain('Renamed Face');
  });

  it('refuses a writer a link to an entry they cannot see', async () => {
    const s = await setup();
    const thread = await s.start(s.player.api, {
      body: `Try ${boardEntryToken(s.hidden.id)} or ${boardEntryToken(s.known.id)}`,
    });
    expect(thread.posts[0]!.body).toBe(`Try an entry or ${boardEntryToken(s.known.id)}`);
    expect(Object.keys(thread.entries)).toEqual([s.known.id]);
    // Another world's entry is no entry here at all.
    const other = await signUpWithWorld(app, 'Elsewhere');
    const foreign = (
      await other.api.post(`${other.w}/entities`, {
        typeId: other.typeId('character'),
        name: 'Far Away',
        visibility: 'public',
      })
    ).json<Entity>();
    const reply = await s.gm.api.post(`${s.url}/threads/${thread.thread.id}/posts`, {
      body: boardEntryToken(foreign.id),
    });
    expect(reply.json<BoardPost>().body).toBe('an entry');
  });

  it('lets a player post as an entry they can see, and shows it only to those who can see it', async () => {
    const s = await setup();
    const thread = await s.start(s.player.api, { asCharacterId: s.known.id });
    expect(thread.posts[0]!.asCharacter).toMatchObject({ id: s.known.id, name: 'Known Face' });
    expect(thread.posts[0]!.author?.name).toBe('player member');
    // A commenter cannot see the entry, so reads the post as the person.
    const seen = (
      await s.commenter.api.get(`${s.url}/threads/${thread.thread.id}`)
    ).json<BoardThreadDetail>();
    expect(seen.posts[0]!.asCharacter).toBeNull();
    // Not an entry they cannot see, nor one that does not exist.
    for (const asCharacterId of [s.hidden.id, '00000000-0000-4000-8000-000000000000']) {
      const res = await s.player.api.post(`${s.url}/threads/${thread.thread.id}/posts`, {
        body: 'x',
        asCharacterId,
      });
      expect(res.statusCode, res.body).toBe(400);
    }
    // The GM may post as a hidden NPC; players see only the GM, never the NPC's name.
    const npc = await s.gm.api.post(`${s.url}/threads/${thread.thread.id}/posts`, {
      body: 'Boo',
      asCharacterId: s.hidden.id,
    });
    expect(npc.statusCode, npc.body).toBe(201);
    const view = await s.player.api.get(`${s.url}/threads/${thread.thread.id}`);
    expect(view.body).not.toContain('Secret Duke');
    expect(view.json<BoardThreadDetail>().posts[1]!.asCharacter).toBeNull();
    // It can be changed, or taken off, by the author.
    const mine = thread.posts[0]!.id;
    const cleared = await s.player.api.patch(`${s.url}/posts/${mine}`, { asCharacterId: null });
    expect(cleared.json<BoardPost>().asCharacter).toBeNull();
  });
});

describe('moderation', () => {
  it('lets only GMs pin, lock and move a thread to GMs only, and lists pinned threads first', async () => {
    const s = await setup();
    const first = await s.start(s.player.api, { title: 'First' });
    const second = await s.start(s.player.api, { title: 'Second' });
    for (const who of [s.player, s.commenter]) {
      for (const change of [{ pinned: true }, { locked: true }, { gmOnly: true }]) {
        const res = await who.api.patch(`${s.url}/threads/${first.thread.id}`, change);
        expect(res.statusCode, res.body).toBe(403);
      }
    }
    expect((await s.list(s.player.api)).map((t) => t.title)).toEqual(['Second', 'First']);
    const pinned = await s.coGm.api.patch(`${s.url}/threads/${first.thread.id}`, { pinned: true });
    expect(pinned.json<BoardThreadDetail>().thread.pinned).toBe(true);
    expect((await s.list(s.player.api)).map((t) => t.title)).toEqual(['First', 'Second']);
    expect(second.thread.pinned).toBe(false);
    expect(
      (await s.reader.api.patch(`${s.url}/threads/${first.thread.id}`, { pinned: false }))
        .statusCode,
    ).toBe(403);
  });

  it('stops replies and edits from everyone but the GMs once a thread is locked', async () => {
    const s = await setup();
    const thread = await s.start(s.player.api);
    const id = thread.thread.id;
    await s.gm.api.patch(`${s.url}/threads/${id}`, { locked: true });
    const blocked = await s.player2.api.post(`${s.url}/threads/${id}/posts`, { body: 'Hi' });
    expect(blocked.statusCode).toBe(409);
    expect(
      (await s.player.api.patch(`${s.url}/posts/${thread.posts[0]!.id}`, { body: 'x' })).statusCode,
    ).toBe(409);
    expect((await s.player.api.patch(`${s.url}/threads/${id}`, { title: 'New' })).statusCode).toBe(
      409,
    );
    expect((await s.player.api.delete(`${s.url}/posts/${thread.posts[0]!.id}`)).statusCode).toBe(
      409,
    );
    expect(
      (await s.gm.api.post(`${s.url}/threads/${id}/posts`, { body: 'Still open to me' }))
        .statusCode,
    ).toBe(201);
    await s.gm.api.patch(`${s.url}/threads/${id}`, { locked: false });
    expect(
      (await s.player2.api.post(`${s.url}/threads/${id}/posts`, { body: 'Hi' })).statusCode,
    ).toBe(201);
  });

  it('lets the author change the title and category of their own thread, and nobody else', async () => {
    const s = await setup();
    const thread = await s.start(s.player.api);
    const id = thread.thread.id;
    const renamed = await s.player.api.patch(`${s.url}/threads/${id}`, {
      title: 'Saturday?',
      category: 'scheduling',
    });
    expect(renamed.json<BoardThreadDetail>().thread).toMatchObject({
      title: 'Saturday?',
      category: 'scheduling',
    });
    expect(
      (await s.player2.api.patch(`${s.url}/threads/${id}`, { title: 'Mine' })).statusCode,
    ).toBe(403);
    expect((await s.coGm.api.patch(`${s.url}/threads/${id}`, { title: 'Tidied' })).statusCode).toBe(
      200,
    );
    expect((await s.player.api.patch(`${s.url}/threads/${id}`, {})).statusCode).toBe(400);
  });

  it('lets people edit and remove their own posts; removed posts keep their place', async () => {
    const s = await setup();
    const thread = await s.start(s.gm.api);
    const id = thread.thread.id;
    const mine = (
      await s.player.api.post(`${s.url}/threads/${id}/posts`, { body: 'Original' })
    ).json<BoardPost>();
    const theirs = (
      await s.player2.api.post(`${s.url}/threads/${id}/posts`, { body: 'Theirs' })
    ).json<BoardPost>();
    const edited = await s.player.api.patch(`${s.url}/posts/${mine.id}`, { body: 'Changed' });
    expect(edited.json<BoardPost>()).toMatchObject({
      body: 'Changed',
      editedAt: expect.any(String),
    });
    // Not other people's posts, not even the owner's.
    expect(
      (await s.player.api.patch(`${s.url}/posts/${theirs.id}`, { body: 'x' })).statusCode,
    ).toBe(403);
    expect((await s.gm.api.patch(`${s.url}/posts/${theirs.id}`, { body: 'x' })).statusCode).toBe(
      403,
    );
    expect((await s.player.api.delete(`${s.url}/posts/${theirs.id}`)).statusCode).toBe(403);
    expect((await s.commenter.api.delete(`${s.url}/posts/${theirs.id}`)).statusCode).toBe(403);

    expect((await s.player.api.delete(`${s.url}/posts/${mine.id}`)).statusCode).toBe(204);
    expect((await s.gm.api.delete(`${s.url}/posts/${theirs.id}`)).statusCode).toBe(204);
    const seen = (await s.commenter.api.get(`${s.url}/threads/${id}`)).json<BoardThreadDetail>();
    expect(seen.posts).toHaveLength(3);
    expect(seen.posts[1]).toMatchObject({
      removed: true,
      body: '',
      author: null,
      asCharacter: null,
    });
    expect(seen.posts[2]).toMatchObject({ removed: true, body: '', author: null });
    expect(JSON.stringify(seen)).not.toContain('Changed');
    expect(seen.thread.postCount).toBe(1);
    // A removed post cannot be edited or removed again.
    expect(
      (await s.player.api.patch(`${s.url}/posts/${mine.id}`, { body: 'back' })).statusCode,
    ).toBe(404);
    expect((await s.gm.api.delete(`${s.url}/posts/${mine.id}`)).statusCode).toBe(404);
  });

  it('lets the author remove a thread nobody has answered, and the GMs any thread', async () => {
    const s = await setup();
    const lonely = await s.start(s.player.api, { title: 'Lonely' });
    expect((await s.player2.api.delete(`${s.url}/threads/${lonely.thread.id}`)).statusCode).toBe(
      403,
    );
    expect((await s.player.api.delete(`${s.url}/threads/${lonely.thread.id}`)).statusCode).toBe(
      204,
    );
    expect((await s.player.api.get(`${s.url}/threads/${lonely.thread.id}`)).statusCode).toBe(404);
    expect(await s.list(s.gm.api)).toEqual([]);

    const busy = await s.start(s.player.api, { title: 'Busy' });
    await s.player2.api.post(`${s.url}/threads/${busy.thread.id}/posts`, { body: 'Me too' });
    const refused = await s.player.api.delete(`${s.url}/threads/${busy.thread.id}`);
    expect(refused.statusCode).toBe(403);
    expect((await s.coGm.api.delete(`${s.url}/threads/${busy.thread.id}`)).statusCode).toBe(204);
    expect(await s.list(s.player2.api)).toEqual([]);
    // Its posts cannot be reached either.
    const posts = busy.posts[0]!.id;
    expect((await s.player.api.patch(`${s.url}/posts/${posts}`, { body: 'x' })).statusCode).toBe(
      404,
    );
  });

  it('holds a thread to its post limit', async () => {
    const s = await setup();
    const thread = await s.start(s.gm.api);
    // Not worth a thousand requests: fill the thread directly, then ask for one more.
    await db.insert(boardPosts).values(
      Array.from({ length: 999 }, () => ({
        threadId: thread.thread.id,
        worldId: s.gm.world.id,
        body: 'x',
      })),
    );
    const res = await s.gm.api.post(`${s.url}/threads/${thread.thread.id}/posts`, { body: 'last' });
    expect(res.statusCode).toBe(409);
  });
});

describe('unread', () => {
  it('counts other people’s posts since you last opened a thread, and not your own', async () => {
    const s = await setup();
    const thread = await s.start(s.gm.api);
    const id = thread.thread.id;
    // The GM wrote the first post; the player has not read it yet.
    expect((await s.list(s.player.api))[0]!.unread).toBe(1);
    expect((await s.list(s.gm.api))[0]!.unread).toBe(0);
    expect(await s.unread(s.player.api)).toEqual({ threads: 1, posts: 1 });

    await s.player.api.post(`${s.url}/threads/${id}/read`);
    expect(await s.unread(s.player.api)).toEqual({ threads: 0, posts: 0 });

    await sleep(20);
    await s.player2.api.post(`${s.url}/threads/${id}/posts`, { body: 'One' });
    await s.player2.api.post(`${s.url}/threads/${id}/posts`, { body: 'Two' });
    await s.player.api.post(`${s.url}/threads/${id}/posts`, { body: 'My own' });
    expect((await s.list(s.player.api))[0]!.unread).toBe(2);
    expect(await s.unread(s.player.api)).toEqual({ threads: 1, posts: 2 });
    // The detail carries the same count, until it is marked read.
    const detail = (await s.player.api.get(`${s.url}/threads/${id}`)).json<BoardThreadDetail>();
    expect(detail.thread.unread).toBe(2);
    await s.player.api.post(`${s.url}/threads/${id}/read`);
    expect((await s.list(s.player.api))[0]!.unread).toBe(0);
    // It is each person's own marker.
    expect((await s.list(s.player2.api))[0]!.unread).toBe(2);
  });

  it('does not count removed posts, and starts a new member with a clean slate', async () => {
    const s = await setup();
    const thread = await s.start(s.gm.api, { body: 'Old news' });
    const reply = (
      await s.gm.api.post(`${s.url}/threads/${thread.thread.id}/posts`, { body: 'More' })
    ).json<BoardPost>();
    expect((await s.list(s.player.api))[0]!.unread).toBe(2);
    await s.gm.api.delete(`${s.url}/posts/${reply.id}`);
    expect((await s.list(s.player.api))[0]!.unread).toBe(1);
    await sleep(20);
    const late = await joinWorld(app, s.gm.world.id, 'player');
    expect(await s.unread(late.api)).toEqual({ threads: 0, posts: 0 });
    await s.gm.api.post(`${s.url}/threads/${thread.thread.id}/posts`, { body: 'Fresh' });
    expect(await s.unread(late.api)).toEqual({ threads: 1, posts: 1 });
  });

  it('orders threads by their latest post', async () => {
    const s = await setup();
    const older = await s.start(s.gm.api, { title: 'Older' });
    await sleep(10);
    await s.start(s.gm.api, { title: 'Newer' });
    expect((await s.list(s.gm.api)).map((t) => t.title)).toEqual(['Newer', 'Older']);
    await sleep(10);
    await s.gm.api.post(`${s.url}/threads/${older.thread.id}/posts`, { body: 'Bump' });
    expect((await s.list(s.gm.api)).map((t) => t.title)).toEqual(['Older', 'Newer']);
    expect(await s.list(s.gm.api, '?limit=1')).toHaveLength(1);
    const page = await s.gm.api.get(`${s.url}/threads?limit=1`);
    expect(page.json<BoardThreadPage>().more).toBe(true);
  });
});

describe('the board across worlds', () => {
  it('keeps one world’s threads and posts out of another’s reach', async () => {
    const s = await setup();
    const thread = await s.start(s.gm.api);
    const other = await signUpWithWorld(app, 'Other');
    const url = `${other.w}/party-board`;
    expect((await other.api.get(`${url}/threads`)).json<BoardThreadPage>().items).toEqual([]);
    expect((await other.api.get(`${url}/threads/${thread.thread.id}`)).statusCode).toBe(404);
    expect(
      (await other.api.post(`${url}/threads/${thread.thread.id}/posts`, { body: 'x' })).statusCode,
    ).toBe(404);
    expect(
      (await other.api.patch(`${url}/posts/${thread.posts[0]!.id}`, { body: 'x' })).statusCode,
    ).toBe(404);
  });
});

describe('limits', () => {
  it('slows down a flood of new threads', async () => {
    const limited = await buildApp({ rateLimits: true });
    try {
      const gm = await signUp(limited);
      const created = await gm.api.post('/worlds', { name: 'Limited' });
      const w = `/worlds/${created.json<{ id: string }>().id}/party-board`;
      const codes: number[] = [];
      for (let i = 0; i < 14; i += 1) {
        codes.push((await gm.api.post(`${w}/threads`, { title: `T${i}`, body: 'x' })).statusCode);
      }
      expect(codes.slice(0, 12).every((c) => c === 201)).toBe(true);
      expect(codes.slice(12)).toEqual([429, 429]);
    } finally {
      await limited.close();
    }
  });
});
