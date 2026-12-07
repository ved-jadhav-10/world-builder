import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ManuscriptNode, WikiHome, WikiSavedProgress } from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { readerProgress, worlds } from '../src/db/schema';
import { apiClient, joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

/** A wiki call as a visitor: a session cookie (if signed in) and a wiki pass (if there is one). */
function call(method: 'GET' | 'PUT', slug: string, path: string, cookie = '', payload?: object) {
  return app.inject({
    method,
    url: `/api/wiki/${slug}${path}`,
    headers: cookie ? { cookie } : {},
    ...(payload ? { payload } : {}),
  });
}

/** What is stored for a world, straight from the table. */
const rowsFor = (worldId: string) =>
  db.select().from(readerProgress).where(eq(readerProgress.worldId, worldId));

/** A world with an open wiki and a book of three chapters. */
async function build() {
  const gm = await signUpWithWorld(app, `Progress ${Math.random().toString(36).slice(2, 8)}`);
  const node = async (kind: string, title: string, parentId: string | null = null) => {
    const res = await gm.api.post(`${gm.w}/manuscript/nodes`, { kind, title, parentId });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<ManuscriptNode>();
  };
  const book = await node('book', 'The Salt Road');
  const chapters: ManuscriptNode[] = [];
  for (const title of ['One', 'Two', 'Three']) {
    const chapter = await node('chapter', title, book.id);
    await node('scene', `${title} scene`, chapter.id);
    chapters.push(chapter);
  }
  const on = await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true });
  expect(on.statusCode, on.body).toBe(200);
  return { gm, chapters, slug: gm.world.slug };
}

describe('saved reading progress', () => {
  it('says "not signed in" to a visitor and refuses to save for them', async () => {
    const { gm, slug, chapters } = await build();
    const read = await call('GET', slug, '/progress');
    expect(read.statusCode).toBe(200);
    expect(read.json<WikiSavedProgress>()).toEqual({ signedIn: false, chapter: null });
    expect(read.headers['cache-control']).toContain('no-store');
    const save = await call('PUT', slug, '/progress', '', { chapter: chapters[0]!.id });
    expect(save.statusCode).toBe(401);
    expect(await rowsFor(gm.world.id)).toEqual([]);
  });

  it('remembers the chapter for a signed-in reader, moving back as well as forward', async () => {
    const { gm, slug, chapters } = await build();
    const reader = await signUp(app);
    expect((await call('GET', slug, '/progress', reader.cookie)).json()).toEqual({
      signedIn: true,
      chapter: null,
    });

    const put = (chapter: string) => call('PUT', slug, '/progress', reader.cookie, { chapter });
    expect((await put(chapters[1]!.id)).json()).toEqual({
      signedIn: true,
      chapter: chapters[1]!.id,
    });
    const read = async () =>
      (await call('GET', slug, '/progress', reader.cookie)).json<WikiSavedProgress>().chapter;
    expect(await read()).toBe(chapters[1]!.id);
    // Forward, then back to an earlier chapter, then to the start: each is what they chose.
    await put('end');
    expect(await read()).toBe('end');
    await put(chapters[0]!.id);
    expect(await read()).toBe(chapters[0]!.id);
    await put('start');
    expect(await read()).toBe('start');
    // One row, however many times it is changed.
    expect(await rowsFor(gm.world.id)).toHaveLength(1);
  });

  it('is changed only by a reader choosing: reading pages never moves it', async () => {
    const { slug, chapters } = await build();
    const reader = await signUp(app);
    await call('PUT', slug, '/progress', reader.cookie, { chapter: chapters[0]!.id });
    for (const path of [
      '',
      '?chapter=end',
      `?chapter=${chapters[2]!.id}`,
      '/timeline?chapter=end',
    ]) {
      expect((await call('GET', slug, path, reader.cookie)).statusCode).toBe(200);
    }
    const read = await call('GET', slug, '/progress', reader.cookie);
    expect(read.json<WikiSavedProgress>().chapter).toBe(chapters[0]!.id);
    // The wiki itself still answers for the chapter it is asked about, and the start by default.
    const home = (await call('GET', slug, '', reader.cookie)).json<WikiHome>();
    expect(home.progress).toBe('start');
  });

  it('keeps each reader’s place to themselves', async () => {
    const { gm, slug, chapters } = await build();
    const a = await signUp(app);
    const b = await signUp(app);
    const player = await joinWorld(app, gm.world.id, 'player');
    await call('PUT', slug, '/progress', a.cookie, { chapter: chapters[2]!.id });
    await call('PUT', slug, '/progress', player.cookie, { chapter: chapters[1]!.id });

    const chapterFor = async (cookie: string) =>
      (await call('GET', slug, '/progress', cookie)).json<WikiSavedProgress>().chapter;
    expect(await chapterFor(a.cookie)).toBe(chapters[2]!.id);
    expect(await chapterFor(player.cookie)).toBe(chapters[1]!.id);
    // Someone who saved nothing is not handed another's place, and neither is the GM.
    expect(await chapterFor(b.cookie)).toBeNull();
    expect(await chapterFor(gm.cookie)).toBeNull();

    // Saving does not touch anyone else's row.
    await call('PUT', slug, '/progress', b.cookie, { chapter: 'start' });
    expect(await chapterFor(a.cookie)).toBe(chapters[2]!.id);
    expect(await rowsFor(gm.world.id)).toHaveLength(3);
  });

  it('shows the GM nothing of it anywhere in the app', async () => {
    const { gm, slug, chapters } = await build();
    const reader = await signUp(app);
    await call('PUT', slug, '/progress', reader.cookie, { chapter: chapters[1]!.id });
    for (const path of ['/members', '/wiki-settings', '/activity']) {
      const res = await gm.api.get(`${gm.w}${path}`);
      expect(res.body, path).not.toContain(chapters[1]!.id);
    }
    expect(await rowsFor(gm.world.id)).toHaveLength(1);
  });

  it('is for any signed-in person, member or not, and per world', async () => {
    const first = await build();
    const second = await build();
    // A stranger to both worlds (not a member) reads both public wikis and keeps a place in each.
    const stranger = await signUp(app);
    await call('PUT', first.slug, '/progress', stranger.cookie, {
      chapter: first.chapters[0]!.id,
    });
    await call('PUT', second.slug, '/progress', stranger.cookie, { chapter: 'end' });
    const at = async (slug: string) =>
      (await call('GET', slug, '/progress', stranger.cookie)).json<WikiSavedProgress>().chapter;
    expect(await at(first.slug)).toBe(first.chapters[0]!.id);
    expect(await at(second.slug)).toBe('end');
    // Being a member of neither world gave them no way into the worlds themselves.
    const inside = await apiClient(app, stranger.cookie).get(`/worlds/${first.gm.world.id}`);
    expect(inside.statusCode).toBe(404);
  });

  it('only keeps a chapter of this book, the start or the end', async () => {
    const { gm, slug } = await build();
    const other = await build();
    const reader = await signUp(app);
    const put = (chapter: unknown) =>
      call('PUT', slug, '/progress', reader.cookie, { chapter } as object);
    expect((await put('chapter 2')).statusCode).toBe(400);
    expect((await put('')).statusCode).toBe(400);
    expect((await put(undefined)).statusCode).toBe(400);
    expect((await put('11111111-1111-4111-8111-111111111111')).statusCode).toBe(400);
    // A chapter of another world's book is not this book's.
    expect((await put(other.chapters[0]!.id)).statusCode).toBe(400);
    expect(await rowsFor(gm.world.id)).toEqual([]);
  });

  it('treats a chapter deleted since as the start, and keeps nothing odd', async () => {
    const { gm, slug, chapters } = await build();
    const reader = await signUp(app);
    await call('PUT', slug, '/progress', reader.cookie, { chapter: chapters[1]!.id });
    const del = await gm.api.delete(`${gm.w}/manuscript/nodes/${chapters[1]!.id}`);
    expect(del.statusCode).toBe(204);
    const saved = (await call('GET', slug, '/progress', reader.cookie)).json<WikiSavedProgress>();
    expect(saved.chapter).toBe(chapters[1]!.id);
    const home = (
      await call('GET', slug, `?chapter=${saved.chapter}`, reader.cookie)
    ).json<WikiHome>();
    expect(home.progress).toBe('start');
  });

  it('sits behind the wiki’s password, switch and address', async () => {
    const { gm, slug, chapters } = await build();
    const reader = await signUp(app);
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'saltroad' });

    // Locked: signed in or not, nothing is read or saved without the pass.
    const locked = await call('GET', slug, '/progress', reader.cookie);
    expect(locked.statusCode).toBe(401);
    expect(locked.json()).toEqual({ locked: true, world: { name: gm.world.name } });
    const refused = await call('PUT', slug, '/progress', reader.cookie, {
      chapter: chapters[0]!.id,
    });
    expect(refused.statusCode).toBe(401);
    expect(await rowsFor(gm.world.id)).toEqual([]);

    const unlock = await app.inject({
      method: 'POST',
      url: `/api/wiki/${slug}/unlock`,
      payload: { password: 'saltroad' },
    });
    const pass = unlock.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    const both = `${reader.cookie}; ${pass}`;
    const put = await call('PUT', slug, '/progress', both, { chapter: chapters[0]!.id });
    expect(put.statusCode, put.body).toBe(200);
    expect((await call('GET', slug, '/progress', both)).json<WikiSavedProgress>()).toEqual({
      signedIn: true,
      chapter: chapters[0]!.id,
    });
    // The pass alone, with no account, is a reader with nothing saved.
    expect((await call('GET', slug, '/progress', pass)).json()).toEqual({
      signedIn: false,
      chapter: null,
    });
    expect((await call('PUT', slug, '/progress', pass, { chapter: 'end' })).statusCode).toBe(401);

    // A wiki that is switched off says nothing, and saves nothing.
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    expect((await call('GET', slug, '/progress', both)).statusCode).toBe(404);
    expect((await call('PUT', slug, '/progress', both, { chapter: 'end' })).statusCode).toBe(404);
    expect((await call('GET', 'no-such-wiki', '/progress', reader.cookie)).statusCode).toBe(404);
  });

  it('goes when the world goes', async () => {
    const { gm, slug, chapters } = await build();
    const reader = await signUp(app);
    await call('PUT', slug, '/progress', reader.cookie, { chapter: chapters[0]!.id });
    expect(await rowsFor(gm.world.id)).toHaveLength(1);
    await db.delete(worlds).where(eq(worlds.id, gm.world.id));
    expect(await rowsFor(gm.world.id)).toEqual([]);
  });
});
