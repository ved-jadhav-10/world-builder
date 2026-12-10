import { readdirSync, readFileSync, statSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  brewToNotes,
  groupToNotes,
  nextImportBatch,
  planToImportNodes,
  readBrew,
  readScrivener,
  withNotes,
  type ManuscriptImportNodeInput,
  type EntitySummary,
  type ManuscriptImportResult,
  type MarkdownImportResult,
  type ManuscriptNode,
  type Page,
  type Scene,
  type ScrivenerFile,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { loadManuscriptSource } from '../src/modules/export/manuscript-source';
import { joinWorld, signUp, signUpWithWorld, type ApiClient, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

// The real Scrivener projects kept for the shared tests (see their README).
const fixtures = new URL('../../../packages/shared/src/__fixtures__/scrivener/', import.meta.url);
function walk(dir: string, prefix: string, out: ScrivenerFile[]) {
  for (const name of readdirSync(dir)) {
    const path = `${dir}/${name}`;
    if (statSync(path).isDirectory()) walk(path, `${prefix}${name}/`, out);
    else if (/\.(scrivx|rtf|txt|styles|xml)$/i.test(name)) {
      out.push({ path: `${prefix}${name}`, text: readFileSync(path, 'utf8') });
    }
  }
}
function fixture(name: string): ScrivenerFile[] {
  const files: ScrivenerFile[] = [];
  const dir = decodeURIComponent(new URL(name, fixtures).pathname).replace(/^\/([A-Za-z]:)/, '$1');
  walk(dir, `${name}/`, files);
  return files;
}

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]) => ({ type: 'doc', content: texts.map(para) });
const node = (
  kind: 'book' | 'part' | 'chapter' | 'scene',
  title: string,
  parentIndex: number | null = null,
  body: unknown = null,
): ManuscriptImportNodeInput => ({
  kind,
  title,
  summary: '',
  body: body as ManuscriptImportNodeInput['body'],
  parentIndex,
  parentId: null,
});

/** Sends a whole tree the way the browser does, in as many requests as the batching needs. */
async function sendAll(api: ApiClient, w: string, all: ManuscriptImportNodeInput[]) {
  const ids: string[] = [];
  let requests = 0;
  for (let start = 0; start < all.length;) {
    const batch = nextImportBatch(all, start, ids);
    const res = await api.post(`${w}/import/manuscript`, { nodes: batch.nodes });
    expect(res.statusCode, res.body).toBe(200);
    ids.push(...res.json<ManuscriptImportResult>().ids);
    start = batch.end;
    requests++;
  }
  return { ids, requests };
}

const tree = async (api: ApiClient, w: string) =>
  (await api.get(`${w}/manuscript`)).json<ManuscriptNode[]>();

describe('importing a manuscript', () => {
  it('brings a real Scrivener project in as a book, with its order and word counts', async () => {
    const gm = await signUpWithWorld(app);
    const project = readScrivener(fixture('Corn.scriv'));
    const plan = project.manuscript!;
    const all = planToImportNodes(plan, 'Corn');
    const { ids } = await sendAll(gm.api, gm.w, all);
    expect(ids).toHaveLength(all.length);

    const nodes = await tree(gm.api, gm.w);
    expect(nodes).toHaveLength(all.length);
    expect(nodes.filter((n) => n.kind === 'book').map((n) => n.title)).toEqual(['Corn']);
    for (const kind of ['part', 'chapter', 'scene'] as const) {
      expect(nodes.filter((n) => n.kind === kind).length).toBe(
        all.filter((n) => n.kind === kind).length,
      );
    }
    // Every node sits under the node the plan names, in the plan's order.
    const byId = new Map(nodes.map((n) => [n.id, n]));
    all.forEach((planned, i) => {
      const made = byId.get(ids[i]!)!;
      expect(made.title).toBe(planned.title);
      expect(made.parentId).toBe(planned.parentIndex == null ? null : ids[planned.parentIndex]);
    });
    const siblings = (parentId: string | null) =>
      nodes.filter((n) => n.parentId === parentId).map((n) => n.title);
    all.forEach((planned, i) => {
      if (planned.kind === 'scene') return;
      const expected = all.filter((other) => other.parentIndex === i).map((other) => other.title);
      expect(siblings(ids[i]!)).toEqual(expected);
    });

    // A scene has its text, and the book's total is what its scenes add up to.
    const scenes = nodes.filter((n) => n.kind === 'scene');
    const withText = all.findIndex((n) => n.kind === 'scene' && n.body);
    expect(withText).toBeGreaterThan(-1);
    const scene = (await gm.api.get(`${gm.w}/manuscript/scenes/${ids[withText]}`)).json<Scene>();
    expect(scene.body).toEqual(all[withText]!.body);
    expect(scene.wordCount).toBeGreaterThan(0);
    const book = nodes.find((n) => n.kind === 'book')!;
    expect(book.wordCount).toBe(scenes.reduce((sum, s) => sum + s.wordCount, 0));
  });

  it('brings the other real projects in too, however they are shaped', async () => {
    for (const name of ['Zoe 2.scriv', 'Crit 2.scriv', 'paperStarter.scriv']) {
      const gm = await signUpWithWorld(app);
      const plan = readScrivener(fixture(name)).manuscript;
      if (!plan) continue;
      const all = planToImportNodes(plan);
      const { ids } = await sendAll(gm.api, gm.w, all);
      expect((await tree(gm.api, gm.w)).length, name).toBe(ids.length);
    }
  });

  it('keeps notes in a secret block out of the word count, the search text and a beta copy', async () => {
    const gm = await signUpWithWorld(app);
    const body = withNotes(doc('Mira crossed the bridge at dawn.') as never, [
      { heading: 'Notes', doc: doc('Remember: Mira is the heir, secretly.') as never },
    ]);
    const res = await gm.api.post(`${gm.w}/import/manuscript`, {
      nodes: [node('book', 'Salt'), node('chapter', 'One', 0), node('scene', 'Dawn', 1, body)],
    });
    expect(res.statusCode, res.body).toBe(200);
    const result = res.json<ManuscriptImportResult>();
    expect(result.scenes).toBe(1);
    // Six words of story; the note is not counted.
    expect(result.words).toBe(6);

    const scene = (await gm.api.get(`${gm.w}/manuscript/scenes/${result.ids[2]}`)).json<Scene>();
    expect(scene.wordCount).toBe(6);
    expect(JSON.stringify(scene.body)).toContain('heir, secretly');
    expect(JSON.stringify(scene.body)).toContain('secretBlock');

    const beta = await loadManuscriptSource(db, gm.world.id, undefined, true);
    const text = JSON.stringify([...beta.bodies.values()]);
    expect(text).toContain('crossed the bridge');
    expect(text).not.toContain('heir');
    const full = await loadManuscriptSource(db, gm.world.id, undefined, false);
    expect(JSON.stringify([...full.bodies.values()])).toContain('heir');
  });

  it('rebuilds which entries a scene mentions', async () => {
    const gm = await signUpWithWorld(app);
    const entity = await gm.api.post(`${gm.w}/entities`, {
      typeId: gm.typeId('character'),
      name: 'Mira Vey',
    });
    expect(entity.statusCode, entity.body).toBe(201);
    const res = await gm.api.post(`${gm.w}/import/manuscript`, {
      nodes: [
        node('book', 'B'),
        node('chapter', 'C', 0),
        node('scene', 'S', 1, doc('Then Mira Vey spoke. Mira Vey left.')),
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    const entityId = entity.json<{ id: string }>().id;
    const appearances = (await gm.api.get(`${gm.w}/entities/${entityId}/appearances`)).json<
      { sceneId: string; mentions: number }[]
    >();
    expect(appearances).toHaveLength(1);
    expect(appearances[0]).toMatchObject({
      sceneId: res.json<ManuscriptImportResult>().ids[2],
      mentions: 2,
    });
  });

  it('adds later batches inside earlier ones by id, and after what a book already holds', async () => {
    const gm = await signUpWithWorld(app);
    const first = (
      await gm.api.post(`${gm.w}/import/manuscript`, {
        nodes: [node('book', 'B'), node('chapter', 'One', 0)],
      })
    ).json<ManuscriptImportResult>();
    const second = await gm.api.post(`${gm.w}/import/manuscript`, {
      nodes: [
        { ...node('scene', 'Late', null, doc('Words here.')), parentId: first.ids[1] },
        { ...node('chapter', 'Two', null), parentId: first.ids[0] },
      ],
    });
    expect(second.statusCode, second.body).toBe(200);
    const nodes = await tree(gm.api, gm.w);
    const under = (id: string) => nodes.filter((n) => n.parentId === id).map((n) => n.title);
    expect(under(first.ids[0]!)).toEqual(['One', 'Two']);
    expect(under(first.ids[1]!)).toEqual(['Late']);

    // A second book goes after the first.
    await gm.api.post(`${gm.w}/import/manuscript`, { nodes: [node('book', 'Another')] });
    expect(
      (await tree(gm.api, gm.w)).filter((n) => n.parentId === null).map((n) => n.title),
    ).toEqual(['B', 'Another']);
  });

  it('refuses a tree that does not fit, and makes nothing of it', async () => {
    const gm = await signUpWithWorld(app);
    const post = (nodes: unknown[]) => gm.api.post(`${gm.w}/import/manuscript`, { nodes });
    const wrong: Record<string, unknown[]> = {
      'a scene at the top': [node('scene', 'S')],
      'a chapter at the top': [node('chapter', 'C')],
      'a book in a book': [node('book', 'A'), node('book', 'B', 0)],
      'a scene in a book': [node('book', 'A'), node('scene', 'S', 0)],
      'a part in a part': [node('book', 'A'), node('part', 'P', 0), node('part', 'Q', 1)],
      'a parent that comes later': [node('book', 'A', 1), node('chapter', 'C', 0)],
      'a parent that is itself': [node('book', 'A', 0)],
      'text on a chapter': [node('book', 'A'), node('chapter', 'C', 0, doc('No.'))],
    };
    for (const [what, nodes] of Object.entries(wrong)) {
      expect((await post(nodes)).statusCode, what).toBe(400);
    }
    // A bad item late in a request leaves the good ones before it unmade.
    expect((await post([node('book', 'Good'), node('scene', 'Bad', 0)])).statusCode).toBe(400);
    expect(await tree(gm.api, gm.w)).toEqual([]);
  });

  it('checks what it is sent: sizes, titles, kinds, and ids from another world', async () => {
    const gm = await signUpWithWorld(app);
    const other = await signUpWithWorld(app, 'Elsewhere');
    const foreign = (
      await other.api.post(`${other.w}/import/manuscript`, { nodes: [node('book', 'Theirs')] })
    ).json<ManuscriptImportResult>();
    const post = (nodes: unknown[]) => gm.api.post(`${gm.w}/import/manuscript`, { nodes });

    expect((await post([])).statusCode).toBe(400);
    expect((await post(Array.from({ length: 301 }, () => node('book', 'B')))).statusCode).toBe(400);
    expect((await post([node('book', '   ')])).statusCode).toBe(400);
    expect((await post([node('book', 'x'.repeat(201))])).statusCode).toBe(400);
    expect((await post([{ ...node('book', 'B'), kind: 'volume' }])).statusCode).toBe(400);
    expect((await post([{ ...node('book', 'B'), parentId: 'not-an-id' }])).statusCode).toBe(400);
    expect((await post([{ ...node('book', 'B'), parentIndex: -1 }])).statusCode).toBe(400);
    expect((await post([{ ...node('chapter', 'C'), parentId: foreign.ids[0] }])).statusCode).toBe(
      400,
    );
    expect(
      (await post([node('book', 'B'), { ...node('chapter', 'C', 0), parentId: foreign.ids[0] }]))
        .statusCode,
    ).toBe(400);
    // A scene whose text is too long for one request is refused, not cut.
    const huge = doc(...Array.from({ length: 30 }, () => 'x'.repeat(50_000)));
    const tooBig = await post([
      node('book', 'B'),
      node('chapter', 'C', 0),
      node('scene', 'S', 1, huge),
    ]);
    expect(tooBig.statusCode).toBe(400);
    expect(await tree(gm.api, gm.w)).toEqual([]);
    expect(await tree(other.api, other.w)).toHaveLength(1);
  });

  it('takes a thousand scenes in a handful of requests, each within the server limit', async () => {
    const gm = await signUpWithWorld(app);
    const all: ManuscriptImportNodeInput[] = [node('book', 'Long'), node('chapter', 'Ch', 0)];
    for (let i = 0; i < 1000; i++) {
      all.push(node('scene', `Scene ${i + 1}`, 1, doc(`Scene ${i + 1} has some words in it.`)));
    }
    const { ids, requests } = await sendAll(gm.api, gm.w, all);
    expect(ids).toHaveLength(1002);
    expect(requests).toBe(4);
    const nodes = await tree(gm.api, gm.w);
    expect(nodes.find((n) => n.kind === 'book')!.wordCount).toBe(7000);
    const scenes = nodes
      .filter((n) => n.kind === 'scene')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    expect(scenes.map((s) => s.title).slice(0, 3)).toEqual(['Scene 1', 'Scene 2', 'Scene 3']);
    expect(scenes.at(-1)!.title).toBe('Scene 1000');
  });
});

describe('who may import a manuscript', () => {
  const nodes = [node('book', 'B')];

  it('lets the owner and an editor, and nobody else', async () => {
    const gm = await signUpWithWorld(app);
    const editor = await joinWorld(app, gm.world.id, 'editor');
    expect((await editor.api.post(`${gm.w}/import/manuscript`, { nodes })).statusCode).toBe(200);
    expect((await gm.api.post(`${gm.w}/import/manuscript`, { nodes })).statusCode).toBe(200);
    for (const role of ['commenter', 'reader', 'player'] as const) {
      const member = await joinWorld(app, gm.world.id, role);
      expect((await member.api.post(`${gm.w}/import/manuscript`, { nodes })).statusCode, role).toBe(
        403,
      );
    }
    const stranger = await signUp(app);
    // A world you are not in does not show itself to you at all.
    expect((await stranger.api.post(`${gm.w}/import/manuscript`, { nodes })).statusCode).toBe(404);
    const signedOut = await app.inject({
      method: 'POST',
      url: `/api${gm.w}/import/manuscript`,
      payload: { nodes },
    });
    expect(signedOut.statusCode).toBe(401);
    expect(await tree(gm.api, gm.w)).toHaveLength(2);
  });

  it('is not open to the player view, which also cannot read the result', async () => {
    const gm = await signUpWithWorld(app);
    const asPlayer = await app.inject({
      method: 'POST',
      url: `/api${gm.w}/import/manuscript`,
      headers: { cookie: gm.cookie, 'x-view-as': 'player' },
      payload: { nodes },
    });
    expect(asPlayer.statusCode).toBe(403);
    const made = await gm.api.post(`${gm.w}/import/manuscript`, { nodes });
    expect(made.statusCode).toBe(200);
    const player = await joinWorld(app, gm.world.id, 'player');
    expect((await player.api.get(`${gm.w}/manuscript`)).statusCode).toBe(403);
    const viewAs = await app.inject({
      method: 'GET',
      url: `/api${gm.w}/manuscript`,
      headers: { cookie: gm.cookie, 'x-view-as': 'player' },
    });
    expect(viewAs.statusCode).toBe(403);
  });

  it('cannot add to another world, even by a node id from it', async () => {
    const mine = await signUpWithWorld(app);
    const theirs = await signUpWithWorld(app, 'Theirs');
    const book = (
      await theirs.api.post(`${theirs.w}/import/manuscript`, { nodes })
    ).json<ManuscriptImportResult>();
    const res = await mine.api.post(`${theirs.w}/import/manuscript`, { nodes });
    expect(res.statusCode).toBe(404);
    const sneaky = await mine.api.post(`${mine.w}/import/manuscript`, {
      nodes: [{ ...node('chapter', 'C'), parentId: book.ids[0] }],
    });
    expect(sneaky.statusCode).toBe(400);
    expect(await tree(theirs.api, theirs.w)).toHaveLength(1);
  });
});

describe('the request limit', () => {
  it('slows a script down, counting each person on their own', async () => {
    const limited = await buildApp({ rateLimits: true });
    try {
      const a = await signUpWithWorld(limited);
      const b = await signUpWithWorld(limited);
      const codes: number[] = [];
      for (let i = 0; i < 62; i++) {
        codes.push(
          (await a.api.post(`${a.w}/import/manuscript`, { nodes: [node('book', `B${i}`)] }))
            .statusCode,
        );
      }
      expect(codes.slice(0, 60).every((code) => code === 200)).toBe(true);
      expect(codes.slice(60)).toEqual([429, 429]);
      expect(
        (await b.api.post(`${b.w}/import/manuscript`, { nodes: [node('book', 'X')] })).statusCode,
      ).toBe(200);
    } finally {
      await limited.close();
    }
  }, 120_000);
});

describe('the entries that come with an import', () => {
  it('makes research as GM-only entries, once, and a brew as a type of its own', async () => {
    const gm = await signUpWithWorld(app);
    const project = readScrivener(fixture('Corn.scriv'));
    const group = project.groups.find((g) => g.docs.length > 0);
    expect(group).toBeTruthy();
    const notes = groupToNotes(group!, 'lore_article');
    const post = (body: object) => gm.api.post(`${gm.w}/import/markdown`, body);
    const res = await post({ notes, defaultTypeKey: 'lore_article' });
    expect(res.statusCode, res.body).toBe(200);
    const made = res.json<MarkdownImportResult>();
    expect(made.created + made.skipped.length).toBe(notes.length);
    const list = (await gm.api.get(`${gm.w}/entities?limit=100`)).json<Page<EntitySummary>>();
    expect(list.items.length).toBe(made.created);
    expect(list.items.every((entity) => entity.visibility === 'gm')).toBe(true);
    // The same project twice does not double its entries.
    const again = await post({ notes, defaultTypeKey: 'lore_article' });
    expect(again.json<MarkdownImportResult>().created).toBe(0);

    const brew = readBrew(
      '# Gate Guide\nThe gate opens.\n\\page\n# Salt Tax\n{{note\nRaised.\n}}',
      'page',
    );
    const type = await gm.api.post(`${gm.w}/entity-types`, { name: 'Handbook' });
    expect(type.statusCode, type.body).toBe(201);
    const brewRes = await post({
      notes: brewToNotes(brew, 'handbook'),
      defaultTypeKey: 'lore_article',
    });
    expect(brewRes.statusCode, brewRes.body).toBe(200);
    expect(brewRes.json<MarkdownImportResult>().byType).toEqual({ Handbook: 2 });
  });
});
