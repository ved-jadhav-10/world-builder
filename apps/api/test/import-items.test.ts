import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_IMPORT_ITEMS, type AtlasMap, type MapFeature, type MapLayer } from '@atlas/shared';
import { buildApp } from '../src/app';
import { tilingIdle } from '../src/modules/atlas/tiling';
import { apiClient, joinWorld, multipartForm, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w, cookie } = ctx;
  const player = await joinWorld(app, ctx.world.id, 'player');
  const commenter = await joinWorld(app, ctx.world.id, 'commenter');
  const preview = apiClient(app, cookie, { 'x-view-as': 'player' });

  const data = await sharp({
    create: { width: 600, height: 400, channels: 3, background: '#3a7a5a' },
  })
    .png()
    .toBuffer();
  const form = multipartForm({ name: 'Mapped' }, { name: 'map.png', type: 'image/png', data });
  const res = await app.inject({
    method: 'POST',
    url: `/api${w}/maps`,
    headers: { cookie, ...form.headers },
    payload: form.payload,
  });
  expect(res.statusCode, res.body).toBe(201);
  await tilingIdle();
  const map = res.json<AtlasMap>();

  const url = `${w}/maps/${map.id}/import/items`;
  const features = async () => (await api.get(`${w}/maps/${map.id}/features`)).json<MapFeature[]>();
  const layers = async () => (await api.get(`${w}/maps/${map.id}/layers`)).json<MapLayer[]>();
  return { ...ctx, player, commenter, preview, map, url, features, layers };
}

const items = [
  { kind: 'pin', points: [[0.25, 0.5]], label: 'Havenmouth', icon: 'castle' },
  { kind: 'pin', points: [[0.5, 0.5]], label: 'Dead Light', icon: 'not-a-real-icon' },
  { kind: 'label', points: [[0.7, 0.3]], label: 'Vael' },
  {
    kind: 'path',
    points: [
      [0.1, 0.1],
      [0.2, 0.3],
    ],
    label: 'Long Road',
  },
  {
    kind: 'region',
    points: [
      [0.1, 0.1],
      [0.4, 0.1],
      [0.4, 0.4],
    ],
    label: 'Vael',
  },
];

describe('importing items onto a map', () => {
  it('adds the items, hidden from players by default', async () => {
    const { api, url, features } = await setup();
    const res = await api.post(url, { items });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toEqual({ created: 5 });
    const saved = await features();
    expect(saved).toHaveLength(5);
    expect(saved.every((f) => f.visibility === 'gm' && f.layerId === null)).toBe(true);
    const pin = saved.find((f) => f.label === 'Havenmouth')!;
    expect(pin).toMatchObject({ kind: 'pin', icon: 'castle', points: [[0.25, 0.5]] });
  });

  it('keeps known icons and drops unknown ones', async () => {
    const { api, url, features } = await setup();
    await api.post(url, { items });
    const saved = await features();
    expect(saved.find((f) => f.label === 'Dead Light')!.icon).toBeNull();
    expect(saved.find((f) => f.label === 'Long Road')!.icon).toBeNull();
  });

  it('can make the items visible to players', async () => {
    const { api, url, features } = await setup();
    const res = await api.post(url, { items: items.slice(0, 2), visibility: 'player' });
    expect(res.statusCode, res.body).toBe(201);
    expect((await features()).map((f) => f.visibility)).toEqual(['player', 'player']);
  });

  it('puts the items on a new layer when given a name', async () => {
    const { api, url, features, layers } = await setup();
    const res = await api.post(url, { items, layerName: '  Azgaar  ' });
    expect(res.statusCode, res.body).toBe(201);
    const made = await layers();
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ name: 'Azgaar', visibleByDefault: true });
    expect((await features()).every((f) => f.layerId === made[0]!.id)).toBe(true);
  });

  it('makes a second layer if imported twice', async () => {
    const { api, url, layers } = await setup();
    await api.post(url, { items: items.slice(0, 1), layerName: 'Azgaar' });
    await api.post(url, { items: items.slice(0, 1), layerName: 'Azgaar' });
    expect(await layers()).toHaveLength(2);
  });

  it('adds nothing, and no layer, when an item is refused', async () => {
    const { api, url, features, layers } = await setup();
    const bad = [
      ...items,
      { kind: 'path', points: [[0.1, 0.1]], label: 'One point' }, // a path needs two
    ];
    const res = await api.post(url, { items: bad, layerName: 'Azgaar' });
    expect(res.statusCode).toBe(400);
    expect(await features()).toHaveLength(0);
    expect(await layers()).toHaveLength(0);
  });

  it('refuses points off the map, empty lists, text labels without text and too many items', async () => {
    const { api, url } = await setup();
    expect(
      (await api.post(url, { items: [{ kind: 'pin', points: [[1.5, 0.2]] }] })).statusCode,
    ).toBe(400);
    expect((await api.post(url, { items: [] })).statusCode).toBe(400);
    expect(
      (await api.post(url, { items: [{ kind: 'label', points: [[0.5, 0.5]] }] })).statusCode,
    ).toBe(400);
    expect(
      (
        await api.post(url, {
          items: [{ kind: 'pin', points: [[0.1, 0.1]], label: 'x' }],
          visibility: 'nobody',
        })
      ).statusCode,
    ).toBe(400);
    const many = Array.from({ length: MAX_IMPORT_ITEMS + 1 }, () => ({
      kind: 'pin',
      points: [[0.5, 0.5]],
    }));
    expect((await api.post(url, { items: many })).statusCode).toBe(400);
    // The most the limit allows is fine.
    expect((await api.post(url, { items: many.slice(1) })).statusCode).toBe(201);
  });

  it('is for editors only, and not while previewing as someone else', async () => {
    const { player, commenter, preview, url, features } = await setup();
    const body = { items: items.slice(0, 1) };
    expect((await player.api.post(url, body)).statusCode).toBe(403);
    expect((await commenter.api.post(url, body)).statusCode).toBe(403);
    expect((await preview.post(url, body)).statusCode).toBe(403);
    expect(await features()).toHaveLength(0);
  });

  it("can't reach a map in another world, or one that doesn't exist", async () => {
    const { api, map, w } = await setup();
    const other = await signUpWithWorld(app, 'Elsewhere');
    expect(
      (await other.api.post(`${other.w}/maps/${map.id}/import/items`, { items })).statusCode,
    ).toBe(404);
    expect(
      (
        await api.post(`${w}/maps/00000000-0000-4000-8000-000000000000/import/items`, {
          items,
        })
      ).statusCode,
    ).toBe(404);
  });
});

describe('a blank map of an exact size', () => {
  it('is drawn at that size instead of a preset shape', async () => {
    const { api, w } = await setup();
    const res = await api.post(`${w}/maps/blank`, {
      name: 'Azgaar',
      shape: 'square',
      size: { width: 1920, height: 1080 },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json<AtlasMap>()).toMatchObject({ width: 1920, height: 1080 });
    await tilingIdle();
  });

  it('refuses sizes that are too small or too large', async () => {
    const { api, w } = await setup();
    for (const size of [
      { width: 100, height: 600 },
      { width: 9000, height: 600 },
      { width: 800.5, height: 600 },
    ]) {
      expect((await api.post(`${w}/maps/blank`, { name: 'x', size })).statusCode).toBe(400);
    }
  });
});
