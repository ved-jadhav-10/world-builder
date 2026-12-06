import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  Entity,
  EntityType,
  ManuscriptNode,
  Progression,
  WikiEntry,
  WikiHome,
  WikiSettings,
  WikiTimeline,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { joinWorld, signUpWithWorld, type TestApp } from './helpers';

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
