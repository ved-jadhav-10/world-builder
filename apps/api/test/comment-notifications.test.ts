import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  commentMentionToken,
  makeAnchor,
  anchorText,
  type Comment,
  type Entity,
  type InboxThread,
  type ManuscriptNode,
  type MentionablePerson,
  type NotificationPage,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { notifications, user } from '../src/db/schema';
import { WORLD_EVENT_TYPES } from '../src/lib/world-events';
import { joinWorld, signUpWithWorld, type TestApp } from './helpers';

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

const rowsIn = (worldId: string) =>
  db.select().from(notifications).where(eq(notifications.worldId, worldId));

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
  const lines = () => [...text.matchAll(/^data: (.*)$/gm)].map((m) => m[1]!);
  const waitFor = async (check: () => boolean, ms = 4000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error(`Timed out. Stream so far: ${JSON.stringify(text)}`);
      await sleep(15);
    }
  };
  await waitFor(() => text.includes(': connected'));
  return {
    text: () => text,
    lines,
    types: () => lines().map((l) => (JSON.parse(l) as { type: string }).type),
    waitFor,
    close: () => abort.abort(),
  };
}

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w, typeId, world } = ctx;
  const entry = async (name: string, visibility = 'reader') =>
    (
      await api.post(`${w}/entities`, { typeId: typeId('character'), name, visibility })
    ).json<Entity>();
  const book = (
    await api.post(`${w}/manuscript/nodes`, { kind: 'book', title: 'Book' })
  ).json<ManuscriptNode>();
  const chapter = (
    await api.post(`${w}/manuscript/nodes`, { kind: 'chapter', title: 'Ch', parentId: book.id })
  ).json<ManuscriptNode>();
  const scene = async (title: string) =>
    (
      await api.post(`${w}/manuscript/nodes`, { kind: 'scene', title, parentId: chapter.id })
    ).json<ManuscriptNode>();
  const commenter = await joinWorld(app, world.id, 'commenter');
  const commenter2 = await joinWorld(app, world.id, 'commenter');
  const coGm = await joinWorld(app, world.id, 'editor');
  const player = await joinWorld(app, world.id, 'player');
  const reader = await joinWorld(app, world.id, 'reader');
  const ids = {
    gm: await idOf(ctx),
    commenter: await idOf(commenter),
    commenter2: await idOf(commenter2),
    coGm: await idOf(coGm),
    player: await idOf(player),
    reader: await idOf(reader),
  };
  const say = async (
    client: Member['api'],
    path: string,
    body: string,
    extra: object = {},
    expected = 201,
  ) => {
    const res = await client.post(`${w}/${path}/comments`, { body, ...extra });
    expect(res.statusCode, res.body).toBe(expected);
    return res.json<Comment>();
  };
  const inbox = async (client: Member['api'], query = '') =>
    (await client.get(`${w}/notifications${query}`)).json<NotificationPage>();
  const unread = async (client: Member['api']) =>
    (await client.get(`${w}/notifications/unread-count`)).json<{ count: number }>().count;
  const mention = (id: string, name: string) => commentMentionToken(id, name);
  return {
    ...ctx,
    entry,
    scene,
    commenter,
    commenter2,
    coGm,
    player,
    reader,
    ids,
    say,
    inbox,
    unread,
    mention,
  };
}

describe('notifications: who is told', () => {
  it('tells the starter and earlier repliers of a thread, never the writer', async () => {
    const { api, commenter, commenter2, coGm, entry, say, inbox, unread, ids } = await setup();
    const mira = await entry('Mira');
    const root = await say(commenter.api, `entities/${mira.id}`, 'Is she too cold here?');
    // A new thread tells nobody: there is no one in it yet.
    expect(await unread(api)).toBe(0);
    expect(await unread(commenter.api)).toBe(0);

    await say(api, `entities/${mira.id}`, 'Maybe a little.', { parentId: root.id });
    expect(await unread(commenter.api)).toBe(1);
    expect(await unread(api)).toBe(0); // the writer is not told of their own reply

    await say(commenter2.api, `entities/${mira.id}`, 'I agree.', { parentId: root.id });
    // The starter, and the GM who replied earlier, are both in the thread now.
    expect(await unread(commenter.api)).toBe(2);
    expect(await unread(api)).toBe(1);
    expect(await unread(commenter2.api)).toBe(0);
    expect(await unread(coGm.api)).toBe(0); // never took part

    const page = await inbox(commenter.api);
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toMatchObject({
      kind: 'reply',
      threadId: root.id,
      excerpt: 'I agree.',
      subject: { kind: 'entity', id: mira.id, title: 'Mira' },
      readAt: null,
    });
    expect(page.items[0]!.actor).toMatchObject({ id: ids.commenter2 });
  });

  it('tells a person who is both mentioned and in the thread once, as a mention', async () => {
    const { api, commenter, entry, say, inbox, unread, ids, mention } = await setup();
    const mira = await entry('Mira');
    const root = await say(commenter.api, `entities/${mira.id}`, 'Thoughts?');
    await say(api, `entities/${mira.id}`, `Thanks ${mention(ids.commenter, 'x')}`, {
      parentId: root.id,
    });
    expect(await unread(commenter.api)).toBe(1);
    expect((await inbox(commenter.api)).items[0]!.kind).toBe('mention');
  });

  it('never tells someone of their own mention of themselves', async () => {
    const { api, entry, say, unread, ids, mention } = await setup();
    const mira = await entry('Mira');
    const c = await say(api, `entities/${mira.id}`, `Note to ${mention(ids.gm, 'me')}`);
    expect(c.body).toContain(`(user:${ids.gm})`);
    expect(await unread(api)).toBe(0);
  });

  it('tells people mentioned in a comment on a scene, on the GM side only', async () => {
    const { api, coGm, commenter, scene, say, unread, ids, mention } = await setup();
    const s = await scene('Opening');
    await say(
      api,
      `manuscript/scenes/${s.id}`,
      `${mention(ids.coGm, 'x')} ${mention(ids.commenter, 'y')}`,
    );
    expect(await unread(coGm.api)).toBe(1);
    // A commenter cannot see scenes, so the mention is plain words and tells them nothing.
    expect(await unread(commenter.api)).toBe(0);
  });
});

describe('mentions are checked on the server', () => {
  it('keeps real, eligible people as mentions with their own name, and defuses the rest', async () => {
    const { api, w, commenter, entry, say, unread, ids, player, reader } = await setup();
    const mira = await entry('Mira');
    const c = await say(
      api,
      `entities/${mira.id}`,
      [
        `@[Fake Name](user:${ids.commenter})`,
        `@[Pat](user:${ids.player})`,
        `@[Rae](user:${ids.reader})`,
        '@[Nobody](user:not-a-user)',
        '@[Stranger](user:' + 'x'.repeat(40) + ')',
      ].join(' '),
    );
    expect(c.body).toContain(`@[commenter member](user:${ids.commenter})`);
    expect(c.body).not.toContain('Fake Name');
    // Players and readers do not take part in comments, so they stay plain words.
    expect(c.body).toContain('@Pat');
    expect(c.body).toContain('@Rae');
    expect(c.body).toContain('@Nobody');
    expect(c.body).not.toContain(`user:${ids.player}`);
    expect(c.body).not.toContain(`user:${ids.reader}`);
    expect(c.body).not.toContain('user:not-a-user');
    expect(await unread(commenter.api)).toBe(1);
    expect(await unread(player.api)).toBe(0);
    expect(await unread(reader.api)).toBe(0);
    // And the stored body is what the list returns.
    const list = (await api.get(`${w}/entities/${mira.id}/comments`)).json<Comment[]>();
    expect(list[0]!.body).toBe(c.body);
  });

  it('ignores someone from another world', async () => {
    const { api, entry, say } = await setup();
    const other = await signUpWithWorld(app);
    const outsider = await idOf(other);
    const mira = await entry('Mira');
    const c = await say(api, `entities/${mira.id}`, `Hello @[Outsider](user:${outsider})`);
    expect(c.body).toBe('Hello @Outsider');
    expect((await other.api.get(`${other.w}/notifications/unread-count`)).json()).toEqual({
      count: 0,
    });
  });

  it('does not mention people who cannot see a GM-only or hidden entry', async () => {
    const { api, coGm, commenter, entry, say, unread, ids, mention } = await setup();
    for (const visibility of ['gm', 'hidden', 'player']) {
      const secret = await entry(`Secret ${visibility}`, visibility);
      const c = await say(
        api,
        `entities/${secret.id}`,
        `${mention(ids.commenter, 'c')} ${mention(ids.coGm, 'g')}`,
      );
      expect(c.body, visibility).toContain('@c ');
      expect(c.body, visibility).not.toContain(`user:${ids.commenter}`);
      // A co-GM sees everything the owner does.
      expect(c.body, visibility).toContain(`user:${ids.coGm}`);
    }
    expect(await unread(commenter.api)).toBe(0);
    expect(await unread(coGm.api)).toBe(3);
  });

  it('lists only people who can be mentioned, with names and ids and nothing else', async () => {
    const { api, w, commenter, entry, player, reader, ids } = await setup();
    const open = await entry('Open');
    const secret = await entry('Secret', 'gm');
    const names = async (client: Member['api'], id: string) =>
      (await client.get(`${w}/entities/${id}/comment-people`)).json<MentionablePerson[]>();

    const forOpen = await names(api, open.id);
    expect(forOpen.map((p) => p.id).sort()).toEqual(
      [ids.gm, ids.commenter, ids.commenter2, ids.coGm].sort(),
    );
    for (const person of forOpen) expect(Object.keys(person).sort()).toEqual(['id', 'name']);

    const forSecret = await names(api, secret.id);
    expect(forSecret.map((p) => p.id).sort()).toEqual([ids.gm, ids.coGm].sort());
    // A commenter cannot see the secret entry at all, so cannot ask who is on it.
    expect((await commenter.api.get(`${w}/entities/${secret.id}/comment-people`)).statusCode).toBe(
      404,
    );
    // Players and readers do not take part.
    expect((await player.api.get(`${w}/entities/${open.id}/comment-people`)).statusCode).toBe(403);
    expect((await reader.api.get(`${w}/entities/${open.id}/comment-people`)).statusCode).toBe(403);
  });

  it('never returns an email address anywhere', async () => {
    const { api, w, commenter, entry, say, inbox, email, ids, mention } = await setup();
    const mira = await entry('Mira');
    await say(api, `entities/${mira.id}`, `Hi ${mention(ids.commenter, 'c')}`);
    const dump = JSON.stringify([
      (await api.get(`${w}/entities/${mira.id}/comment-people`)).json(),
      (await api.get(`${w}/entities/${mira.id}/comments`)).json(),
      await inbox(commenter.api),
    ]);
    expect(dump).not.toMatch(/@test\.local/);
    expect(dump).not.toContain(email);
    expect(dump).not.toContain(commenter.email);
  });
});

describe('notifications: audience at write time and read time', () => {
  it('does not tell a commenter about a thread on an entry they cannot see', async () => {
    const { api, entry, say, unread, commenter, ids, mention } = await setup();
    const mira = await entry('Mira', 'gm');
    const root = await say(api, `entities/${mira.id}`, 'Private note');
    await say(api, `entities/${mira.id}`, 'More', { parentId: root.id });
    await say(api, `entities/${mira.id}`, `Hey ${mention(ids.commenter, 'c')}`);
    expect(await unread(commenter.api)).toBe(0);
  });

  it('hides a notification when the entry later becomes GM-only, and shows it again when it is shared', async () => {
    const { api, w, commenter, entry, say, inbox, unread, ids, mention } = await setup();
    const mira = await entry('Mira');
    await say(api, `entities/${mira.id}`, `Hi ${mention(ids.commenter, 'c')}`);
    expect(await unread(commenter.api)).toBe(1);

    await api.patch(`${w}/entities/${mira.id}`, { visibility: 'gm' });
    expect(await unread(commenter.api)).toBe(0);
    const hidden = await inbox(commenter.api);
    expect(hidden.items).toEqual([]);
    expect(JSON.stringify(hidden)).not.toContain('Mira');

    await api.patch(`${w}/entities/${mira.id}`, { visibility: 'reader' });
    expect(await unread(commenter.api)).toBe(1);
  });

  it('hides notifications about an entry in the Trash', async () => {
    const { api, w, commenter, entry, say, unread, ids, mention } = await setup();
    const mira = await entry('Mira');
    await say(api, `entities/${mira.id}`, `Hi ${mention(ids.commenter, 'c')}`);
    await api.delete(`${w}/entities/${mira.id}`);
    expect(await unread(commenter.api)).toBe(0);
  });

  it('stops telling someone who is no longer a commenter', async () => {
    const { api, w, commenter, entry, say, inbox, unread, ids, mention } = await setup();
    const mira = await entry('Mira');
    await say(api, `entities/${mira.id}`, `Hi ${mention(ids.commenter, 'c')}`);
    expect(await unread(commenter.api)).toBe(1);
    const res = await api.patch(`${w}/members/${ids.commenter}`, { role: 'player' });
    expect(res.statusCode, res.body).toBe(204);
    expect(await unread(commenter.api)).toBe(0);
    expect((await inbox(commenter.api)).items).toEqual([]);
  });

  it('keeps a co-GM able to read notifications about a GM-only entry, but not a commenter', async () => {
    const { api, coGm, commenter, entry, say, inbox, ids, mention } = await setup();
    const secret = await entry('Secret', 'gm');
    await say(api, `entities/${secret.id}`, `Look ${mention(ids.coGm, 'g')}`);
    expect((await inbox(coGm.api)).items).toHaveLength(1);
    expect((await inbox(commenter.api)).items).toHaveLength(0);
  });

  it('gives players and readers an empty list, and a signed-out caller nothing', async () => {
    const { api, w, player, reader, entry, say, inbox, ids, mention } = await setup();
    const mira = await entry('Mira');
    await say(api, `entities/${mira.id}`, `Hi ${mention(ids.player, 'p')}`);
    expect(await inbox(player.api)).toEqual({ items: [], nextCursor: null });
    expect(await inbox(reader.api)).toEqual({ items: [], nextCursor: null });
    const signedOut = await app.inject({ method: 'GET', url: `/api${w}/notifications` });
    expect(signedOut.statusCode).toBe(401);
  });

  it('is members only, and kept apart by world', async () => {
    const { api, w, entry, say, commenter, ids, mention } = await setup();
    const mira = await entry('Mira');
    await say(api, `entities/${mira.id}`, `Hi ${mention(ids.commenter, 'c')}`);
    const other = await signUpWithWorld(app);
    // Not a member of this world: 404, like the other world routes.
    expect((await other.api.get(`${w}/notifications`)).statusCode).toBe(404);
    expect((await other.api.get(`${w}/notifications/unread-count`)).statusCode).toBe(404);
    // The commenter has nothing in the other world.
    expect((await commenter.api.get(`${other.w}/notifications`)).statusCode).toBe(404);
  });
});

describe('notifications: editing and deleting comments', () => {
  it('tells only the people an edit newly mentions', async () => {
    const { api, w, commenter, commenter2, entry, say, inbox, unread, ids, mention } =
      await setup();
    const mira = await entry('Mira');
    const c = await say(api, `entities/${mira.id}`, `Hi ${mention(ids.commenter, 'c')}`);
    expect(await unread(commenter.api)).toBe(1);
    await commenter.api.post(`${w}/notifications/read-all`);
    expect(await unread(commenter.api)).toBe(0);

    const res = await api.patch(`${w}/comments/${c.id}`, {
      body: `Hi ${mention(ids.commenter, 'c')} and ${mention(ids.commenter2, 'd')}`,
    });
    expect(res.statusCode, res.body).toBe(200);
    // The first person already knew: still read. The new one is told.
    expect(await unread(commenter.api)).toBe(0);
    expect(await unread(commenter2.api)).toBe(1);
    expect((await inbox(commenter.api)).items).toHaveLength(1);
  });

  it('turns an answered thread member into a mention when an edit mentions them', async () => {
    const { api, w, commenter, entry, say, inbox, unread, ids, mention } = await setup();
    const mira = await entry('Mira');
    const root = await say(commenter.api, `entities/${mira.id}`, 'Question');
    const reply = await say(api, `entities/${mira.id}`, 'Answer', { parentId: root.id });
    await commenter.api.post(`${w}/notifications/read-all`);
    await api.patch(`${w}/comments/${reply.id}`, {
      body: `Answer, ${mention(ids.commenter, 'c')}`,
    });
    expect(await unread(commenter.api)).toBe(1);
    expect((await inbox(commenter.api)).items[0]!.kind).toBe('mention');
  });

  it('does not tell anyone when an edit adds a mention of someone who cannot see the entry', async () => {
    const { api, w, commenter, entry, say, unread, ids, mention } = await setup();
    const mira = await entry('Mira', 'gm');
    const c = await say(api, `entities/${mira.id}`, 'Note');
    const res = await api.patch(`${w}/comments/${c.id}`, {
      body: `Note ${mention(ids.commenter, 'c')}`,
    });
    expect(res.json<Comment>().body).toBe('Note @c');
    expect(await unread(commenter.api)).toBe(0);
  });

  it('removes the notifications when a comment, or a thread, is deleted', async () => {
    const { api, w, world, commenter, entry, say, unread, ids, mention } = await setup();
    const mira = await entry('Mira');
    const c = await say(api, `entities/${mira.id}`, `Hi ${mention(ids.commenter, 'c')}`);
    expect(await unread(commenter.api)).toBe(1);
    expect((await api.delete(`${w}/comments/${c.id}`)).statusCode).toBe(204);
    expect(await unread(commenter.api)).toBe(0);
    expect(await rowsIn(world.id)).toEqual([]);

    // A reply goes with its thread.
    const root = await say(commenter.api, `entities/${mira.id}`, 'Start');
    await say(api, `entities/${mira.id}`, 'Reply', { parentId: root.id });
    expect(await unread(commenter.api)).toBe(1);
    await api.delete(`${w}/comments/${root.id}`);
    expect(await rowsIn(world.id)).toEqual([]);
  });

  it('removes them when the person they were for leaves', async () => {
    const { api, world, commenter, entry, say, ids, mention } = await setup();
    const mira = await entry('Mira');
    await say(api, `entities/${mira.id}`, `Hi ${mention(ids.commenter, 'c')}`);
    expect(await rowsIn(world.id)).toHaveLength(1);
    await db.delete(user).where(eq(user.email, commenter.email));
    expect(await rowsIn(world.id)).toEqual([]);
  });

  it('keeps the notification but drops the name when the writer leaves', async () => {
    const { api, w, commenter, entry, say, inbox, ids, mention } = await setup();
    const mira = await entry('Mira');
    await say(commenter.api, `entities/${mira.id}`, `Hi ${mention(ids.gm, 'g')}`);
    await db.delete(user).where(eq(user.email, commenter.email));
    const page = (await api.get(`${w}/notifications`)).json<NotificationPage>();
    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.actor).toBeNull();
    void inbox;
  });
});

describe('notifications: reading, paging and marking read', () => {
  it('lists newest first in pages and marks one or all as read', async () => {
    const { api, w, commenter, entry, say, inbox, unread, ids, mention } = await setup();
    const mira = await entry('Mira');
    for (let i = 1; i <= 5; i++) {
      await say(api, `entities/${mira.id}`, `Ping ${i} ${mention(ids.commenter, 'c')}`);
    }
    expect(await unread(commenter.api)).toBe(5);

    const first = await inbox(commenter.api, '?limit=2');
    expect(first.items.map((n) => n.excerpt)).toEqual([
      'Ping 5 @commenter member',
      'Ping 4 @commenter member',
    ]);
    expect(first.nextCursor).toBeTruthy();
    const second = await inbox(
      commenter.api,
      `?limit=2&before=${encodeURIComponent(first.nextCursor!)}`,
    );
    expect(second.items.map((n) => n.excerpt)).toEqual([
      'Ping 3 @commenter member',
      'Ping 2 @commenter member',
    ]);
    const third = await inbox(
      commenter.api,
      `?limit=2&before=${encodeURIComponent(second.nextCursor!)}`,
    );
    expect(third.items.map((n) => n.excerpt)).toEqual(['Ping 1 @commenter member']);
    expect(third.nextCursor).toBeNull();

    const one = first.items[0]!;
    expect((await commenter.api.post(`${w}/notifications/${one.id}/read`)).statusCode).toBe(204);
    expect(await unread(commenter.api)).toBe(4);
    const after = await inbox(commenter.api, '?limit=2');
    expect(after.items[0]!.readAt).toBeTruthy();
    expect(after.items[1]!.readAt).toBeNull();

    expect((await commenter.api.post(`${w}/notifications/read-all`)).statusCode).toBe(204);
    expect(await unread(commenter.api)).toBe(0);
  });

  it('refuses a bad page marker', async () => {
    const { commenter, w } = await setup();
    expect((await commenter.api.get(`${w}/notifications?before=nonsense`)).statusCode).toBe(400);
  });

  it('only lets people mark their own as read', async () => {
    const { api, w, commenter, commenter2, entry, say, inbox, unread, ids, mention } =
      await setup();
    const mira = await entry('Mira');
    await say(api, `entities/${mira.id}`, `Hi ${mention(ids.commenter, 'c')}`);
    const mine = (await inbox(commenter.api)).items[0]!;
    // Somebody else's notification looks like it does not exist.
    expect((await commenter2.api.post(`${w}/notifications/${mine.id}/read`)).statusCode).toBe(404);
    expect((await api.post(`${w}/notifications/${mine.id}/read`)).statusCode).toBe(404);
    expect(await unread(commenter.api)).toBe(1);
    // Marking all read for someone else changes nothing for this person.
    await commenter2.api.post(`${w}/notifications/read-all`);
    await api.post(`${w}/notifications/read-all`);
    expect(await unread(commenter.api)).toBe(1);
    // An unknown id is a 404 too.
    expect(
      (await commenter.api.post(`${w}/notifications/00000000-0000-4000-8000-000000000000/read`))
        .statusCode,
    ).toBe(404);
  });

  it('puts a scene notification and its link target in the list', async () => {
    const { api, coGm, scene, say, inbox, ids, mention } = await setup();
    const s = await scene('Opening');
    const c = await say(api, `manuscript/scenes/${s.id}`, `Fix this ${mention(ids.coGm, 'g')}`);
    const [item] = (await inbox(coGm.api)).items;
    expect(item).toMatchObject({
      commentId: c.id,
      threadId: c.id,
      subject: { kind: 'scene', id: s.id, title: 'Opening' },
    });
  });
});

describe('notifications: live hints go only to the people told', () => {
  it('sends a notifications hint to the recipient and to nobody else', async () => {
    const { api, cookie, world, commenter, commenter2, player, entry, say, ids, mention } =
      await setup();
    const mira = await entry('Mira');
    const target = await openStream(world.id, commenter.cookie);
    const bystander = await openStream(world.id, commenter2.cookie);
    const writer = await openStream(world.id, cookie);
    const watcher = await openStream(world.id, player.cookie);
    try {
      await say(api, `entities/${mira.id}`, `Hi ${mention(ids.commenter, 'c')}`);
      await target.waitFor(() => target.types().includes('notifications'));
      // The hint is a type and nothing else.
      expect(target.lines().filter((l) => l.includes('notifications'))).toEqual([
        JSON.stringify({ type: 'notifications' }),
      ]);
      await sleep(150);
      for (const other of [bystander, writer, watcher]) {
        expect(other.types()).not.toContain('notifications');
        expect(other.text()).not.toContain(ids.commenter);
      }
    } finally {
      target.close();
      bystander.close();
      writer.close();
      watcher.close();
    }
  });

  it('sends nothing when nobody is told, and marking read is not announced', async () => {
    const { api, w, cookie, world, commenter, commenter2, entry, say, ids, mention } =
      await setup();
    const mira = await entry('Mira');
    const stream = await openStream(world.id, commenter2.cookie);
    try {
      // A new thread with no mention tells nobody.
      await say(commenter.api, `entities/${mira.id}`, 'Just a thought');
      await say(api, `entities/${mira.id}`, `Hi ${mention(ids.commenter, 'c')}`);
      await commenter.api.post(`${w}/notifications/read-all`);
      await sleep(2300);
      expect(stream.types()).not.toContain('notifications');
      const quiet = stream.types().length;
      await commenter.api.post(`${w}/notifications/read-all`);
      await sleep(2300);
      // Marking read changes nothing in the world, so no activity hint went out either.
      expect(stream.types().length).toBe(quiet);
    } finally {
      stream.close();
    }
    void cookie;
  });

  it('knows the notifications hint as a world event type', () => {
    expect(WORLD_EVENT_TYPES).toContain('notifications');
  });
});

describe('comments on a passage', () => {
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const doc = (...blocks: unknown[]) => ({ type: 'doc', content: blocks });
  const secret = (text: string) => ({ type: 'secretBlock', content: [para(text)] });

  const withBody = async (
    ctx: Awaited<ReturnType<typeof setup>>,
    name: string,
    body: unknown,
    visibility = 'reader',
  ) => {
    const made = await ctx.entry(name, visibility);
    const res = await ctx.api.patch(`${ctx.w}/entities/${made.id}`, { body });
    expect(res.statusCode, res.body).toBe(200);
    return made;
  };

  it('stores a quote and anchor on the thread and returns them', async () => {
    const ctx = await setup();
    const { api, say } = ctx;
    const body = doc(para('The queen rode north at dawn.'), para('The king stayed.'));
    const mira = await withBody(ctx, 'Mira', body);
    const text = anchorText(body);
    const at = text.indexOf('rode north');
    const anchor = makeAnchor(text, at, at + 10);
    const c = await say(api, `entities/${mira.id}`, 'Which road?', { anchor });
    expect(c.anchor).toEqual(anchor);
    const list = (await api.get(`${ctx.w}/entities/${mira.id}/comments`)).json<Comment[]>();
    expect(list[0]!.anchor).toEqual(anchor);
    const threads = (await api.get(`${ctx.w}/comments`)).json<InboxThread[]>();
    expect(threads[0]!.comment.anchor?.quote).toBe('rode north');
  });

  it('keeps the quote after the passage is deleted from the article', async () => {
    const ctx = await setup();
    const body = doc(para('Keep this. Remove this bit. Keep that.'));
    const mira = await withBody(ctx, 'Mira', body);
    const text = anchorText(body);
    const at = text.indexOf('Remove this bit');
    await ctx.say(ctx.api, `entities/${mira.id}`, 'Cut?', {
      anchor: makeAnchor(text, at, at + 15),
    });
    await ctx.api.patch(`${ctx.w}/entities/${mira.id}`, {
      body: doc(para('Keep this. Keep that.')),
    });
    const list = (await ctx.api.get(`${ctx.w}/entities/${mira.id}/comments`)).json<Comment[]>();
    expect(list[0]!.anchor?.quote).toBe('Remove this bit');
  });

  it('never changes the article: no thread id is written into it', async () => {
    const ctx = await setup();
    const body = doc(para('Plain words here.'));
    const mira = await withBody(ctx, 'Mira', body);
    const text = anchorText(body);
    const c = await ctx.say(ctx.api, `entities/${mira.id}`, 'Hm', {
      anchor: makeAnchor(text, 0, 5),
    });
    const entity = (await ctx.api.get(`${ctx.w}/entities/${mira.id}`)).json<Entity>();
    expect(entity.body).toEqual(body);
    expect(JSON.stringify(entity)).not.toContain(c.id);
    const asReader = await ctx.reader.api.get(`${ctx.w}/entities/${mira.id}`);
    expect(asReader.body).not.toContain(c.id);
  });

  it('refuses an anchor on a reply, an empty quote, and one that is too long', async () => {
    const ctx = await setup();
    const mira = await ctx.entry('Mira');
    const root = await ctx.say(ctx.api, `entities/${mira.id}`, 'Start');
    const anchor = { quote: 'x', before: '', after: '', offset: 0 };
    await ctx.say(ctx.api, `entities/${mira.id}`, 'Reply', { parentId: root.id, anchor }, 400);
    await ctx.say(
      ctx.api,
      `entities/${mira.id}`,
      'Empty',
      { anchor: { ...anchor, quote: '' } },
      400,
    );
    await ctx.say(
      ctx.api,
      `entities/${mira.id}`,
      'Long',
      { anchor: { ...anchor, quote: 'x'.repeat(501) } },
      400,
    );
  });

  it('does not quote a secret passage to a commenter, nor let its words leak as context', async () => {
    const ctx = await setup();
    const { say, api, w, commenter } = ctx;
    const body = doc(
      para('Open words come first.'),
      secret('The duke is the traitor.'),
      para('Open words come last.'),
    );
    const mira = await withBody(ctx, 'Mira', body);
    const text = anchorText(body);
    const hidden = text.indexOf('The duke is the traitor.');
    const open = text.indexOf('come last');
    await say(api, `entities/${mira.id}`, 'Secret passage', {
      anchor: makeAnchor(text, hidden, hidden + 24),
    });
    await say(api, `entities/${mira.id}`, 'Open passage', {
      anchor: makeAnchor(text, open, open + 9),
    });

    const gmList = (await api.get(`${w}/entities/${mira.id}/comments`)).json<Comment[]>();
    expect(gmList[0]!.anchor?.quote).toBe('The duke is the traitor.');

    const res = await commenter.api.get(`${w}/entities/${mira.id}/comments`);
    const list = res.json<Comment[]>();
    // The quote is gone for the commenter; it reads as a removed passage.
    expect(list[0]!.anchor).toEqual({ quote: '', before: '', after: '', offset: 0 });
    expect(list[1]!.anchor?.quote).toBe('come last');
    // The surrounding words come from the text the commenter has, not the GM's.
    expect(list[1]!.anchor?.before).not.toContain('duke');
    expect(res.body).not.toContain('traitor');
    const inboxBody = (await commenter.api.get(`${w}/comments`)).body;
    expect(inboxBody).not.toContain('traitor');
    expect(inboxBody).not.toContain('duke');
  });

  it('shows a commenter the quote when the passage is in the open text', async () => {
    const ctx = await setup();
    const body = doc(para('Everybody can read this line.'));
    const mira = await withBody(ctx, 'Mira', body);
    const text = anchorText(body);
    await ctx.say(ctx.api, `entities/${mira.id}`, 'Nice', { anchor: makeAnchor(text, 10, 21) });
    const list = (await ctx.commenter.api.get(`${ctx.w}/entities/${mira.id}/comments`)).json<
      Comment[]
    >();
    expect(list[0]!.anchor?.quote).toBe(text.slice(10, 21));
  });

  it('keeps anchors on scenes for the GM side', async () => {
    const ctx = await setup();
    const s = await ctx.scene('Opening');
    const body = doc(para('She walked into the hall.'));
    await ctx.api.put(`${ctx.w}/manuscript/scenes/${s.id}/body`, { body });
    const text = anchorText(body);
    const c = await ctx.say(ctx.api, `manuscript/scenes/${s.id}`, 'Show, do not tell', {
      anchor: makeAnchor(text, 4, 10),
    });
    expect(c.anchor?.quote).toBe('walked');
    const list = (await ctx.coGm.api.get(`${ctx.w}/manuscript/scenes/${s.id}/comments`)).json<
      Comment[]
    >();
    expect(list[0]!.anchor?.quote).toBe('walked');
    expect(
      (await ctx.commenter.api.get(`${ctx.w}/manuscript/scenes/${s.id}/comments`)).statusCode,
    ).toBe(404);
  });
});
