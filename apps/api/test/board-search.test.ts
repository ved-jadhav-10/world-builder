import { randomInt, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  boardEntryToken,
  commentMentionToken,
  type BoardPost,
  type BoardSearchResult,
  type BoardThreadDetail,
  type Entity,
  type NotificationPage,
  type Visibility,
  type WorldWebhook,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { boardFollows, notifications, user } from '../src/db/schema';
import { outbox, type DiscordPost } from '../src/lib/discord-sender';
import { flushDiscordPosts } from '../src/modules/webhooks/service';
import {
  apiClient,
  joinWorld,
  signUp,
  signUpWithWorld,
  type ApiClient,
  type TestApp,
} from './helpers';

/*
 * M105: search over the party board, notices for replies in threads people follow, and posts to
 * Discord. What each person may find, hear about and have posted always follows who can read the
 * thread, so most of these tests are about someone who must NOT get something.
 */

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
const mention = (id: string, name: string) => commentMentionToken(id, name);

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
  return { types, close: () => abort.abort() };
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
  const reply = async (api: ApiClient, threadId: string, body: string, extra = {}) => {
    const res = await api.post(`${url}/threads/${threadId}/posts`, { body, ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<BoardPost>();
  };
  const find = async (api: ApiClient, q: string, expected = 200) => {
    const res = await api.get(`${url}/search?q=${encodeURIComponent(q)}`);
    expect(res.statusCode, res.body).toBe(expected);
    return expected === 200 ? res.json<BoardSearchResult[]>() : [];
  };
  const notes = async (api: ApiClient) =>
    (await api.get(`${gm.w}/notifications`)).json<NotificationPage>().items;
  const follow = (api: ApiClient, threadId: string, following: boolean) =>
    api.put(`${url}/threads/${threadId}/follow`, { following });
  const detail = async (api: ApiClient, threadId: string) =>
    (await api.get(`${url}/threads/${threadId}`)).json<BoardThreadDetail>();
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
    reply,
    find,
    notes,
    follow,
    detail,
  };
}

describe('searching the board', () => {
  it('finds threads by title and posts by their words, and opens the post', async () => {
    const s = await setup();
    const thread = await s.start(s.player.api, {
      title: 'The lighthouse plan',
      body: 'We could row out to the lighthouse at midnight and climb the stairs.',
    });
    const second = await s.reply(s.gm.api, thread.thread.id, 'Midnight is when the tide turns.');

    const byTitle = await s.find(s.player2.api, 'lighthouse');
    expect(byTitle.map((r) => [r.postId === null, r.threadId])).toContainEqual([
      true,
      thread.thread.id,
    ]);
    const title = byTitle.find((r) => r.postId === null)!;
    expect(title).toMatchObject({ threadTitle: 'The lighthouse plan', snippet: '' });

    const byWords = await s.find(s.player2.api, 'midnight');
    expect(byWords.map((r) => r.postId).sort()).toEqual([thread.posts[0]!.id, second.id].sort());
    const hit = byWords.find((r) => r.postId === second.id)!;
    expect(hit).toMatchObject({
      threadId: thread.thread.id,
      threadTitle: 'The lighthouse plan',
      category: 'general',
      gmOnly: false,
      asCharacter: null,
    });
    expect(hit.snippet).toContain('Midnight');
    expect(hit.author).toMatchObject({ name: 'owner member'.replace('owner member', 'Test User') });
    // The start of a word is enough, several words must all be there, and case does not matter.
    expect((await s.find(s.player2.api, 'LIGHTH')).length).toBeGreaterThan(0);
    expect((await s.find(s.player2.api, 'row stairs')).map((r) => r.postId)).toEqual([
      thread.posts[0]!.id,
    ]);
    expect(await s.find(s.player2.api, 'dragons')).toEqual([]);
    // Nothing to search for is refused.
    await s.find(s.player2.api, '   ', 400);
  });

  it('cuts a long post down to the words around the match', async () => {
    const s = await setup();
    const filler = 'The party rests at the inn and talks about nothing much. '.repeat(12);
    await s.start(s.gm.api, {
      title: 'Long',
      body: `${filler} The wyvern nests above the pass. ${filler}`,
    });
    const [hit] = await s.find(s.player.api, 'wyvern');
    expect(hit!.snippet.length).toBeLessThanOrEqual(150);
    expect(hit!.snippet).toContain('wyvern');
    expect(hit!.snippet.startsWith('…')).toBe(true);
  });

  it('keeps GMs-only threads to the GM and co-GM, for title and posts alike', async () => {
    const s = await setup();
    const open = await s.start(s.gm.api, { title: 'Open talk', body: 'The harbour is quiet.' });
    const secret = await s.start(s.gm.api, {
      title: 'Hidden ambush at the harbour',
      body: 'The assassin waits near the harbour.',
      gmOnly: true,
    });
    await s.reply(s.coGm.api, secret.thread.id, 'Harbour guards are bribed.');

    for (const who of [s.gm, s.coGm]) {
      const found = await s.find(who.api, 'harbour');
      expect(found.some((r) => r.threadId === secret.thread.id && r.postId === null)).toBe(true);
      expect(found.filter((r) => r.threadId === secret.thread.id && r.postId)).toHaveLength(2);
      expect(found.some((r) => r.threadId === open.thread.id)).toBe(true);
      expect((await s.find(who.api, 'assassin'))[0]).toMatchObject({ gmOnly: true });
    }
    // Everyone else, including the player who could once have been told, finds only the open one.
    for (const who of [s.player, s.player2, s.commenter, s.reader]) {
      const found = await s.find(who.api, 'harbour');
      expect(found.map((r) => r.threadId)).toEqual([open.thread.id]);
      expect(await s.find(who.api, 'assassin')).toEqual([]);
      expect(await s.find(who.api, 'ambush')).toEqual([]);
      expect(await s.find(who.api, 'bribed')).toEqual([]);
    }
    // A stranger is not in the world at all.
    await s.find(s.stranger.api, 'harbour', 404);
    const out = await app.inject({ method: 'GET', url: `/api${s.url}/search?q=harbour` });
    expect(out.statusCode).toBe(401);
  });

  it('searches a preview as the audience it shows', async () => {
    const s = await setup();
    await s.start(s.gm.api, { title: 'Quiet', body: 'The vault code is nine.', gmOnly: true });
    const open = await s.start(s.gm.api, { title: 'Open', body: 'The vault is old.' });
    expect((await s.find(s.gm.api, 'vault')).length).toBeGreaterThan(1);
    for (const view of ['player', 'reader'] as const) {
      const found = await s.find(s.as(s.gm, view), 'vault');
      expect(found.map((r) => r.threadId)).toEqual([open.thread.id]);
      expect(await s.find(s.as(s.gm, view), 'code')).toEqual([]);
    }
    // The public has no board.
    expect(await s.find(s.as(s.gm, 'public'), 'vault')).toEqual([]);
  });

  it('never finds a removed post or a removed thread, and follows edits', async () => {
    const s = await setup();
    const thread = await s.start(s.gm.api, { title: 'Chatter', body: 'Opening words.' });
    const gone = await s.reply(s.player.api, thread.thread.id, 'A cursed amulet was found.');
    const kept = await s.reply(s.player.api, thread.thread.id, 'The tavern keeps ledgers.');
    expect((await s.find(s.player2.api, 'amulet')).map((r) => r.postId)).toEqual([gone.id]);
    // A GM removes someone else's post: gone from search for everyone, the GM included.
    expect((await s.gm.api.delete(`${s.url}/posts/${gone.id}`)).statusCode).toBe(204);
    for (const who of [s.gm, s.player, s.player2])
      expect(await s.find(who.api, 'amulet')).toEqual([]);
    // Editing swaps the words that are found.
    const edited = await s.player.api.patch(`${s.url}/posts/${kept.id}`, {
      body: 'The tavern keeps secrets.',
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(await s.find(s.player2.api, 'ledgers')).toEqual([]);
    expect((await s.find(s.player2.api, 'secrets')).map((r) => r.postId)).toEqual([kept.id]);
    // Removing the thread takes its title and posts with it.
    expect((await s.gm.api.delete(`${s.url}/threads/${thread.thread.id}`)).statusCode).toBe(204);
    expect(await s.find(s.player2.api, 'chatter')).toEqual([]);
    expect(await s.find(s.player2.api, 'secrets')).toEqual([]);
    expect(await s.find(s.gm.api, 'secrets')).toEqual([]);
  });

  it('opens a thread that was GMs-only to everyone at once, and hides one that is closed again', async () => {
    const s = await setup();
    const thread = await s.start(s.gm.api, {
      title: 'Draft',
      body: 'Moonlit ruins ahead.',
      gmOnly: true,
    });
    expect(await s.find(s.player.api, 'moonlit')).toEqual([]);
    expect(
      (await s.gm.api.patch(`${s.url}/threads/${thread.thread.id}`, { gmOnly: false })).statusCode,
    ).toBe(200);
    expect((await s.find(s.player.api, 'moonlit')).map((r) => r.threadId)).toEqual([
      thread.thread.id,
    ]);
    await s.gm.api.patch(`${s.url}/threads/${thread.thread.id}`, { gmOnly: true });
    expect(await s.find(s.player.api, 'moonlit')).toEqual([]);
  });

  it('never searches or shows the name of an entry a reader cannot open', async () => {
    const s = await setup();
    const thread = await s.start(s.gm.api, {
      title: 'Who is behind it',
      body: `The culprit is ${boardEntryToken(s.hidden.id)} and the ally is ${boardEntryToken(s.known.id)} indeed.`,
    });
    // The words search finds the post, but the entry's name is not a searchable word.
    expect(await s.find(s.gm.api, 'duke')).toEqual([]);
    expect(await s.find(s.gm.api, 'secret')).toEqual([]);
    expect(await s.find(s.gm.api, s.hidden.id.slice(0, 8))).toEqual([]);
    expect(await s.find(s.gm.api, 'entry')).toEqual([]);
    const forPlayer = (await s.find(s.player.api, 'culprit'))[0]!;
    expect(forPlayer.snippet).toContain('an entry you cannot open');
    expect(forPlayer.snippet).toContain('Known Face');
    expect(JSON.stringify(forPlayer)).not.toContain('Secret Duke');
    // The GM can open both entries, so reads both names.
    const forGm = (await s.find(s.gm.api, 'culprit'))[0]!;
    expect(forGm.snippet).toContain('Secret Duke');
    expect(forGm.postId).toBe(thread.posts[0]!.id);
    // A mention counts by the person's name and its id is never a word.
    const playerId = await idOf(s.player);
    await s.reply(s.gm.api, thread.thread.id, `Ask ${mention(playerId, 'x')} about it`);
    expect((await s.find(s.player2.api, 'player member')).length).toBe(1);
    expect(await s.find(s.player2.api, playerId.slice(0, 10))).toEqual([]);
  });

  it('shows the character a post was written as only to people who can see that entry', async () => {
    const s = await setup();
    await s.start(s.gm.api, {
      title: 'As Known',
      body: 'Greetings from the north.',
      asCharacterId: s.known.id,
    });
    await s.start(s.gm.api, {
      title: 'As Duke',
      body: 'Greetings from the south.',
      asCharacterId: s.hidden.id,
    });
    const forPlayer = await s.find(s.player.api, 'greetings');
    const byTitle = Object.fromEntries(forPlayer.map((r) => [r.threadTitle, r]));
    expect(byTitle['As Known']!.asCharacter).toMatchObject({ name: 'Known Face' });
    expect(byTitle['As Duke']!.asCharacter).toBeNull();
    expect(byTitle['As Duke']!.author).toMatchObject({ name: 'Test User' });
    expect(JSON.stringify(forPlayer)).not.toContain('Secret Duke');
    const forGm = Object.fromEntries(
      (await s.find(s.gm.api, 'greetings')).map((r) => [r.threadTitle, r]),
    );
    expect(forGm['As Duke']!.asCharacter).toMatchObject({ name: 'Secret Duke' });
  });
});

describe('notices for replies', () => {
  it('tell the starter and everyone who posted, never the writer', async () => {
    const s = await setup();
    const thread = await s.start(s.player.api, { title: 'Saturday', body: 'Who is in?' });
    const id = thread.thread.id;
    expect(await s.notes(s.player.api)).toEqual([]);
    // The GM replies: the starter hears, the GM does not.
    const first = await s.reply(s.gm.api, id, 'I am in.');
    const forPlayer = await s.notes(s.player.api);
    expect(forPlayer).toHaveLength(1);
    expect(forPlayer[0]).toMatchObject({
      kind: 'reply',
      postId: first.id,
      threadId: id,
      readAt: null,
      excerpt: 'I am in.',
      actor: { name: 'Test User' },
      subject: { kind: 'board', id, title: 'Saturday' },
    });
    expect(await s.notes(s.gm.api)).toEqual([]);
    // The player writes next: the GM, who has posted, now follows too.
    await s.reply(s.player.api, id, 'Great.');
    expect(await s.notes(s.gm.api)).toHaveLength(1);
    expect(await s.notes(s.player.api)).toHaveLength(1);
    // A third person posts and both earlier writers hear; the newcomer does not hear of their own.
    await s.reply(s.player2.api, id, 'Count me in.');
    expect(await s.notes(s.gm.api)).toHaveLength(2);
    expect(await s.notes(s.player.api)).toHaveLength(2);
    expect(await s.notes(s.player2.api)).toEqual([]);
    // Someone who never posted and never followed hears nothing.
    expect(await s.notes(s.commenter.api)).toEqual([]);
    expect(await s.notes(s.reader.api)).toEqual([]);
    // The bell counts them, and only for the people told.
    const count = async (m: Member) =>
      (await m.api.get(`${s.gm.w}/notifications/unread-count`)).json<{ count: number }>().count;
    expect(await count(s.player)).toBe(2);
    expect(await count(s.commenter)).toBe(0);
  });

  it('stop for a muted thread, and anyone can follow one', async () => {
    const s = await setup();
    const thread = await s.start(s.player.api);
    const id = thread.thread.id;
    expect((await s.detail(s.player.api, id)).thread.following).toBe(true);
    expect((await s.detail(s.reader.api, id)).thread.following).toBe(false);
    // Muting turns the starter's notices off, and it shows in the thread and the list.
    expect((await s.follow(s.player.api, id, false)).json()).toEqual({ following: false });
    expect((await s.detail(s.player.api, id)).thread.following).toBe(false);
    await s.reply(s.gm.api, id, 'First answer');
    expect(await s.notes(s.player.api)).toEqual([]);
    // Following again clears the row (it is the default) and notices return.
    await s.follow(s.player.api, id, true);
    expect(
      await db
        .select()
        .from(boardFollows)
        .where(eq(boardFollows.userId, await idOf(s.player))),
    ).toEqual([]);
    await s.reply(s.gm.api, id, 'Second answer');
    expect(await s.notes(s.player.api)).toHaveLength(1);
    // Others opt in: a commenter and a reader follow, and then hear.
    for (const who of [s.commenter, s.reader]) {
      expect((await s.follow(who.api, id, true)).statusCode).toBe(200);
      expect((await s.detail(who.api, id)).thread.following).toBe(true);
    }
    await s.reply(s.gm.api, id, 'Third answer');
    expect(await s.notes(s.commenter.api)).toHaveLength(1);
    expect(await s.notes(s.reader.api)).toHaveLength(1);
    // And a follower who mutes again goes quiet; the GM, a default follower, can mute too.
    await s.follow(s.reader.api, id, false);
    await s.follow(s.gm.api, id, false);
    await s.reply(s.player2.api, id, 'Fourth answer');
    expect(await s.notes(s.reader.api)).toHaveLength(1);
    expect(await s.notes(s.gm.api)).toEqual([]);
    expect(await s.notes(s.commenter.api)).toHaveLength(2);
    // The list says who is following too.
    const list = (await s.player.api.get(`${s.url}/threads`)).json<{
      items: { id: string; following: boolean }[];
    }>();
    expect(list.items.find((t) => t.id === id)!.following).toBe(true);
  });

  it('give a person who is mentioned one notice, as a mention', async () => {
    const s = await setup();
    const thread = await s.start(s.player.api);
    const id = thread.thread.id;
    const playerId = await idOf(s.player);
    const post = await s.reply(s.gm.api, id, `${mention(playerId, 'x')} are you there?`);
    const notes = await s.notes(s.player.api);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: 'mention', postId: post.id });
    // Muting the thread does not stop a mention.
    await s.follow(s.player.api, id, false);
    await s.reply(s.gm.api, id, `${mention(playerId, 'x')} again`);
    expect((await s.notes(s.player.api)).map((n) => n.kind)).toEqual(['mention', 'mention']);
    // Someone mentioned in an edit who was told as a follower becomes a mention, not a second row.
    await s.follow(s.player.api, id, true);
    const later = await s.reply(s.gm.api, id, 'Plain reply');
    expect((await s.notes(s.player.api))[0]).toMatchObject({ kind: 'reply', postId: later.id });
    const edit = await s.gm.api.patch(`${s.url}/posts/${later.id}`, {
      body: `Plain reply for ${mention(playerId, 'x')}`,
    });
    expect(edit.statusCode, edit.body).toBe(200);
    const after = await s.notes(s.player.api);
    expect(after).toHaveLength(3);
    expect(after[0]).toMatchObject({ kind: 'mention', postId: later.id, readAt: null });
  });

  it('are never sent for a GMs-only thread to someone who cannot read it', async () => {
    const s = await setup();
    // A player starts a thread and posts; the GM then makes it GMs-only.
    const thread = await s.start(s.player.api, { title: 'Soon hidden' });
    const id = thread.thread.id;
    await s.reply(s.player2.api, id, 'I posted too');
    await s.reply(s.commenter.api, id, 'And I');
    await s.follow(s.reader.api, id, true);
    expect((await s.gm.api.patch(`${s.url}/threads/${id}`, { gmOnly: true })).statusCode).toBe(200);
    const before = await db.select().from(notifications);
    // The co-GM replies: only the GM, who has posted nowhere, is not even a follower yet.
    await s.reply(s.coGm.api, id, 'GM talk');
    await s.reply(s.gm.api, id, 'More GM talk');
    for (const who of [s.player, s.player2, s.commenter, s.reader]) {
      expect(await s.notes(who.api)).toEqual([]);
      expect((await s.follow(who.api, id, true)).statusCode).toBe(404);
    }
    // A follow made before the thread closed still reaches nobody who cannot read it.
    const readerId = await idOf(s.reader);
    expect(
      await db.select().from(boardFollows).where(eq(boardFollows.userId, readerId)),
    ).toHaveLength(1);
    await s.reply(s.coGm.api, id, 'Even more');
    expect(await s.notes(s.reader.api)).toEqual([]);
    const recipients = (await db.select().from(notifications))
      .filter((n) => !before.some((b) => b.id === n.id))
      .map((n) => n.userId);
    const allowed = new Set([await idOf(s.gm), await idOf(s.coGm)]);
    for (const userId of recipients) expect(allowed.has(userId)).toBe(true);
    // The GMs who joined in do hear, as followers.
    expect((await s.notes(s.gm.api)).length).toBeGreaterThan(0);
    expect((await s.notes(s.coGm.api)).length).toBeGreaterThan(0);
    // And a player's old notice in an open thread disappears when it turns GMs-only.
    const open = await s.start(s.player.api, { title: 'Open now' });
    await s.reply(s.gm.api, open.thread.id, 'Hello');
    expect(await s.notes(s.player.api)).toHaveLength(1);
    await s.gm.api.patch(`${s.url}/threads/${open.thread.id}`, { gmOnly: true });
    expect(await s.notes(s.player.api)).toEqual([]);
    expect(
      (await s.player.api.get(`${s.gm.w}/notifications/unread-count`)).json<{ count: number }>()
        .count,
    ).toBe(0);
  });

  it('are not sent to a member who has left, and leave no rows', async () => {
    const s = await setup();
    const thread = await s.start(s.gm.api);
    const id = thread.thread.id;
    await s.reply(s.player2.api, id, 'I am here');
    const leaverId = await idOf(s.player2);
    const left = await s.player2.api.delete(`${s.gm.w}/members/me`);
    expect(left.statusCode, left.body).toBe(204);
    await s.reply(s.gm.api, id, 'Is anyone there?');
    expect(
      await db
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, leaverId), eq(notifications.worldId, s.gm.world.id))),
    ).toEqual([]);
  });

  it('go away with a removed post, and are refused to previews and strangers', async () => {
    const s = await setup();
    const thread = await s.start(s.player.api);
    const id = thread.thread.id;
    const post = await s.reply(s.gm.api, id, 'Soon removed');
    expect(await s.notes(s.player.api)).toHaveLength(1);
    await s.gm.api.delete(`${s.url}/posts/${post.id}`);
    expect(await s.notes(s.player.api)).toEqual([]);
    // A preview cannot follow, a stranger finds no thread, and the public has none.
    expect((await s.follow(s.as(s.gm, 'player'), id, true)).statusCode).toBe(403);
    expect((await s.follow(s.stranger.api, id, true)).statusCode).toBe(404);
    expect((await s.follow(s.as(s.gm, 'public'), id, true)).statusCode).toBe(403);
    const bad = await s.player.api.put(`${s.url}/threads/${id}/follow`, { following: 'yes' });
    expect(bad.statusCode).toBe(400);
  });

  it('send a live hint to the people told, and to nobody else', async () => {
    const s = await setup();
    const thread = await s.start(s.player.api);
    const told = await openStream(s.gm.world.id, s.player.cookie);
    const other = await openStream(s.gm.world.id, s.player2.cookie);
    const writer = await openStream(s.gm.world.id, s.gm.cookie);
    await s.reply(s.gm.api, thread.thread.id, 'A reply with a hint');
    await sleep(400);
    expect(told.types()).toContain('notifications');
    expect(other.types()).not.toContain('notifications');
    expect(writer.types()).not.toContain('notifications');
    told.close();
    other.close();
    writer.close();
  });
});

describe('posts to Discord', () => {
  function discordUrl() {
    const id = `${randomInt(1, 9)}${Array.from({ length: 17 }, () => randomInt(0, 10)).join('')}`;
    const token = randomUUID().replace(/-/g, '') + 'TokenSecret_-xyz';
    return `https://discord.com/api/webhooks/${id}/${token}`;
  }
  const postsTo = (url: string): DiscordPost[] => outbox.filter((post) => post.url === url);
  const textOf = (post: DiscordPost) => JSON.stringify(post.message);

  async function withHook(events: string[] = ['board_posted'], enabled = true) {
    const s = await setup();
    const url = discordUrl();
    const res = await s.gm.api.post(`${s.gm.w}/webhooks`, {
      label: 'Table channel',
      url,
      events,
      enabled,
    });
    expect(res.statusCode, res.body).toBe(201);
    return { ...s, url: s.url, hookUrl: url, hook: res.json<WorldWebhook>() };
  }

  it('posts a new open thread and each reply, and nothing else', async () => {
    const s = await withHook();
    const thread = await s.start(s.player.api, {
      title: 'Saturday at the inn',
      body: 'Who can come to the **next** session?',
    });
    await flushDiscordPosts();
    expect(postsTo(s.hookUrl)).toHaveLength(1);
    const first = postsTo(s.hookUrl)[0]!.message;
    const embed = first.embeds![0]!;
    expect(first.allowed_mentions).toEqual({ parse: [] });
    expect(embed.title).toBe('Saturday at the inn');
    expect(embed.url).toMatch(
      new RegExp(
        `^http.*/w/${s.gm.world.slug}/board/${thread.thread.id}\\?post=${thread.posts[0]!.id}$`,
      ),
    );
    expect(embed.description).toContain('player member');
    expect(embed.description).toContain('started this thread');
    // Typed formatting is shown as typed, not turned into markup.
    expect(embed.description).toContain('Who can come to the \\*\\*next\\*\\* session?');
    expect(embed.footer!.text).toContain('Party board');

    const reply = await s.reply(s.gm.api, thread.thread.id, 'Friday works for me.');
    await flushDiscordPosts();
    expect(postsTo(s.hookUrl)).toHaveLength(2);
    const second = postsTo(s.hookUrl)[1]!.message.embeds![0]!;
    expect(second.description).toContain('replied');
    expect(second.description).toContain('Friday works for me.');
    expect(second.url).toContain(`post=${reply.id}`);

    // An edit, a removal and following are not posted.
    await s.player.api.patch(`${s.url}/posts/${thread.posts[0]!.id}`, { body: 'Changed my mind' });
    await s.gm.api.delete(`${s.url}/posts/${reply.id}`);
    await s.follow(s.reader.api, thread.thread.id, true);
    await flushDiscordPosts();
    expect(postsTo(s.hookUrl)).toHaveLength(2);
  });

  it('never posts a GMs-only thread or a reply in one, even after it was open', async () => {
    const s = await withHook();
    const secret = await s.start(s.gm.api, {
      title: 'Betrayal plan',
      body: 'The duke betrays them in act two.',
      gmOnly: true,
    });
    await s.reply(s.coGm.api, secret.thread.id, 'The duke has a second secret.');
    await flushDiscordPosts();
    expect(postsTo(s.hookUrl)).toEqual([]);
    // An open thread that is later closed to the GMs stops being posted.
    const open = await s.start(s.gm.api, { title: 'Open at first' });
    await flushDiscordPosts();
    expect(postsTo(s.hookUrl)).toHaveLength(1);
    await s.gm.api.patch(`${s.url}/threads/${open.thread.id}`, { gmOnly: true });
    await s.reply(s.gm.api, open.thread.id, 'Now only for GMs: the duke is a spy.');
    await flushDiscordPosts();
    expect(postsTo(s.hookUrl)).toHaveLength(1);
    for (const post of postsTo(s.hookUrl)) {
      expect(textOf(post)).not.toContain('duke');
      expect(textOf(post)).not.toContain('Betrayal');
    }
  });

  it('only posts to channels that asked for the party board and are on', async () => {
    const quiet = await withHook(['roll_shared']);
    await quiet.start(quiet.gm.api);
    const off = await withHook(['board_posted'], false);
    await off.start(off.gm.api);
    await flushDiscordPosts();
    expect(postsTo(quiet.hookUrl)).toEqual([]);
    expect(postsTo(off.hookUrl)).toEqual([]);
    // The event can be switched on and off on an existing channel.
    const patched = await quiet.gm.api.patch(`${quiet.gm.w}/webhooks/${quiet.hook.id}`, {
      events: ['roll_shared', 'board_posted'],
    });
    expect(patched.json<WorldWebhook>().events).toEqual(['roll_shared', 'board_posted']);
    await quiet.start(quiet.gm.api);
    await flushDiscordPosts();
    expect(postsTo(quiet.hookUrl)).toHaveLength(1);
  });

  it('names an entry link only if players can open it, and shows no hidden name anywhere', async () => {
    const s = await withHook();
    const thread = await s.start(s.gm.api, {
      title: 'About the court',
      body: `The traitor is ${boardEntryToken(s.hidden.id)} and the friend is ${boardEntryToken(s.known.id)}.`,
    });
    await s.reply(
      s.gm.api,
      thread.thread.id,
      `Also look at ${boardEntryToken(s.hidden.id)} again.`,
    );
    await flushDiscordPosts();
    const posts = postsTo(s.hookUrl);
    expect(posts).toHaveLength(2);
    for (const post of posts) {
      expect(textOf(post)).not.toContain('Secret Duke');
      expect(textOf(post)).not.toContain(s.hidden.id);
    }
    const description = posts[0]!.message.embeds![0]!.description!;
    expect(description).toContain('an entry');
    expect(description).not.toContain('you cannot open');
    expect(description).toContain('Known Face');
    // Hiding the known entry afterwards hides its name in what is posted next.
    await s.gm.api.patch(`${s.gm.w}/entities/${s.known.id}`, { visibility: 'gm' });
    await s.reply(s.gm.api, thread.thread.id, `And ${boardEntryToken(s.known.id)} too.`);
    await flushDiscordPosts();
    const latest = postsTo(s.hookUrl)[2]!;
    expect(textOf(latest)).not.toContain('Known Face');
  });

  it('names the character only when players can see that entry, and keeps links and pings inert', async () => {
    const s = await withHook();
    const playerId = await idOf(s.player);
    await s.start(s.gm.api, {
      title: 'In character',
      body: `[click here](http://evil.example) @everyone ${mention(playerId, 'x')}`,
      asCharacterId: s.known.id,
    });
    await s.start(s.gm.api, {
      title: 'As the duke',
      body: 'Greetings.',
      asCharacterId: s.hidden.id,
    });
    await flushDiscordPosts();
    const [asKnown, asHidden] = postsTo(s.hookUrl);
    const known = asKnown!.message.embeds![0]!.description!;
    expect(known).toContain('Known Face (played by Test User)');
    expect(known).not.toContain('](http://evil.example)');
    expect(known).toContain('\\[click here\\]\\(http://evil.example\\)');
    expect(known).toContain('@player member');
    expect(asKnown!.message.allowed_mentions).toEqual({ parse: [] });
    expect(textOf(asHidden!)).not.toContain('Secret Duke');
    expect(asHidden!.message.embeds![0]!.description).toContain('Test User');
  });

  it('is part of the webhook settings only the GMs can change', async () => {
    const s = await withHook(['board_posted']);
    expect(s.hook.events).toEqual(['board_posted']);
    const res = await s.player.api.patch(`${s.gm.w}/webhooks/${s.hook.id}`, { events: [] });
    expect(res.statusCode).toBe(403);
  });
});
