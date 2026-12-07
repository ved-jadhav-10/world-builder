import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AtlasMap,
  EntityType,
  Handout,
  MapFeature,
  Tag,
  World,
  WorldCopyResult,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { tilingIdle } from '../src/modules/atlas/tiling';
import { signUp, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(async () => {
  await tilingIdle();
  await app.close();
});

describe('the one-shot starter world', () => {
  it('is a small ready-to-run adventure: heroes, quests, a map and a handout', async () => {
    const user = await signUp(app);
    const res = await user.api.post('/worlds', { name: 'My one-shot', template: 'one_shot' });
    expect(res.statusCode, res.body).toBe(201);
    const world = res.json<World>();
    expect(world.description).toContain('one-evening adventure');
    const w = `/worlds/${world.id}`;

    const types = (await user.api.get(`${w}/entity-types`)).json<EntityType[]>();
    const count = (key: string) => types.find((type) => type.key === key)!.entityCount;
    expect(count('character')).toBe(4); // three heroes and the landlady
    expect(count('location')).toBe(3);
    expect(count('quest')).toBe(4); // the adventure, act by act
    expect(count('session')).toBe(1);
    const tags = (await user.api.get(`${w}/tags`)).json<Tag[]>();
    expect(tags.map((tag) => tag.name)).toEqual(['Party']);

    await tilingIdle();
    const maps = (await user.api.get(`${w}/maps`)).json<AtlasMap[]>();
    expect(maps).toHaveLength(1);
    expect(maps[0]).toMatchObject({ name: 'The Vale of Ash', status: 'ready' });
    const features = (await user.api.get(`${w}/maps/${maps[0]!.id}/features`)).json<MapFeature[]>();
    expect(features).toHaveLength(3);

    const handouts = (await user.api.get(`${w}/handouts`)).json<Handout[]>();
    expect(handouts).toMatchObject([{ title: 'A note under the door', visibility: 'gm' }]);

    // It is a small world: far less than the sample.
    const sample = await user.api.post('/worlds', { name: 'Big', template: 'sample' });
    const sampleTypes = (
      await user.api.get(`/worlds/${sample.json<World>().id}/entity-types`)
    ).json<EntityType[]>();
    const total = (list: EntityType[]) => list.reduce((sum, type) => sum + type.entityCount, 0);
    expect(total(types)).toBeLessThan(total(sampleTypes));

    // And one of your own worlds, so it can be copied like any other.
    const copy = await user.api.post('/worlds/copy', {
      sourceWorldId: world.id,
      name: 'Another table',
      mode: 'everything',
    });
    expect(copy.statusCode, copy.body).toBe(201);
    expect(copy.json<WorldCopyResult>().skipped).toEqual({ maps: 0, images: 0 });
  }, 60_000);
});
