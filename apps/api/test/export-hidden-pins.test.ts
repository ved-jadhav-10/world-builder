/* eslint-disable @typescript-eslint/no-explicit-any -- packs are read back as plain JSON */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { inflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { extractPack } from '@foundryvtt/foundryvtt-cli';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AtlasMap, Entity, Handout, MapFeature, WorldExport } from '@atlas/shared';
import { buildApp } from '../src/app';
import { tilingIdle } from '../src/modules/atlas/tiling';
import { multipartForm, signUpWithWorld, type ApiClient, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const DAY = 100;
/** Words that only exist as the labels, notes or names of things tied to a hidden entry. */
const LEAKS = [
  'Keep pin LEAK',
  'Keep road LEAK',
  'Keep area LEAK',
  'Keep journey LEAK',
  'Hall pin LEAK',
  'Secret Keep LEAK',
  'Held Hall LEAK',
];

const png = () =>
  sharp({ create: { width: 400, height: 300, channels: 3, background: '#3a7a5a' } })
    .png()
    .toBuffer();

/**
 * A public map with, among others, a pin, a road, an area and a journey tied to a GM-only entry,
 * a pin tied to an entry that waits for a date the world has not reached, a handout tied to the
 * GM-only pin, and shown things (tied to an open entry, and tied to nothing) that must stay.
 */
async function build() {
  const ctx = await signUpWithWorld(app, 'Pins & Co');
  const { api, w, cookie } = ctx;
  const place = async (name: string, extra: object = {}) => {
    const res = await api.post(`${w}/entities`, {
      typeId: ctx.typeId('location'),
      name,
      visibility: 'public',
      ...extra,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const keep = await place('Secret Keep LEAK', { visibility: 'gm' });
  const hall = await place('Held Hall LEAK', { revealDay: DAY });
  const town = await place('Open Town');
  expect((await api.put(`${w}/calendar/today`, { day: 50 })).statusCode).toBe(200);

  const form = multipartForm(
    { name: 'Coast', visibility: 'public' },
    { name: 'map.png', type: 'image/png', data: await png() },
  );
  const made = await app.inject({
    method: 'POST',
    url: `/api${w}/maps`,
    headers: { cookie, ...form.headers },
    payload: form.payload,
  });
  expect(made.statusCode, made.body).toBe(201);
  await tilingIdle();
  const map = made.json<AtlasMap>();

  const feature = async (payload: object) => {
    const res = await api.post(`${w}/maps/${map.id}/features`, {
      kind: 'pin',
      points: [[0.3, 0.3]],
      visibility: 'public',
      ...payload,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<MapFeature>();
  };
  const line = [
    [0.1, 0.1],
    [0.5, 0.4],
    [0.7, 0.2],
  ];
  const keepPin = await feature({
    label: 'Keep pin LEAK',
    notes: 'Keep pin LEAK notes',
    entityId: keep.id,
  });
  await feature({ kind: 'path', label: 'Keep road LEAK', points: line, entityId: keep.id });
  await feature({ kind: 'region', label: 'Keep area LEAK', points: line, entityId: keep.id });
  await feature({
    kind: 'journey',
    label: 'Keep journey LEAK',
    points: line,
    pointDays: [1, 2, 3],
    entityId: keep.id,
  });
  await feature({ label: 'Hall pin LEAK', entityId: hall.id });
  await feature({ label: 'Town pin', entityId: town.id });
  await feature({ label: 'Free pin' });

  const handout = (
    await api.post(`${w}/handouts`, {
      title: 'Shared note',
      visibility: 'player',
      body: 'A note',
      mapFeatureId: keepPin.id,
    })
  ).json<Handout>();
  expect(handout.id).toBeTruthy();
  return { ctx, keep, hall, town, map };
}

/** The words drawn on a PDF's pages, read back from its (compressed) content streams. */
function pdfText(payload: Buffer): string {
  const raw = payload.toString('latin1');
  const pages: string[] = [];
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let stream: string;
    try {
      stream = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    const words: string[] = [];
    for (const array of stream.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      for (const hex of array[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) {
        words.push(Buffer.from(hex[1]!, 'hex').toString('latin1'));
      }
      words.push('\n');
    }
    pages.push(words.join(''));
  }
  return pages.join('\f');
}

const AUDIENCES = ['player', 'reader', 'public'] as const;
const text = (data: Uint8Array) => new TextDecoder().decode(data);
const everything = (files: Record<string, Uint8Array>) =>
  Object.values(files)
    .map((file) => text(file))
    .join('\n');

async function zipOf(api: ApiClient, url: string) {
  const res = await api.get(url);
  expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  return unzipSync(new Uint8Array(res.rawPayload));
}

describe('exports for an audience drop what is tied to an entry they cannot see', () => {
  it('keeps every pin, road, area and journey in the GM’s own copy', async () => {
    const { ctx } = await build();
    const full = (await ctx.api.get(`${ctx.w}/export`)).json<WorldExport>();
    expect(full.atlas.features.map((f) => f.label).sort()).toEqual([
      'Free pin',
      'Hall pin LEAK',
      'Keep area LEAK',
      'Keep journey LEAK',
      'Keep pin LEAK',
      'Keep road LEAK',
      'Town pin',
    ]);
  });

  it('JSON: keeps only the pins tied to nothing or to an entry the audience sees', async () => {
    const { ctx, town } = await build();
    for (const audience of AUDIENCES) {
      const res = await ctx.api.get(`${ctx.w}/export?audience=${audience}`);
      const copy = res.json<WorldExport>();
      expect(copy.atlas.features.map((f) => f.label).sort(), audience).toEqual([
        'Free pin',
        'Town pin',
      ]);
      expect(copy.atlas.features.find((f) => f.label === 'Town pin')!.entityId).toBe(town.id);
      // The map's count is of what is left on it, and nothing hidden is named anywhere.
      expect(copy.atlas.maps[0]!.featureCount, audience).toBe(2);
      for (const leak of LEAKS) expect(res.body, `${audience} ${leak}`).not.toContain(leak);
    }
  });

  it('JSON: shows the dated entry’s pin once the world’s today reaches the date', async () => {
    const { ctx } = await build();
    expect((await ctx.api.put(`${ctx.w}/calendar/today`, { day: DAY })).statusCode).toBe(200);
    const copy = (await ctx.api.get(`${ctx.w}/export?audience=player`)).json<WorldExport>();
    expect(copy.atlas.features.map((f) => f.label).sort()).toEqual([
      'Free pin',
      'Hall pin LEAK',
      'Town pin',
    ]);
    expect(copy.atlas.maps[0]!.featureCount).toBe(3);
    // The GM-only entry's things stay out, whatever the day.
    expect(JSON.stringify(copy)).not.toContain('Keep pin LEAK');
  });

  it('JSON: a handout tied to a pin that was left out has no pin', async () => {
    const { ctx } = await build();
    for (const audience of AUDIENCES) {
      const copy = (await ctx.api.get(`${ctx.w}/export?audience=${audience}`)).json<WorldExport>();
      for (const handout of copy.handouts) expect(handout.pin, audience).toBeNull();
    }
  });

  it('Markdown: no map note, JSON file or other file carries a hidden label', async () => {
    const { ctx } = await build();
    for (const audience of AUDIENCES) {
      const files = await zipOf(ctx.api, `${ctx.w}/export/markdown?audience=${audience}`);
      const all = everything(files);
      for (const leak of LEAKS) expect(all, `${audience} ${leak}`).not.toContain(leak);
      expect(all, audience).toContain('Town pin');
    }
    const gm = everything(await zipOf(ctx.api, `${ctx.w}/export/markdown`));
    expect(gm).toContain('Keep pin LEAK');
  });

  it('game-dev: no file carries a hidden label', async () => {
    const { ctx } = await build();
    for (const audience of AUDIENCES) {
      const all = everything(await zipOf(ctx.api, `${ctx.w}/export/gamedev?audience=${audience}`));
      for (const leak of LEAKS) expect(all, `${audience} ${leak}`).not.toContain(leak);
    }
  });

  it('story bible PDF: no hidden label is printed', async () => {
    const { ctx } = await build();
    for (const audience of AUDIENCES) {
      const res = await ctx.api.get(`${ctx.w}/export/story-bible.pdf?audience=${audience}`);
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      const words = pdfText(res.rawPayload);
      for (const leak of LEAKS) expect(words, `${audience} ${leak}`).not.toContain(leak);
      expect(words, audience).toContain('Open Town');
    }
    // The check reads real text: the GM's own copy names the entries.
    const gm = pdfText((await ctx.api.get(`${ctx.w}/export/story-bible.pdf`)).rawPayload);
    expect(gm).toContain('Secret Keep LEAK');
  });

  it('Foundry: no scene note, journal page or pack carries a hidden label', async () => {
    const { ctx } = await build();
    for (const audience of AUDIENCES) {
      const files = await zipOf(ctx.api, `${ctx.w}/export/foundry?audience=${audience}`);
      const all = JSON.stringify(await extractPacks(files));
      for (const leak of LEAKS) expect(all, `${audience} ${leak}`).not.toContain(leak);
      expect(all, audience).toContain('Town pin');
    }
    const gmPacks = JSON.stringify(
      await extractPacks(await zipOf(ctx.api, `${ctx.w}/export/foundry`)),
    );
    expect(gmPacks).toContain('Keep pin LEAK');
  });
});

/** Compiles the packs back to JSON with Foundry's own tool, the way a module author would. */
async function extractPacks(files: Record<string, Uint8Array>) {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-foundry-pins-'));
  try {
    for (const [name, data] of Object.entries(files)) {
      const path = join(dir, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, data);
    }
    const out: Record<string, any[]> = {};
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
