/* eslint-disable @typescript-eslint/no-explicit-any -- packs are read back as plain JSON */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { extractPack } from '@foundryvtt/foundryvtt-cli';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  foundryModuleId,
  type AtlasMap,
  type Entity,
  type Handout,
  type RelationshipType,
  type RollTable,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { tilingIdle } from '../src/modules/atlas/tiling';
import { buildFoundryExport } from '../src/modules/export/foundry';
import {
  apiClient,
  joinWorld,
  multipartForm,
  signUpWithWorld,
  type ApiClient,
  type TestApp,
} from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#3a7a5a' } })
    .png()
    .toBuffer();
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

/** A small campaign with something hidden at every level the export must respect. */
async function build() {
  const ctx = await signUpWithWorld(app, 'Aerth & Co');
  const { api, w, cookie } = ctx;
  const entity = async (name: string, visibility: string, extra: object = {}) =>
    (
      await api.post(`${w}/entities`, {
        typeId: ctx.typeId('character'),
        name,
        visibility,
        ...extra,
      })
    ).json<Entity>();
  const place = async (name: string, visibility: string) =>
    (
      await api.post(`${w}/entities`, { typeId: ctx.typeId('location'), name, visibility })
    ).json<Entity>();

  const mira = await entity('Mira Vey', 'public', {
    summary: 'Owner of the Eel.',
    body: {
      type: 'doc',
      content: [
        p('Mira drinks at Vesh every night.'),
        { type: 'secretBlock', content: [p('Mira is the Duke’s spy.')] },
      ],
    },
  });
  const duke = await entity('Duke Morrow', 'gm', { summary: 'The hidden patron.' });
  const vesh = await place('Vesh', 'player');
  const tower = await place('Obsidian Tower', 'gm');

  const rels = (await api.get(`${w}/relationship-types`)).json<RelationshipType[]>();
  const ally = rels.find((t) => t.key === 'ally_of')!.id;
  await api.post(`${w}/relationships`, { sourceId: mira.id, targetId: vesh.id, typeId: ally });
  await api.post(`${w}/relationships`, { sourceId: mira.id, targetId: duke.id, typeId: ally });

  const upload = async (fields: Record<string, string>, data?: Buffer, path = '/images') => {
    const f = multipartForm(fields, {
      name: 'p.png',
      type: 'image/png',
      data: data ?? (await png(80, 60)),
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api${w}${path}`,
      headers: { cookie, ...f.headers },
      payload: f.payload,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res;
  };
  await upload({
    entityId: mira.id,
    portrait: 'true',
    caption: 'Mira at the docks',
    visibility: 'public',
  });
  await upload({ caption: 'Aerth from orbit', visibility: 'player' });
  await upload({ caption: 'The vault door', visibility: 'gm' });
  await upload({ entityId: duke.id, caption: 'The Duke in secret' });

  const makeMap = async (name: string, extra: Record<string, string> = {}) => {
    const res = await upload({ name, ...extra }, await png(600, 400), '/maps');
    await tilingIdle();
    return res.json<AtlasMap>();
  };
  const aerth = await makeMap('Aerth', { description: 'The known world.' });
  await api.patch(`${w}/maps/${aerth.id}`, { visibility: 'player' });
  const fogged = await makeMap('Fogged isle');
  await api.patch(`${w}/maps/${fogged.id}`, { visibility: 'player', fogEnabled: true });
  await makeMap('Duke vault map');
  const layer = (
    await api.post(`${w}/maps/${aerth.id}/layers`, { name: 'Rumours', visibleByDefault: false })
  ).json<{ id: string }>();
  const pin = (payload: object) =>
    api.post(`${w}/maps/${aerth.id}/features`, { kind: 'pin', visibility: 'player', ...payload });
  expect((await pin({ points: [[0.25, 0.5]], label: 'Vesh', entityId: vesh.id })).statusCode).toBe(
    201,
  );
  expect(
    (
      await pin({
        points: [[0.5, 0.5]],
        label: 'Camp',
        notes: 'Smoke by day.',
        gmNotes: 'Bandits wait here.',
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (await pin({ points: [[0.6, 0.6]], label: 'Tower pin', entityId: tower.id, visibility: 'gm' }))
      .statusCode,
  ).toBe(201);
  expect(
    (await pin({ points: [[0.7, 0.7]], label: 'Rumoured ruin', layerId: layer.id })).statusCode,
  ).toBe(201);
  await api.post(`${w}/maps/${aerth.id}/features`, {
    kind: 'path',
    points: [
      [0, 0],
      [1, 1],
    ],
    visibility: 'player',
  });

  const table = async (name: string, rows: [number, string][], visibility: string) =>
    (
      await api.post(`${w}/tables`, {
        name,
        visibility,
        rows: rows.map(([weight, text]) => ({ weight, text })),
      })
    ).json<RollTable>();
  await table(
    'Weather',
    [
      [3, 'Clear skies'],
      [3, 'Rain, then {{Duke loot}} in [[2d6]] days'],
      [4, 'Storm'],
    ],
    'player',
  );
  await table('Duke loot', [[1, 'The Duke’s ledger']], 'gm');

  const handout = async (title: string, visibility: string, body: string) =>
    (await api.post(`${w}/handouts`, { title, visibility, body })).json<Handout>();
  const letter = await handout('Open letter', 'player', 'Dear Mira, come soon.');
  const orders = await handout('Duke orders', 'gm', 'Burn the Eel to the ground.');
  for (const h of [letter, orders]) {
    const f = multipartForm({}, { name: 'h.png', type: 'image/png', data: await png(50, 30) });
    const res = await app.inject({
      method: 'POST',
      url: `/api${w}/handouts/${h.id}/image`,
      headers: { cookie, ...f.headers },
      payload: f.payload,
    });
    expect(res.statusCode, res.body).toBe(200);
  }
  return { ctx, mira, vesh, aerth, fogged, letter, orders };
}

async function download(api: ApiClient, w: string, audience?: string) {
  const res = await api.get(`${w}/export/foundry${audience ? `?audience=${audience}` : ''}`);
  expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  expect(res.headers['content-type']).toBe('application/zip');
  return { res, files: unzipSync(new Uint8Array(res.rawPayload)) };
}

/** Compiles back to JSON with Foundry's own tool, the way a module author would inspect a pack. */
async function extractPacks(files: Record<string, Uint8Array>) {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-foundry-test-'));
  try {
    for (const [name, data] of Object.entries(files)) {
      const path = join(dir, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, data);
    }
    const out: Record<string, Record<string, any>[]> = {};
    const root = (await readdir(dir))[0]!;
    for (const pack of await readdir(join(dir, root, 'packs'))) {
      const dest = join(dir, 'extracted', pack);
      await mkdir(dest, { recursive: true });
      await extractPack(join(dir, root, 'packs', pack), dest);
      out[pack] = await Promise.all(
        (await readdir(dest)).map(async (file) =>
          JSON.parse(await readFile(join(dest, file), 'utf8')),
        ),
      );
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

const text = (data: Uint8Array) => new TextDecoder().decode(data);

describe('Foundry VTT export', () => {
  it('gives the GM a module whose packs read back through Foundry’s own tool', async () => {
    const { ctx } = await build();
    const { res, files } = await download(ctx.api, ctx.w);
    const root = foundryModuleId(ctx.world.slug);
    expect(res.headers['content-disposition']).toContain(`filename="${root}-`);
    const names = Object.keys(files);
    expect(names.every((name) => name.startsWith(`${root}/`))).toBe(true);
    expect(names).toContain(`${root}/module.json`);
    expect(names).toContain(`${root}/README.md`);
    for (const pack of ['journal', 'scenes', 'tables', 'macros']) {
      expect(
        names.some((n) => n.startsWith(`${root}/packs/${pack}/`) && n.endsWith('CURRENT')),
      ).toBe(true);
    }

    const manifest = JSON.parse(text(files[`${root}/module.json`]!));
    expect(manifest.id).toBe(root);
    expect(manifest.packs.map((x: { name: string }) => x.name)).toEqual([
      'journal',
      'scenes',
      'tables',
      'macros',
    ]);

    const packs = await extractPacks(files);
    const journal = packs.journal!;
    const entries = journal.filter((d) => d._key.startsWith('!journal!'));
    // 4 entries (the hidden ones too), 2 handouts, the gallery has none loose, notes for Aerth.
    expect(entries.map((e) => e.name).sort()).toEqual([
      'Aerth: pins and notes',
      'Duke Morrow',
      'Duke orders',
      'Gallery',
      'Mira Vey',
      'Obsidian Tower',
      'Open letter',
      'Vesh',
    ]);
    const mira = entries.find((e) => e.name === 'Mira Vey')!;
    expect(mira._id).toMatch(/^[a-zA-Z0-9]{16}$/);
    expect(mira._key).toBe(`!journal!${mira._id}`);
    const miraPages = mira.pages as Record<string, any>[];
    // The article, the relationships, then the portrait.
    expect(miraPages.map((x) => [x.name, x.type])).toEqual([
      ['Mira Vey', 'text'],
      ['Relationships', 'text'],
      ['Mira at the docks', 'image'],
    ]);
    for (const page of miraPages) expect(page._key).toBe(`!journal.pages!${mira._id}.${page._id}`);
    expect(miraPages[0]!.text.content).toContain(
      '<section class="secret"><p>Mira is the Duke’s spy.</p></section>',
    );
    expect(miraPages[0]!.text.content).toContain(
      `@UUID[Compendium.${root}.journal.JournalEntry.${entries.find((e) => e.name === 'Vesh')!._id}]{Vesh}`,
    );

    // Every picture a document points at is in the zip.
    const all = JSON.stringify(packs);
    const sources = [...all.matchAll(/modules\/([a-z0-9-]+)\/(assets\/[^"]+)/g)];
    expect(sources.length).toBeGreaterThanOrEqual(5);
    for (const [, id, path] of sources) {
      expect(id).toBe(root);
      expect(names, path).toContain(`${root}/${path}`);
    }
    // A picture stays a real picture.
    const mapFile = names.find((n) => n.includes('/assets/maps/') && !n.includes('-thumb'))!;
    expect((await sharp(files[mapFile]!).metadata()).format).toBe('webp');

    // Scenes: picture, no grid, pins as notes that open the entries (the ids match).
    const aerth = packs.scenes!.find((s) => s.name === 'Aerth')!;
    expect(packs.scenes!.map((s) => s.name).sort()).toEqual([
      'Aerth',
      'Duke vault map',
      'Fogged isle',
    ]);
    expect(aerth.grid.type).toBe(0);
    expect(aerth.background.src).toMatch(new RegExp(`^modules/${root}/assets/maps/.+\\.webp$`));
    const veshEntry = entries.find((e) => e.name === 'Vesh')!;
    const veshNote = aerth.notes.find((n: { text: string }) => n.text === 'Vesh');
    expect(veshNote.entryId).toBe(veshEntry._id);
    expect([veshNote.x, veshNote.y]).toEqual([
      Math.round(0.25 * aerth.width),
      Math.round(0.5 * aerth.height),
    ]);
    expect(veshNote._key).toBe(`!scenes.notes!${aerth._id}.${veshNote._id}`);
    expect(aerth.notes.map((n: { text: string }) => n.text).sort()).toEqual([
      'Camp',
      'Rumoured ruin',
      'Tower pin',
      'Vesh',
    ]);

    // Tables: the weights are the ranges.
    const weather = packs.tables!.find((t) => t.name === 'Weather')!;
    expect(weather.formula).toBe('1d10');
    expect((weather.results as { range: number[] }[]).map((r) => r.range)).toEqual([
      [1, 3],
      [4, 6],
      [7, 10],
    ]);
    const chained = (weather.results as { text: string }[])[1]!.text;
    expect(chained).toContain(`@UUID[Compendium.${root}.tables.RollTable.`);
    expect(chained.endsWith('{Duke loot} in [[/r 2d6]] days')).toBe(true);
    // The macro that imports everything.
    expect(packs.macros![0]!.command).toContain('importAll');
  });

  it('gives players a copy with nothing the GM keeps to themselves, in any file', async () => {
    const { ctx } = await build();
    const { res, files } = await download(ctx.api, ctx.w, 'player');
    const root = foundryModuleId(ctx.world.slug, 'player');
    expect(res.headers['content-disposition']).toContain(`${root}-`);
    expect(Object.keys(files).every((name) => name.startsWith(`${root}/`))).toBe(true);

    const packs = await extractPacks(files);
    const everything =
      JSON.stringify(packs) +
      Object.entries(files)
        .map(([n, d]) => (/\.(json|md)$/.test(n) ? `${n}\n${text(d)}` : n))
        .join('\n');
    for (const secret of [
      'Duke',
      'spy',
      'Obsidian',
      'Tower',
      'Bandits',
      'Rumoured',
      'Fogged',
      'vault',
      'ledger',
      'Burn the Eel',
      'GM only',
    ]) {
      expect(everything, secret).not.toContain(secret);
    }

    expect(everything).not.toContain('<section');
    const entries = packs.journal!.filter((d) => d._key.startsWith('!journal!'));
    expect(entries.map((e) => e.name).sort()).toEqual([
      'Aerth: pins and notes',
      'Gallery',
      'Mira Vey',
      'Open letter',
      'Vesh',
    ]);
    expect(packs.scenes!.map((s) => s.name)).toEqual(['Aerth']);
    expect(packs.tables!.map((t) => t.name)).toEqual(['Weather']);
    expect((packs.scenes![0]!.notes as { text: string }[]).map((n) => n.text).sort()).toEqual([
      'Camp',
      'Vesh',
    ]);
    const pins = packs.journal!.find((e) => e.name === 'Aerth: pins and notes')!;
    expect(JSON.stringify(pins)).toContain('Smoke by day.');
    // A map (and its thumbnail), a handout and the two pictures players may see; none of the Duke's.
    const pictures = Object.keys(files).filter((n) => n.includes('/assets/'));
    expect(pictures.filter((n) => n.includes('/assets/maps/')).length).toBe(2); // picture + thumbnail
    expect(pictures.filter((n) => n.includes('/assets/handouts/')).length).toBe(1);
    expect(pictures.filter((n) => n.includes('/assets/images/')).length).toBe(2);
    const manifest = JSON.parse(text(files[`${root}/module.json`]!));
    expect(manifest.packs[0].ownership.PLAYER).toBe('OBSERVER');
  });

  it('gives readers and the public their own slices too', async () => {
    const { ctx } = await build();
    const reader = await extractPacks((await download(ctx.api, ctx.w, 'reader')).files);
    expect(
      reader.journal!.filter((d) => d._key.startsWith('!journal!')).map((e) => e.name),
    ).toEqual(['Mira Vey']);
    const open = await extractPacks((await download(ctx.api, ctx.w, 'public')).files);
    const names = open.journal!.filter((d) => d._key.startsWith('!journal!')).map((e) => e.name);
    expect(names).toEqual(['Mira Vey']);
    expect(open.scenes).toBeUndefined();
  });

  it('is for GMs and co-GMs only', async () => {
    const { ctx } = await build();
    const url = `${ctx.w}/export/foundry`;
    const coGm = await joinWorld(app, ctx.world.id, 'editor');
    const commenter = await joinWorld(app, ctx.world.id, 'commenter');
    const player = await joinWorld(app, ctx.world.id, 'player');
    const reader = await joinWorld(app, ctx.world.id, 'reader');
    const stranger = (await signUpWithWorld(app, 'Elsewhere')).api;

    expect((await coGm.api.get(url)).statusCode).toBe(200);
    expect((await coGm.api.get(`${url}?audience=player`)).statusCode).toBe(200);
    for (const who of [commenter, player, reader]) {
      expect((await who.api.get(url)).statusCode).toBe(403);
      expect((await who.api.get(`${url}?audience=player`)).statusCode).toBe(403);
    }
    expect([403, 404]).toContain((await stranger.get(url)).statusCode);
    const signedOut = await apiClient(app, '').get(url);
    expect(signedOut.statusCode).toBe(401);
    expect((await ctx.api.get(`${url}?audience=gm`)).statusCode).toBe(400);
  });

  it('leaves pictures out once they would pass the size limit, and says so', async () => {
    const { ctx } = await build();
    const made = await buildFoundryExport(db, ctx.world.id, 'gm', { maxAssetBytes: 1 });
    const chunks: Buffer[] = [];
    for await (const chunk of made.stream) chunks.push(chunk as Buffer);
    const files = unzipSync(new Uint8Array(Buffer.concat(chunks)));
    expect(Object.keys(files).some((name) => name.includes('/assets/'))).toBe(false);
    expect(made.notes.join(' ')).toContain('pictures were left out because the module would pass');
    // Nothing points at a picture that is not there, and no map is left to show.
    const packs = await extractPacks(files);
    expect(JSON.stringify(packs)).not.toContain('/assets/');
    expect(packs.scenes).toBeUndefined();
    const readme = Object.keys(files).find((name) => name.endsWith('/README.md'))!;
    expect(text(files[readme]!)).toContain('Left out');
  });

  it('works for a world with nothing in it', async () => {
    const ctx = await signUpWithWorld(app, 'Empty');
    const { files } = await download(ctx.api, ctx.w);
    const root = foundryModuleId(ctx.world.slug);
    expect(Object.keys(files)).toContain(`${root}/module.json`);
    const manifest = JSON.parse(text(files[`${root}/module.json`]!));
    expect(manifest.packs).toEqual([]);
    expect(Object.keys(files).some((n) => n.includes('/packs/'))).toBe(false);
  });
});
