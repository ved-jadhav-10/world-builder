import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_RELIEF,
  heightRasterSize,
  rasterFromBytes,
  seaLevelValue,
  type AtlasMap,
  type BoardSummary,
  type EntityType,
  type ManuscriptNode,
  type MapFeature,
  type RollTable,
  type Todo,
  type WikiHome,
  type World,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { generateSampleHeight } from '../src/db/sample-height';
import { drawSampleMap } from '../src/db/sample-map';
import { tilingIdle } from '../src/modules/atlas/tiling';
import { signUp, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(async () => {
  // The sample's chart is cut into tiles in the background; let that finish before closing.
  await tilingIdle();
  await app.close();
});

describe('the sample world', () => {
  it('draws the same chart every time, with every place on it', () => {
    const first = drawSampleMap();
    expect(drawSampleMap().svg).toBe(first.svg);
    expect(first.svg.startsWith('<svg')).toBe(true);
    for (const [x, y] of [...Object.values(first.places), ...first.road, ...first.seaLane]) {
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(1);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(1);
    }
  });

  it('builds a height field for the chart, sea around land and mountains high', () => {
    const chart = drawSampleMap();
    const field = generateSampleHeight(chart.geometry, chart.width, chart.height);
    expect({ width: field.width, height: field.height }).toEqual(
      heightRasterSize(chart.width, chart.height),
    );
    const sea = seaLevelValue(DEFAULT_RELIEF.seaLevel);
    let land = 0;
    let highest = 0;
    for (const value of field.data) {
      if (value > sea) land++;
      highest = Math.max(highest, value);
    }
    const share = land / field.data.length;
    expect(share).toBeGreaterThan(0.1);
    expect(share).toBeLessThan(0.6);
    expect(highest).toBeGreaterThan(55_000);
    // The summits are compressed, not spikes: the highest ground is no more than a few times the
    // median land, and no two neighbouring cells of land are far apart (the old needles were).
    expect(highest).toBeLessThan(62_000);
    let steepest = 0;
    for (let y = 0; y < field.height; y++) {
      for (let x = 0; x + 1 < field.width; x++) {
        const a = field.data[y * field.width + x]!;
        const b = field.data[y * field.width + x + 1]!;
        if (a > sea && b > sea) steepest = Math.max(steepest, Math.abs(a - b));
      }
    }
    expect(steepest).toBeLessThan(6000);
    // The corners are open sea; the same seed gives the same field.
    expect(field.data[0]).toBeLessThanOrEqual(sea);
    expect(field.data.at(-1)).toBeLessThanOrEqual(sea);
    expect([...generateSampleHeight(chart.geometry, chart.width, chart.height).data]).toEqual([
      ...field.data,
    ]);
    // Kaldor's peak is on land, high up.
    const [px, py] = chart.places.kaldorPeak;
    const peak =
      field.data[Math.floor(py * field.height) * field.width + Math.floor(px * field.width)]!;
    expect(peak).toBeGreaterThan(sea + 10_000);
  });

  it('fills a new world when asked, and leaves a blank one empty', async () => {
    const user = await signUp(app);
    const blank = await user.api.post('/worlds', { name: 'Empty' });
    expect(blank.statusCode, blank.body).toBe(201);
    const counts = (await user.api.get(`/worlds/${blank.json<World>().id}/entity-types`)).json<
      EntityType[]
    >();
    expect(counts.reduce((sum, type) => sum + type.entityCount, 0)).toBe(0);

    const created = await user.api.post('/worlds', { name: 'Aerth', template: 'sample' });
    expect(created.statusCode, created.body).toBe(201);
    const world = created.json<World>();
    const w = `/worlds/${world.id}`;
    expect(world.description).toContain('archipelago');

    const types = (await user.api.get(`${w}/entity-types`)).json<EntityType[]>();
    const count = (key: string) => types.find((type) => type.key === key)!.entityCount;
    expect(count('character')).toBe(4);
    expect(count('location')).toBe(5);
    expect(count('quest')).toBe(2);
    expect(count('session')).toBe(1);

    const nodes = (await user.api.get(`${w}/manuscript`)).json<ManuscriptNode[]>();
    expect(nodes.filter((node) => node.kind === 'chapter')).toHaveLength(3);
    expect(nodes.filter((node) => node.kind === 'scene')).toHaveLength(4);
    // Names in the scenes were picked up as mentions, so the words were counted too.
    expect(nodes.find((node) => node.kind === 'book')!.wordCount).toBeGreaterThan(80);

    const maps = (await user.api.get(`${w}/maps`)).json<AtlasMap[]>();
    expect(maps).toHaveLength(1);
    const features = (await user.api.get(`${w}/maps/${maps[0]!.id}/features`)).json<MapFeature[]>();
    expect(features.map((feature) => feature.kind).sort()).toEqual([
      'journey',
      'label',
      'path',
      'pin',
      'pin',
      'pin',
      'pin',
      'pin',
    ]);
    await tilingIdle();
    const ready = (await user.api.get(`${w}/maps/${maps[0]!.id}`)).json<AtlasMap>();
    expect(ready.status).toBe('ready');

    // The chart has a height field too, so it can be seen in relief.
    expect(ready.heightVersion).toBe(1);
    expect(ready.relief).toEqual(DEFAULT_RELIEF);
    const height = await app.inject({
      method: 'GET',
      url: `/api${w}/maps/${ready.id}/height`,
      headers: { cookie: user.cookie },
    });
    expect(height.statusCode, height.body).toBe(200);
    const size = heightRasterSize(ready.width, ready.height);
    const field = rasterFromBytes(new Uint8Array(height.rawPayload), size);
    const sea = seaLevelValue(DEFAULT_RELIEF.seaLevel);
    expect(field.data.some((value) => value > sea)).toBe(true);
    expect(field.data.some((value) => value <= sea)).toBe(true);

    expect((await user.api.get(`${w}/tables`)).json<RollTable[]>()).toHaveLength(1);
    expect((await user.api.get(`${w}/todos`)).json<Todo[]>()).toHaveLength(3);
    const boards = (await user.api.get(`${w}/boards`)).json<BoardSummary[]>();
    expect(boards).toMatchObject([{ name: 'The compass affair', itemCount: 11 }]);

    // The sample is also a worked example of the reader wiki.
    await user.api.patch(`${w}/wiki-settings`, { enabled: true });
    const read = async (chapter: string) =>
      (
        await app.inject({ method: 'GET', url: `/api/wiki/${world.slug}?chapter=${chapter}` })
      ).json<WikiHome>();
    const chapters = (await read('start')).chapters;
    expect(chapters).toHaveLength(3);
    const names = async (chapter: string) =>
      (await read(chapter)).entries.map((entry) => entry.name);
    expect(await names('start')).toContain('Mira Vey');
    expect(await names('start')).not.toContain('The Drowned King');
    expect(await names('start')).not.toContain('The Salt Prince');
    expect(await names(chapters[1]!.id)).toContain('Pilot-Captain Vey');
    expect(await names(chapters[1]!.id)).not.toContain('The Drowned King');
    expect(await names('end')).toContain('The Drowned King');
  });
});
