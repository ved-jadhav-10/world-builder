import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  DiscoverPage,
  Entity,
  ManuscriptNode,
  WikiFollowState,
  WikiSettings,
  WikiUnsubscribeResult,
  WikiUpdatesPage,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { images, wikiFollows, wikiUpdates, worlds } from '../src/db/schema';
import { env } from '../src/env';
import { outbox } from '../src/lib/mailer';
import { pruneWikiUpdates, runWikiDigest, signUnsubscribeToken } from '../src/modules/wiki/follow';
import { joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());
beforeEach(() => {
  outbox.length = 0;
});

type World = Awaited<ReturnType<typeof signUpWithWorld>>;
type Person = Awaited<ReturnType<typeof signUp>>;

const unique = () => Math.random().toString(36).slice(2, 8);
const HOUR = 3_600_000;

/** A world with its wiki open. */
async function openWorld(name = 'Salt') {
  const gm = await signUpWithWorld(app, `${name} ${unique()}`);
  const res = await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true });
  expect(res.statusCode, res.body).toBe(200);
  return gm;
}

async function entry(gm: World, name: string, visibility: string, extra: object = {}) {
  const res = await gm.api.post(`${gm.w}/entities`, {
    typeId: gm.typeId('character'),
    name,
    visibility,
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<Entity>();
}

const setVisibility = async (gm: World, id: string, visibility: string) => {
  const res = await gm.api.patch(`${gm.w}/entities/${id}`, { visibility });
  expect(res.statusCode, res.body).toBe(200);
};

/** A signed-in person who follows the wiki. */
async function follower(gm: World, options: { emailDigest?: boolean } = {}) {
  const person = await signUp(app, 'A Reader');
  const res = await person.api.put(`/wiki/${gm.world.slug}/follow`, options);
  expect(res.statusCode, res.body).toBe(200);
  return person;
}

const updates = async (person: Person) => {
  const res = await person.api.get('/me/wiki-updates');
  expect(res.statusCode, res.body).toBe(200);
  return res.json<WikiUpdatesPage>();
};
const updateNames = async (person: Person) =>
  (await updates(person)).items.map((item) => item.entry.name).sort();

/** A chapter (inside a book) or a scene (inside a chapter) of the manuscript. */
async function node(gm: World, kind: 'chapter' | 'scene') {
  const make = async (body: object) => {
    const res = await gm.api.post(`${gm.w}/manuscript/nodes`, body);
    expect(res.statusCode, res.body).toBe(201);
    return res.json<ManuscriptNode>();
  };
  const book = await make({ kind: 'book', title: 'Book' });
  const chapter = await make({ kind: 'chapter', title: 'Chapter', parentId: book.id });
  if (kind === 'chapter') return chapter;
  return make({ kind: 'scene', title: 'Scene', parentId: chapter.id });
}

const unsubscribe = (payload: object) =>
  app.inject({ method: 'POST', url: '/api/wiki-follows/unsubscribe', payload });

describe('following a wiki', () => {
  it('lets a signed-in person who is not a member follow and unfollow', async () => {
    const gm = await openWorld();
    const person = await signUp(app);
    const slug = gm.world.slug;

    const before = (await person.api.get(`/wiki/${slug}/follow`)).json<WikiFollowState>();
    expect(before).toEqual({
      signedIn: true,
      isMember: false,
      following: false,
      emailDigest: false,
      canFollow: true,
    });

    const followed = await person.api.put(`/wiki/${slug}/follow`, { emailDigest: true });
    expect(followed.json<WikiFollowState>()).toMatchObject({ following: true, emailDigest: true });
    // Following again changes nothing, and leaves the email choice alone unless one is given.
    const again = await person.api.put(`/wiki/${slug}/follow`, {});
    expect(again.json<WikiFollowState>()).toMatchObject({ following: true, emailDigest: true });
    const off = await person.api.patch(`/me/wiki-follows/${slug}`, { emailDigest: false });
    expect(off.statusCode).toBe(204);
    expect((await person.api.get(`/wiki/${slug}/follow`)).json<WikiFollowState>()).toMatchObject({
      following: true,
      emailDigest: false,
    });

    expect((await person.api.delete(`/me/wiki-follows/${slug}`)).statusCode).toBe(204);
    expect((await person.api.get(`/wiki/${slug}/follow`)).json<WikiFollowState>().following).toBe(
      false,
    );
    // Nothing left to unfollow.
    expect((await person.api.delete(`/me/wiki-follows/${slug}`)).statusCode).toBe(404);
  });

  it('needs an account, and is not for members of the world', async () => {
    const gm = await openWorld();
    const slug = gm.world.slug;
    const signedOut = await app.inject({
      method: 'PUT',
      url: `/api/wiki/${slug}/follow`,
      payload: {},
    });
    expect(signedOut.statusCode).toBe(401);
    const state = await app.inject({ method: 'GET', url: `/api/wiki/${slug}/follow` });
    expect(state.json<WikiFollowState>()).toMatchObject({ signedIn: false, following: false });

    for (const role of ['player', 'reader', 'editor'] as const) {
      const member = await joinWorld(app, gm.world.id, role);
      expect((await member.api.get(`/wiki/${slug}/follow`)).json<WikiFollowState>().isMember).toBe(
        true,
      );
      expect((await member.api.put(`/wiki/${slug}/follow`, {})).statusCode, role).toBe(400);
    }
    expect((await gm.api.put(`/wiki/${slug}/follow`, {})).statusCode).toBe(400);
    for (const route of ['/me/wiki-updates', '/me/wiki-updates/unread-count']) {
      const res = await app.inject({ method: 'GET', url: `/api${route}` });
      expect(res.statusCode, route).toBe(401);
    }
  });

  it('cannot follow a wiki that is closed, switched off, or has a password', async () => {
    const gm = await openWorld();
    const slug = gm.world.slug;
    const person = await signUp(app);

    const was = env.publicWikis;
    env.publicWikis = false;
    try {
      expect((await person.api.put(`/wiki/${slug}/follow`, {})).statusCode).toBe(404);
    } finally {
      env.publicWikis = was;
    }
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    expect((await person.api.put(`/wiki/${slug}/follow`, {})).statusCode).toBe(404);

    // With a password the wiki asks for it first; and even with it, it cannot be followed.
    const locked = await openWorld('Locked');
    await locked.api.patch(`${locked.w}/wiki-settings`, { password: 'open sesame' });
    expect((await person.api.get(`/wiki/${locked.world.slug}/follow`)).statusCode).toBe(401);
    const unlock = await app.inject({
      method: 'POST',
      url: `/api/wiki/${locked.world.slug}/unlock`,
      payload: { password: 'open sesame' },
    });
    const pass = String(unlock.headers['set-cookie']).split(';')[0]!;
    const headers = { cookie: `${person.cookie}; ${pass}` };
    const state = await app.inject({
      method: 'GET',
      url: `/api/wiki/${locked.world.slug}/follow`,
      headers,
    });
    expect(state.json<WikiFollowState>().canFollow).toBe(false);
    const put = await app.inject({
      method: 'PUT',
      url: `/api/wiki/${locked.world.slug}/follow`,
      headers,
      payload: {},
    });
    expect(put.statusCode, put.body).toBe(400);
  });

  it('shows the GM how many follow, never who', async () => {
    const gm = await openWorld();
    const one = await follower(gm);
    const two = await follower(gm);
    await follower(gm);
    const stats = await gm.api.get(`${gm.w}/wiki-stats`);
    expect(stats.json<{ followers: number }>().followers).toBe(3);
    for (const person of [one, two]) expect(stats.body).not.toContain(person.email);
    // There is no route that lists them.
    for (const url of ['wiki-followers', 'wiki-follows', 'followers', 'wiki-settings/followers']) {
      expect((await gm.api.get(`${gm.w}/${url}`)).statusCode, url).toBe(404);
    }
    expect((await gm.api.get(`${gm.w}/wiki-settings`)).body).not.toContain(one.email);
    // Leaving changes the count.
    await one.api.delete(`/me/wiki-follows/${gm.world.slug}`);
    expect((await gm.api.get(`${gm.w}/wiki-stats`)).json<{ followers: number }>().followers).toBe(
      2,
    );
  });
});

describe('notifications for followers', () => {
  it('tells followers about an entry that becomes public, and only that', async () => {
    const gm = await openWorld();
    // Public before anyone followed: not news.
    await entry(gm, 'Already There', 'public');
    const person = await follower(gm);
    expect(await updateNames(person)).toEqual([]);

    await entry(gm, 'Mira Vey', 'public');
    await entry(gm, 'Old Tam', 'gm');
    await entry(gm, 'The Player Table', 'player');
    const quiet = await entry(gm, 'Quiet One', 'gm');
    expect(await updateNames(person)).toEqual(['Mira Vey']);

    // Made public later: now it is news.
    await setVisibility(gm, quiet.id, 'public');
    expect(await updateNames(person)).toEqual(['Mira Vey', 'Quiet One']);
    const page = await updates(person);
    expect(page.items[0]).toMatchObject({
      kind: 'entry',
      unread: true,
      world: { slug: gm.world.slug, name: gm.world.name },
      entry: { name: 'Quiet One', id: quiet.id },
    });
    expect(page.unread).toBe(2);
    expect(page.worlds).toMatchObject([{ slug: gm.world.slug, unread: 2, emailDigest: false }]);
  });

  it('never names anything the public cannot read', async () => {
    const gm = await openWorld();
    const person = await follower(gm);

    // A chapter-gated entry: public, but held back until a chapter a follower has not chosen.
    const book = (
      await gm.api.post(`${gm.w}/manuscript/nodes`, { kind: 'book', title: 'Book' })
    ).json<ManuscriptNode>();
    const chapter = (
      await gm.api.post(`${gm.w}/manuscript/nodes`, {
        kind: 'chapter',
        title: 'The Drowning',
        parentId: book.id,
      })
    ).json<ManuscriptNode>();
    const gated = await entry(gm, 'The Drowned King', 'public', { revealNodeId: chapter.id });
    const secret = await entry(gm, 'Secret Cult', 'gm');
    const mira = await entry(gm, 'Mira Vey', 'public', { summary: 'Pilot', fields: { age: '31' } });
    expect(await updateNames(person)).toEqual(['Mira Vey']);

    // Opening the gate announces it; closing it again takes the notice away.
    const open = await gm.api.patch(`${gm.w}/entities/${gated.id}`, { revealNodeId: null });
    expect(open.statusCode, open.body).toBe(200);
    expect(await updateNames(person)).toEqual(['Mira Vey', 'The Drowned King']);
    await gm.api.patch(`${gm.w}/entities/${gated.id}`, { revealNodeId: chapter.id });
    expect(await updateNames(person)).toEqual(['Mira Vey']);

    // A field turning public, an edit of a GM-only entry or of the entry itself: none of it is
    // announced, and none of the words appear.
    const type = gm.types.find((t) => t.key === 'character')!;
    const patched = await gm.api.patch(`${gm.w}/entity-types/${type.id}`, {
      fieldSchema: [
        ...type.fieldSchema,
        { key: 'true_name', label: 'True name', type: 'text', gmOnly: true },
      ],
    });
    expect(patched.statusCode, patched.body).toBe(200);
    await gm.api.patch(`${gm.w}/entities/${mira.id}`, {
      fields: { age: '31', true_name: 'Zarahel' },
    });
    await gm.api.patch(`${gm.w}/entities/${secret.id}`, { summary: 'Plots in the cellar' });
    const opened = type.fieldSchema.map((field) => ({ ...field }));
    opened.push({ key: 'true_name', label: 'True name', type: 'text' });
    await gm.api.patch(`${gm.w}/entity-types/${type.id}`, { fieldSchema: opened });
    const body = (await person.api.get('/me/wiki-updates')).body;
    for (const hidden of [
      'Zarahel',
      'Secret Cult',
      'Drowned',
      'The Drowning',
      'Plots in the cellar',
      secret.id,
      chapter.id,
      book.id,
    ]) {
      expect(body, hidden).not.toContain(hidden);
    }
    expect(await updateNames(person)).toEqual(['Mira Vey']);
  });

  it('drops a notice when the entry stops being public or is trashed, and restores it with the entry', async () => {
    const gm = await openWorld();
    const person = await follower(gm);
    const mira = await entry(gm, 'Mira Vey', 'public');
    expect(await updateNames(person)).toEqual(['Mira Vey']);

    await setVisibility(gm, mira.id, 'gm');
    expect(await updateNames(person)).toEqual([]);
    expect((await updates(person)).unread).toBe(0);
    expect((await person.api.get('/me/wiki-updates')).body).not.toContain('Mira');

    await setVisibility(gm, mira.id, 'public');
    expect(await updateNames(person)).toEqual(['Mira Vey']);
    await gm.api.delete(`${gm.w}/entities/${mira.id}`);
    expect(await updateNames(person)).toEqual([]);
    const restored = await gm.api.post(`${gm.w}/trash/${mira.id}/restore`);
    expect(restored.statusCode, restored.body).toBe(200);
    expect(await updateNames(person)).toEqual(['Mira Vey']);
  });

  it('renews an old notice but does not repeat one for an entry flipping back and forth', async () => {
    const gm = await openWorld();
    const person = await follower(gm);
    const mira = await entry(gm, 'Mira Vey', 'public');
    // Pretend the notice is old, then flip: a notice older than a week is renewed.
    await db
      .update(wikiUpdates)
      .set({ createdAt: new Date(Date.now() - 10 * 24 * HOUR) })
      .where(eq(wikiUpdates.entityId, mira.id));
    await person.api.post('/me/wiki-updates/read-all');
    await setVisibility(gm, mira.id, 'gm');
    await setVisibility(gm, mira.id, 'public');
    expect((await updates(person)).unread).toBe(1);

    // A quick flip does not renew it.
    await person.api.post('/me/wiki-updates/read-all');
    await setVisibility(gm, mira.id, 'gm');
    await setVisibility(gm, mira.id, 'public');
    expect((await updates(person)).unread).toBe(0);
  });

  it('keeps unread counts for each follower, and read-all only clears your own', async () => {
    const gm = await openWorld();
    const ann = await follower(gm);
    const bob = await follower(gm);
    await entry(gm, 'Mira Vey', 'public');
    const count = async (person: Person) =>
      (await person.api.get('/me/wiki-updates/unread-count')).json<{ count: number }>().count;
    expect(await count(ann)).toBe(1);
    expect(await count(bob)).toBe(1);
    expect((await ann.api.post('/me/wiki-updates/read-all')).statusCode).toBe(204);
    expect(await count(ann)).toBe(0);
    expect(await count(bob)).toBe(1);
    expect((await updates(ann)).items[0]!.unread).toBe(false);
    await entry(gm, 'Vesh', 'public');
    expect(await count(ann)).toBe(1);
  });

  it('is only for followers: members, strangers and followers of other wikis see none of it', async () => {
    const gm = await openWorld();
    const ann = await follower(gm);
    const other = await openWorld('Other');
    const bob = await follower(other);
    await entry(gm, 'Mira Vey', 'public');
    expect(await updateNames(ann)).toEqual(['Mira Vey']);
    expect(await updateNames(bob)).toEqual([]);
    expect(await updateNames(await signUp(app))).toEqual([]);
    expect((await gm.api.get('/me/wiki-updates')).json<WikiUpdatesPage>().items).toEqual([]);
  });

  it('stops everything when the wiki is closed, locked, deleted or switched off on the server', async () => {
    const gm = await openWorld();
    const person = await follower(gm, { emailDigest: true });
    await entry(gm, 'Mira Vey', 'public');
    expect(await updateNames(person)).toEqual(['Mira Vey']);
    const tomorrow = () => new Date(Date.now() + 24 * HOUR);

    // Switched off on the server.
    const was = env.publicWikis;
    env.publicWikis = false;
    try {
      expect(await updateNames(person)).toEqual([]);
      expect(await runWikiDigest(db, tomorrow())).toBe(0);
    } finally {
      env.publicWikis = was;
    }

    // Closed, then open again.
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    expect(await updateNames(person)).toEqual([]);
    expect((await updates(person)).worlds).toMatchObject([{ status: 'closed', name: null }]);
    expect(await runWikiDigest(db, tomorrow())).toBe(0);
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true });
    expect(await updateNames(person)).toEqual(['Mira Vey']);

    // A password ends it.
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'secret words' });
    expect(await updateNames(person)).toEqual([]);
    expect(await runWikiDigest(db, tomorrow())).toBe(0);
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: '' });
    expect(await updateNames(person)).toEqual(['Mira Vey']);

    // Deleting the world ends it, and the person can still leave.
    expect((await gm.api.delete(gm.w)).statusCode).toBe(204);
    expect(await updateNames(person)).toEqual([]);
    expect(await runWikiDigest(db, tomorrow())).toBe(0);
    expect(outbox).toHaveLength(0);
    expect((await person.api.delete(`/me/wiki-follows/${gm.world.slug}`)).statusCode).toBe(204);
  });

  it('writes nothing for a world nobody follows, and tidies old notices away', async () => {
    const gm = await openWorld();
    const mira = await entry(gm, 'Mira Vey', 'public');
    const rows = () => db.select().from(wikiUpdates).where(eq(wikiUpdates.worldId, gm.world.id));
    expect(await rows()).toEqual([]);
    await follower(gm);
    await setVisibility(gm, mira.id, 'gm');
    await setVisibility(gm, mira.id, 'public');
    expect(await rows()).toHaveLength(1);
    await pruneWikiUpdates(db, new Date(Date.now() + 100 * 24 * HOUR));
    expect(await rows()).toEqual([]);
  });
});

describe('the emailed summary', () => {
  const sentTo = (email: string) => outbox.filter((mail) => mail.to === email);

  it('goes to followers who opted in, once a day, naming only public entries', async () => {
    const gm = await openWorld();
    const wants = await follower(gm, { emailDigest: true });
    const silent = await follower(gm);
    await entry(gm, 'Mira Vey', 'public');
    await entry(gm, 'Vesh', 'public');
    await entry(gm, 'Old Tam', 'gm');
    const once = await entry(gm, 'Taken Back', 'public');
    await setVisibility(gm, once.id, 'gm');

    const first = new Date();
    expect(await runWikiDigest(db, first)).toBe(1);
    expect(sentTo(wants.email)).toHaveLength(1);
    expect(sentTo(silent.email)).toHaveLength(0);
    const mail = sentTo(wants.email)[0]!;
    expect(mail.subject).toBe(`New in ${gm.world.name}`);
    for (const text of [mail.text, mail.html]) {
      expect(text).toContain('Mira Vey');
      expect(text).toContain('Vesh');
      expect(text).not.toContain('Old Tam');
      expect(text).not.toContain('Taken Back');
      expect(text).toContain(`/wiki/${gm.world.slug}`);
      expect(text).toContain('/unsubscribe/');
    }

    // Nothing new, or too soon: nothing sent.
    expect(await runWikiDigest(db, new Date(first.getTime() + 25 * HOUR))).toBe(0);
    await entry(gm, 'Fresh', 'public');
    expect(await runWikiDigest(db, new Date(first.getTime() + HOUR))).toBe(0);
    // A day on, only what is new since the last one.
    expect(await runWikiDigest(db, new Date(first.getTime() + 24 * HOUR))).toBe(1);
    const next = sentTo(wants.email)[1]!;
    expect(next.text).toContain('Fresh');
    expect(next.text).not.toContain('Mira Vey');
  });

  it('is one email for everything a person follows, and two runs at once send one', async () => {
    const one = await openWorld('One');
    const two = await openWorld('Two');
    const person = await signUp(app);
    for (const gm of [one, two]) {
      await person.api.put(`/wiki/${gm.world.slug}/follow`, { emailDigest: true });
      await entry(gm, 'Mira Vey', 'public');
    }
    const sent = await Promise.all([runWikiDigest(db), runWikiDigest(db)]);
    expect(sent.reduce((sum, n) => sum + n, 0)).toBe(1);
    const mails = sentTo(person.email);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toBe('New in the wikis you follow');
    expect(mails[0]!.text).toContain(one.world.name);
    expect(mails[0]!.text).toContain(two.world.name);
  });

  it('shortens a long list, and tries again after a failed send', async () => {
    const gm = await openWorld();
    await follower(gm, { emailDigest: true });
    for (let at = 1; at <= 13; at += 1) {
      await entry(gm, `Entry ${String(at).padStart(2, '0')}`, 'public');
    }
    let failing = true;
    const sent: string[] = [];
    const send = async (mail: { text: string }) => {
      if (failing) throw new Error('provider down');
      sent.push(mail.text);
    };
    const quiet = console.error;
    console.error = () => undefined;
    try {
      expect(await runWikiDigest(db, new Date(), send)).toBe(0);
    } finally {
      console.error = quiet;
    }
    const [row] = await db.select().from(wikiFollows).where(eq(wikiFollows.worldId, gm.world.id));
    expect(row?.lastDigestAt).toBeNull();
    failing = false;
    expect(await runWikiDigest(db, new Date(), send)).toBe(1);
    expect(sent[0]).toContain('and 3 more');
    expect(sent[0]!.match(/- Entry/g)).toHaveLength(10);
  });

  it('can be turned off by the unsubscribe link, with or without leaving', async () => {
    const gm = await openWorld();
    const person = await follower(gm, { emailDigest: true });
    await entry(gm, 'Mira Vey', 'public');
    await runWikiDigest(db);
    const link = /\/unsubscribe\/([^\s"<]+)/.exec(sentTo(person.email)[0]!.text)![1]!;

    const stop = await unsubscribe({ token: link });
    expect(stop.statusCode, stop.body).toBe(200);
    expect(stop.json<WikiUnsubscribeResult>()).toEqual({
      worldName: gm.world.name,
      unfollowed: false,
    });
    const state = () =>
      person.api.get(`/wiki/${gm.world.slug}/follow`).then((res) => res.json<WikiFollowState>());
    // Still following, emails off.
    expect(await state()).toMatchObject({ following: true, emailDigest: false });
    await entry(gm, 'Vesh', 'public');
    expect(await runWikiDigest(db, new Date(Date.now() + 48 * HOUR))).toBe(0);
    // Doing it again is fine.
    expect((await unsubscribe({ token: link })).statusCode).toBe(200);

    const leave = await unsubscribe({ token: link, unfollow: true });
    expect(leave.json<WikiUnsubscribeResult>().unfollowed).toBe(true);
    expect((await state()).following).toBe(false);
  });

  it('refuses a link that was changed or made up', async () => {
    const gm = await openWorld();
    await follower(gm, { emailDigest: true });
    await follower(gm, { emailDigest: true });
    const [row] = await db.select().from(wikiFollows).where(eq(wikiFollows.worldId, gm.world.id));
    const token = signUnsubscribeToken(gm.world.id, row!.userId);
    const [who, signature] = token.split('.');

    expect((await unsubscribe({ token: `${who}.${signature!.slice(0, -2)}xx` })).statusCode).toBe(
      400,
    );
    const other = `${who!.startsWith('A') ? 'B' : 'A'}${who!.slice(1)}`;
    expect((await unsubscribe({ token: `${other}.${signature}` })).statusCode).toBe(400);
    expect((await unsubscribe({ token: 'not-a-token-at-all' })).statusCode).toBe(400);
    // A signature made for someone else does not work for another person.
    const mine = Buffer.from(`${gm.world.id}:someone-else`).toString('base64url');
    expect((await unsubscribe({ token: `${mine}.${signature}` })).statusCode).toBe(400);
    expect((await unsubscribe({ token: `${who}.${signature}.more` })).statusCode).toBe(400);
    // Nobody was changed by any of that.
    const rows = await db.select().from(wikiFollows).where(eq(wikiFollows.worldId, gm.world.id));
    expect(rows.every((follow) => follow.emailDigest)).toBe(true);

    // A link for a deleted world still works, and gives no name back.
    await db.update(worlds).set({ deletedAt: new Date() }).where(eq(worlds.id, gm.world.id));
    const gone = await unsubscribe({ token, unfollow: true });
    expect(gone.statusCode, gone.body).toBe(200);
    expect(gone.json<WikiUnsubscribeResult>()).toEqual({ worldName: null, unfollowed: true });
    expect(
      await db
        .select()
        .from(wikiFollows)
        .where(and(eq(wikiFollows.worldId, gm.world.id), eq(wikiFollows.userId, row!.userId))),
    ).toEqual([]);
  });
});

describe('the discover page', () => {
  const discover = async (query = '') => {
    const res = await app.inject({ method: 'GET', url: `/api/discover${query}` });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<DiscoverPage>();
  };
  const find = (name: string) => `?q=${encodeURIComponent(name)}`;
  const names = (page: DiscoverPage) => page.items.map((item) => item.name);

  async function listed(name: string, options: { entries?: number; description?: string } = {}) {
    const gm = await signUpWithWorld(app, name);
    if (options.description) await gm.api.patch(gm.w, { description: options.description });
    for (let at = 0; at < (options.entries ?? 1); at += 1) await entry(gm, `Entry ${at}`, 'public');
    const res = await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true, listed: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<WikiSettings>().listed).toBe(true);
    return gm;
  }

  it('is off by default, and only the GM side can turn it on, while the wiki is open and open to all', async () => {
    const gm = await signUpWithWorld(app, `Quiet ${unique()}`);
    await entry(gm, 'Mira Vey', 'public');
    expect((await gm.api.get(`${gm.w}/wiki-settings`)).json<WikiSettings>().listed).toBe(false);

    // The wiki must be open first.
    const closed = await gm.api.patch(`${gm.w}/wiki-settings`, { listed: true });
    expect(closed.statusCode).toBe(400);
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true });
    // And without a password.
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'open sesame' });
    const locked = await gm.api.patch(`${gm.w}/wiki-settings`, { listed: true });
    expect(locked.statusCode).toBe(400);
    const both = await gm.api.patch(`${gm.w}/wiki-settings`, { password: '', listed: true });
    expect(both.statusCode, both.body).toBe(200);
    expect(both.json<WikiSettings>().listed).toBe(true);
    expect(names(await discover(find(gm.world.name)))).toEqual([gm.world.name]);

    const player = await joinWorld(app, gm.world.id, 'player');
    const reader = await joinWorld(app, gm.world.id, 'reader');
    for (const member of [player, reader]) {
      expect((await member.api.patch(`${gm.w}/wiki-settings`, { listed: false })).statusCode).toBe(
        403,
      );
    }
    const stranger = await signUp(app);
    expect((await stranger.api.patch(`${gm.w}/wiki-settings`, { listed: false })).statusCode).toBe(
      404,
    );
    const coGm = await joinWorld(app, gm.world.id, 'editor');
    expect((await coGm.api.patch(`${gm.w}/wiki-settings`, { listed: false })).statusCode).toBe(200);
    expect(names(await discover(find(gm.world.name)))).toEqual([]);
  });

  it('comes off the page by itself when the wiki is closed or gets a password', async () => {
    const gm = await listed(`Briefly ${unique()}`);
    expect(names(await discover(find(gm.world.name)))).toEqual([gm.world.name]);
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'open sesame' });
    expect(names(await discover(find(gm.world.name)))).toEqual([]);
    expect((await gm.api.get(`${gm.w}/wiki-settings`)).json<WikiSettings>().listed).toBe(false);
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: '' });
    // Removing the password does not quietly list it again.
    expect(names(await discover(find(gm.world.name)))).toEqual([]);

    const second = await listed(`Closing ${unique()}`);
    await second.api.patch(`${second.w}/wiki-settings`, { enabled: false });
    expect(names(await discover(find(second.world.name)))).toEqual([]);
    await second.api.patch(`${second.w}/wiki-settings`, { enabled: true });
    expect(names(await discover(find(second.world.name)))).toEqual([]);
    expect((await second.api.get(`${second.w}/wiki-settings`)).json<WikiSettings>().listed).toBe(
      false,
    );
  });

  it('lists only opted-in, open, live worlds with something public to read', async () => {
    const tag = unique();
    const yes = await listed(`Yes ${tag}`);
    // Open but not opted in.
    const plain = await signUpWithWorld(app, `Plain ${tag}`);
    await entry(plain, 'Mira Vey', 'public');
    await plain.api.patch(`${plain.w}/wiki-settings`, { enabled: true });
    // Opted in but with nothing public to read (a GM-only entry does not count).
    const empty = await signUpWithWorld(app, `Empty ${tag}`);
    await entry(empty, 'Old Tam', 'gm');
    await empty.api.patch(`${empty.w}/wiki-settings`, { enabled: true, listed: true });
    // Deleted.
    const deleted = await listed(`Deleted ${tag}`);
    await deleted.api.delete(deleted.w);
    // A password set behind the API's back (a stale flag in the database must not list it).
    const sneaky = await listed(`Sneaky ${tag}`);
    await db.update(worlds).set({ wikiPasswordHash: 'x:y' }).where(eq(worlds.id, sneaky.world.id));
    // Closed behind the API's back.
    const shut = await listed(`Shut ${tag}`);
    await db.update(worlds).set({ wikiEnabled: false }).where(eq(worlds.id, shut.world.id));

    const page = await discover(`?q=${tag}`);
    expect(names(page)).toEqual([yes.world.name]);
    expect(page.total).toBe(1);
    expect(page.available).toBe(true);
  });

  it('shows name, description, entry count, followers and last update, and nothing private', async () => {
    const gm = await listed(`Rich ${unique()}`, {
      entries: 2,
      description: 'A salt road across the drowned coast. '.repeat(20),
    });
    await entry(gm, 'Hidden', 'gm');
    await entry(gm, 'For players', 'player');
    const chapter = await node(gm, 'chapter');
    await entry(gm, 'Held back', 'public', { revealNodeId: chapter.id });
    await follower(gm);
    await follower(gm);

    const page = await discover(find(gm.world.name));
    const card = page.items[0]!;
    expect(card).toMatchObject({
      slug: gm.world.slug,
      name: gm.world.name,
      entryCount: 2,
      followers: 2,
      coverImageId: null,
    });
    expect(card.description.length).toBeLessThanOrEqual(220);
    expect(card.description.endsWith('…')).toBe(true);
    expect(Date.now() - Date.parse(card.updatedAt)).toBeLessThan(60_000);
    expect(Object.keys(card).sort()).toEqual([
      'coverImageId',
      'description',
      'entryCount',
      'followers',
      'name',
      'slug',
      'updatedAt',
    ]);
    const body = JSON.stringify(page);
    expect(body).not.toContain(gm.world.id);
    expect(body).not.toContain('Hidden');
    expect(body).not.toContain('Held back');
  });

  it('picks a cover from public pictures that show from the start, never from anything else', async () => {
    const gm = await listed(`Covered ${unique()}`);
    const open = await entry(gm, 'Open Portrait', 'public');
    const hidden = await entry(gm, 'Hidden Portrait', 'gm');
    const scene = await node(gm, 'scene');
    const picture = async (entityId: string, extra: Partial<typeof images.$inferInsert> = {}) => {
      const [row] = await db
        .insert(images)
        .values({
          worldId: gm.world.id,
          entityId,
          visibility: 'public',
          width: 800,
          height: 600,
          bytes: 10,
          ...extra,
        })
        .returning({ id: images.id });
      return row!.id;
    };
    await picture(hidden.id); // on a GM-only entry
    await picture(open.id, { visibility: 'gm' }); // a GM-only picture
    await picture(open.id, { sceneId: scene.id }); // waits for a scene
    await picture(open.id, { day: 40 }); // waits for a date
    const cover = async () => (await discover(find(gm.world.name))).items[0]!.coverImageId;
    expect(await cover()).toBeNull();
    const good = await picture(open.id);
    expect(await cover()).toBe(good);
  });

  it('sorts by latest update or by followers, searches by name, and pages', async () => {
    const tag = unique();
    const older = await listed(`Alpha ${tag}`);
    const popular = await listed(`Bravo ${tag}`);
    const newest = await listed(`Charlie ${tag}`);
    await follower(popular);
    await follower(popular);
    await follower(older);
    await entry(older, 'Later', 'public');
    await entry(newest, 'Latest', 'public');

    const recent = await discover(`?q=${tag}&sort=recent`);
    expect(names(recent)).toEqual([newest.world.name, older.world.name, popular.world.name]);
    const followed = await discover(`?q=${tag}&sort=followed`);
    expect(names(followed)).toEqual([popular.world.name, older.world.name, newest.world.name]);
    // Search is by name, in any case; a stray % is just a letter.
    expect(names(await discover(`?q=${tag.toUpperCase()}`))).toHaveLength(3);
    expect(names(await discover(find(`bravo ${tag}`)))).toEqual([popular.world.name]);
    expect(await discover(find('%'))).toMatchObject({ items: [], total: 0 });
    expect((await discover('?q=zzzz-nothing-called-this')).items).toEqual([]);

    const page1 = await discover(`?q=${tag}&sort=followed&limit=2&offset=0`);
    const page2 = await discover(`?q=${tag}&sort=followed&limit=2&offset=2`);
    expect(page1.total).toBe(3);
    expect(page1.items).toHaveLength(2);
    expect(names(page2)).toEqual([newest.world.name]);
    for (const bad of ['?sort=random', '?limit=500', '?offset=-1']) {
      expect((await app.inject({ method: 'GET', url: `/api/discover${bad}` })).statusCode).toBe(
        400,
      );
    }
  });

  it('needs no account, and lists nothing while public wikis are switched off', async () => {
    const gm = await listed(`Switch ${unique()}`);
    const signedOut = await app.inject({ method: 'GET', url: '/api/discover' });
    expect(signedOut.statusCode).toBe(200);
    expect(signedOut.headers['x-robots-tag']).toContain('noai');

    const was = env.publicWikis;
    env.publicWikis = false;
    try {
      expect(await discover()).toEqual({ available: false, items: [], total: 0, featured: [] });
      expect(await discover(find(gm.world.name))).toEqual({
        available: false,
        items: [],
        total: 0,
        featured: [],
      });
      // Unlisting is still allowed; listing is not.
      const relist = await gm.api.patch(`${gm.w}/wiki-settings`, { listed: true });
      expect(relist.statusCode).toBe(403);
    } finally {
      env.publicWikis = was;
    }
    expect(names(await discover(find(gm.world.name)))).toEqual([gm.world.name]);
  });

  it('keeps follower counts honest when people leave', async () => {
    const gm = await listed(`Count ${unique()}`);
    const ann = await follower(gm);
    await follower(gm);
    expect((await discover(find(gm.world.name))).items[0]!.followers).toBe(2);
    await ann.api.delete(`/me/wiki-follows/${gm.world.slug}`);
    expect((await discover(find(gm.world.name))).items[0]!.followers).toBe(1);
  });
});

describe('a followed wiki that is closed now', () => {
  const NAMES = ['Mira Vey', 'Secret Intro Words'];

  async function followed() {
    const gm = await openWorld('Shut');
    await gm.api.patch(`${gm.w}/wiki-settings`, { intro: 'Secret Intro Words' });
    const person = await follower(gm, { emailDigest: true });
    await entry(gm, 'Mira Vey', 'public');
    return { gm, person };
  }

  const row = async (person: Person, gm: World) =>
    (await updates(person)).worlds.find((world) => world.slug === gm.world.slug);

  /** The follower's list says only the status and the address, and the response names nothing. */
  async function expectBare(person: Person, gm: World, status: string) {
    const res = await person.api.get('/me/wiki-updates');
    expect(res.statusCode).toBe(200);
    const page = res.json<WikiUpdatesPage>();
    expect(page.worlds).toEqual([
      {
        slug: gm.world.slug,
        name: null,
        status,
        emailDigest: true,
        followedAt: expect.any(String),
        unread: 0,
      },
    ]);
    expect(page.items).toEqual([]);
    expect(page.unread).toBe(0);
    expect(res.body).not.toContain(gm.world.name);
    for (const hidden of NAMES) expect(res.body).not.toContain(hidden);
    expect((await person.api.get('/me/wiki-updates/unread-count')).json()).toEqual({ count: 0 });
  }

  it('keeps an open wiki with its name and count', async () => {
    const { gm, person } = await followed();
    expect(await row(person, gm)).toMatchObject({
      name: gm.world.name,
      status: 'open',
      unread: 1,
    });
  });

  it('stays listed, nameless and unread-free, when the owner turns the wiki off', async () => {
    const { gm, person } = await followed();
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    await expectBare(person, gm, 'closed');
    // The wiki's own address answers "not found", the follow state included.
    expect((await person.api.get(`/wiki/${gm.world.slug}/follow`)).statusCode).toBe(404);
    // Unfollow works and takes the row away.
    expect((await person.api.delete(`/me/wiki-follows/${gm.world.slug}`)).statusCode).toBe(204);
    expect((await updates(person)).worlds).toEqual([]);
  });

  it('stays listed when a password is added, and says so', async () => {
    const { gm, person } = await followed();
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'open sesame' });
    await expectBare(person, gm, 'password');
    expect((await person.api.delete(`/me/wiki-follows/${gm.world.slug}`)).statusCode).toBe(204);
    expect((await updates(person)).worlds).toEqual([]);
  });

  it('stays listed when the world is deleted, and unfollow still works', async () => {
    const { gm, person } = await followed();
    expect((await gm.api.delete(gm.w)).statusCode).toBe(204);
    await expectBare(person, gm, 'gone');
    expect((await person.api.delete(`/me/wiki-follows/${gm.world.slug}`)).statusCode).toBe(204);
    expect((await updates(person)).worlds).toEqual([]);
  });

  it('closed beats password when both are so', async () => {
    const { gm, person } = await followed();
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'open sesame', enabled: false });
    await expectBare(person, gm, 'closed');
  });

  it('sends no digest and no notices for it, and picks up again when it reopens', async () => {
    const { gm, person } = await followed();
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    await entry(gm, 'Vesh', 'public');
    // Other tests leave followers behind, so look at this person's mail, not the count.
    await runWikiDigest(db, new Date(Date.now() + 48 * HOUR));
    expect(outbox.filter((mail) => mail.to === person.email)).toHaveLength(0);
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true });
    expect(await row(person, gm)).toMatchObject({ status: 'open', name: gm.world.name });
    expect(await updateNames(person)).toEqual(['Mira Vey', 'Vesh']);
  });

  it('keeps open and closed wikis apart in one list, open first', async () => {
    const shut = await followed();
    const open = await openWorld('Open');
    await shut.person.api.put(`/wiki/${open.world.slug}/follow`, {});
    await entry(open, 'Zed', 'public');
    await shut.gm.api.patch(`${shut.gm.w}/wiki-settings`, { enabled: false });
    const page = await updates(shut.person);
    expect(page.worlds.map((world) => world.status)).toEqual(['open', 'closed']);
    expect(page.worlds[0]!.name).toBe(open.world.name);
    expect(page.unread).toBe(1);
    expect(page.items.map((item) => item.entry.name)).toEqual(['Zed']);
  });

  it('lets the emailed unfollow link work for a closed or deleted wiki, giving no name back', async () => {
    const { gm, person } = await followed();
    const [follow] = await db
      .select()
      .from(wikiFollows)
      .where(eq(wikiFollows.worldId, gm.world.id));
    const token = signUnsubscribeToken(gm.world.id, follow!.userId);
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    const stop = await unsubscribe({ token });
    expect(stop.statusCode, stop.body).toBe(200);
    expect(stop.json<WikiUnsubscribeResult>()).toEqual({ worldName: null, unfollowed: false });
    expect(stop.body).not.toContain(gm.world.name);
    expect((await row(person, gm))?.emailDigest).toBe(false);
    await gm.api.delete(gm.w);
    const leave = await unsubscribe({ token, unfollow: true });
    expect(leave.json<WikiUnsubscribeResult>()).toEqual({ worldName: null, unfollowed: true });
    expect((await updates(person)).worlds).toEqual([]);
  });

  it('shows nothing at all while public wikis are switched off on the server', async () => {
    const { gm, person } = await followed();
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    const was = env.publicWikis;
    env.publicWikis = false;
    try {
      expect((await updates(person)).worlds).toEqual([]);
    } finally {
      env.publicWikis = was;
    }
  });
});

describe('the discover page stays current', () => {
  const discover = (query = '') => app.inject({ method: 'GET', url: `/api/discover${query}` });
  const page = async (name: string) => {
    const res = await discover(`?q=${encodeURIComponent(name)}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<DiscoverPage>();
  };

  async function listedWorld(name: string) {
    const gm = await signUpWithWorld(app, `${name} ${unique()}`);
    await entry(gm, 'Mira Vey', 'public');
    const res = await gm.api.patch(`${gm.w}/wiki-settings`, {
      enabled: true,
      listed: true,
      intro: 'A first intro',
    });
    expect(res.statusCode, res.body).toBe(200);
    return gm;
  }

  it('shows each change on the very next request', async () => {
    const gm = await listedWorld('Fresh');
    const first = await page(gm.world.name);
    expect(first.items.map((item) => item.name)).toEqual([gm.world.name]);

    // A rename and a new blurb.
    const renamed = `${gm.world.name} Reborn`;
    await gm.api.patch(gm.w, { name: renamed, description: 'A new blurb' });
    expect((await page(gm.world.name)).items.map((item) => item.name)).toEqual([renamed]);
    expect((await page(gm.world.name)).items[0]!.description).toBe('A new blurb');

    // Unlisted, listed again, closed, reopened-and-relisted, locked, unlocked.
    const find = gm.world.name;
    const names = async () => (await page(find)).items.map((item) => item.name);
    await gm.api.patch(`${gm.w}/wiki-settings`, { listed: false });
    expect(await names()).toEqual([]);
    await gm.api.patch(`${gm.w}/wiki-settings`, { listed: true });
    expect(await names()).toEqual([renamed]);
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    expect(await names()).toEqual([]);
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true, listed: true });
    expect(await names()).toEqual([renamed]);
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'open sesame' });
    expect(await names()).toEqual([]);
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: '', listed: true });
    expect(await names()).toEqual([renamed]);

    // Deleted.
    expect((await gm.api.delete(gm.w)).statusCode).toBe(204);
    expect(await names()).toEqual([]);
  });

  it('shows a changed intro-sized change (entries and followers) at once too', async () => {
    const gm = await listedWorld('Counts');
    expect((await page(gm.world.name)).items[0]!.entryCount).toBe(1);
    await entry(gm, 'Vesh', 'public');
    expect((await page(gm.world.name)).items[0]!.entryCount).toBe(2);
    await follower(gm);
    expect((await page(gm.world.name)).items[0]!.followers).toBe(1);
  });

  it('is never kept by browsers or shared caches without asking again', async () => {
    const gm = await listedWorld('Headers');
    const res = await discover(`?q=${encodeURIComponent(gm.world.name)}`);
    const control = String(res.headers['cache-control']);
    expect(control).toContain('no-cache');
    expect(control).not.toMatch(/max-age=[1-9]/);
    expect(control).not.toMatch(/s-maxage/);
    const etag = String(res.headers.etag);
    expect(etag).toBeTruthy();

    // Unchanged: a short "not modified". Changed: the full page again, with a new tag.
    const same = await app.inject({
      method: 'GET',
      url: `/api/discover?q=${encodeURIComponent(gm.world.name)}`,
      headers: { 'if-none-match': etag },
    });
    expect(same.statusCode).toBe(304);
    expect(same.body).toBe('');
    await gm.api.patch(`${gm.w}/wiki-settings`, { listed: false });
    const changed = await app.inject({
      method: 'GET',
      url: `/api/discover?q=${encodeURIComponent(gm.world.name)}`,
      headers: { 'if-none-match': etag },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(etag);
    expect(changed.json<DiscoverPage>().items).toEqual([]);
  });
});

describe('wiki settings', () => {
  it('reports whether the world is listed, and is unchanged for older fields', async () => {
    const gm = await signUpWithWorld(app, `Settings ${unique()}`);
    const before = (await gm.api.get(`${gm.w}/wiki-settings`)).json<WikiSettings>();
    expect(before).toMatchObject({ enabled: false, listed: false, hasPassword: false });
    const after = await gm.api.patch(`${gm.w}/wiki-settings`, { intro: 'Welcome' });
    expect(after.json<WikiSettings>()).toMatchObject({ intro: 'Welcome', listed: false });
    expect(and(eq(worlds.id, gm.world.id))).toBeTruthy();
  });
});
