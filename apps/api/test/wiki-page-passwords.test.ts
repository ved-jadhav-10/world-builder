import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  DiscoverPage,
  Entity,
  GalleryImage,
  SearchResult,
  WikiEntry,
  WikiGraph,
  WikiHome,
  WikiPageLock,
  WikiTimeline,
  WikiUpdatesPage,
  WorldExport,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { wikiPagePasswords, worlds } from '../src/db/schema';
import { outbox } from '../src/lib/mailer';
import { runWikiDigest } from '../src/modules/wiki/follow';
import { signPagePass } from '../src/modules/wiki/service';
import { multipartForm, signUp, signUpWithWorld, joinWorld, type TestApp } from './helpers';

/*
 * A password on one wiki page, for beta readers. The page's name and type stay in every list so
 * links do not break; everything else of it waits for the password. See modules/wiki/page-locks.ts.
 */

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());
beforeEach(() => {
  outbox.length = 0;
});

const PAGE_PASSWORD = 'lantern-keeper';
const SUMMARY = 'Keeps the drowned lamp.';
const ARTICLE = 'She hides a brass lantern under the pier.';
const NOTE = 'smuggles rum for her';

const visit = (url: string, cookie = '') =>
  app.inject({ method: 'GET', url: `/api/wiki/${url}`, headers: cookie ? { cookie } : {} });

const png = () =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: '#3a7a5a' } })
    .png()
    .toBuffer();

/** The cookie to send back: every cookie a response set, as `name=value` pairs. */
const cookieOf = (res: { cookies: { name: string; value: string }[] }) =>
  res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');

/**
 * An open wiki with a locked page (Mira, with a summary, another name, an article, a picture, a
 * date and a link with a note), a second locked page (Tam, another password), and plain pages.
 */
async function build() {
  const gm = await signUpWithWorld(app, `Locks ${Math.random().toString(36).slice(2, 8)}`);
  const { api, w } = gm;
  const entity = async (type: string, name: string, extra: object = {}) => {
    const res = await api.post(`${w}/entities`, {
      typeId: gm.typeId(type),
      name,
      visibility: 'public',
      ...extra,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const mira = await entity('character', 'Mira Vey', {
    summary: SUMMARY,
    aliases: ['Lamp Wife'],
    startDay: 50,
    body: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: ARTICLE }] }],
    },
  });
  const tam = await entity('character', 'Old Tam', { summary: 'A ferryman.' });
  const vesh = await entity('location', 'Vesh', { summary: 'A harbour town.' });
  const types = (await api.get(`${w}/relationship-types`)).json<{ id: string; key: string }[]>();
  const link = await api.post(`${w}/relationships`, {
    sourceId: vesh.id,
    targetId: mira.id,
    typeId: types.find((type) => type.key === 'located_in')!.id,
    notes: NOTE,
  });
  expect(link.statusCode, link.body).toBe(201);

  const form = multipartForm(
    { entityId: mira.id, visibility: 'public', caption: 'The lantern', portrait: 'true' },
    { name: 'p.png', type: 'image/png', data: await png() },
  );
  const upload = await app.inject({
    method: 'POST',
    url: `/api${w}/images`,
    headers: { cookie: gm.cookie, ...form.headers },
    payload: form.payload,
  });
  expect(upload.statusCode, upload.body).toBe(201);
  const picture = upload.json<GalleryImage>();

  expect((await api.patch(`${w}/wiki-settings`, { enabled: true })).statusCode).toBe(200);
  const lock = async (id: string, password = PAGE_PASSWORD) => {
    const res = await api.put(`${w}/entities/${id}/wiki-password`, { password });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<WikiPageLock>();
  };
  await lock(mira.id);
  await lock(tam.id, 'ferry-pass');
  const unlock = (id: string, password: string, cookie = '') =>
    app.inject({
      method: 'POST',
      url: `/api/wiki/${gm.world.slug}/entries/${id}/unlock`,
      headers: cookie ? { cookie } : {},
      payload: { password },
    });
  const slug = gm.world.slug;
  return { gm, mira, tam, vesh, picture, lock, unlock, slug };
}

describe('setting a password on a page', () => {
  it('tells the GM only whether there is one, and removes it with an empty string', async () => {
    const { gm, mira, vesh, lock } = await build();
    expect(
      (await gm.api.get(`${gm.w}/entities/${mira.id}/wiki-password`)).json<WikiPageLock>(),
    ).toEqual({ hasPassword: true });
    expect(
      (await gm.api.get(`${gm.w}/entities/${vesh.id}/wiki-password`)).json<WikiPageLock>(),
    ).toEqual({ hasPassword: false });
    const [row] = await db
      .select()
      .from(wikiPagePasswords)
      .where(eq(wikiPagePasswords.entityId, mira.id));
    // Stored as a hash, never the password, and never part of the entry the GM reads back.
    expect(row!.passwordHash).not.toContain(PAGE_PASSWORD);
    const entry = await gm.api.get(`${gm.w}/entities/${mira.id}`);
    expect(entry.body).not.toContain(row!.passwordHash);
    expect(await lock(mira.id, '')).toEqual({ hasPassword: false });
    expect(
      (await gm.api.get(`${gm.w}/entities/${mira.id}/wiki-password`)).json<WikiPageLock>(),
    ).toEqual({ hasPassword: false });
  });

  it('is for the owner and co-GMs, and not in a preview', async () => {
    const { gm, mira } = await build();
    const path = `${gm.w}/entities/${mira.id}/wiki-password`;
    const coGm = await joinWorld(app, gm.world.id, 'editor');
    expect((await coGm.api.put(path, { password: 'co-gm-word' })).statusCode).toBe(200);
    for (const role of ['player', 'reader'] as const) {
      const member = await joinWorld(app, gm.world.id, role);
      expect((await member.api.get(path)).statusCode, role).toBe(403);
      expect((await member.api.put(path, { password: 'x' })).statusCode, role).toBe(403);
    }
    const stranger = await signUp(app);
    expect((await stranger.api.get(path)).statusCode).toBe(404);
    expect((await stranger.api.put(path, { password: 'x' })).statusCode).toBe(404);
    const signedOut = await app.inject({ method: 'GET', url: `/api${path}` });
    expect(signedOut.statusCode).toBe(401);
    const preview = await app.inject({
      method: 'PUT',
      url: `/api${path}`,
      headers: { cookie: gm.cookie, 'x-view-as': 'player' },
      payload: { password: 'nope-nope' },
    });
    expect(preview.statusCode).toBe(403);
  });

  it('refuses an entry from another world or one that does not exist', async () => {
    const { gm } = await build();
    const other = await build();
    const path = (id: string) => `${gm.w}/entities/${id}/wiki-password`;
    expect((await gm.api.put(path(other.mira.id), { password: 'x' })).statusCode).toBe(404);
    expect(
      (await gm.api.put(path('11111111-1111-4111-8111-111111111111'), { password: 'x' }))
        .statusCode,
    ).toBe(404);
  });
});

describe('reading a locked page', () => {
  it('keeps the name and type in the lists and leaves out the rest', async () => {
    const { slug, mira, tam, vesh } = await build();
    const res = await visit(`${slug}?chapter=end`);
    const home = res.json<WikiHome>();
    const card = (id: string) => home.entries.find((entry) => entry.id === id)!;
    expect(card(mira.id)).toMatchObject({
      name: 'Mira Vey',
      typeKey: 'character',
      locked: true,
      summary: '',
      aliases: [],
    });
    expect(card(tam.id)).toMatchObject({ name: 'Old Tam', locked: true, summary: '' });
    expect(card(vesh.id)).toMatchObject({ locked: false, summary: 'A harbour town.' });
    expect(home.types.map((type) => type.key).sort()).toEqual(['character', 'location']);
    expect(res.body).not.toContain(SUMMARY);
    expect(res.body).not.toContain('Lamp Wife');
  });

  it('gives no way to find a locked page by what is in it', async () => {
    const { slug, mira } = await build();
    // The wiki's search is a filter over the names and other names in the list it was sent, so a
    // word that is only in the page's content cannot match when the list does not carry it.
    const home = (await visit(`${slug}?chapter=end`)).json<WikiHome>();
    const matches = (word: string) =>
      home.entries
        .filter(
          (entry) =>
            entry.name.toLowerCase().includes(word) ||
            entry.aliases.some((alias) => alias.toLowerCase().includes(word)) ||
            entry.summary.toLowerCase().includes(word),
        )
        .map((entry) => entry.id);
    for (const word of ['lantern', 'drowned', 'lamp', 'brass']) expect(matches(word)).toEqual([]);
    expect(matches('mira')).toEqual([mira.id]);
  });

  it('answers a page with only its name and type, and refuses the content', async () => {
    const { slug, mira } = await build();
    const res = await visit(`${slug}/entries/${mira.id}?chapter=end`);
    expect(res.statusCode, res.body).toBe(200);
    const entry = res.json<WikiEntry>();
    expect(entry).toMatchObject({
      name: 'Mira Vey',
      locked: true,
      summary: '',
      aliases: [],
      fields: [],
      body: null,
      links: [],
      images: [],
      type: { key: 'character' },
    });
    for (const word of [ARTICLE, SUMMARY, 'Lamp Wife', NOTE, 'The lantern']) {
      expect(res.body).not.toContain(word);
    }
  });

  it('gives the page to a reader with its password, and remembers them', async () => {
    const { slug, mira, unlock } = await build();
    const wrong = await unlock(mira.id, 'not-it');
    expect(wrong.statusCode).toBe(403);
    expect(wrong.headers['set-cookie']).toBeUndefined();
    expect(wrong.json()).toMatchObject({ message: 'That is not the password' });

    const right = await unlock(mira.id, PAGE_PASSWORD);
    expect(right.statusCode, right.body).toBe(200);
    const cookie = cookieOf(right);
    expect(cookie).toContain('wikip_');
    expect(String(right.headers['set-cookie'])).toMatch(/HttpOnly/);

    const entry = (await visit(`${slug}/entries/${mira.id}?chapter=end`, cookie)).json<WikiEntry>();
    expect(entry).toMatchObject({ locked: false, summary: SUMMARY, aliases: ['Lamp Wife'] });
    expect(JSON.stringify(entry.body)).toContain(ARTICLE);
    expect(entry.images).toHaveLength(1);
    expect(entry.links).toHaveLength(1);
    // The list now carries the summary for this reader, and still not for anyone else.
    const home = (await visit(`${slug}?chapter=end`, cookie)).json<WikiHome>();
    expect(home.entries.find((e) => e.id === mira.id)).toMatchObject({
      locked: false,
      summary: SUMMARY,
    });
    const other = (await visit(`${slug}/entries/${mira.id}?chapter=end`)).json<WikiEntry>();
    expect(other.locked).toBe(true);
  });

  it('opens only the page the password belongs to, and keeps passes side by side', async () => {
    const { slug, mira, tam, unlock } = await build();
    const first = cookieOf(await unlock(mira.id, PAGE_PASSWORD));
    // Mira's pass does not open Tam's page, and Mira's password is not Tam's.
    const tamWith = (cookie: string) =>
      visit(`${slug}/entries/${tam.id}?chapter=end`, cookie).then((res) => res.json<WikiEntry>());
    expect((await tamWith(first)).locked).toBe(true);
    expect((await unlock(tam.id, PAGE_PASSWORD, first)).statusCode).toBe(403);
    // Tam's own password adds a pass next to Mira's: both stay open.
    const both = cookieOf(await unlock(tam.id, 'ferry-pass', first));
    expect((await tamWith(both)).locked).toBe(false);
    const miraNow = await visit(`${slug}/entries/${mira.id}?chapter=end`, both);
    expect(miraNow.json<WikiEntry>().locked).toBe(false);
  });

  it('ends every pass when the password is changed or removed', async () => {
    const { slug, mira, lock, unlock } = await build();
    const cookie = cookieOf(await unlock(mira.id, PAGE_PASSWORD));
    const locked = async (as = cookie) =>
      (await visit(`${slug}/entries/${mira.id}?chapter=end`, as)).json<WikiEntry>().locked;
    expect(await locked()).toBe(false);

    await lock(mira.id, 'a-new-word');
    expect(await locked()).toBe(true);
    expect((await unlock(mira.id, PAGE_PASSWORD)).statusCode).toBe(403);
    const fresh = cookieOf(await unlock(mira.id, 'a-new-word'));
    expect(await locked(fresh)).toBe(false);

    // Removing the password opens the page to everyone; putting one back locks the old pass out.
    await lock(mira.id, '');
    expect(await locked('')).toBe(false);
    await lock(mira.id, 'a-new-word');
    expect(await locked(fresh)).toBe(true);
  });

  it('does not accept a pass that was changed, has run out or is for another page', async () => {
    const { slug, gm, mira, unlock } = await build();
    const cookie = cookieOf(await unlock(mira.id, PAGE_PASSWORD));
    const at = async (as: string) =>
      (await visit(`${slug}/entries/${mira.id}?chapter=end`, as)).json<WikiEntry>().locked;
    expect(await at(cookie)).toBe(false);
    expect(await at(cookie.slice(0, -1) + (cookie.endsWith('a') ? 'b' : 'a'))).toBe(true);
    expect(await at(cookie.replace(/\.\d+\./, '.9999999999999.'))).toBe(true);

    const [world] = await db.select().from(worlds).where(eq(worlds.id, gm.world.id));
    const [lock] = await db
      .select()
      .from(wikiPagePasswords)
      .where(eq(wikiPagePasswords.entityId, mira.id));
    const old = signPagePass(world!, mira.id, lock!.passwordHash, Date.now() - 31 * 86_400_000);
    expect(await at(`wikip_${world!.id}=${old}`)).toBe(true);
    const good = signPagePass(world!, mira.id, lock!.passwordHash);
    expect(await at(`wikip_${world!.id}=${good}`)).toBe(false);
    // A pass signed for some other page opens nothing here.
    const other = await build();
    const [otherLock] = await db
      .select()
      .from(wikiPagePasswords)
      .where(eq(wikiPagePasswords.entityId, other.mira.id));
    const wrongWorld = signPagePass(world!, other.mira.id, otherLock!.passwordHash);
    expect(await at(`wikip_${world!.id}=${wrongWorld}`)).toBe(true);
  });

  it('keeps a locked picture to those with the pass, in the page and as a file', async () => {
    const { slug, mira, picture, unlock } = await build();
    for (const kind of ['file', 'thumbnail']) {
      const url = `${slug}/images/${picture.id}/${kind}`;
      expect((await visit(url)).statusCode, kind).toBe(404);
    }
    const cookie = cookieOf(await unlock(mira.id, PAGE_PASSWORD));
    for (const kind of ['file', 'thumbnail']) {
      const res = await visit(`${slug}/images/${picture.id}/${kind}`, cookie);
      expect(res.statusCode, kind).toBe(200);
      expect(res.headers['content-type']).toBe('image/webp');
    }
  });

  it('leaves a locked page’s note off the page at the other end of a link', async () => {
    const { slug, mira, vesh, unlock } = await build();
    const linkOf = async (cookie = '') =>
      (await visit(`${slug}/entries/${vesh.id}?chapter=end`, cookie))
        .json<WikiEntry>()
        .links.find((entryLink) => entryLink.other.id === mira.id)!;
    // The link and the name stay (so nothing breaks); the note, which is Mira's content, waits.
    expect(await linkOf()).toMatchObject({ other: { name: 'Mira Vey' }, notes: '' });
    const cookie = cookieOf(await unlock(mira.id, PAGE_PASSWORD));
    expect(await linkOf(cookie)).toMatchObject({ notes: NOTE });
  });

  it('keeps a locked page on the timeline and the connections, without its summary', async () => {
    const { slug, mira, unlock } = await build();
    const timeline = async (cookie = '') =>
      (await visit(`${slug}/timeline?chapter=end`, cookie)).json<WikiTimeline>();
    const events = (t: WikiTimeline) => t.years.flatMap((year) => year.events);
    const locked = events(await timeline()).find((event) => event.id === mira.id)!;
    expect(locked).toMatchObject({ name: 'Mira Vey', typeKey: 'character', summary: '' });
    const cookie = cookieOf(await unlock(mira.id, PAGE_PASSWORD));
    expect(events(await timeline(cookie)).find((event) => event.id === mira.id)!.summary).toBe(
      SUMMARY,
    );

    const graph = (await visit(`${slug}/graph?chapter=end`)).json<WikiGraph>();
    expect(graph.nodes.find((node) => node.id === mira.id)).toMatchObject({
      name: 'Mira Vey',
      typeKey: 'character',
    });
    expect(graph.edges).toHaveLength(1);
  });

  it('needs the wiki’s own password first, when it has one', async () => {
    const { gm, slug, mira, unlock } = await build();
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'whole-wiki' });
    expect((await unlock(mira.id, PAGE_PASSWORD)).statusCode).toBe(401);
    const world = await app.inject({
      method: 'POST',
      url: `/api/wiki/${slug}/unlock`,
      payload: { password: 'whole-wiki' },
    });
    const wikiCookie = cookieOf(world);
    const page = await unlock(mira.id, PAGE_PASSWORD, wikiCookie);
    expect(page.statusCode, page.body).toBe(200);
    const both = `${wikiCookie}; ${cookieOf(page)}`;
    expect((await visit(`${slug}/entries/${mira.id}`, both)).json<WikiEntry>().locked).toBe(false);
    // The page's pass alone is not the wiki's.
    expect((await visit(`${slug}/entries/${mira.id}`, cookieOf(page))).statusCode).toBe(401);
  });

  it('answers the same for a page that is not on the wiki, so nothing about it is told', async () => {
    const { gm, slug, unlock, lock } = await build();
    const hidden = await gm.api.post(`${gm.w}/entities`, {
      typeId: gm.typeId('character'),
      name: 'Hidden Locked',
      visibility: 'gm',
    });
    const id = hidden.json<Entity>().id;
    await lock(id);
    const tryIt = await unlock(id, 'anything');
    expect(tryIt.statusCode).toBe(200);
    expect(tryIt.headers['set-cookie']).toBeUndefined();
    expect((await unlock('11111111-1111-4111-8111-111111111111', 'anything')).statusCode).toBe(200);
    expect((await visit(`${slug}/entries/${id}`)).statusCode).toBe(404);
  });
});

describe('what a locked page does not give away elsewhere', () => {
  it('is not quoted in notices or the emailed summary, only named', async () => {
    const gm = await signUpWithWorld(app, `Notices ${Math.random().toString(36).slice(2, 8)}`);
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true });
    const reader = await signUp(app, 'A Reader');
    expect(
      (await reader.api.put(`/wiki/${gm.world.slug}/follow`, { emailDigest: true })).statusCode,
    ).toBe(200);

    const made = await gm.api.post(`${gm.w}/entities`, {
      typeId: gm.typeId('character'),
      name: 'Locked Newcomer',
      summary: SUMMARY,
      aliases: ['Lamp Wife'],
      visibility: 'gm',
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: ARTICLE }] }],
      },
    });
    const id = made.json<Entity>().id;
    expect(
      (await gm.api.put(`${gm.w}/entities/${id}/wiki-password`, { password: PAGE_PASSWORD }))
        .statusCode,
    ).toBe(200);
    expect(
      (await gm.api.patch(`${gm.w}/entities/${id}`, { visibility: 'public' })).statusCode,
    ).toBe(200);

    const notices = await reader.api.get('/me/wiki-updates');
    const page = notices.json<WikiUpdatesPage>();
    expect(page.items.map((item) => item.entry.name)).toEqual(['Locked Newcomer']);
    for (const word of [SUMMARY, ARTICLE, 'Lamp Wife']) expect(notices.body).not.toContain(word);

    expect(await runWikiDigest(db, new Date(Date.now() + 25 * 3_600_000))).toBeGreaterThan(0);
    const mail = outbox.find((m) => m.subject.includes(gm.world.name))!;
    expect(mail.text).toContain('Locked Newcomer');
    for (const text of [mail.text, mail.html]) {
      for (const word of [SUMMARY, ARTICLE, 'Lamp Wife', PAGE_PASSWORD]) {
        expect(text).not.toContain(word);
      }
    }
  });

  it('does not make a locked page’s picture the cover on the discover page', async () => {
    const { gm, mira, lock } = await build();
    await gm.api.patch(`${gm.w}/wiki-settings`, { listed: true });
    const cover = async () => {
      const res = await app.inject({ method: 'GET', url: '/api/discover?q=' + gm.world.name });
      const item = res.json<DiscoverPage>().items.find((i) => i.slug === gm.world.slug);
      expect(item, res.body).toBeDefined();
      return item!.coverImageId;
    };
    expect(await cover()).toBeNull();
    await lock(mira.id, '');
    expect(await cover()).not.toBeNull();
  });

  it('leaves the app’s own search for members alone, and keeps the hash out of exports', async () => {
    const { gm, mira } = await build();
    // The password guards the public wiki only; people in the world read the page as before.
    const player = await joinWorld(app, gm.world.id, 'player');
    const res = await gm.api.get(`${gm.w}/entities/${mira.id}`);
    expect(res.statusCode).toBe(200);
    const search = await player.api.get(`${gm.w}/search?q=Mira`);
    expect(search.statusCode, search.body).toBe(200);
    expect(search.json<SearchResult[]>().length).toBeGreaterThan(0);

    const [row] = await db
      .select()
      .from(wikiPagePasswords)
      .where(eq(wikiPagePasswords.entityId, mira.id));
    for (const audience of ['public', 'player', '']) {
      const exported = await gm.api.get(`${gm.w}/export${audience ? `?audience=${audience}` : ''}`);
      expect(exported.statusCode, `${audience} ${exported.body.slice(0, 200)}`).toBe(200);
      expect(exported.body).not.toContain(row!.passwordHash);
      expect(exported.body).not.toContain('wiki_page_passwords');
    }
    const publicExport = (await gm.api.get(`${gm.w}/export?audience=public`)).json<WorldExport>();
    // The GM asked for this copy, so it keeps the page's words (see the milestone notes).
    expect(publicExport.entities.find((e) => e.id === mira.id)?.summary).toBe(SUMMARY);
  });

  it('goes with the entry when it is deleted for good', async () => {
    const { mira } = await build();
    await db.execute(sql`delete from entities where id = ${mira.id}`);
    const left = await db
      .select()
      .from(wikiPagePasswords)
      .where(eq(wikiPagePasswords.entityId, mira.id));
    expect(left).toEqual([]);
  });
});

describe('guessing a page password', () => {
  let limited: TestApp;
  beforeAll(async () => {
    limited = await buildApp({ rateLimits: true });
  });
  afterAll(() => limited.close());

  it('is slowed down after ten tries in ten minutes, right or wrong', async () => {
    const gm = await signUpWithWorld(limited, `Guess ${Math.random().toString(36).slice(2, 8)}`);
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true });
    const made = await gm.api.post(`${gm.w}/entities`, {
      typeId: gm.typeId('character'),
      name: 'Guarded',
      visibility: 'public',
    });
    const id = made.json<Entity>().id;
    await gm.api.put(`${gm.w}/entities/${id}/wiki-password`, { password: PAGE_PASSWORD });
    const guess = (password: string) =>
      limited.inject({
        method: 'POST',
        url: `/api/wiki/${gm.world.slug}/entries/${id}/unlock`,
        payload: { password },
      });
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await guess(`wrong-${i}`)).statusCode);
    expect(statuses).toEqual(Array(10).fill(403));
    const next = await guess('wrong-again');
    expect(next.statusCode).toBe(429);
    expect(next.headers['retry-after']).toBeDefined();
    // Even the right password waits its turn once the allowance is spent.
    expect((await guess(PAGE_PASSWORD)).statusCode).toBe(429);
  });
});
