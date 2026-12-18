import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  AtlasMap,
  Entity,
  EntityType,
  GalleryImage,
  ManuscriptNode,
  WikiSettings,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { worlds } from '../src/db/schema';
import { env } from '../src/env';
import { tilingIdle } from '../src/modules/atlas/tiling';
import { multipartForm, signUpWithWorld, type TestApp } from './helpers';

/*
 * The wiki for search engines: the built index.html with a wiki page's real content put in, and
 * the sitemaps. Needs WEB_DIST before the app is loaded, so a tiny fake build is made in a temp
 * folder before any import runs.
 */

// WEB_DIST is read when the app's settings load, so it is set before any import runs.
await vi.hoisted(async () => {
  const INDEX_HTML = `<!doctype html>
  <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <meta
        name="description"
        content="Atlas & Ink: one connected home for your world's maps, lore and chapters."
      />
      <title>Atlas & Ink</title>
      <script type="module" crossorigin src="/assets/index-abc123.js"></script>
    </head>
    <body>
      <div id="root"></div>
    </body>
  </html>
  `;
  const { mkdirSync, mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dist = mkdtempSync(join(tmpdir(), 'atlas-seo-dist-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), INDEX_HTML);
  writeFileSync(join(dist, 'assets', 'index-abc123.js'), 'export {};');
  writeFileSync(
    join(dist, 'robots.txt'),
    'User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /\n\nUser-agent: *\nDisallow: /api/\n',
  );
  process.env.WEB_DIST = dist;
});

let app: TestApp;
beforeAll(async () => {
  app = (await buildApp()) as TestApp;
});
afterAll(() => app?.close());

const unique = () => Math.random().toString(36).slice(2, 8);
const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url, headers });

const SECRET_TEXT = 'The duke sank the ferry.';
const SPOILER_TEXT = 'He is the king in disguise.';
const DATE_TEXT = 'He will be crowned on day 100.';
const SECRET_FIELD = 'burns letters at night';
const LATE_FIELD = 'a scar from the war';
const PLAN_FIELD = 'will flee at dawn';
const LOCKED_SUMMARY = 'Keeps the drowned lamp.';
const LOCKED_ARTICLE = 'She hides a brass lantern.';
const WORLD_INTRO = 'Welcome to the coast & its "salt" roads.';

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

const png = () =>
  sharp({ create: { width: 512, height: 512, channels: 3, background: '#3a7a5a' } })
    .png()
    .toBuffer();

/** The text of the page's tags and root, for checks. */
const titleOf = (html: string) => /<title>([\s\S]*?)<\/title>/.exec(html)?.[1];
const metaOf = (html: string, attr: string, name: string) =>
  new RegExp(`<meta ${attr}="${name}" content="([^"]*)"`).exec(html)?.[1];
const rootOf = (html: string) => /<div id="root">([\s\S]*)<\/div>\s*<\/body>/.exec(html)?.[1] ?? '';
const jsonLdOf = (html: string) => {
  const found = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1];
  return found ? (JSON.parse(found) as Record<string, unknown>) : null;
};

/**
 * A small wiki, open and for search engines: a book of three chapters; a Person type with a
 * date-held field, a GM-only field and a chapter-held field; a Duke whose name is a script tag,
 * with a secret block, a chapter spoiler, a date block and a picture; a place, a page with its own
 * password, and one entry of each hidden kind; a public map and a GM-only map.
 */
async function build(options: { searchEngines?: boolean } = {}) {
  const gm = await signUpWithWorld(app, `Coast ${unique()} & Co`);
  const { api, w } = gm;
  const node = async (kind: string, title: string, parentId: string | null = null) => {
    const res = await api.post(`${w}/manuscript/nodes`, { kind, title, parentId });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<ManuscriptNode>();
  };
  const book = await node('book', 'The Salt Road');
  const chapters: ManuscriptNode[] = [];
  for (const title of ['One', 'Two', 'Three']) {
    const chapter = await node('chapter', title, book.id);
    chapters.push(chapter);
    await node('scene', `${title} scene`, chapter.id);
  }

  const made = await api.post(`${w}/entity-types`, {
    name: 'Person',
    fieldSchema: [
      { key: 'role', label: 'Role', type: 'text' },
      { key: 'plan', label: 'Plan', type: 'text', revealDay: 100 },
      { key: 'secret', label: 'Secret', type: 'text', gmOnly: true },
      { key: 'scar', label: 'Scar', type: 'text', revealChapterId: chapters[2]!.id },
    ],
  });
  expect(made.statusCode, made.body).toBe(201);
  const person = made.json<EntityType>();
  const entity = async (name: string, extra: object = {}, typeId = person.id) => {
    const res = await api.post(`${w}/entities`, { typeId, name, visibility: 'public', ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };

  const duke = await entity('<script>alert(1)</script> Orrin', {
    summary: 'The "royal" adviser & friend.',
    aliases: ['The <b>Grey</b> Hand'],
    fields: { role: 'Chancellor', plan: PLAN_FIELD, secret: SECRET_FIELD, scar: LATE_FIELD },
    body: {
      type: 'doc',
      content: [
        p('A loyal <i>servant</i> of the crown.'),
        { type: 'secretBlock', content: [p(SECRET_TEXT)] },
        {
          type: 'spoilerBlock',
          attrs: { chapterId: chapters[1]!.id },
          content: [p(SPOILER_TEXT)],
        },
        { type: 'spoilerBlock', attrs: { chapterId: '', revealDay: 100 }, content: [p(DATE_TEXT)] },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'bad link',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(2)' } }],
            },
          ],
        },
      ],
    },
  });
  const vesh = await entity('Vesh', { summary: 'A harbour town.' }, gm.typeId('location'));
  const tam = await entity('Old Tam', { visibility: 'gm', summary: 'A hidden smuggler.' });
  const king = await entity('The Drowned King', {
    summary: 'Sleeps under the lamp tower.',
    revealNodeId: chapters[2]!.id,
  });
  const vael = await entity('Pretender Vael', { summary: 'Waits in the wings.', revealDay: 100 });
  const mira = await entity('Mira Vey', {
    summary: LOCKED_SUMMARY,
    body: { type: 'doc', content: [p(LOCKED_ARTICLE)] },
  });
  const locked = await api.put(`${w}/entities/${mira.id}/wiki-password`, { password: 'lantern' });
  expect(locked.statusCode, locked.body).toBe(200);

  const types = (await api.get(`${w}/relationship-types`)).json<{ id: string; key: string }[]>();
  const typeId = types.find((type) => type.key === 'located_in')!.id;
  const link = async (sourceId: string, targetId: string, notes = '') => {
    const res = await api.post(`${w}/relationships`, { sourceId, targetId, typeId, notes });
    expect(res.statusCode, res.body).toBe(201);
  };
  await link(duke.id, vesh.id, 'holds the keys');
  await link(tam.id, duke.id, 'a hidden bond');
  await link(king.id, vesh.id);

  const upload = async (entityId: string, extra: Record<string, string>) => {
    const form = multipartForm(
      { entityId, ...extra },
      { name: 'p.png', type: 'image/png', data: await png() },
    );
    const res = await app.inject({
      method: 'POST',
      url: `/api${w}/images`,
      headers: { cookie: gm.cookie, ...form.headers },
      payload: form.payload,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<GalleryImage>();
  };
  const portrait = await upload(duke.id, {
    visibility: 'public',
    caption: 'The duke "at court"',
    portrait: 'true',
  });
  const privatePicture = await upload(vesh.id, { visibility: 'gm', caption: 'Smugglers cove' });
  const miraPicture = await upload(mira.id, { visibility: 'public', caption: 'A lantern' });

  const makeMap = async (name: string, visibility: string) => {
    const form = multipartForm(
      { name, visibility, description: `About ${name}` },
      { name: 'map.png', type: 'image/png', data: await png() },
    );
    const res = await app.inject({
      method: 'POST',
      url: `/api${w}/maps`,
      headers: { cookie: gm.cookie, ...form.headers },
      payload: form.payload,
    });
    expect(res.statusCode, res.body).toBe(201);
    await tilingIdle();
    return res.json<AtlasMap>().id;
  };
  const coast = await makeMap('Salt Coast', 'public');
  const vault = await makeMap('Hidden Vault Map', 'gm');
  const pin = await api.post(`${w}/maps/${coast}/features`, {
    kind: 'pin',
    label: 'Harbour Watch',
    notes: 'Open at dusk',
    points: [[0.4, 0.4]],
    visibility: 'public',
  });
  expect(pin.statusCode, pin.body).toBe(201);

  const settings = await api.patch(`${w}/wiki-settings`, {
    enabled: true,
    intro: WORLD_INTRO,
    ...(options.searchEngines === false ? {} : { searchEngines: true }),
  });
  expect(settings.statusCode, settings.body).toBe(200);
  return {
    gm,
    slug: gm.world.slug,
    chapters,
    duke,
    vesh,
    tam,
    king,
    vael,
    mira,
    portrait,
    privatePicture,
    miraPicture,
    coast,
    vault,
  };
}

/** Words that must be in no page, whichever it is: everything hidden from a reader at the start. */
const HIDDEN = [
  SECRET_TEXT,
  SPOILER_TEXT,
  DATE_TEXT,
  SECRET_FIELD,
  LATE_FIELD,
  PLAN_FIELD,
  'Old Tam',
  'hidden smuggler',
  'a hidden bond',
  'The Drowned King',
  'lamp tower',
  'Pretender Vael',
  'Waits in the wings',
  'Hidden Vault',
  LOCKED_SUMMARY,
  LOCKED_ARTICLE,
  'Smugglers cove',
];

const everyPage = (world: Awaited<ReturnType<typeof build>>) => [
  `/wiki/${world.slug}`,
  `/wiki/${world.slug}/e/${world.duke.id}`,
  `/wiki/${world.slug}/e/${world.vesh.id}`,
  `/wiki/${world.slug}/e/${world.mira.id}`,
  `/wiki/${world.slug}/maps`,
  `/wiki/${world.slug}/maps/${world.coast}`,
  `/wiki/${world.slug}/timeline`,
  `/wiki/${world.slug}/connections`,
  `/wiki/${world.slug}/sitemap.xml`,
];

describe('the search engine switch', () => {
  it('is off until the owner turns it on, and needs an open wiki without a password', async () => {
    const gm = await signUpWithWorld(app, `Switch ${unique()}`);
    const read = async () => (await gm.api.get(`${gm.w}/wiki-settings`)).json<WikiSettings>();
    expect((await read()).searchEngines).toBe(false);
    // Closed wiki: refused, like the discover page.
    expect((await gm.api.patch(`${gm.w}/wiki-settings`, { searchEngines: true })).statusCode).toBe(
      400,
    );
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true, searchEngines: true });
    expect((await read()).searchEngines).toBe(true);
    // A password takes it off and keeps it off; so does closing the wiki.
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: 'secret-word' });
    expect((await read()).searchEngines).toBe(false);
    const again = await gm.api.patch(`${gm.w}/wiki-settings`, { searchEngines: true });
    expect(again.statusCode).toBe(400);
    await gm.api.patch(`${gm.w}/wiki-settings`, { password: '' });
    expect((await read()).searchEngines).toBe(false);
    await gm.api.patch(`${gm.w}/wiki-settings`, { searchEngines: true });
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: false });
    expect((await read()).searchEngines).toBe(false);
  });

  it('is separate from the discover listing', async () => {
    const gm = await signUpWithWorld(app, `Apart ${unique()}`);
    await gm.api.patch(`${gm.w}/wiki-settings`, { enabled: true, listed: true });
    const settings = (await gm.api.get(`${gm.w}/wiki-settings`)).json<WikiSettings>();
    expect(settings).toMatchObject({ listed: true, searchEngines: false });
  });
});

describe('wiki pages with their content', () => {
  it('puts the home page’s title, tags and entries in the built page', async () => {
    const world = await build();
    const res = await get(`/wiki/${world.slug}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    const html = res.body;
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(titleOf(html)).toBe(
      `${world.gm.world.name.replace(/&/g, '&amp;')}: a reader&#39;s wiki`,
    );
    expect(html.match(/<meta name="description"/g)).toHaveLength(1);
    expect(metaOf(html, 'name', 'description')).toContain(
      'Welcome to the coast &amp; its &quot;salt&quot; roads.',
    );
    expect(html).toContain(
      `<link rel="canonical" href="http://localhost:5173/wiki/${world.slug}" />`,
    );
    expect(metaOf(html, 'property', 'og:title')).toBe(titleOf(html));
    expect(metaOf(html, 'property', 'og:url')).toBe(`http://localhost:5173/wiki/${world.slug}`);
    expect(metaOf(html, 'name', 'twitter:card')).toBe('summary');
    expect(metaOf(html, 'name', 'robots')).toBe('index, follow, noai, noimageai');
    expect(res.headers['x-robots-tag']).toContain('noai');
    const data = jsonLdOf(html)!;
    expect(data).toMatchObject({ '@context': 'https://schema.org', '@type': 'WebPage' });
    // The app's own script and root are still there for it to take over.
    expect(html).toContain('<script type="module" crossorigin src="/assets/index-abc123.js">');
    const root = rootOf(html);
    expect(root).toContain('<h1>');
    expect(root).toContain('Vesh');
    expect(root).toContain('Mira Vey');
    expect(root).toContain('Person');
    expect(root).toContain('Location');
    expect(root).toContain(`href="/wiki/${world.slug}/e/${world.vesh.id}"`);
    expect(root).toContain(`href="/wiki/${world.slug}/maps"`);
    for (const word of HIDDEN) expect(html, word).not.toContain(word);
  });

  it('describes a home page with no introduction by its entry count, not by type names', async () => {
    const world = await build();
    const cleared = await world.gm.api.patch(`${world.gm.w}/wiki-settings`, { intro: '' });
    expect(cleared.statusCode, cleared.body).toBe(200);
    const res = await get(`/wiki/${world.slug}`);
    expect(res.statusCode, res.body).toBe(200);
    const description = metaOf(res.body, 'name', 'description')!;
    expect(description).toMatch(/, with \d+ entries\.$/);
    expect(description).not.toMatch(/\d+ (person|location|character|creature)\b/i);
  });

  it('writes an entry page with its summary, article, fields, links and picture', async () => {
    const world = await build();
    const res = await get(`/wiki/${world.slug}/e/${world.duke.id}`);
    expect(res.statusCode, res.body).toBe(200);
    const html = res.body;
    const name = '&lt;script&gt;alert(1)&lt;/script&gt; Orrin';
    expect(titleOf(html)).toBe(`${name} | ${world.gm.world.name.replace(/&/g, '&amp;')}`);
    expect(metaOf(html, 'name', 'description')).toBe('The &quot;royal&quot; adviser &amp; friend.');
    expect(metaOf(html, 'property', 'og:type')).toBe('article');
    expect(html).toContain(
      `<link rel="canonical" href="http://localhost:5173/wiki/${world.slug}/e/${world.duke.id}" />`,
    );
    const image = `http://localhost:5173/api/wiki/${world.slug}/images/${world.portrait.id}/file`;
    expect(metaOf(html, 'property', 'og:image')).toBe(image);
    expect(metaOf(html, 'name', 'twitter:image')).toBe(image);
    expect(metaOf(html, 'name', 'twitter:card')).toBe('summary_large_image');
    expect(jsonLdOf(html)).toMatchObject({
      '@type': 'Article',
      name: '<script>alert(1)</script> Orrin | ' + world.gm.world.name,
      image,
    });

    const root = rootOf(html);
    expect(root).toContain(`<h1>${name}</h1>`);
    expect(root).toContain('A loyal &lt;i&gt;servant&lt;/i&gt; of the crown.');
    expect(root).toContain('Chancellor');
    expect(root).toContain('Role');
    expect(root).toContain('holds the keys');
    expect(root).toContain(`href="/wiki/${world.slug}/e/${world.vesh.id}"`);
    expect(root).toContain('Also known as The &lt;b&gt;Grey&lt;/b&gt; Hand');
    expect(root).toContain(`src="/api/wiki/${world.slug}/images/${world.portrait.id}/file"`);
    expect(root).toContain('alt="The duke &quot;at court&quot;"');
    for (const word of HIDDEN) expect(html, word).not.toContain(word);
    expect(html).not.toContain(world.privatePicture.id);
    // A javascript: link in the article keeps its words but loses the link.
    expect(root).toContain('bad link');
    expect(html).not.toContain('javascript:');
  });

  it('escapes every name and word, so nothing can add a tag or close the data block', async () => {
    const world = await build();
    for (const url of everyPage(world).filter((address) => !address.endsWith('.xml'))) {
      const html = (await get(url)).body;
      expect(html, url).not.toContain('<script>alert');
      expect(html, url).not.toContain('<b>Grey');
      expect(html, url).not.toContain('<i>servant');
      // The only scripts are the app's own and the one data block.
      expect(html.match(/<script/g)!.length, url).toBeLessThanOrEqual(2);
    }
    // The data block stays valid JSON whatever the name holds, and cannot be closed from inside.
    const html = (await get(`/wiki/${world.slug}/e/${world.duke.id}`)).body;
    const block = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(block).not.toContain('<');
    expect(JSON.parse(block).name).toContain('<script>alert(1)</script>');
  });

  it('gives a locked page only its name and type, and marks it not to be indexed', async () => {
    const world = await build();
    // A reader's pass (the cookie) changes nothing: these pages are for the reader at the start.
    const unlock = await app.inject({
      method: 'POST',
      url: `/api/wiki/${world.slug}/entries/${world.mira.id}/unlock`,
      payload: { password: 'lantern' },
    });
    expect(unlock.statusCode).toBe(200);
    const cookie = unlock.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    const res = await get(`/wiki/${world.slug}/e/${world.mira.id}`, { cookie });
    expect(res.statusCode).toBe(200);
    const html = res.body;
    expect(titleOf(html)).toContain('Mira Vey');
    expect(metaOf(html, 'name', 'robots')).toBe('noindex, nofollow, noai, noimageai');
    for (const word of [LOCKED_SUMMARY, LOCKED_ARTICLE, 'A lantern', world.miraPicture.id]) {
      expect(html, word).not.toContain(word);
    }
    expect(metaOf(html, 'property', 'og:image')).toBeUndefined();
    // Neutral wording: nothing about who has been given what.
    expect(rootOf(html)).toContain('This page needs a password.');
    expect(html).not.toContain('been given');
  });

  it('answers for entries a reader at the start cannot see as if they were not there', async () => {
    const world = await build();
    const missing = [
      world.tam.id,
      world.king.id,
      world.vael.id,
      '11111111-1111-4111-8111-111111111111',
      'not-an-id',
    ];
    for (const id of missing) {
      // Asking for the end of the book in the address changes nothing for a crawler.
      for (const query of ['', '?ch=end', '?chapter=end']) {
        const res = await get(`/wiki/${world.slug}/e/${id}${query}`);
        expect(res.statusCode, id + query).toBe(404);
        expect(res.headers['cache-control']).toBe('no-cache');
        expect(metaOf(res.body, 'name', 'robots')).toBe('noindex, nofollow, noai, noimageai');
        expect(titleOf(res.body)).toBe('Atlas & Ink');
        expect(rootOf(res.body)).toBe('');
        for (const word of HIDDEN) expect(res.body, word).not.toContain(word);
      }
    }
  });

  it('shows the maps a reader can see, with their pins, and not the others', async () => {
    const world = await build();
    const list = await get(`/wiki/${world.slug}/maps`);
    expect(list.statusCode).toBe(200);
    expect(rootOf(list.body)).toContain('Salt Coast');
    expect(rootOf(list.body)).toContain(`href="/wiki/${world.slug}/maps/${world.coast}"`);
    expect(list.body).not.toContain('Hidden Vault');
    const map = await get(`/wiki/${world.slug}/maps/${world.coast}`);
    expect(map.statusCode).toBe(200);
    expect(titleOf(map.body)).toContain('Salt Coast');
    expect(rootOf(map.body)).toContain('Harbour Watch');
    expect(rootOf(map.body)).toContain('Open at dusk');
    const hidden = await get(`/wiki/${world.slug}/maps/${world.vault}`);
    expect(hidden.statusCode).toBe(404);
    expect(hidden.body).not.toContain('Hidden Vault');
    expect(metaOf(hidden.body, 'name', 'robots')).toContain('noindex');
  });

  it('shows the connections between visible entries, and an empty timeline at the start', async () => {
    const world = await build();
    const connections = await get(`/wiki/${world.slug}/connections`);
    expect(connections.statusCode).toBe(200);
    expect(metaOf(connections.body, 'name', 'robots')).toBe('index, follow, noai, noimageai');
    expect(rootOf(connections.body)).toContain('Vesh');
    expect(rootOf(connections.body)).toContain('Orrin');
    for (const word of HIDDEN) expect(connections.body, word).not.toContain(word);
    // Nothing is dated for a reader who has read nothing, so there is nothing to index.
    const timeline = await get(`/wiki/${world.slug}/timeline`);
    expect(timeline.statusCode).toBe(200);
    expect(metaOf(timeline.body, 'name', 'robots')).toContain('noindex');
    for (const word of HIDDEN) expect(timeline.body, word).not.toContain(word);
  });

  it('carries no hidden word on any page of the wiki', async () => {
    const world = await build();
    for (const url of everyPage(world)) {
      const res = await get(url);
      for (const word of HIDDEN) expect(res.body, `${url}: ${word}`).not.toContain(word);
    }
  });
});

describe('wikis that are not for search engines', () => {
  /** The plain page: the app, told not to be indexed, with nothing of the world in it. */
  const expectPlain = (
    res: { statusCode: number; body: string; headers: Record<string, unknown> },
    what: string,
  ) => {
    expect(res.statusCode, what).toBe(200);
    expect(metaOf(res.body, 'name', 'robots'), what).toBe('noindex, nofollow, noai, noimageai');
    expect(titleOf(res.body), what).toBe('Atlas & Ink');
    expect(rootOf(res.body), what).toBe('');
    expect(res.body, what).not.toContain('canonical');
    expect(res.body, what).not.toContain('og:');
    expect(res.body, what).not.toContain('Salt Coast');
    expect(res.body, what).not.toContain('Vesh');
    expect(res.headers['cache-control'], what).toBe('no-cache');
  };

  it('answers the plain page when the wiki is off, not opted in, or has a password', async () => {
    const world = await build({ searchEngines: false });
    const urls = everyPage(world).filter((address) => !address.endsWith('.xml'));
    for (const url of urls) expectPlain(await get(url), `not opted in: ${url}`);

    await world.gm.api.patch(`${world.gm.w}/wiki-settings`, { searchEngines: true });
    expect((await get(`/wiki/${world.slug}`)).body).toContain('Vesh');

    await world.gm.api.patch(`${world.gm.w}/wiki-settings`, { password: 'whole-wiki' });
    for (const url of urls) expectPlain(await get(url), `password: ${url}`);
    await world.gm.api.patch(`${world.gm.w}/wiki-settings`, { password: '' });
    // Removing the password does not bring the search engine switch back on by itself.
    for (const url of urls) expectPlain(await get(url), `after password: ${url}`);

    await world.gm.api.patch(`${world.gm.w}/wiki-settings`, { searchEngines: true });
    expect((await get(`/wiki/${world.slug}`)).body).toContain('Vesh');
    await world.gm.api.patch(`${world.gm.w}/wiki-settings`, { enabled: false });
    for (const url of urls) expectPlain(await get(url), `closed: ${url}`);
  });

  it('answers the same for a deleted world and for an address that was never used', async () => {
    const world = await build();
    await db.update(worlds).set({ deletedAt: new Date() }).where(eq(worlds.id, world.gm.world.id));
    expectPlain(await get(`/wiki/${world.slug}`), 'deleted');
    expectPlain(await get(`/wiki/${world.slug}/e/${world.duke.id}`), 'deleted entry');
    expectPlain(await get(`/wiki/never-${unique()}`), 'never used');
    expectPlain(await get(`/wiki/never-${unique()}/e/${world.duke.id}`), 'never used entry');
  });

  it('gives the plain page for an address that is not one of the wiki’s pages', async () => {
    const world = await build();
    expectPlain(await get(`/wiki/${world.slug}/nothing-here`), 'unknown');
    expectPlain(await get(`/wiki/${world.slug}/e/${world.duke.id}/extra`), 'too long');
    // The app's other pages are served as before.
    const other = await get('/worlds/anything');
    expect(other.statusCode).toBe(200);
    expect(metaOf(other.body, 'name', 'robots')).toBeUndefined();
  });

  it('turns the switch off with the server’s public wikis', async () => {
    const world = await build();
    const was = env.publicWikis;
    (env as { publicWikis: boolean }).publicWikis = false;
    try {
      expectPlain(await get(`/wiki/${world.slug}`), 'wikis off');
      expect((await get(`/wiki/${world.slug}/sitemap.xml`)).statusCode).toBe(404);
      expect((await get('/sitemap.xml')).body).not.toContain(world.slug);
    } finally {
      (env as { publicWikis: boolean }).publicWikis = was;
    }
  });
});

describe('caching', () => {
  it('keeps a page for a minute and answers a repeat with "not modified"', async () => {
    const world = await build();
    const url = `/wiki/${world.slug}/e/${world.duke.id}`;
    const first = await get(url);
    expect(first.headers['cache-control']).toBe('public, max-age=60');
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^"[\w-]+"$/);
    const again = await get(url, { 'if-none-match': etag });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');
    expect((await get(url, { 'if-none-match': '"other"' })).statusCode).toBe(200);
    // A change to the page changes its tag.
    await world.gm.api.patch(`${world.gm.w}/entities/${world.duke.id}`, { summary: 'Changed.' });
    const changed = await get(url, { 'if-none-match': etag });
    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(etag);
    expect(metaOf(changed.body, 'name', 'description')).toBe('Changed.');
  });

  it('stops serving an entry the moment it is made private (to a fresh request)', async () => {
    const world = await build();
    const url = `/wiki/${world.slug}/e/${world.vesh.id}`;
    expect((await get(url)).statusCode).toBe(200);
    await world.gm.api.patch(`${world.gm.w}/entities/${world.vesh.id}`, { visibility: 'gm' });
    const res = await get(url);
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('Vesh');
  });
});

describe('the sitemaps', () => {
  it('lists the pages a signed-out reader can see, and no others', async () => {
    const world = await build();
    const res = await get(`/wiki/${world.slug}/sitemap.xml`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toContain('application/xml');
    expect(res.headers['x-robots-tag']).toContain('noai');
    const urls = [...res.body.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
    const at = (rest = '') => `http://localhost:5173/wiki/${world.slug}${rest}`;
    expect(urls).toContain(at());
    expect(urls).toContain(at(`/e/${world.duke.id}`));
    expect(urls).toContain(at(`/e/${world.vesh.id}`));
    expect(urls).toContain(at('/maps'));
    expect(urls).toContain(at(`/maps/${world.coast}`));
    expect(urls).toContain(at('/connections'));
    // Not hidden entries, the locked page, the private map, or the empty timeline.
    for (const id of [world.tam.id, world.king.id, world.vael.id, world.mira.id]) {
      expect(urls.some((url) => url!.includes(id))).toBe(false);
    }
    expect(urls.some((url) => url!.includes(world.vault))).toBe(false);
    expect(urls).not.toContain(at('/timeline'));
    expect(res.body.startsWith('<?xml')).toBe(true);
    // Once the page is unlocked for everyone, it is listed.
    await world.gm.api.put(`${world.gm.w}/entities/${world.mira.id}/wiki-password`, {
      password: '',
    });
    const after = (await get(`/wiki/${world.slug}/sitemap.xml`)).body;
    expect(after).toContain(`/e/${world.mira.id}`);
  });

  it('is kept briefly, with a content tag', async () => {
    const world = await build();
    const url = `/wiki/${world.slug}/sitemap.xml`;
    const first = await get(url);
    expect(first.headers['cache-control']).toBe('public, max-age=3600');
    const again = await get(url, { 'if-none-match': first.headers.etag as string });
    expect(again.statusCode).toBe(304);
  });

  it('is not given for a wiki that is off, not opted in or locked', async () => {
    const off = await build({ searchEngines: false });
    expect((await get(`/wiki/${off.slug}/sitemap.xml`)).statusCode).toBe(404);
    await off.gm.api.patch(`${off.gm.w}/wiki-settings`, { searchEngines: true });
    expect((await get(`/wiki/${off.slug}/sitemap.xml`)).statusCode).toBe(200);
    await off.gm.api.patch(`${off.gm.w}/wiki-settings`, { password: 'x-word' });
    expect((await get(`/wiki/${off.slug}/sitemap.xml`)).statusCode).toBe(404);
    expect((await get(`/wiki/never-${unique()}/sitemap.xml`)).statusCode).toBe(404);
  });

  it('lists the wikis that opted in, in one index, and robots.txt points to it', async () => {
    const open = await build();
    const quiet = await build({ searchEngines: false });
    const locked = await build();
    await locked.gm.api.patch(`${locked.gm.w}/wiki-settings`, { password: 'x-word' });
    const empty = await signUpWithWorld(app, `Empty ${unique()}`);
    await empty.api.patch(`${empty.w}/wiki-settings`, { enabled: true, searchEngines: true });

    const index = await get('/sitemap.xml');
    expect(index.statusCode).toBe(200);
    expect(index.headers['content-type']).toContain('application/xml');
    expect(index.body).toContain('<sitemapindex');
    expect(index.body).toContain(`<loc>http://localhost:5173/wiki/${open.slug}/sitemap.xml</loc>`);
    for (const slug of [quiet.slug, locked.slug, empty.world.slug]) {
      expect(index.body, slug).not.toContain(`/wiki/${slug}/`);
    }

    const robots = await get('/robots.txt');
    expect(robots.statusCode).toBe(200);
    expect(robots.headers['content-type']).toContain('text/plain');
    expect(robots.body).toContain('Sitemap: http://localhost:5173/sitemap.xml');
    // The AI crawler rules from the built file are all still there.
    expect(robots.body).toContain('User-agent: GPTBot');
    expect(robots.body).toContain('User-agent: ClaudeBot');
    expect(robots.body).toContain('Disallow: /api/');
  });
});

/*
 * The robots.txt that ships with the app (the test above serves a small stand-in). The pictures a
 * public wiki page shows are open to ordinary crawlers, since the page's og:image points at one;
 * the rest of /api/ is not, and the AI crawlers are kept out of everything.
 */
describe('the built robots.txt', () => {
  type Rule = { allow: boolean; pattern: string };
  const groups = (text: string) => {
    const found: { agents: string[]; rules: Rule[] }[] = [];
    let current: { agents: string[]; rules: Rule[] } | null = null;
    let lastWasAgent = false;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/#.*$/, '').trim();
      if (!line) continue;
      const [key, ...rest] = line.split(':');
      const value = rest.join(':').trim();
      const name = key!.trim().toLowerCase();
      if (name === 'user-agent') {
        if (!current || !lastWasAgent) found.push((current = { agents: [], rules: [] }));
        current!.agents.push(value);
        lastWasAgent = true;
      } else if (name === 'allow' || name === 'disallow') {
        current?.rules.push({ allow: name === 'allow', pattern: value });
        lastWasAgent = false;
      }
    }
    return found;
  };
  /** RFC 9309: the longest matching pattern wins, and Allow wins a tie. `*` and a final `$`. */
  const allowed = (rules: Rule[], path: string) => {
    let best: Rule | null = null;
    for (const rule of rules) {
      if (!rule.pattern) continue;
      const source = rule.pattern
        .replace(/[.+?^{}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\$$/, '$');
      if (!new RegExp(`^${source}`).test(path)) continue;
      if (
        !best ||
        rule.pattern.length > best.pattern.length ||
        (rule.pattern.length === best.pattern.length && rule.allow)
      ) {
        best = rule;
      }
    }
    return best ? best.allow : true;
  };

  const text = readFileSync(new URL('../../web/public/robots.txt', import.meta.url), 'utf8');
  const all = groups(text);
  const ordinary = all.find((group) => group.agents.includes('*'))!;
  const image = '/api/wiki/salt-coast/images/0b8c1f3e-9f1a-4a54-8f6c-2f3f4c5d6e7f/file';

  it('lets ordinary crawlers fetch a public wiki picture, and nothing else in /api/', () => {
    expect(allowed(ordinary.rules, image)).toBe(true);
    for (const path of [
      '/api/wiki/salt-coast',
      '/api/wiki/salt-coast/entries/abc',
      '/api/wiki/salt-coast/images/abc/thumbnail',
      '/api/wiki/salt-coast/images/abc/file/extra',
      '/api/worlds',
      '/w/salt-coast',
    ]) {
      expect(allowed(ordinary.rules, path), path).toBe(false);
    }
    expect(allowed(ordinary.rules, '/wiki/salt-coast')).toBe(true);
    // Listed before the broader Disallow too, for crawlers that read the first match.
    const rules = ordinary.rules.map((rule) => `${rule.allow ? 'A' : 'D'}${rule.pattern}`);
    expect(rules.indexOf('A/api/wiki/*/images/*/file$')).toBeLessThan(rules.indexOf('D/api/'));
  });

  it('keeps every AI crawler out of everything, pictures included', () => {
    const ai = all.filter((group) => !group.agents.includes('*'));
    expect(ai.flatMap((group) => group.agents)).toEqual(
      expect.arrayContaining(['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot', 'PerplexityBot']),
    );
    for (const group of ai) {
      expect(allowed(group.rules, image), group.agents.join()).toBe(false);
      expect(allowed(group.rules, '/wiki/salt-coast'), group.agents.join()).toBe(false);
      expect(group.rules.some((rule) => rule.allow)).toBe(false);
    }
  });
});
