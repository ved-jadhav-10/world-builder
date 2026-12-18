import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  builtInPrompt,
  promptOfTheDay,
  type ChallengeDetail,
  type ChallengeSummary,
  type DiscoverPage,
  type Entity,
  type FeaturedWorldAdminItem,
  type ManuscriptNode,
  type MeResponse,
  type MyChallenge,
  type PromptsPayload,
  type WikiSettings,
  type WritingPrompt,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import {
  challengeAnswers,
  challengeParticipants,
  featuredWorlds,
  user,
  worldMembers,
} from '../src/db/schema';
import { env } from '../src/env';
import { promptsPayload } from '../src/modules/challenges/service';
import { joinWorld, signUp, signUpWithWorld, type ApiClient, type TestApp } from './helpers';

/*
 * Writing prompts, challenges and featured worlds (M110): the administrator from the environment,
 * the Featured row, prompt of the day, and above all what a public challenge page may name.
 */

let app: TestApp;
let admin: Awaited<ReturnType<typeof signUp>>;
const savedAdmins = [...env.adminEmails];
beforeAll(async () => {
  app = await buildApp();
  admin = await signUp(app, 'Site Admin');
  env.adminEmails = [admin.email];
});
afterAll(async () => {
  env.adminEmails = savedAdmins;
  await app.close();
});
afterEach(() => {
  env.adminEmails = [admin.email];
});

type World = Awaited<ReturnType<typeof signUpWithWorld>>;
type Person = { api: ApiClient };
const unique = () => Math.random().toString(36).slice(2, 8);
const anonymous = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url: `/api${url}`, ...(payload ? { payload } : {}) });

const dayOffset = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/* Helpers: worlds, entries, challenges. */

async function openWorld(name = 'Salt', listed = false) {
  const gm = await signUpWithWorld(app, `${name} ${unique()}`);
  const res = await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true, listed });
  expect(res.statusCode, res.body).toBe(200);
  return gm;
}

async function entry(gm: World, name: string, visibility = 'public', extra: object = {}) {
  const res = await gm.api.post(`${gm.w}/entities`, {
    typeId: gm.typeId('character'),
    name,
    visibility,
    summary: `Summary of ${name}`,
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<Entity>();
}

async function listedWorld(name = 'Listed') {
  const gm = await openWorld(name, true);
  await entry(gm, `Front ${unique()}`);
  return gm;
}

const PROMPT_IDS = ['places-01', 'places-02', 'places-03', 'places-04', 'places-05', 'places-06'];

async function makeChallenge(
  options: { start?: number; end?: number; prompts?: number; title?: string } = {},
) {
  const res = await admin.api.post('/admin/challenges', {
    title: options.title ?? `Challenge ${unique()}`,
    description: 'Write about the places of your world.',
    startsOn: dayOffset(options.start ?? -1),
    endsOn: dayOffset(options.end ?? 3),
    prompts: PROMPT_IDS.slice(0, options.prompts ?? 2).map((builtIn) => ({ builtIn })),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<ChallengeDetail>();
}

const detailAs = async (who: Person | null, id: string) => {
  const res = who
    ? await who.api.get(`/challenges/${id}`)
    : await anonymous('GET', `/challenges/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<ChallengeDetail>();
};

async function join(who: Person, challengeId: string, worldId: string) {
  const res = await who.api.post(`/challenges/${challengeId}/join`, { worldId });
  expect(res.statusCode, res.body).toBe(204);
}

async function answer(who: Person, challengeId: string, promptId: string, entityId: string) {
  const res = await who.api.put(`/challenges/${challengeId}/answers/${promptId}`, { entityId });
  expect(res.statusCode, res.body).toBe(204);
}

describe('the site administrator', () => {
  it('is whoever the environment names, and nobody else', async () => {
    const other = await signUp(app, 'Someone');
    const me = (await admin.api.get('/account/me')).json<MeResponse>();
    expect(me).toMatchObject({ email: admin.email, isAdmin: true });
    expect((await other.api.get('/account/me')).json<MeResponse>().isAdmin).toBe(false);
    expect((await anonymous('GET', '/account/me')).statusCode).toBe(401);

    env.adminEmails = [];
    expect((await admin.api.get('/account/me')).json<MeResponse>().isAdmin).toBe(false);
    // Addresses are compared without regard to capital letters.
    env.adminEmails = [admin.email.toLowerCase()];
    expect((await admin.api.get('/account/me')).json<MeResponse>().isAdmin).toBe(true);
  });

  it('needs a confirmed address wherever confirmation is on', async () => {
    const before = { required: env.requireEmailVerification, production: env.isProduction };
    try {
      // Sign-up here confirms nothing, so with confirmation required the account is not an admin.
      env.requireEmailVerification = true;
      expect((await admin.api.get('/account/me')).json<MeResponse>().isAdmin).toBe(false);
      expect((await admin.api.get('/admin/featured-worlds')).statusCode).toBe(404);
      // In production an unconfirmed address never counts, even if confirmation is off.
      env.requireEmailVerification = false;
      env.isProduction = true;
      expect((await admin.api.get('/account/me')).json<MeResponse>().isAdmin).toBe(false);
    } finally {
      env.requireEmailVerification = before.required;
      env.isProduction = before.production;
    }
    expect((await admin.api.get('/account/me')).json<MeResponse>().isAdmin).toBe(true);
  });

  it('answers everyone else with 404 on every admin route, signed in or not', async () => {
    const other = await signUp(app, 'Nosy');
    const c = await makeChallenge();
    const routes: [string, string, object | undefined][] = [
      ['GET', '/admin/featured-worlds', undefined],
      ['PUT', '/admin/featured-worlds/anything', { note: '' }],
      ['DELETE', '/admin/featured-worlds/anything', undefined],
      ['POST', '/admin/prompts', { topic: 'places', text: 'Describe a quiet harbour town.' }],
      ['DELETE', `/admin/prompts/${c.id}`, undefined],
      ['POST', '/admin/challenges', {}],
      ['PATCH', `/admin/challenges/${c.id}`, { title: 'Mine now' }],
      ['DELETE', `/admin/challenges/${c.id}`, undefined],
    ];
    for (const [method, url, payload] of routes) {
      const asStranger = await app.inject({
        method: method as 'GET',
        url: `/api${url}`,
        headers: { cookie: other.cookie },
        ...(payload ? { payload } : {}),
      });
      expect(asStranger.statusCode, `${method} ${url} as a stranger`).toBe(404);
      const signedOut = await anonymous(method as 'GET', url, payload);
      expect(signedOut.statusCode, `${method} ${url} signed out`).toBe(404);
    }
    // Nothing changed.
    expect((await detailAs(null, c.id)).title).toBe(c.title);
  });

  it("refuses an administrator's writes while previewing a world as someone else", async () => {
    const preview = { 'x-view-as': 'player' };
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/challenges',
      headers: { cookie: admin.cookie, ...preview },
      payload: {
        title: 'Nope',
        description: '',
        startsOn: dayOffset(0),
        endsOn: dayOffset(1),
        prompts: [{ builtIn: 'places-01' }],
      },
    });
    expect(res.statusCode).toBe(403);
    const reading = await app.inject({
      method: 'GET',
      url: '/api/admin/featured-worlds',
      headers: { cookie: admin.cookie, ...preview },
    });
    expect(reading.statusCode).toBe(200);
  });
});

describe('featured worlds', () => {
  const discover = async () => {
    const res = await anonymous('GET', '/discover?limit=50');
    expect(res.statusCode, res.body).toBe(200);
    return { page: res.json<DiscoverPage>(), etag: String(res.headers.etag) };
  };
  const featured = async () => (await discover()).page.featured.map((world) => world.name);

  it('shows a picked world first, with its note, and drops it when it is unfeatured', async () => {
    const gm = await listedWorld('Glass');
    const first = await discover();
    expect(first.page.featured.map((w) => w.slug)).not.toContain(gm.world.slug);

    const res = await admin.api.put(`/admin/featured-worlds/${gm.world.slug}`, {
      note: 'Maps worth a look',
    });
    expect(res.statusCode, res.body).toBe(204);
    const after = await discover();
    // The change shows at once (nothing is kept from before) and changes the content tag.
    expect(after.etag).not.toBe(first.etag);
    const row = after.page.featured.find((w) => w.slug === gm.world.slug);
    expect(row).toMatchObject({ name: gm.world.name, note: 'Maps worth a look' });
    // It is also still in the ordinary list.
    expect(after.page.items.map((w) => w.slug)).toContain(gm.world.slug);
    // The owner sees that it is featured.
    expect((await gm.api.get(`${gm.w}/wiki-settings`)).json<WikiSettings>().featured).toBe(true);

    // Changing the note replaces it.
    await admin.api.put(`/admin/featured-worlds/${gm.world.slug}`, { note: '' });
    expect((await discover()).page.featured.find((w) => w.slug === gm.world.slug)!.note).toBe('');

    expect((await admin.api.delete(`/admin/featured-worlds/${gm.world.slug}`)).statusCode).toBe(
      204,
    );
    const gone = await discover();
    expect(gone.page.featured.map((w) => w.slug)).not.toContain(gm.world.slug);
    expect(gone.etag).not.toBe(after.etag);
    expect((await gm.api.get(`${gm.w}/wiki-settings`)).json<WikiSettings>().featured).toBe(false);
    // Unfeaturing what is not featured, or not there, is fine.
    expect((await admin.api.delete(`/admin/featured-worlds/${gm.world.slug}`)).statusCode).toBe(
      204,
    );
    expect((await admin.api.delete('/admin/featured-worlds/no-such-world')).statusCode).toBe(204);
  });

  it('only takes a world that is on the discover page, and says the same for any other', async () => {
    const unlisted = await openWorld('Quiet', false);
    await entry(unlisted, 'Public entry');
    const closed = await signUpWithWorld(app, `Closed ${unique()}`);
    const message = async (slug: string) => {
      const res = await admin.api.put(`/admin/featured-worlds/${slug}`, { note: '' });
      expect(res.statusCode, slug).toBe(400);
      return res.json<{ message: string }>().message;
    };
    const first = await message(unlisted.world.slug);
    expect(await message(closed.world.slug)).toBe(first);
    expect(await message('no-world-by-this-name')).toBe(first);
    expect(await featured()).not.toContain(unlisted.world.name);
  });

  it('drops out by itself when the world stops qualifying, and returns if it qualifies again', async () => {
    const gm = await listedWorld('Fading');
    await admin.api.put(`/admin/featured-worlds/${gm.world.slug}`, { note: 'hello there' });
    const there = async () => (await featured()).includes(gm.world.name);
    expect(await there()).toBe(true);

    // Unlisted by its owner.
    await gm.api.patch(`${gm.w}/wiki-settings`, { listed: false });
    expect(await there()).toBe(false);
    // Nothing about it in the page at all, and the owner is not told it is featured.
    const body = JSON.stringify((await discover()).page);
    expect(body).not.toContain(gm.world.name);
    expect(body).not.toContain('hello there');
    expect((await gm.api.get(`${gm.w}/wiki-settings`)).json<WikiSettings>().featured).toBe(false);
    // The administrator's list shows the address only, never the name or note.
    const mine = (await admin.api.get('/admin/featured-worlds')).json<{
      items: FeaturedWorldAdminItem[];
    }>().items;
    expect(mine.find((item) => item.slug === gm.world.slug)).toEqual({
      slug: gm.world.slug,
      name: gm.world.slug,
      note: '',
      shown: false,
    });

    // Listed again: back, with the same note (the pick was never lost).
    await gm.api.patch(`${gm.w}/wiki-settings`, { listed: true });
    expect(await there()).toBe(true);

    // A password, then closed.
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'sesame' });
    expect(await there()).toBe(false);
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: '', listed: true });
    expect(await there()).toBe(true);
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    expect(await there()).toBe(false);
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true, listed: true });
    expect(await there()).toBe(true);

    // No public entry left to read.
    const all = (await gm.api.get(`${gm.w}/entities`)).json<{ items: { id: string }[] }>().items;
    for (const item of all) await gm.api.patch(`${gm.w}/entities/${item.id}`, { visibility: 'gm' });
    expect(await there()).toBe(false);

    // Deleted.
    for (const item of all) {
      await gm.api.patch(`${gm.w}/entities/${item.id}`, { visibility: 'public' });
    }
    expect(await there()).toBe(true);
    expect((await gm.api.delete(gm.w)).statusCode).toBe(204);
    expect(await there()).toBe(false);
    const rows = await db
      .select()
      .from(featuredWorlds)
      .where(eq(featuredWorlds.worldId, gm.world.id));
    expect(rows).toHaveLength(0);
  });

  it('shows the newest picks first', async () => {
    const a = await listedWorld('Alpha');
    const b = await listedWorld('Beta');
    await admin.api.put(`/admin/featured-worlds/${a.world.slug}`, { note: '' });
    await admin.api.put(`/admin/featured-worlds/${b.world.slug}`, { note: '' });
    const names = await featured();
    expect(names.indexOf(b.world.name)).toBeLessThan(names.indexOf(a.world.name));
    for (const gm of [a, b]) await admin.api.delete(`/admin/featured-worlds/${gm.world.slug}`);
  });
});

describe('writing prompts', () => {
  it('gives everyone the same prompt of the day, from the built-in list', async () => {
    const [x, y] = await Promise.all([anonymous('GET', '/prompts'), admin.api.get('/prompts')]);
    const a = x.json<PromptsPayload>();
    const b = y.json<PromptsPayload>();
    expect(a.today).toEqual(b.today);
    expect(a.today).toEqual(promptOfTheDay(a.day));
    expect(builtInPrompt(a.today.id)).toEqual(a.today);
    // The same on any call the same day, at any time of it.
    const early = await promptsPayload(db, new Date('2027-03-01T00:00:05Z'));
    const late = await promptsPayload(db, new Date('2027-03-01T23:59:55Z'));
    expect(early.today).toEqual(late.today);
    expect(early.day).toBe('2027-03-01');
  });

  it('lets an administrator add and remove prompts, which never change the prompt of the day', async () => {
    const before = (await anonymous('GET', '/prompts')).json<PromptsPayload>();
    const text = `Describe the weather of a place nobody visits ${unique()}.`;
    const bad = await admin.api.post('/admin/prompts', { topic: 'places', text: 'short' });
    expect(bad.statusCode).toBe(400);
    expect((await admin.api.post('/admin/prompts', { topic: 'nonsense', text })).statusCode).toBe(
      400,
    );
    const made = await admin.api.post('/admin/prompts', { topic: 'places', text });
    expect(made.statusCode, made.body).toBe(201);
    const created = made.json<WritingPrompt>();
    expect(created).toMatchObject({ topic: 'places', text, builtIn: false });

    const during = (await anonymous('GET', '/prompts')).json<PromptsPayload>();
    expect(during.custom.map((p) => p.id)).toContain(created.id);
    expect(during.today).toEqual(before.today);
    // Built-in prompts are read-only: there is no route that changes one.
    expect((await admin.api.delete('/admin/prompts/places-01')).statusCode).toBe(400);

    expect((await admin.api.delete(`/admin/prompts/${created.id}`)).statusCode).toBe(204);
    expect((await admin.api.delete(`/admin/prompts/${created.id}`)).statusCode).toBe(404);
    const after = (await anonymous('GET', '/prompts')).json<PromptsPayload>();
    expect(after.custom.map((p) => p.id)).not.toContain(created.id);
  });
});

describe('setting up a challenge', () => {
  it('takes built-in prompts, saved prompts and written ones, in order', async () => {
    const saved = (
      await admin.api.post('/admin/prompts', {
        topic: 'conflict',
        text: `A saved prompt about a quarrel ${unique()}.`,
      })
    ).json<WritingPrompt>();
    const res = await admin.api.post('/admin/challenges', {
      title: 'Mixed',
      description: '',
      startsOn: dayOffset(0),
      endsOn: dayOffset(0),
      prompts: [
        { builtIn: 'history-03' },
        { text: 'Write your own words here.' },
        { builtIn: saved.id },
      ],
    });
    expect(res.statusCode, res.body).toBe(201);
    const made = res.json<ChallengeDetail>();
    expect(made.prompts.map((p) => p.text)).toEqual([
      builtInPrompt('history-03')!.text,
      'Write your own words here.',
      saved.text,
    ]);
    expect(made.status).toBe('running');
    await admin.api.delete(`/admin/prompts/${saved.id}`);
    // The challenge keeps its own copy of the words.
    expect((await detailAs(null, made.id)).prompts[2]!.text).toBe(saved.text);
  });

  it('refuses a bad title, dates or prompts', async () => {
    const base = {
      title: 'T',
      description: '',
      startsOn: dayOffset(0),
      endsOn: dayOffset(2),
      prompts: [{ builtIn: 'places-01' }],
    };
    const post = (extra: object) => admin.api.post('/admin/challenges', { ...base, ...extra });
    expect((await post({ title: ' ' })).statusCode).toBe(400);
    expect((await post({ endsOn: dayOffset(-1) })).statusCode).toBe(400);
    expect((await post({ startsOn: 'tomorrow' })).statusCode).toBe(400);
    expect((await post({ prompts: [] })).statusCode).toBe(400);
    expect((await post({ prompts: [{ builtIn: 'nope-99' }] })).statusCode).toBe(400);
    expect((await post({ prompts: [{ text: 'tiny' }] })).statusCode).toBe(400);
  });

  it('can be edited, and its prompts are fixed once someone has joined', async () => {
    const c = await makeChallenge();
    const gm = await listedWorld('Editor');
    const edit = await admin.api.patch(`/admin/challenges/${c.id}`, {
      title: 'Renamed',
      endsOn: dayOffset(5),
    });
    expect(edit.statusCode, edit.body).toBe(200);
    expect(edit.json<ChallengeDetail>()).toMatchObject({ title: 'Renamed', endsOn: dayOffset(5) });
    expect(
      (await admin.api.patch(`/admin/challenges/${c.id}`, { endsOn: dayOffset(-5) })).statusCode,
    ).toBe(400);
    expect(
      (await admin.api.patch(`/admin/challenges/${c.id}`, { prompts: [{ builtIn: 'people-01' }] }))
        .statusCode,
    ).toBe(200);
    await join(gm, c.id, gm.world.id);
    expect(
      (await admin.api.patch(`/admin/challenges/${c.id}`, { prompts: [{ builtIn: 'people-02' }] }))
        .statusCode,
    ).toBe(409);
    expect((await admin.api.delete(`/admin/challenges/${c.id}`)).statusCode).toBe(204);
    expect((await anonymous('GET', `/challenges/${c.id}`)).statusCode).toBe(404);
    // Everything that belonged to it went too.
    expect(
      await db
        .select()
        .from(challengeParticipants)
        .where(eq(challengeParticipants.worldId, gm.world.id)),
    ).toHaveLength(0);
  });

  it('lists challenges for anyone, running first, with counts but no names', async () => {
    const running = await makeChallenge({ title: 'Now', start: -1, end: 4 });
    const later = await makeChallenge({ title: 'Later', start: 5, end: 9 });
    const over = await makeChallenge({ title: 'Over', start: -9, end: -3 });
    const res = await anonymous('GET', '/challenges');
    expect(res.statusCode).toBe(200);
    const items = res.json<{ items: ChallengeSummary[] }>().items;
    const status = (id: string) => items.find((i) => i.id === id)!.status;
    expect(status(running.id)).toBe('running');
    expect(status(later.id)).toBe('upcoming');
    expect(status(over.id)).toBe('ended');
    const order = [running.id, later.id, over.id].map((id) => items.findIndex((i) => i.id === id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(items.find((i) => i.id === running.id)).toMatchObject({
      promptCount: 2,
      participantCount: 0,
      joined: false,
    });
  });
});

describe('taking part', () => {
  it('lets an owner or co-GM join with that world, once, while it runs', async () => {
    const c = await makeChallenge();
    const gm = await listedWorld('Joiner');
    const coGm = await joinWorld(app, gm.world.id, 'editor');
    const player = await joinWorld(app, gm.world.id, 'player');
    const reader = await joinWorld(app, gm.world.id, 'reader');
    const commenter = await joinWorld(app, gm.world.id, 'commenter');
    const stranger = await signUp(app, 'Stranger');
    const body = { worldId: gm.world.id };

    // Signed out, a stranger, and the members below co-GM: all refused (404, like any other world).
    expect((await anonymous('POST', `/challenges/${c.id}/join`, body)).statusCode).toBe(401);
    for (const who of [stranger, player, reader, commenter]) {
      expect((await who.api.post(`/challenges/${c.id}/join`, body)).statusCode).toBe(404);
    }
    expect((await gm.api.post(`/challenges/${c.id}/join`, body)).statusCode).toBe(204);
    expect((await gm.api.post(`/challenges/${c.id}/join`, body)).statusCode).toBe(409);
    expect((await coGm.api.post(`/challenges/${c.id}/join`, body)).statusCode).toBe(204);
    // A world someone is not in is the same "not found" as one that does not exist.
    const unknown = await stranger.api.post(`/challenges/${c.id}/join`, {
      worldId: '00000000-0000-4000-8000-000000000000',
    });
    expect(unknown.statusCode).toBe(404);

    const listOf = async (who: Person) =>
      (await who.api.get('/challenges')).json<{ items: ChallengeSummary[] }>().items;
    expect((await listOf(gm)).find((i) => i.id === c.id)).toMatchObject({
      joined: true,
      participantCount: 2,
    });
    expect((await listOf(stranger)).find((i) => i.id === c.id)!.joined).toBe(false);

    // Leaving takes the person's answers with them.
    const fresh = await detailAs(gm, c.id);
    const mine = await entry(gm, 'Mine');
    await answer(gm, c.id, fresh.prompts[0]!.id, mine.id);
    expect((await gm.api.delete(`/challenges/${c.id}/join`)).statusCode).toBe(204);
    expect((await detailAs(gm, c.id)).mine).toBeNull();
    expect(
      await db.select().from(challengeAnswers).where(eq(challengeAnswers.worldId, gm.world.id)),
    ).toHaveLength(0);
  });

  it('does not let anyone join before the start or after the end', async () => {
    const later = await makeChallenge({ start: 4, end: 8 });
    const over = await makeChallenge({ start: -8, end: -2 });
    const gm = await listedWorld('Timing');
    const body = { worldId: gm.world.id };
    expect((await gm.api.post(`/challenges/${later.id}/join`, body)).statusCode).toBe(409);
    expect((await gm.api.post(`/challenges/${over.id}/join`, body)).statusCode).toBe(409);
  });

  it('refuses joining and answering while previewing as someone else', async () => {
    const c = await makeChallenge();
    const gm = await listedWorld('Previewer');
    const headers = { 'x-view-as': 'player', cookie: gm.cookie };
    const joinRes = await app.inject({
      method: 'POST',
      url: `/api/challenges/${c.id}/join`,
      headers,
      payload: { worldId: gm.world.id },
    });
    expect(joinRes.statusCode).toBe(403);
    await join(gm, c.id, gm.world.id);
    const fresh = await detailAs(gm, c.id);
    const e = await entry(gm, 'Looking');
    const put = await app.inject({
      method: 'PUT',
      url: `/api/challenges/${c.id}/answers/${fresh.prompts[0]!.id}`,
      headers,
      payload: { entityId: e.id },
    });
    expect(put.statusCode).toBe(403);
    const clear = await app.inject({
      method: 'DELETE',
      url: `/api/challenges/${c.id}/answers/${fresh.prompts[0]!.id}`,
      headers,
    });
    expect(clear.statusCode).toBe(403);
    const leave = await app.inject({
      method: 'DELETE',
      url: `/api/challenges/${c.id}/join`,
      headers,
    });
    expect(leave.statusCode).toBe(403);
    const still = (await detailAs(gm, c.id)).mine!;
    expect(still.answers).toHaveLength(0);
  });

  it('links one entry of the joined world per prompt, changeable until the end', async () => {
    const c = await makeChallenge();
    const gm = await listedWorld('Answerer');
    const other = await listedWorld('Other');
    const outsider = await signUp(app, 'Outsider');
    const [p1, p2] = (await detailAs(null, c.id)).prompts;
    const a = await entry(gm, 'Alpha Place');
    const b = await entry(gm, 'Beta Place');
    const foreign = await entry(other, 'Foreign');
    const put = (who: Person, promptId: string, entityId: string) =>
      who.api.put(`/challenges/${c.id}/answers/${promptId}`, { entityId });

    // Before joining: not a participant.
    expect((await put(gm, p1!.id, a.id)).statusCode).toBe(404);
    await join(gm, c.id, gm.world.id);

    expect((await put(outsider, p1!.id, a.id)).statusCode).toBe(404);
    // An entry of another world, a made-up one, and a prompt of another challenge are refused.
    expect((await put(gm, p1!.id, foreign.id)).statusCode).toBe(400);
    expect((await put(gm, p1!.id, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(400);
    const second = await makeChallenge();
    const otherPrompt = (await detailAs(null, second.id)).prompts[0]!;
    expect((await put(gm, otherPrompt.id, a.id)).statusCode).toBe(404);

    await answer(gm, c.id, p1!.id, a.id);
    await answer(gm, c.id, p1!.id, b.id); // changed
    let mine = (await detailAs(gm, c.id)).mine!;
    expect(mine.answers).toHaveLength(1);
    expect(mine).toMatchObject({ finished: false, worldName: gm.world.name });
    expect(mine.answers[0]).toMatchObject({
      promptId: p1!.id,
      entryName: 'Beta Place',
      shown: true,
    });
    await answer(gm, c.id, p2!.id, a.id);
    mine = (await detailAs(gm, c.id)).mine!;
    expect(mine.finished).toBe(true);

    expect((await gm.api.delete(`/challenges/${c.id}/answers/${p2!.id}`)).statusCode).toBe(204);
    expect((await detailAs(gm, c.id)).mine!.finished).toBe(false);

    // Once the end date has passed nothing changes any more, but what is there stays.
    await admin.api.patch(`/admin/challenges/${c.id}`, {
      startsOn: dayOffset(-6),
      endsOn: dayOffset(-1),
    });
    expect((await put(gm, p2!.id, a.id)).statusCode).toBe(409);
    expect((await gm.api.delete(`/challenges/${c.id}/answers/${p1!.id}`)).statusCode).toBe(409);
    const ended = await detailAs(null, c.id);
    expect(ended.status).toBe('ended');
    expect(ended.prompts[0]!.answers.map((x) => x.entryName)).toEqual(['Beta Place']);
  });

  it('drops a co-GM from the page when they stop being a co-GM of the world', async () => {
    const c = await makeChallenge();
    const gm = await listedWorld('Lapsed');
    const coGm = await joinWorld(app, gm.world.id, 'editor');
    await join(coGm, c.id, gm.world.id);
    const e = await entry(gm, 'Shared Place');
    const [p1] = (await detailAs(null, c.id)).prompts;
    await answer(coGm, c.id, p1!.id, e.id);
    expect((await detailAs(null, c.id)).prompts[0]!.answers.map((a) => a.entryName)).toEqual([
      'Shared Place',
    ]);

    // The co-GM is removed from the world: their place, counts and answers vanish.
    const [person] = await db.select({ id: user.id }).from(user).where(eq(user.email, coGm.email));
    await db.delete(worldMembers).where(eq(worldMembers.userId, person!.id));
    const after = await detailAs(null, c.id);
    expect(after.participantCount).toBe(0);
    expect(after.prompts[0]!.answers).toHaveLength(0);
    expect(after.prompts[0]!.privateCount).toBe(0);
    expect(
      (await coGm.api.put(`/challenges/${c.id}/answers/${p1!.id}`, { entityId: e.id })).statusCode,
    ).toBe(404);
  });
});

describe('what the public challenge page may name', () => {
  /**
   * One world with an answer of each kind: open, private to the GM, held back until a chapter,
   * held back until a date, behind its own page password, and in the Trash.
   */
  async function matrix() {
    const gm = await openWorld('Matrix', false);
    const node = async (kind: string, title: string, parentId: string | null = null) => {
      const res = await gm.api.post(`${gm.w}/manuscript/nodes`, { kind, title, parentId });
      expect(res.statusCode, res.body).toBe(201);
      return res.json<ManuscriptNode>();
    };
    const book = await node('book', 'Book');
    const chapter = await node('chapter', 'Chapter', book.id);
    await node('scene', 'Scene', chapter.id);
    const open = await entry(gm, 'Open Harbour');
    const secret = await entry(gm, 'Secret Cellar', 'gm');
    const gated = await entry(gm, 'Gated Tower', 'public', { revealNodeId: chapter.id });
    const dated = await entry(gm, 'Dated Spire', 'public', { revealDay: 100 });
    const locked = await entry(gm, 'Locked Library');
    const lockRes = await gm.api.put(`${gm.w}/entities/${locked.id}/wiki-password`, {
      password: 'lantern-keeper',
    });
    expect(lockRes.statusCode, lockRes.body).toBe(200);
    const trashed = await entry(gm, 'Trashed Hut');
    const c = await makeChallenge({ prompts: 6 });
    await join(gm, c.id, gm.world.id);
    const prompts = (await detailAs(null, c.id)).prompts;
    const picks = [open, secret, gated, dated, locked, trashed];
    for (const [at, pick] of picks.entries()) await answer(gm, c.id, prompts[at]!.id, pick.id);
    expect((await gm.api.delete(`${gm.w}/entities/${trashed.id}`)).statusCode).toBe(204);
    return { gm, c, prompts, open, secret, gated, dated, locked, trashed };
  }

  const NAMES = ['Secret Cellar', 'Gated Tower', 'Dated Spire', 'Locked Library', 'Trashed Hut'];

  it('names only an entry a signed-out reader of an open wiki could read right now', async () => {
    const { gm, c } = await matrix();
    const stranger = await signUp(app, 'Visitor');
    const player = await joinWorld(app, gm.world.id, 'player');
    for (const viewer of [null, stranger, player]) {
      const page = await detailAs(viewer, c.id);
      const shown = page.prompts.flatMap((p) => p.answers.map((a) => a.entryName));
      expect(shown).toEqual(['Open Harbour']);
      expect(page.prompts[0]!.answers[0]).toMatchObject({
        worldName: gm.world.name,
        worldSlug: gm.world.slug,
      });
      expect(page.prompts[0]!.answers[0]!.typeName).toBeTruthy();
      // The four that cannot be seen are counted, with no name; the trashed one is nothing at all.
      expect(page.prompts.map((p) => p.privateCount)).toEqual([0, 1, 1, 1, 1, 0]);
      const text = JSON.stringify(page);
      for (const name of NAMES) expect(text, name).not.toContain(name);
      // Never the entry's text, only its name, type and where to read it.
      expect(text).not.toContain('Summary of');
      expect(page.mine).toBeNull();
      expect(page.participants).toEqual([
        { worldName: gm.world.name, worldSlug: gm.world.slug, shownAnswers: 1, finished: false },
      ]);
      expect(page.participantCount).toBe(1);
      expect(page.otherParticipants).toBe(0);
    }
  });

  it('always shows a participant their own answers, with what the public can see of them', async () => {
    const { gm, c } = await matrix();
    const mine = (await detailAs(gm, c.id)).mine!;
    expect(mine.answers.map((a) => [a.entryName, a.shown])).toEqual([
      ['Open Harbour', true],
      ['Secret Cellar', false],
      ['Gated Tower', false],
      ['Dated Spire', false],
      ['Locked Library', false],
    ]);
    expect(mine.finished).toBe(false); // the trashed one no longer counts
    // Their own private ones are not counted a second time for them.
    const page = await detailAs(gm, c.id);
    expect(page.prompts.map((p) => p.privateCount)).toEqual([0, 0, 0, 0, 0, 0]);
    // Someone else's view of the same page still counts them.
    const visitor = await signUp(app, 'Visitor');
    expect((await detailAs(visitor, c.id)).prompts.map((p) => p.privateCount)).toEqual([
      0, 1, 1, 1, 1, 0,
    ]);
  });

  it('follows changes made after the answer was linked', async () => {
    const { gm, c, open, secret, locked } = await matrix();
    const shown = async () =>
      (await detailAs(null, c.id)).prompts.flatMap((p) => p.answers.map((a) => a.entryName)).sort();
    expect(await shown()).toEqual(['Open Harbour']);

    // Made public: appears. Made private again: gone.
    await gm.api.patch(`${gm.w}/entities/${secret.id}`, { visibility: 'public' });
    expect(await shown()).toEqual(['Open Harbour', 'Secret Cellar']);
    await gm.api.patch(`${gm.w}/entities/${secret.id}`, { visibility: 'gm' });
    expect(await shown()).toEqual(['Open Harbour']);
    // The page password is lifted: appears. Set again: gone.
    await gm.api.put(`${gm.w}/entities/${locked.id}/wiki-password`, { password: '' });
    expect(await shown()).toEqual(['Locked Library', 'Open Harbour']);
    await gm.api.put(`${gm.w}/entities/${locked.id}/wiki-password`, { password: 'again-again' });
    expect(await shown()).toEqual(['Open Harbour']);
    // Renamed: the new name shows. To the Trash: gone, and not counted. Restored: back.
    await gm.api.patch(`${gm.w}/entities/${open.id}`, { name: 'Renamed Harbour' });
    expect(await shown()).toEqual(['Renamed Harbour']);
    await gm.api.delete(`${gm.w}/entities/${open.id}`);
    expect(await shown()).toEqual([]);
    await gm.api.post(`${gm.w}/trash/${open.id}/restore`);
    expect(await shown()).toEqual(['Renamed Harbour']);

    // The wiki is closed, then given a password: nothing of the world, not even its name.
    for (const change of [{ enabled: false }, { enabled: true, password: 'sesame' }]) {
      await gm.api.patch(`${gm.w}/wiki-settings`, change);
      const page = await detailAs(null, c.id);
      const text = JSON.stringify(page);
      expect(page.prompts.flatMap((p) => p.answers)).toHaveLength(0);
      expect(text).not.toContain(gm.world.name);
      expect(text).not.toContain(gm.world.slug);
      expect(text).not.toContain('Renamed Harbour');
      expect(page.participants).toHaveLength(0);
      expect(page.participantCount).toBe(1);
      expect(page.otherParticipants).toBe(1);
      expect(page.prompts[0]!.privateCount).toBe(1);
      // The person still sees their own.
      expect((await detailAs(gm, c.id)).mine!.answers[0]).toMatchObject({
        entryName: 'Renamed Harbour',
        shown: false,
      });
    }
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: '' });
    expect(await shown()).toEqual(['Renamed Harbour']);
  });

  it('forgets a deleted world, and answers whose entries were erased', async () => {
    const { gm, c, open } = await matrix();
    expect((await detailAs(null, c.id)).participantCount).toBe(1);
    // Erased from the Trash for good: the answer is gone with it.
    await gm.api.delete(`${gm.w}/entities/${open.id}`);
    expect((await gm.api.delete(`${gm.w}/trash/${open.id}`)).statusCode).toBe(204);
    expect(
      await db.select().from(challengeAnswers).where(eq(challengeAnswers.entityId, open.id)),
    ).toHaveLength(0);
    expect((await gm.api.delete(gm.w)).statusCode).toBe(204);
    const page = await detailAs(null, c.id);
    expect(page.participantCount).toBe(0);
    expect(JSON.stringify(page)).not.toContain(gm.world.name);
    expect(
      await db
        .select()
        .from(challengeParticipants)
        .where(eq(challengeParticipants.worldId, gm.world.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(challengeAnswers).where(eq(challengeAnswers.worldId, gm.world.id)),
    ).toHaveLength(0);
  });

  it('keeps worlds that are not public to counts, and lists public ones by world name only', async () => {
    const c = await makeChallenge({ prompts: 2 });
    const open = await listedWorld('Public');
    const hidden = await signUpWithWorld(app, `Hidden ${unique()}`);
    const [p1] = (await detailAs(null, c.id)).prompts;
    await join(open, c.id, open.world.id);
    await join(hidden, c.id, hidden.world.id);
    const o = await entry(open, 'Visible Cove');
    const h = await entry(hidden, 'Invisible Cove');
    await answer(open, c.id, p1!.id, o.id);
    await answer(hidden, c.id, p1!.id, h.id);

    const page = await detailAs(null, c.id);
    expect(page.participantCount).toBe(2);
    expect(page.otherParticipants).toBe(1);
    expect(page.participants).toEqual([
      { worldName: open.world.name, worldSlug: open.world.slug, shownAnswers: 1, finished: false },
    ]);
    expect(page.prompts[0]!.answers.map((a) => a.entryName)).toEqual(['Visible Cove']);
    expect(page.prompts[0]!.privateCount).toBe(1);
    const text = JSON.stringify(page);
    expect(text).not.toContain('Invisible Cove');
    expect(text).not.toContain(hidden.world.name);
    // The people themselves are not named at all.
    expect(text).not.toContain(open.email);
    expect(text).not.toContain(hidden.email);
  });

  it('does not take an entry in the Trash as an answer', async () => {
    const c = await makeChallenge();
    const gm = await listedWorld('Trasher');
    await join(gm, c.id, gm.world.id);
    const gone = await entry(gm, 'About To Go');
    await gm.api.delete(`${gm.w}/entities/${gone.id}`);
    const [p1] = (await detailAs(null, c.id)).prompts;
    const res = await gm.api.put(`/challenges/${c.id}/answers/${p1!.id}`, { entityId: gone.id });
    expect(res.statusCode).toBe(400);
  });
});

describe('what a person sees about their challenges', () => {
  it('lists running challenges they joined, with progress and the end date', async () => {
    const c = await makeChallenge({ end: 2 });
    const done = await makeChallenge({ start: -9, end: -4 });
    const gm = await listedWorld('Mine');
    await join(gm, c.id, gm.world.id);
    const e = await entry(gm, 'Progress');
    const [p1] = (await detailAs(null, c.id)).prompts;
    await answer(gm, c.id, p1!.id, e.id);
    const res = await gm.api.get('/me/challenges');
    expect(res.statusCode).toBe(200);
    const items = res.json<{ items: MyChallenge[] }>().items;
    expect(items).toEqual([
      {
        id: c.id,
        title: c.title,
        endsOn: dayOffset(2),
        status: 'running',
        answered: 1,
        promptCount: 2,
        worldName: gm.world.name,
      },
    ]);
    expect(items.find((i) => i.id === done.id)).toBeUndefined();
    expect((await anonymous('GET', '/me/challenges')).statusCode).toBe(401);
  });
});
