import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  Entity,
  EntityType,
  ManuscriptNode,
  RichTextDoc,
  WikiEntry,
  WorldExport,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { joinWorld, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

/** Calls the public wiki as a visitor with no session. */
const visit = (url: string, cookie = '') =>
  app.inject({ method: 'GET', url: `/api/wiki/${url}`, headers: cookie ? { cookie } : {} });

const FATE = 'Melted down at the Vesh forge';
const FATE_LATER = 'Reforged as a lamp-tower key';
const DOOM = 'Will drown the harbour';
const ORIGIN = 'Forged in Vesh';

/**
 * A three-chapter book and a Relic type with three fields: Origin (always shown), Fate (revealed
 * after chapter 2) and Doom (revealed after chapter 3). The Lamp Key is public, dated and linked
 * to a place, and its Fate changes in chapter 2 by a public progression.
 */
async function build() {
  const gm = await signUpWithWorld(app, `Reveal ${Math.random().toString(36).slice(2, 8)}`);
  const { api, w } = gm;
  const node = async (kind: string, title: string, parentId: string | null = null) => {
    const res = await api.post(`${w}/manuscript/nodes`, { kind, title, parentId });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<ManuscriptNode>();
  };
  const book = await node('book', 'The Salt Road');
  const chapters: ManuscriptNode[] = [];
  const scenes: ManuscriptNode[] = [];
  for (const title of ['Landfall', 'The Guild', 'What Lies Beneath']) {
    const chapter = await node('chapter', title, book.id);
    chapters.push(chapter);
    scenes.push(await node('scene', `${title} scene`, chapter.id));
  }

  const made = await api.post(`${w}/entity-types`, {
    name: 'Relic',
    fieldSchema: [
      { key: 'origin', label: 'Origin', type: 'text' },
      { key: 'fate', label: 'Fate', type: 'text', revealChapterId: chapters[1]!.id },
      { key: 'doom', label: 'Doom', type: 'text', revealChapterId: chapters[2]!.id },
    ],
  });
  expect(made.statusCode, made.body).toBe(201);
  const type = made.json<EntityType>();

  const entity = async (name: string, extra: object = {}) => {
    const res = await api.post(`${w}/entities`, {
      typeId: type.id,
      name,
      visibility: 'public',
      ...extra,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const key = await entity('Lamp Key', {
    summary: 'Opens the lamp tower.',
    startDay: 10,
    fields: { origin: ORIGIN, fate: FATE, doom: DOOM },
  });
  const other = await entity('Vesh Gate', { fields: { origin: 'Built by the Guild' } });

  const rels = (await api.get(`${w}/relationship-types`)).json<{ id: string; key: string }[]>();
  const link = await api.post(`${w}/relationships`, {
    sourceId: key.id,
    targetId: other.id,
    typeId: rels.find((t) => t.key === 'located_in')!.id,
  });
  expect(link.statusCode, link.body).toBe(201);

  // Chapter 2 (a public change): the Fate is rewritten. Chapter 1: a change to the Doom, which
  // stays held back until chapter 3 whatever the progression says.
  const progress = async (sceneId: string, fields: object) => {
    const res = await api.post(`${w}/entities/${key.id}/progressions`, {
      title: 'Changed',
      sceneId,
      visibility: 'public',
      changes: { fields },
    });
    expect(res.statusCode, res.body).toBe(201);
  };
  await progress(scenes[1]!.id, { fate: FATE_LATER });
  await progress(scenes[0]!.id, { doom: 'Early doom text' });

  const on = await api.patch(`${w}/wiki-settings`, { enabled: true });
  expect(on.statusCode, on.body).toBe(200);
  return { gm, type, chapters, scenes, key, other, slug: gm.world.slug };
}

const entryAt = async (slug: string, id: string, chapter: string) => {
  const res = await visit(`${slug}/entries/${id}?chapter=${chapter}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<WikiEntry>();
};
const fieldTexts = (entry: WikiEntry) =>
  Object.fromEntries(entry.fields.map((f) => [f.key, f.text]));

describe('type editor', () => {
  it('stores the chapter and gives it back to the GM', async () => {
    const { gm, type, chapters } = await build();
    const listed = (await gm.api.get(`${gm.w}/entity-types`)).json<EntityType[]>();
    const relic = listed.find((t) => t.id === type.id)!;
    expect(relic.fieldSchema.map((f) => f.revealChapterId)).toEqual([
      undefined,
      chapters[1]!.id,
      chapters[2]!.id,
    ]);
  });

  it('takes only a chapter of this world’s manuscript', async () => {
    const { gm, type, scenes } = await build();
    const other = await signUpWithWorld(app);
    const theirBook = (
      await other.api.post(`${other.w}/manuscript/nodes`, { kind: 'book', title: 'Theirs' })
    ).json<ManuscriptNode>();
    const foreignRes = await other.api.post(`${other.w}/manuscript/nodes`, {
      kind: 'chapter',
      title: 'Theirs',
      parentId: theirBook.id,
    });
    expect(foreignRes.statusCode, foreignRes.body).toBe(201);
    const foreign = foreignRes.json<ManuscriptNode>();
    const bad = async (revealChapterId: string) =>
      gm.api.patch(`${gm.w}/entity-types/${type.id}`, {
        fieldSchema: [{ key: 'origin', label: 'Origin', type: 'text', revealChapterId }],
      });
    // A scene is not a chapter, another world's chapter is not ours, a random id is nothing.
    expect((await bad(scenes[0]!.id)).statusCode).toBe(400);
    expect((await bad(foreign.id)).statusCode).toBe(400);
    expect((await bad('11111111-1111-4111-8111-111111111111')).statusCode).toBe(400);
    expect((await bad('chapter two')).statusCode).toBe(400);
    const fresh = await gm.api.post(`${gm.w}/entity-types`, {
      name: 'Other',
      fieldSchema: [{ key: 'a', label: 'A', type: 'text', revealChapterId: scenes[0]!.id }],
    });
    expect(fresh.statusCode).toBe(400);
  });

  it('still saves after the chapter it names was deleted', async () => {
    const { gm, type, chapters } = await build();
    const del = await gm.api.delete(`${gm.w}/manuscript/nodes/${chapters[1]!.id}`);
    expect(del.statusCode, del.body).toBe(204);
    const current = (await gm.api.get(`${gm.w}/entity-types`))
      .json<EntityType[]>()
      .find((t) => t.id === type.id)!;
    const saved = await gm.api.patch(`${gm.w}/entity-types/${type.id}`, {
      fieldSchema: current.fieldSchema,
    });
    expect(saved.statusCode, saved.body).toBe(200);
  });
});

describe('the reader wiki', () => {
  it('leaves out a field, its name and its value, until the chapter is reached', async () => {
    const { slug, key, chapters } = await build();

    const start = await visit(`${slug}/entries/${key.id}?chapter=start`);
    expect(fieldTexts(start.json<WikiEntry>())).toEqual({ origin: ORIGIN });
    for (const leak of ['Fate', 'Doom', FATE, FATE_LATER, DOOM, 'Early doom text']) {
      expect(start.body, leak).not.toContain(leak);
    }

    const one = await entryAt(slug, key.id, chapters[0]!.id);
    expect(fieldTexts(one)).toEqual({ origin: ORIGIN });

    // Chapter 2 reached: Fate shows, as the chapter-2 progression has changed it; Doom waits.
    const two = await visit(`${slug}/entries/${key.id}?chapter=${chapters[1]!.id}`);
    expect(fieldTexts(two.json<WikiEntry>())).toEqual({ origin: ORIGIN, fate: FATE_LATER });
    expect(two.body).not.toContain(FATE);
    expect(two.body).not.toContain(DOOM);
    expect(two.body).not.toContain('Early doom text');
    expect(two.body).not.toContain('Doom');

    // Chapter 3 reached: Doom shows, with the change made in chapter 1 applied.
    const three = await entryAt(slug, key.id, chapters[2]!.id);
    expect(fieldTexts(three)).toEqual({
      origin: ORIGIN,
      fate: FATE_LATER,
      doom: 'Early doom text',
    });
    expect(fieldTexts(await entryAt(slug, key.id, 'end'))).toMatchObject({
      doom: 'Early doom text',
    });
  });

  it('sends the chapter an unrevealed field waits for to no one', async () => {
    const { slug, key, chapters } = await build();
    for (const progress of ['start', chapters[0]!.id, chapters[1]!.id, 'end']) {
      const res = await visit(`${slug}/entries/${key.id}?chapter=${progress}`);
      expect(res.body).not.toContain('revealChapterId');
      expect(res.body).not.toContain(chapters[1]!.id);
      expect(res.body).not.toContain(chapters[2]!.id);
    }
  });

  it('leaks nothing through the home page, timeline, connections or maps', async () => {
    const { slug, chapters } = await build();
    const paths = ['', '/timeline', '/graph', '/maps'];
    for (const progress of ['start', chapters[0]!.id]) {
      for (const path of paths) {
        const res = await visit(`${slug}${path}?chapter=${progress}`);
        expect(res.statusCode, path).toBe(200);
        for (const leak of [FATE, FATE_LATER, DOOM, 'Early doom text', 'Fate', 'Doom']) {
          expect(res.body, `${path} ${leak}`).not.toContain(leak);
        }
      }
    }
    // The cards on the index carry only names, aliases and summaries: even later on, a field
    // value is never part of what the page filters by.
    const end = await visit(`${slug}?chapter=end`);
    for (const leak of [FATE, DOOM, ORIGIN]) expect(end.body).not.toContain(leak);
  });

  it('keeps a field back until the whole story when its chapter was deleted', async () => {
    const { gm, slug, key, chapters } = await build();
    await gm.api.delete(`${gm.w}/manuscript/nodes/${chapters[1]!.id}`);
    const last = chapters[2]!.id;
    expect(fieldTexts(await entryAt(slug, key.id, last))).not.toHaveProperty('fate');
    expect(fieldTexts(await entryAt(slug, key.id, 'end'))).toHaveProperty('fate');
  });

  it('never shows a field that is also GM only', async () => {
    const { gm, slug, key, type, chapters } = await build();
    const schema = type.fieldSchema.map((field) =>
      field.key === 'fate' ? { ...field, gmOnly: true } : field,
    );
    const saved = await gm.api.patch(`${gm.w}/entity-types/${type.id}`, { fieldSchema: schema });
    expect(saved.statusCode, saved.body).toBe(200);
    for (const progress of [chapters[1]!.id, 'end']) {
      const entry = await entryAt(slug, key.id, progress);
      expect(fieldTexts(entry)).not.toHaveProperty('fate');
      expect(JSON.stringify(entry)).not.toContain(FATE);
    }
  });

  it('holds a field back only for the wiki: a field with no chapter is unchanged', async () => {
    const { slug, other } = await build();
    expect(fieldTexts(await entryAt(slug, other.id, 'start'))).toEqual({
      origin: 'Built by the Guild',
    });
  });
});

describe('inside the app', () => {
  it('shows the GM every value, with the chapter each waits for', async () => {
    const { gm, key, chapters } = await build();
    const read = (await gm.api.get(`${gm.w}/entities/${key.id}`)).json<Entity>();
    expect(read.fields).toMatchObject({ origin: ORIGIN, fate: FATE, doom: DOOM });
    const types = (await gm.api.get(`${gm.w}/entity-types`)).json<EntityType[]>();
    expect(JSON.stringify(types)).toContain(chapters[1]!.id);
  });

  it('gives players and readers the values, as spoiler blocks do, but not the chapter', async () => {
    const { gm, key, chapters } = await build();
    const player = await joinWorld(app, gm.world.id, 'player');
    const reader = await joinWorld(app, gm.world.id, 'reader');
    for (const member of [player, reader]) {
      const read = await member.api.get(`${gm.w}/entities/${key.id}`);
      expect(read.statusCode, read.body).toBe(200);
      expect(read.json<Entity>().fields).toMatchObject({ fate: FATE, doom: DOOM });
      const types = await member.api.get(`${gm.w}/entity-types`);
      expect(types.body).not.toContain(chapters[1]!.id);
      expect(types.body).not.toContain(chapters[2]!.id);
      expect(types.body).not.toContain('revealChapterId');
      // The label is still known: they can read the field.
      expect(types.body).toContain('Fate');
    }
  });

  it('shows a GM previewing as a player the same, with no chapter', async () => {
    const { gm, key, chapters } = await build();
    for (const audience of ['player', 'reader', 'public']) {
      const res = await app.inject({
        method: 'GET',
        url: `/api${gm.w}/entity-types`,
        headers: { cookie: gm.cookie, 'x-view-as': audience },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.body).not.toContain(chapters[1]!.id);
      expect(res.body).not.toContain('revealChapterId');
    }
    const asPlayer = await app.inject({
      method: 'GET',
      url: `/api${gm.w}/entities/${key.id}`,
      headers: { cookie: gm.cookie, 'x-view-as': 'player' },
    });
    expect(asPlayer.json<Entity>().fields).toMatchObject({ fate: FATE });
  });
});

describe('exports', () => {
  it('keeps the chapter in the GM’s own copy', async () => {
    const { gm, chapters } = await build();
    const res = await gm.api.get(`${gm.w}/export`);
    expect(res.body).toContain(chapters[1]!.id);
  });

  it('leaves the chapter out of every copy made for an audience, and the words in', async () => {
    const { gm, chapters } = await build();
    for (const audience of ['player', 'reader', 'public']) {
      const res = await gm.api.get(`${gm.w}/export?audience=${audience}`);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.body, audience).not.toContain(chapters[1]!.id);
      expect(res.body, audience).not.toContain(chapters[2]!.id);
      expect(res.body, audience).not.toContain('revealChapterId');
      const data = res.json<WorldExport>();
      const relic = data.entities.find((e) => e.name === 'Lamp Key')!;
      expect(relic.fields).toMatchObject({ fate: FATE });
    }
  });

  it('leaves the chapter out of the Markdown copies for an audience', async () => {
    const { gm, chapters } = await build();
    const gmCopy = await gm.api.get(`${gm.w}/export/markdown`);
    expect(gmCopy.statusCode).toBe(200);
    for (const audience of ['player', 'public']) {
      const res = await gm.api.get(`${gm.w}/export/markdown?audience=${audience}`);
      expect(res.statusCode, audience).toBe(200);
      const files = unzipSync(new Uint8Array(res.rawPayload));
      const all = Object.values(files)
        .map((file) => strFromU8(file))
        .join('\n');
      expect(all, audience).not.toContain(chapters[1]!.id);
      expect(all, audience).not.toContain('revealChapterId');
    }
  });

  it('builds the story bible for an audience without the chapter', async () => {
    const { gm } = await build();
    for (const audience of ['player', 'public']) {
      const res = await gm.api.get(`${gm.w}/export/story-bible.pdf?audience=${audience}`);
      expect(res.statusCode, audience).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
    }
  });
});

describe('moving an entry to another type', () => {
  const body = (text: string): RichTextDoc => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });

  it('refuses to show a held-back value sooner unless confirmed', async () => {
    const { gm, key, type } = await build();
    const target = (
      await gm.api.post(`${gm.w}/entity-types`, {
        name: 'Plain relic',
        fieldSchema: [{ key: 'fate', label: 'Fate', type: 'text' }],
      })
    ).json<EntityType>();
    const move = (extra: object) =>
      gm.api.post(`${gm.w}/entities/move`, {
        ids: [key.id],
        targetTypeId: target.id,
        mapping: { fate: 'fate', origin: null, doom: null },
        ...extra,
      });
    const refused = await move({});
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json<{ message: string }>().message).toMatch(/Fate.*held back/);
    expect(type.fieldSchema.length).toBe(3);
    const done = await move({ revealGmOnly: ['fate'] });
    expect(done.statusCode, done.body).toBe(200);
    const read = (await gm.api.get(`${gm.w}/entities/${key.id}`)).json<Entity>();
    expect(read.fields).toEqual({ fate: FATE });
  });

  it('keeps left-out held-back values in a note that waits for the same chapter', async () => {
    const { gm, slug, key, chapters } = await build();
    await gm.api.patch(`${gm.w}/entities/${key.id}`, { body: body('A key.') });
    const target = (
      await gm.api.post(`${gm.w}/entity-types`, { name: 'Bare relic', fieldSchema: [] })
    ).json<EntityType>();
    const moved = await gm.api.post(`${gm.w}/entities/move`, {
      ids: [key.id],
      targetTypeId: target.id,
      mapping: { origin: null, fate: null, doom: null },
    });
    expect(moved.statusCode, moved.body).toBe(200);

    const at = async (chapter: string) =>
      (await visit(`${slug}/entries/${key.id}?chapter=${chapter}`)).body;
    const start = await at('start');
    expect(start).toContain('Origin');
    for (const leak of [FATE, DOOM, 'Fate:', 'Doom:']) expect(start).not.toContain(leak);
    const two = await at(chapters[1]!.id);
    expect(two).toContain(`Fate: ${FATE_LATER}`.replace(FATE_LATER, FATE));
    expect(two).not.toContain(DOOM);
    expect(await at('end')).toContain(DOOM);
    // No chapter id travels in any of them.
    for (const progress of ['start', chapters[1]!.id, 'end']) {
      expect(await at(progress)).not.toContain(chapters[1]!.id);
    }
  });
});

describe('history', () => {
  it('restoring an old version does not open a held-back field to the wiki', async () => {
    const { gm, slug, key, chapters } = await build();
    await gm.api.patch(`${gm.w}/entities/${key.id}`, {
      fields: { origin: ORIGIN, fate: 'A newer fate', doom: DOOM },
    });
    const versions = (await gm.api.get(`${gm.w}/entities/${key.id}/revisions`)).json<
      { id: string }[]
    >();
    expect(versions.length).toBeGreaterThan(0);
    const restored = await gm.api.post(
      `${gm.w}/entities/${key.id}/revisions/${versions.at(-1)!.id}/restore`,
    );
    expect(restored.statusCode, restored.body).toBe(200);
    const early = await visit(`${slug}/entries/${key.id}?chapter=${chapters[0]!.id}`);
    expect(early.body).not.toContain('A newer fate');
    expect(early.body).not.toContain(DOOM);
    expect(fieldTexts(early.json<WikiEntry>())).toEqual({ origin: ORIGIN });
  });
});
