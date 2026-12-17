import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AtlasMap,
  Entity,
  EntityType,
  ManuscriptNode,
  MapFeature,
  Progression,
  WikiEntry,
  WikiGraph,
  WikiHome,
  WikiMaps,
  WikiMapView,
  WikiSettings,
  WikiTimeline,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { env } from '../src/env';
import { tilingIdle } from '../src/modules/atlas/tiling';
import { apiClient, joinWorld, multipartForm, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

/** Calls the public wiki as a visitor: no session, only the cookie a password unlock gave. */
const visit = (url: string, cookie = '') =>
  app.inject({ method: 'GET', url: `/api/wiki/${url}`, headers: cookie ? { cookie } : {} });

/**
 * A small book: three chapters of one scene each. Mira is public from the start and changes her
 * name in chapter 2; the Drowned King is public but held back until chapter 3; the Smuggler is
 * for the GM alone.
 */
async function build() {
  const gm = await signUpWithWorld(app, `Wiki ${Math.random().toString(36).slice(2, 8)}`);
  const { api, w } = gm;
  const node = async (kind: string, title: string, parentId: string | null = null) => {
    const res = await api.post(`${w}/manuscript/nodes`, { kind, title, parentId });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<ManuscriptNode>();
  };
  const entity = async (type: string, name: string, extra: object = {}) => {
    const res = await api.post(`${w}/entities`, { typeId: gm.typeId(type), name, ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const progress = async (entityId: string, payload: object) => {
    const res = await api.post(`${w}/entities/${entityId}/progressions`, payload);
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Progression>();
  };

  const book = await node('book', 'The Salt Road');
  const chapters = [];
  const scenes = [];
  for (const title of ['Landfall', 'The Guild', 'What Lies Beneath']) {
    const chapter = await node('chapter', title, book.id);
    chapters.push(chapter);
    scenes.push(await node('scene', `${title} scene`, chapter.id));
  }

  const mira = await entity('character', 'Mira Vey', {
    visibility: 'public',
    summary: 'A harbour pilot.',
    body: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'She knows every channel.' }] },
        {
          type: 'secretBlock',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'She sank the ferry.' }] },
          ],
        },
      ],
    },
  });
  const king = await entity('character', 'The Drowned King', {
    visibility: 'public',
    summary: 'He sleeps under the lamp tower.',
    revealNodeId: chapters[2]!.id,
  });
  const smuggler = await entity('character', 'Old Tam', { visibility: 'gm' });
  const vesh = await entity('location', 'Vesh', { visibility: 'public' });

  // Chapter 2: Mira takes the Guild's name. A public change, set on that chapter's scene.
  await progress(mira.id, {
    title: 'Sworn to the Guild',
    sceneId: scenes[1]!.id,
    visibility: 'public',
    changes: { name: 'Pilot-Captain Vey', summary: 'Sworn to the Tide Guild.' },
  });
  // A change only the GM knows of must never show.
  await progress(mira.id, {
    title: 'Turned',
    sceneId: scenes[0]!.id,
    visibility: 'gm',
    changes: { summary: 'Secretly the King’s creature.' },
  });

  const link = await api.post(`${w}/relationships`, {
    sourceId: mira.id,
    targetId: vesh.id,
    typeId: (await api.get(`${w}/relationship-types`))
      .json<{ id: string; key: string }[]>()
      .find((type) => type.key === 'located_in')!.id,
  });
  expect(link.statusCode, link.body).toBe(201);
  const kingLink = await api.post(`${w}/relationships`, {
    sourceId: king.id,
    targetId: vesh.id,
    typeId: (await api.get(`${w}/relationship-types`))
      .json<{ id: string; key: string }[]>()
      .find((type) => type.key === 'located_in')!.id,
  });
  expect(kingLink.statusCode, kingLink.body).toBe(201);

  const on = await api.patch(`${w}/wiki-settings`, { enabled: true, intro: 'Welcome aboard.' });
  expect(on.statusCode, on.body).toBe(200);
  return { gm, chapters, scenes, mira, king, smuggler, vesh, slug: gm.world.slug };
}

describe('the reader wiki', () => {
  it('does not exist until the owner turns it on', async () => {
    const gm = await signUpWithWorld(app, `Closed ${Math.random().toString(36).slice(2, 8)}`);
    expect((await visit(gm.world.slug)).statusCode).toBe(404);
    const settings = (await gm.api.get(`${gm.w}/wiki-settings`)).json<WikiSettings>();
    expect(settings).toMatchObject({ enabled: false, hasPassword: false, available: true });
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true });
    expect((await visit(gm.world.slug)).statusCode).toBe(200);
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    expect((await visit(gm.world.slug)).statusCode).toBe(404);
  });

  it('shows a new reader only what is public and not held back', async () => {
    const { slug } = await build();
    const res = await visit(slug);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['x-robots-tag']).toContain('noai');
    const home = res.json<WikiHome>();
    expect(home.world).toMatchObject({ intro: 'Welcome aboard.' });
    expect(home.progress).toBe('start');
    expect(home.entries.map((entry) => entry.name).sort()).toEqual(['Mira Vey', 'Vesh']);
    // Chapter numbers only: titles can spoil, and are off unless the owner asks.
    expect(home.chapters.map((chapter) => chapter.label)).toEqual([
      'Chapter 1',
      'Chapter 2',
      'Chapter 3',
    ]);
    expect(home.types.map((type) => [type.key, type.count])).toEqual([
      ['character', 1],
      ['location', 1],
    ]);
  });

  it('shows each entry as it stood at the reader’s chapter', async () => {
    const { slug, chapters, mira } = await build();
    const at = async (chapter: string) =>
      (await visit(`${slug}/entries/${mira.id}?chapter=${chapter}`)).json<WikiEntry>();

    const early = await at(chapters[0]!.id);
    expect(early.name).toBe('Mira Vey');
    expect(early.summary).toBe('A harbour pilot.');

    const later = await at(chapters[1]!.id);
    expect(later.name).toBe('Pilot-Captain Vey');
    expect(later.summary).toBe('Sworn to the Tide Guild.');
    expect((await at('end')).name).toBe('Pilot-Captain Vey');

    // The list uses the same name, so the index never gives the change away early.
    const home = (await visit(`${slug}?chapter=${chapters[0]!.id}`)).json<WikiHome>();
    expect(home.entries.map((entry) => entry.name)).toContain('Mira Vey');
    expect(JSON.stringify(home)).not.toContain('Pilot-Captain');
  });

  it('never sends secret blocks, GM-only changes or GM entries', async () => {
    const { slug, mira, smuggler } = await build();
    const entry = await visit(`${slug}/entries/${mira.id}?chapter=end`);
    expect(entry.body).toContain('She knows every channel.');
    expect(entry.body).not.toContain('sank the ferry');
    expect(entry.body).not.toContain('creature');
    expect((await visit(`${slug}/entries/${smuggler.id}?chapter=end`)).statusCode).toBe(404);
    expect((await visit(`${slug}?chapter=end`)).body).not.toContain('Old Tam');
  });

  it('holds an entry back until its chapter has been read, links and all', async () => {
    const { slug, chapters, king, vesh } = await build();
    const kingAt = (chapter: string) => visit(`${slug}/entries/${king.id}?chapter=${chapter}`);
    expect((await kingAt('start')).statusCode).toBe(404);
    expect((await kingAt(chapters[1]!.id)).statusCode).toBe(404);
    expect((await kingAt(chapters[2]!.id)).statusCode).toBe(200);
    expect((await kingAt('end')).statusCode).toBe(200);

    const names = async (chapter: string) =>
      (await visit(`${slug}/entries/${vesh.id}?chapter=${chapter}`))
        .json<WikiEntry>()
        .links.map((link) => link.other.name);
    expect(await names(chapters[0]!.id)).toEqual(['Mira Vey']);
    expect(await names(chapters[1]!.id)).toEqual(['Pilot-Captain Vey']);
    expect((await names('end')).sort()).toEqual(['Pilot-Captain Vey', 'The Drowned King']);
  });

  it('treats a chapter it does not know as the start', async () => {
    const { slug } = await build();
    const home = (
      await visit(`${slug}?chapter=11111111-1111-4111-8111-111111111111`)
    ).json<WikiHome>();
    expect(home.progress).toBe('start');
    expect(home.entries.map((entry) => entry.name)).not.toContain('The Drowned King');
    expect((await visit(`${slug}?chapter=nonsense`)).statusCode).toBe(400);
  });

  it('can show chapter titles when the owner asks', async () => {
    const { gm, slug } = await build();
    await gm.api.patch(`${gm.w}/wiki-settings`, { showChapterTitles: true });
    const home = (await visit(slug)).json<WikiHome>();
    expect(home.chapters[2]!.label).toBe('Chapter 3: What Lies Beneath');
  });

  it('can sit behind a password', async () => {
    const { gm, slug, mira } = await build();
    const set = await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'saltroad' });
    expect(set.json<WikiSettings>().hasPassword).toBe(true);

    const locked = await visit(slug);
    expect(locked.statusCode).toBe(401);
    expect(locked.json()).toEqual({ locked: true, world: { name: gm.world.name } });
    expect((await visit(`${slug}/entries/${mira.id}`)).statusCode).toBe(401);

    const unlock = (password: string) =>
      app.inject({ method: 'POST', url: `/api/wiki/${slug}/unlock`, payload: { password } });
    expect((await unlock('wrong')).statusCode).toBe(403);
    const ok = await unlock('saltroad');
    expect(ok.statusCode, ok.body).toBe(200);
    const cookie = ok.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    expect(cookie).toContain('wiki_');
    expect((await visit(slug, cookie)).statusCode).toBe(200);

    // A new password ends the passes handed out under the old one.
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'another-word' });
    expect((await visit(slug, cookie)).statusCode).toBe(401);
    // Removing it opens the wiki again.
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: '' });
    expect((await visit(slug)).statusCode).toBe(200);
  });

  it('leaves its settings to the owner and co-GMs', async () => {
    const { gm } = await build();
    const player = await joinWorld(app, gm.world.id, 'player');
    expect((await player.api.get(`${gm.w}/wiki-settings`)).statusCode).toBe(403);
    expect((await player.api.patch(`${gm.w}/wiki-settings`, { enabled: false })).statusCode).toBe(
      403,
    );
  });

  it('keeps the spoiler gate out of what players and readers are sent', async () => {
    const { gm, king, chapters } = await build();
    const full = (await gm.api.get(`${gm.w}/entities/${king.id}`)).json<Entity>();
    expect(full.revealNodeId).toBe(chapters[2]!.id);
    const reader = await joinWorld(app, gm.world.id, 'reader');
    const seen = (await reader.api.get(`${gm.w}/entities/${king.id}`)).json<Entity>();
    expect(seen.revealNodeId).toBeNull();

    // The gate must be a chapter or scene of this world.
    const other = await signUpWithWorld(app, 'Elsewhere');
    const theirs = (
      await other.api.post(`${other.w}/manuscript/nodes`, { kind: 'book', title: 'B' })
    ).json<ManuscriptNode>();
    const bad = await gm.api.patch(`${gm.w}/entities/${king.id}`, { revealNodeId: theirs.id });
    expect(bad.statusCode).toBe(404);
    const cleared = await gm.api.patch(`${gm.w}/entities/${king.id}`, { revealNodeId: null });
    expect(cleared.json<Entity>().revealNodeId).toBeNull();
  });

  it('leaves GM-only fields out', async () => {
    const { gm, slug, mira } = await build();
    const type = gm.types.find((t: EntityType) => t.key === 'character')!;
    const fieldSchema = type.fieldSchema.map((field, index) =>
      index === 0 ? { ...field, gmOnly: true } : field,
    );
    const first = type.fieldSchema[0]!;
    const second = type.fieldSchema.find((field) => field.type === 'text' && field !== first);
    await gm.api.patch(`${gm.w}/entity-types/${type.id}`, { fieldSchema });
    await gm.api.patch(`${gm.w}/entities/${mira.id}`, {
      fields: {
        ...(first.type === 'text' ? { [first.key]: 'for the GM alone' } : {}),
        ...(second ? { [second.key]: 'plain to see' } : {}),
      },
    });
    const entry = (await visit(`${slug}/entries/${mira.id}?chapter=end`)).json<WikiEntry>();
    expect(entry.fields.map((field) => field.key)).not.toContain(first.key);
    expect(JSON.stringify(entry)).not.toContain('for the GM alone');
    if (second)
      expect(entry.fields.find((field) => field.key === second.key)?.text).toBe('plain to see');
  });
});

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const spoiler = (chapterId: string, ...content: object[]) => ({
  type: 'spoilerBlock',
  attrs: { chapterId },
  content,
});

describe('spoiler blocks in articles', () => {
  /** A public article with a block for chapter 2, one for chapter 3, one nested and one with no chapter. */
  async function withLore() {
    const world = await build();
    const { gm, chapters, king } = world;
    const extra = await gm.api.post(`${gm.w}/manuscript/nodes`, {
      kind: 'chapter',
      title: 'Cut chapter',
      parentId: (await gm.api.get(`${gm.w}/manuscript`))
        .json<ManuscriptNode[]>()
        .find((node) => node.kind === 'book')!.id,
    });
    const cut = extra.json<ManuscriptNode>();
    const body = {
      type: 'doc',
      content: [
        p('The lamp tower stands at the harbour mouth.'),
        spoiler(chapters[1]!.id, p('The Guild keeps its ledgers here.')),
        spoiler(
          chapters[2]!.id,
          p('Something sleeps beneath it.'),
          { type: 'mention', attrs: { id: king.id, label: 'The Drowned King' } },
          spoiler(chapters[1]!.id, p('Nested note for chapter two.')),
        ),
        spoiler(cut.id, p('From a chapter that was later cut.')),
        spoiler('', p('No chapter chosen yet.')),
      ],
    };
    const made = await gm.api.post(`${gm.w}/entities`, {
      typeId: gm.typeId('location'),
      name: 'Lamp Tower',
      visibility: 'public',
      body,
    });
    expect(made.statusCode, made.body).toBe(201);
    const tower = made.json<Entity>();
    const removed = await gm.api.delete(`${gm.w}/manuscript/nodes/${cut.id}`);
    expect(removed.statusCode, removed.body).toBeLessThan(300);
    return { ...world, tower, cut };
  }

  it('hides a block until its chapter has been read, then shows just its content', async () => {
    const { slug, chapters, tower } = await withLore();
    const at = async (chapter: string) => {
      const res = await visit(`${slug}/entries/${tower.id}?chapter=${chapter}`);
      expect(res.statusCode, res.body).toBe(200);
      return res;
    };

    const start = await at('start');
    expect(start.body).toContain('The lamp tower stands');
    expect(start.body).not.toContain('Guild keeps its ledgers');
    expect(start.body).not.toContain('sleeps beneath');

    const two = await at(chapters[1]!.id);
    expect(two.body).toContain('Guild keeps its ledgers');
    expect(two.body).not.toContain('sleeps beneath');
    // The inner block belongs to the unrevealed outer one, so it waits with it.
    expect(two.body).not.toContain('Nested note');

    const three = await at(chapters[2]!.id);
    expect(three.body).toContain('Guild keeps its ledgers');
    expect(three.body).toContain('sleeps beneath');
    expect(three.body).toContain('Nested note for chapter two.');
  });

  it('never sends the node or a chapter id, whatever the reader has read', async () => {
    const { slug, chapters, tower, cut } = await withLore();
    for (const chapter of ['start', chapters[0]!.id, chapters[1]!.id, chapters[2]!.id, 'end']) {
      const res = await visit(`${slug}/entries/${tower.id}?chapter=${chapter}`);
      for (const secret of [
        'spoilerBlock',
        'chapterId',
        chapters[1]!.id,
        chapters[2]!.id,
        cut.id,
      ]) {
        expect(res.body, `${chapter}: ${secret}`).not.toContain(secret);
      }
    }
  });

  it('keeps a block whose chapter was deleted, or never chosen, until the whole story', async () => {
    const { slug, chapters, tower } = await withLore();
    const last = chapters[2]!.id;
    const beforeEnd = (await visit(`${slug}/entries/${tower.id}?chapter=${last}`)).body;
    expect(beforeEnd).not.toContain('later cut');
    expect(beforeEnd).not.toContain('No chapter chosen');
    const end = (await visit(`${slug}/entries/${tower.id}?chapter=end`)).body;
    expect(end).toContain('From a chapter that was later cut.');
    expect(end).toContain('No chapter chosen yet.');
  });

  it('does not let a mention inside a hidden block reach the page or its connections', async () => {
    const { slug, chapters, tower, king } = await withLore();
    // The article's mention of the King is in a block for chapter 3; links come from the link
    // table alone, and the article text is the only place the tower names him.
    const early = (
      await visit(`${slug}/entries/${tower.id}?chapter=${chapters[1]!.id}`)
    ).json<WikiEntry>();
    expect(JSON.stringify(early)).not.toContain(king.id);
    expect(JSON.stringify(early)).not.toContain('Drowned King');
    expect(early.links).toEqual([]);
    const late = (await visit(`${slug}/entries/${tower.id}?chapter=end`)).json<WikiEntry>();
    expect(JSON.stringify(late.body)).toContain(king.id);
  });

  it('is ordinary content inside the app', async () => {
    const { gm, tower, chapters } = await withLore();
    const own = (await gm.api.get(`${gm.w}/entities/${tower.id}`)).json<Entity>();
    expect(JSON.stringify(own.body)).toContain('Guild keeps its ledgers');
    expect(JSON.stringify(own.body)).toContain(chapters[1]!.id);
    const player = await joinWorld(app, gm.world.id, 'player');
    const seen = (await player.api.get(`${gm.w}/entities/${tower.id}`)).json<Entity>();
    expect(JSON.stringify(seen.body)).toContain('sleeps beneath');
    // Players get the words, but not the block or the manuscript chapter it names.
    expect(JSON.stringify(seen.body)).not.toContain('spoilerBlock');
    for (const chapter of chapters) expect(JSON.stringify(seen.body)).not.toContain(chapter.id);
    // Searching and exporting treat the block as plain content too.
    const found = await player.api.get(`${gm.w}/search?q=ledgers`);
    expect(found.statusCode, found.body).toBe(200);
  });
});

describe('the wiki timeline', () => {
  /** Scenes dated 1000, 2000 and 3000; events before, between and after them. */
  async function withEvents() {
    const world = await build();
    const { gm, scenes, chapters } = world;
    for (const [index, day] of [1000, 2000, 3000].entries()) {
      const res = await gm.api.patch(`${gm.w}/manuscript/nodes/${scenes[index]!.id}`, {
        inWorldDay: day,
      });
      expect(res.statusCode, res.body).toBe(200);
    }
    const event = async (name: string, extra: object) => {
      const res = await gm.api.post(`${gm.w}/entities`, {
        typeId: gm.typeId('event'),
        name,
        visibility: 'public',
        ...extra,
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json<Entity>();
    };
    await event('The Landing', { startDay: 900 });
    await event('The Oath', { startDay: 1900, summary: 'Mira swears to the Guild.' });
    await event('The Long Siege', { startDay: 1950, endDay: 2900 });
    await event('The Awakening', { startDay: 2900 });
    await event('The Last Tide', { startDay: 5000 });
    await event('Private Plot', { startDay: 950, visibility: 'gm' });
    await event('Held Back Rising', { startDay: 800, revealNodeId: chapters[2]!.id });
    return world;
  }

  const timelineAt = async (slug: string, chapter: string) => {
    const res = await visit(`${slug}/timeline?chapter=${chapter}`);
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json<WikiTimeline>();
    return { res, data, names: data.years.flatMap((y) => y.events.map((e) => e.name)) };
  };

  it('lists public dated events as of the reader’s chapter', async () => {
    const { slug, chapters } = await withEvents();
    expect((await timelineAt(slug, chapters[0]!.id)).names).toEqual(['The Landing']);
    const two = await timelineAt(slug, chapters[1]!.id);
    expect(two.names).toEqual(['The Landing', 'The Oath', 'The Long Siege']);
    expect((await timelineAt(slug, chapters[2]!.id)).names).toEqual([
      'Held Back Rising',
      'The Landing',
      'The Oath',
      'The Long Siege',
      'The Awakening',
    ]);
    const end = await timelineAt(slug, 'end');
    expect(end.names).toContain('The Last Tide');
    expect(end.res.headers['x-robots-tag']).toContain('noai');
  });

  it('never shows private events, and holds back gated ones', async () => {
    const { slug, chapters } = await withEvents();
    for (const chapter of ['start', chapters[0]!.id, chapters[1]!.id, chapters[2]!.id, 'end']) {
      const { res } = await timelineAt(slug, chapter);
      expect(res.body).not.toContain('Private Plot');
    }
    expect((await timelineAt(slug, chapters[1]!.id)).res.body).not.toContain('Held Back Rising');
  });

  it('gives away no end date while a period is still running', async () => {
    const { slug, chapters } = await withEvents();
    const two = await timelineAt(slug, chapters[1]!.id);
    const siege = two.data.years.flatMap((y) => y.events).find((e) => e.name === 'The Long Siege');
    expect(siege!.when).toMatch(/^From /);
    const three = await timelineAt(slug, chapters[2]!.id);
    const done = three.data.years.flatMap((y) => y.events).find((e) => e.name === 'The Long Siege');
    expect(done!.when).toContain(' to ');
  });

  it('shows nothing dated while the scenes read so far have no date', async () => {
    const { slug, chapters } = await build();
    expect((await timelineAt(slug, 'start')).data.years).toEqual([]);
    expect((await timelineAt(slug, chapters[0]!.id)).data.years).toEqual([]);
  });

  it('never names a scene, and sits behind the same lock and switch', async () => {
    const { gm, slug, scenes, chapters } = await withEvents();
    const { res } = await timelineAt(slug, chapters[2]!.id);
    for (const hidden of [...scenes.map((scene) => scene.id), 'inWorldDay', 'sceneId']) {
      expect(res.body).not.toContain(hidden);
    }

    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'saltroad' });
    const locked = await visit(`${slug}/timeline`);
    expect(locked.statusCode).toBe(401);
    expect(locked.json()).toEqual({ locked: true, world: { name: gm.world.name } });
    const unlock = await app.inject({
      method: 'POST',
      url: `/api/wiki/${slug}/unlock`,
      payload: { password: 'saltroad' },
    });
    const cookie = unlock.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    expect((await visit(`${slug}/timeline`, cookie)).statusCode).toBe(200);

    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    expect((await visit(`${slug}/timeline`, cookie)).statusCode).toBe(404);
  });

  it('is closed by default like the rest of the wiki', async () => {
    const gm = await signUpWithWorld(app, `Closed ${Math.random().toString(36).slice(2, 8)}`);
    expect((await visit(`${gm.world.slug}/timeline`)).statusCode).toBe(404);
  });
});

describe('maps on the wiki', () => {
  const png = () =>
    sharp({ create: { width: 512, height: 512, channels: 3, background: '#3a7a5a' } })
      .png()
      .toBuffer();
  const reveal = [
    [0.1, 0.1],
    [0.5, 0.1],
    [0.5, 0.5],
    [0.1, 0.5],
  ];

  /** The book from `build`, a public map "Salt Coast" and a GM-only map, and scenes with days. */
  async function withMaps() {
    const world = await build();
    const { gm, scenes, mira, king, smuggler } = world;
    for (const [index, day] of [1000, 2000, 3000].entries()) {
      const res = await gm.api.patch(`${gm.w}/manuscript/nodes/${scenes[index]!.id}`, {
        inWorldDay: day,
      });
      expect(res.statusCode, res.body).toBe(200);
    }
    const makeMap = async (name: string, visibility: string, extra: object = {}) => {
      const form = multipartForm(
        { name, visibility, description: `About ${name}` },
        { name: 'map.png', type: 'image/png', data: await png() },
      );
      const res = await app.inject({
        method: 'POST',
        url: `/api${gm.w}/maps`,
        headers: { cookie: gm.cookie, ...form.headers },
        payload: form.payload,
      });
      expect(res.statusCode, res.body).toBe(201);
      await tilingIdle();
      const id = res.json<AtlasMap>().id;
      if (Object.keys(extra).length) {
        const patched = await gm.api.patch(`${gm.w}/maps/${id}`, extra);
        expect(patched.statusCode, patched.body).toBe(200);
      }
      return id;
    };
    const item = async (mapId: string, payload: object) => {
      const res = await gm.api.post(`${gm.w}/maps/${mapId}/features`, {
        kind: 'pin',
        points: [[0.3, 0.3]],
        visibility: 'public',
        ...payload,
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json<MapFeature>();
    };
    const coast = await makeMap('Salt Coast', 'public');
    const hidden = await makeMap('Smugglers Cove', 'gm');
    const view = async (chapter: string, mapId = coast) => {
      const res = await visit(`${world.slug}/maps/${mapId}?chapter=${chapter}`);
      expect(res.statusCode, res.body).toBe(200);
      return { res, data: res.json<WikiMapView>() };
    };
    const labels = async (chapter: string, mapId = coast) =>
      (await view(chapter, mapId)).data.items.map((i) => i.label || i.entry?.name).sort();
    return { ...world, mira, king, smuggler, coast, hidden, makeMap, item, view, labels, gm };
  }

  it('lists public maps only, with a thumbnail address, and answers for a private one as for a missing one', async () => {
    const { slug, coast, hidden } = await withMaps();
    const list = await visit(`${slug}/maps`);
    expect(list.statusCode, list.body).toBe(200);
    expect(list.headers['x-robots-tag']).toContain('noai');
    const data = list.json<WikiMaps>();
    expect(data.maps.map((m) => m.name)).toEqual(['Salt Coast']);
    expect(data.maps[0]!.thumbnailUrl).toContain(`/api/wiki/${slug}/maps/${coast}/thumbnail`);
    expect(list.body).not.toContain('Smugglers Cove');

    const missing = await visit(`${slug}/maps/${randomUUID()}`);
    for (const path of ['', '/tiles/0/0/0', '/thumbnail']) {
      const res = await visit(`${slug}/maps/${hidden}${path}`);
      expect(res.statusCode, path).toBe(404);
      expect(res.body).toBe((await visit(`${slug}/maps/${randomUUID()}${path}`)).body);
    }
    expect(missing.statusCode).toBe(404);
    // The tiles and the thumbnail of a public map are served.
    const tile = await visit(`${slug}/maps/${coast}/tiles/0/0/0`);
    expect(tile.statusCode).toBe(200);
    expect(tile.headers['content-type']).toBe('image/webp');
    expect(tile.headers['x-robots-tag']).toContain('noai');
    expect((await visit(`${slug}/maps/${coast}/thumbnail`)).statusCode).toBe(200);
  });

  it('sends only items the public sees, never GM notes, GM layers, height or reveal areas', async () => {
    const { gm, coast, item, view, labels } = await withMaps();
    const secretLayer = await gm.api.post(`${gm.w}/maps/${coast}/layers`, {
      name: 'Smuggler routes',
    });
    const openLayer = await gm.api.post(`${gm.w}/maps/${coast}/layers`, { name: 'Roads' });
    await item(coast, {
      label: 'Lighthouse',
      notes: 'Visible to all',
      gmNotes: 'The key is under the mat',
      layerId: openLayer.json<{ id: string }>().id,
    });
    await item(coast, { label: 'Secret dock', visibility: 'gm' });
    await item(coast, {
      label: 'Hidden stash',
      visibility: 'gm',
      layerId: secretLayer.json<{ id: string }>().id,
    });
    await item(coast, { label: 'Players only', visibility: 'player' });
    const { res, data } = await view('end');
    expect(await labels('end')).toEqual(['Lighthouse']);
    expect(data.layers.map((l) => l.name)).toEqual(['Roads']);
    for (const leak of [
      'under the mat',
      'gmNotes',
      'Smuggler',
      'Secret dock',
      'Players only',
      'heightVersion',
      'relief',
      'fogEnabled',
      'visibility',
      'validFromDay',
      'pointDays',
    ]) {
      expect(res.body, leak).not.toContain(leak);
    }
  });

  it('drops items tied to entries the reader cannot see, and names the rest as of their chapter', async () => {
    const { chapters, mira, king, smuggler, coast, item, labels, view } = await withMaps();
    await item(coast, { label: 'Own label' });
    await item(coast, { entityId: mira.id });
    await item(coast, { entityId: king.id, label: 'Sunken tower' });
    await item(coast, { entityId: smuggler.id, label: 'Tam hideout' });
    expect(await labels('start')).toEqual(['Mira Vey', 'Own label']);
    expect(await labels(chapters[1]!.id)).toEqual(['Own label', 'Pilot-Captain Vey']);
    expect(await labels(chapters[2]!.id)).toEqual([
      'Own label',
      'Pilot-Captain Vey',
      'Sunken tower',
    ]);
    // Nothing named after a secret, and no id of one, at any point.
    for (const chapter of ['start', chapters[0]!.id, chapters[2]!.id, 'end']) {
      const { res } = await view(chapter);
      expect(res.body).not.toContain('Tam hideout');
      expect(res.body).not.toContain(smuggler.id);
    }
    const early = (await view('start')).res.body;
    expect(early).not.toContain('Sunken tower');
    expect(early).not.toContain(king.id);
  });

  it('shows dated items only while they hold on the latest day read', async () => {
    const { chapters, coast, item, labels, view } = await withMaps();
    await item(coast, { label: 'Always' });
    await item(coast, { label: 'Not yet', validFromDay: 1500 });
    await item(coast, { label: 'Fading', validToDay: 1500 });
    // Scenes are dated 1000, 2000 and 3000; before the first there is no day to judge by.
    expect(await labels('start')).toEqual(['Always']);
    expect(await labels(chapters[0]!.id)).toEqual(['Always', 'Fading']);
    expect(await labels(chapters[1]!.id)).toEqual(['Always', 'Not yet']);
    expect(await labels('end')).toEqual(['Always', 'Fading', 'Not yet']);
    expect((await view(chapters[1]!.id)).res.body).not.toContain('1500');
  });

  it('follows the reader’s own date for the pins of entries that wait for a date', async () => {
    const { gm, coast, item, labels, chapters, slug } = await withMaps();
    const place = async (name: string, extra: object) => {
      const res = await gm.api.post(`${gm.w}/entities`, {
        typeId: gm.typeId('location'),
        name,
        visibility: 'public',
        ...extra,
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json<Entity>();
    };
    const late = await place('Lamp Tower', { revealDay: 2000 });
    const secret = await place('Hidden Vault', { visibility: 'gm' });
    await item(coast, { label: 'Pin of the tower', entityId: late.id });
    await item(coast, {
      kind: 'path',
      label: 'Road to the tower',
      points: [
        [0.1, 0.1],
        [0.4, 0.4],
      ],
      entityId: late.id,
    });
    await item(coast, { label: 'Pin of the vault', entityId: secret.id });
    await item(coast, { label: 'Plain pin' });
    // The world's "today" is not set, which used to hide the pins of every dated entry; the
    // reader's chapter decides instead, and only entries the reader may see have a pin.
    expect(await labels('start')).toEqual(['Plain pin']);
    expect(await labels(chapters[0]!.id)).toEqual(['Plain pin']);
    const second = await labels(chapters[1]!.id);
    expect(second).toEqual(['Pin of the tower', 'Plain pin', 'Road to the tower']);
    expect(await labels('end')).toEqual(['Pin of the tower', 'Plain pin', 'Road to the tower']);
    // The vault is GM-only: no pin and no mention of it, whatever the chapter.
    const body = (await visit(`${slug}/maps/${coast}?chapter=end`)).body;
    expect(body).not.toMatch(/vault/i);
  });

  it('shows no dated item while the scenes read have no in-world day', async () => {
    const world = await build();
    const { gm, slug, chapters } = world;
    const form = multipartForm(
      { name: 'Undated book', visibility: 'public' },
      { name: 'map.png', type: 'image/png', data: await png() },
    );
    const made = await app.inject({
      method: 'POST',
      url: `/api${gm.w}/maps`,
      headers: { cookie: gm.cookie, ...form.headers },
      payload: form.payload,
    });
    await tilingIdle();
    const mapId = made.json<AtlasMap>().id;
    for (const payload of [{ label: 'Plain' }, { label: 'Dated', validFromDay: 5 }]) {
      await gm.api.post(`${gm.w}/maps/${mapId}/features`, {
        kind: 'pin',
        points: [[0.5, 0.5]],
        visibility: 'public',
        ...payload,
      });
    }
    const at = async (chapter: string) =>
      (await visit(`${slug}/maps/${mapId}?chapter=${chapter}`))
        .json<WikiMapView>()
        .items.map((i) => i.label);
    expect(await at(chapters[1]!.id)).toEqual(['Plain']);
    expect(await at('end')).toEqual(['Plain', 'Dated']);
  });

  it('cuts a dated journey off where the party has got to', async () => {
    const { chapters, coast, item, view } = await withMaps();
    await item(coast, {
      kind: 'journey',
      label: 'The crossing',
      points: [
        [0.1, 0.9],
        [0.5, 0.9],
        [0.9, 0.9],
      ],
      pointDays: [500, 2000, 4000],
    });
    expect((await view('start')).data.items).toHaveLength(0);
    const second = (await view(chapters[1]!.id)).data.items[0]!;
    expect(second.points).toEqual([
      [0.1, 0.9],
      [0.5, 0.9],
    ]);
    expect((await view('end')).data.items[0]!.points).toHaveLength(3);
  });

  it('puts fog over the tiles as the public sees them, and drops items under it', async () => {
    const { gm, slug, makeMap, item, view } = await withMaps();
    const fogMap = await makeMap('Wilds', 'public', { fogEnabled: true });
    await item(fogMap, { label: 'Camp', points: [[0.3, 0.3]] });
    await item(fogMap, { label: 'Dragon lair', points: [[0.8, 0.8]] });
    await item(fogMap, { kind: 'reveal', label: 'Start area', points: reveal, visibility: 'gm' });
    const { res, data } = await view('end', fogMap);
    expect(data.items.map((i) => i.label)).toEqual(['Camp']);
    // The viewer is told only that there is fog (so it will not zoom toward areas), not where.
    expect(data.map.fogged).toBe(true);
    expect((await view('end')).data.map.fogged).toBe(false);
    expect(res.body).not.toContain('Dragon lair');
    expect(res.body).not.toContain('Start area');

    const preview = apiClient(app, gm.cookie, { 'x-view-as': 'public' });
    for (const tile of ['1/0/0', '1/1/1', '0/0/0']) {
      const wiki = await visit(`${slug}/maps/${fogMap}/tiles/${tile}`);
      const inApp = await preview.get(`${gm.w}/maps/${fogMap}/tiles/${tile}`);
      expect(wiki.statusCode, tile).toBe(200);
      expect(wiki.rawPayload.equals(inApp.rawPayload), tile).toBe(true);
      expect(wiki.headers['cache-control']).toContain('no-cache');
    }
    // A tile wholly outside the revealed square is plain fog, not the picture.
    const covered = await visit(`${slug}/maps/${fogMap}/tiles/1/1/1`);
    const { data: pixels, info } = await sharp(covered.rawPayload)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const at = (128 * info.width + 128) * info.channels;
    expect(Math.abs(pixels[at]! - 0x0f)).toBeLessThanOrEqual(3);
    expect(Math.abs(pixels[at + 1]! - 0x17)).toBeLessThanOrEqual(3);
    // The thumbnail of a fogged map is plain fog too.
    const thumb = await visit(`${slug}/maps/${fogMap}/thumbnail`);
    const gmThumb = await gm.api.get(`${gm.w}/maps/${fogMap}/thumbnail`);
    expect(thumb.rawPayload.equals(gmThumb.rawPayload)).toBe(false);
  });

  it('links to another map only when that map is public', async () => {
    const { coast, hidden, makeMap, item, view } = await withMaps();
    const inner = await makeMap('Harbour', 'public');
    await item(coast, { label: 'To harbour', linkMapId: inner });
    await item(coast, { label: 'To cove', linkMapId: hidden });
    const items = (await view('end')).data.items;
    expect(items.find((i) => i.label === 'To harbour')!.linkMapId).toBe(inner);
    expect(items.find((i) => i.label === 'To cove')!.linkMapId).toBeNull();
    expect((await view('end')).res.body).not.toContain(hidden);
  });

  it('sits behind the same password, switch and wiki setting as the pages', async () => {
    const { gm, slug, coast } = await withMaps();
    const paths = [
      `${slug}/maps`,
      `${slug}/maps/${coast}`,
      `${slug}/maps/${coast}/tiles/0/0/0`,
      `${slug}/maps/${coast}/thumbnail`,
    ];
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'saltroad' });
    for (const path of paths) {
      const locked = await visit(path);
      expect(locked.statusCode, path).toBe(401);
      expect(locked.json()).toEqual({ locked: true, world: { name: gm.world.name } });
    }
    const unlock = await app.inject({
      method: 'POST',
      url: `/api/wiki/${slug}/unlock`,
      payload: { password: 'saltroad' },
    });
    const cookie = unlock.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    for (const path of paths) expect((await visit(path, cookie)).statusCode, path).toBe(200);
    // A password-protected wiki's pictures are not kept by shared caches.
    expect((await visit(paths[2]!, cookie)).headers['cache-control']).toContain('private');

    await gm.api.patch(`${gm.w}/wiki-settings`, { password: '' });
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    for (const path of paths) expect((await visit(path)).statusCode, path).toBe(404);

    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true });
    const was = env.publicWikis;
    env.publicWikis = false;
    try {
      for (const path of paths) expect((await visit(path)).statusCode, path).toBe(404);
    } finally {
      env.publicWikis = was;
    }
  });

  it('is closed by default like the rest of the wiki', async () => {
    const gm = await signUpWithWorld(app, `Closed ${Math.random().toString(36).slice(2, 8)}`);
    expect((await visit(`${gm.world.slug}/maps`)).statusCode).toBe(404);
  });
});

describe('wares linked to entries on the wiki', () => {
  it('takes the link off a ware whose entry the reader cannot see', async () => {
    const { gm, chapters } = await build();
    const make = async (typeKey: string, name: string, extra: object = {}) => {
      const res = await gm.api.post(`${gm.w}/entities`, {
        typeId: gm.typeId(typeKey),
        name,
        ...extra,
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json<Entity>();
    };
    const secret = await make('item', 'Black Pearl', { visibility: 'gm' });
    const later = await make('item', 'Drowned Crown', {
      visibility: 'public',
      revealNodeId: chapters[2]!.id,
    });
    const open = await make('item', 'Brass Lantern', { visibility: 'public' });
    const shop = await make('location', 'The Rusty Anchor', {
      visibility: 'public',
      fields: {
        wares: [
          { name: 'Rope', price: '1 gp', entityId: secret.id },
          { name: 'Crown', price: '9 gp', entityId: later.id },
          { name: 'Lantern', price: '2 gp', entityId: open.id },
        ],
      },
    });
    const slug = gm.world.slug;
    const early = await visit(`${slug}/entries/${shop.id}?chapter=start`);
    expect(early.statusCode, early.body).toBe(200);
    expect(early.body).toContain('Rope');
    for (const hidden of [secret.id, later.id, 'entityId']) {
      expect(early.body).not.toContain(hidden);
    }
    expect((await visit(`${slug}/entries/${shop.id}?chapter=end`)).body).not.toContain(secret.id);
  });
});

describe('the connections graph on the wiki', () => {
  const graphAt = async (slug: string, chapter: string, cookie = '') => {
    const res = await visit(`${slug}/graph?chapter=${chapter}`, cookie);
    expect(res.statusCode, res.body).toBe(200);
    return { res, data: res.json<WikiGraph>() };
  };
  const names = (data: WikiGraph) => data.nodes.map((node) => node.name).sort();

  /** `build()` links Mira and the Drowned King to Vesh; this adds one of each kind of trap. */
  async function withLinks() {
    const world = await build();
    const { gm, mira, king, smuggler, vesh, scenes } = world;
    const types = (await gm.api.get(`${gm.w}/relationship-types`)).json<
      { id: string; key: string; label: string }[]
    >();
    const typeId = (key: string) => types.find((type) => type.key === key)!.id;
    const link = async (sourceId: string, targetId: string, notes = '', key = 'ally_of') => {
      const res = await gm.api.post(`${gm.w}/relationships`, {
        sourceId,
        targetId,
        typeId: typeId(key),
        notes,
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json<{ id: string }>();
    };
    return {
      ...world,
      types,
      typeId,
      link,
      scene: (i: number) => scenes[i]!,
      smuggler,
      mira,
      king,
      vesh,
    };
  }

  it('shows linked public entries as the reader knows them, and holds back what is not yet reached', async () => {
    const { slug, chapters } = await withLinks();
    const first = (await graphAt(slug, chapters[0]!.id)).data;
    expect(names(first)).toEqual(['Mira Vey', 'Vesh']);
    expect(first.edges).toHaveLength(1);
    expect(first.edges[0]).toMatchObject({ label: expect.any(String), timed: false });

    // Chapter 2: Mira has taken the Guild's name. The King is still held back.
    const second = (await graphAt(slug, chapters[1]!.id)).data;
    expect(names(second)).toEqual(['Pilot-Captain Vey', 'Vesh']);

    // Chapter 3 and the end: the King, and his link to Vesh, appear.
    for (const chapter of [chapters[2]!.id, 'end']) {
      const later = (await graphAt(slug, chapter)).data;
      expect(names(later)).toEqual(['Pilot-Captain Vey', 'The Drowned King', 'Vesh']);
      expect(later.edges).toHaveLength(2);
      expect(later.types.map((type) => type.key).sort()).toEqual(['character', 'location']);
    }
    // Nothing read yet: Mira and Vesh are still public from the start.
    expect(names((await graphAt(slug, 'start')).data)).toEqual(['Mira Vey', 'Vesh']);
  });

  it('leaves out links to GM-only entries, deleted links and entries with no links', async () => {
    const { gm, slug, mira, king, vesh, smuggler, link } = await withLinks();
    await link(smuggler.id, mira.id, 'Owes her a debt.');
    await link(vesh.id, smuggler.id);
    const gone = await link(mira.id, king.id);
    const del = await gm.api.delete(`${gm.w}/relationships/${gone.id}`);
    expect(del.statusCode, del.body).toBe(204);
    // A public entry nobody links to is not a node.
    await gm.api.post(`${gm.w}/entities`, {
      typeId: gm.typeId('character'),
      name: 'Lonely Bosun',
      visibility: 'public',
    });

    const { res, data } = await graphAt(slug, 'end');
    expect(names(data)).toEqual(['Pilot-Captain Vey', 'The Drowned King', 'Vesh']);
    expect(data.edges).toHaveLength(2);
    expect(res.body).not.toContain('Old Tam');
    expect(res.body).not.toContain(smuggler.id);
    expect(res.body).not.toContain('Lonely Bosun');
  });

  it('never sends link notes, dates or anything from the manuscript', async () => {
    const { gm, slug, mira, vesh, link, scene, chapters } = await withLinks();
    const made = await link(mira.id, vesh.id, 'Smuggles salt for the Guild.', 'enemy_of');
    await gm.api.patch(`${gm.w}/relationships/${made.id}`, { validFromDay: 12, validToDay: 99 });
    const change = await gm.api.post(`${gm.w}/entities/${mira.id}/progressions`, {
      title: 'Notes changed',
      sceneId: scene(0).id,
      visibility: 'public',
      changes: { relationships: [{ relationshipId: made.id, notes: 'Now she knows the truth.' }] },
    });
    expect(change.statusCode, change.body).toBe(201);

    for (const chapter of ['start', chapters[0]!.id, 'end']) {
      const { res } = await graphAt(slug, chapter);
      for (const secret of [
        'Smuggles salt',
        'Now she knows',
        'notes',
        'validFromDay',
        'validToDay',
        'sceneId',
        scene(0).id,
      ]) {
        expect(res.body).not.toContain(secret);
      }
    }
    const { data } = await graphAt(slug, 'end');
    expect(data.edges.find((edge) => edge.id === made.id)).toMatchObject({ timed: true });
  });

  it('follows changes to links: an ended link goes from that chapter on, a new kind is renamed', async () => {
    const { gm, slug, mira, vesh, link, scene, chapters, typeId, types } = await withLinks();
    const made = await link(mira.id, vesh.id, '', 'ally_of');
    const progress = async (changes: object, sceneIndex: number) => {
      const res = await gm.api.post(`${gm.w}/entities/${mira.id}/progressions`, {
        title: 'The link changes',
        sceneId: scene(sceneIndex).id,
        visibility: 'public',
        changes,
      });
      expect(res.statusCode, res.body).toBe(201);
    };
    await progress({ relationships: [{ relationshipId: made.id, typeId: typeId('enemy_of') }] }, 1);
    await progress({ relationships: [{ relationshipId: made.id, ended: true }] }, 2);

    const labelOf = (data: WikiGraph) => data.edges.find((edge) => edge.id === made.id)?.label;
    const ally = types.find((type) => type.key === 'ally_of')!.label;
    const rival = types.find((type) => type.key === 'enemy_of')!.label;
    expect(labelOf((await graphAt(slug, chapters[0]!.id)).data)).toBe(ally);
    expect(labelOf((await graphAt(slug, chapters[1]!.id)).data)).toBe(rival);
    expect(labelOf((await graphAt(slug, chapters[2]!.id)).data)).toBeUndefined();
    // A GM-only change to a link is not the reader's business.
    const secret = await link(mira.id, vesh.id, '', 'member_of');
    const hide = await gm.api.post(`${gm.w}/entities/${mira.id}/progressions`, {
      title: 'Hidden end',
      sceneId: scene(0).id,
      visibility: 'gm',
      changes: { relationships: [{ relationshipId: secret.id, ended: true }] },
    });
    expect(hide.statusCode, hide.body).toBe(201);
    expect(
      (await graphAt(slug, chapters[0]!.id)).data.edges.some((edge) => edge.id === secret.id),
    ).toBe(true);
  });

  it('shows a link with a period only while it holds on the latest day read', async () => {
    const { gm, slug, mira, vesh, link, scenes, chapters } = await withLinks();
    for (const [index, day] of [1000, 2000, 3000].entries()) {
      await gm.api.patch(`${gm.w}/manuscript/nodes/${scenes[index]!.id}`, { inWorldDay: day });
    }
    const made = await link(mira.id, vesh.id, '', 'ally_of');
    await gm.api.patch(`${gm.w}/relationships/${made.id}`, {
      validFromDay: 1500,
      validToDay: 2500,
    });
    const has = async (chapter: string) =>
      (await graphAt(slug, chapter)).data.edges.some((edge) => edge.id === made.id);
    expect(await has(chapters[0]!.id)).toBe(false);
    expect(await has(chapters[1]!.id)).toBe(true);
    expect(await has(chapters[2]!.id)).toBe(false);
    // With the whole story read there is no day to go by, as on an entry's own page.
    expect(await has('end')).toBe(true);
  });

  it('sits behind the same switch, password, headers and chapter check as the other pages', async () => {
    const { gm, slug } = await withLinks();
    const open = await visit(`${slug}/graph`);
    expect(open.headers['cache-control']).toBe('private, no-store');
    expect(open.headers['x-robots-tag']).toBe('noai, noimageai');
    expect((await visit(`${slug}/graph?chapter=nonsense`)).statusCode).toBe(400);

    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'saltroad' });
    const locked = await visit(`${slug}/graph`);
    expect(locked.statusCode).toBe(401);
    expect(locked.json()).toEqual({ locked: true, world: { name: gm.world.name } });
    const unlock = await app.inject({
      method: 'POST',
      url: `/api/wiki/${slug}/unlock`,
      payload: { password: 'saltroad' },
    });
    const cookie = unlock.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    expect((await visit(`${slug}/graph`, cookie)).statusCode).toBe(200);

    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    expect((await visit(`${slug}/graph`, cookie)).statusCode).toBe(404);
  });

  it('is closed by default, and says nothing for a world with no links', async () => {
    const closed = await signUpWithWorld(app, `Closed ${Math.random().toString(36).slice(2, 8)}`);
    expect((await visit(`${closed.world.slug}/graph`)).statusCode).toBe(404);
    await closed.api.patch(`${closed.w}/wiki-settings`, { enabled: true });
    const { data } = await graphAt(closed.world.slug, 'end');
    expect(data).toMatchObject({ nodes: [], edges: [], types: [], truncated: false });
  });
});
