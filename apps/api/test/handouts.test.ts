import { existsSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AtlasMap,
  Entity,
  Handout,
  ManuscriptNode,
  MapFeature,
  WorldExport,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { handouts } from '../src/db/schema';
import { tilingIdle } from '../src/modules/atlas/tiling';
import { fullPath } from '../src/modules/gallery/files';
import { apiClient, joinWorld, multipartForm, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const png = (width = 60, height = 40) =>
  sharp({ create: { width, height, channels: 3, background: '#7a3a3a' } })
    .png()
    .toBuffer();

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w, cookie } = ctx;
  const player = await joinWorld(app, ctx.world.id, 'player');
  const reader = await joinWorld(app, ctx.world.id, 'reader');
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  const make = async (title: string, extra: object = {}) => {
    const res = await api.post(`${w}/handouts`, { title, ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Handout>();
  };
  const uploadImage = async (id: string, data: Buffer, as = cookie) => {
    const form = multipartForm({}, { name: 'h.png', type: 'image/png', data });
    return app.inject({
      method: 'POST',
      url: `/api${w}/handouts/${id}/image`,
      headers: { cookie: as, ...form.headers },
      payload: form.payload,
    });
  };
  const list = async (client = api) => {
    const res = await client.get(`${w}/handouts`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Handout[]>();
  };
  return { ...ctx, player, reader, coGm, make, uploadImage, list };
}

describe('handouts', () => {
  it('start hidden, and are the GM’s until revealed', async () => {
    const { make, list, player } = await setup();
    const h = await make('The old letter', { body: 'Dear Mira…' });
    expect(h).toMatchObject({
      title: 'The old letter',
      body: 'Dear Mira…',
      visibility: 'gm',
      revealedAt: null,
      hasImage: false,
    });
    expect((await list()).map((x) => x.id)).toEqual([h.id]);
    expect(await list(player.api)).toEqual([]);
  });

  it('are shown to players when revealed and hidden again with nothing left behind', async () => {
    const { make, list, player, reader, api, w } = await setup();
    const h = await make('Riddle', { body: 'What walks…' });
    const revealed = await api.patch(`${w}/handouts/${h.id}`, { visibility: 'player' });
    expect(revealed.statusCode, revealed.body).toBe(200);
    expect(revealed.json<Handout>().revealedAt).toBeTruthy();
    const seen = await list(player.api);
    expect(seen.map((x) => x.title)).toEqual(['Riddle']);
    expect(seen[0]!.body).toBe('What walks…');
    // A reader is a different audience and sees nothing shared with players.
    expect(await list(reader.api)).toEqual([]);

    await api.patch(`${w}/handouts/${h.id}`, { visibility: 'gm' });
    expect(await list(player.api)).toEqual([]);
    expect((await player.api.get(`${w}/handouts/${h.id}`)).statusCode).toBe(404);
    expect((await api.get(`${w}/handouts/${h.id}`)).json<Handout>().revealedAt).toBeNull();
  });

  it('count a second reveal as new, so players are told again', async () => {
    const { make, api, w } = await setup();
    const h = await make('Rumour', { visibility: 'player' });
    const first = h.revealedAt!;
    // Saving other changes keeps the original moment.
    const edited = await api.patch(`${w}/handouts/${h.id}`, { body: 'more' });
    expect(edited.json<Handout>().revealedAt).toBe(first);
    await api.patch(`${w}/handouts/${h.id}`, { visibility: 'gm' });
    await new Promise((r) => setTimeout(r, 15));
    const again = await api.patch(`${w}/handouts/${h.id}`, { visibility: 'player' });
    expect(new Date(again.json<Handout>().revealedAt!).getTime()).toBeGreaterThan(
      new Date(first).getTime(),
    );
  });

  it('lists the most recently revealed first', async () => {
    const { make, api, w, list, player } = await setup();
    const a = await make('A', { visibility: 'player' });
    await new Promise((r) => setTimeout(r, 15));
    const b = await make('B', { visibility: 'player' });
    expect((await list(player.api)).map((h) => h.title)).toEqual(['B', 'A']);
    await new Promise((r) => setTimeout(r, 15));
    await api.patch(`${w}/handouts/${a.id}`, { visibility: 'gm' });
    await api.patch(`${w}/handouts/${a.id}`, { visibility: 'player' });
    expect((await list(player.api)).map((h) => h.title)).toEqual(['A', 'B']);
    expect(b.id).toBeTruthy();
  });

  it('carry a picture that only audiences who can see the handout can fetch', async () => {
    const { make, uploadImage, api, w, player, reader } = await setup();
    const h = await make('Map scrap');
    const up = await uploadImage(h.id, await png(80, 50));
    expect(up.statusCode, up.body).toBe(200);
    const withImage = up.json<Handout>();
    expect(withImage).toMatchObject({ hasImage: true, imageWidth: 80, imageHeight: 50 });
    expect(withImage.imageVersion).toBe(1);

    // Hidden: only the GM has it.
    expect((await api.get(`${w}/handouts/${h.id}/image`)).statusCode).toBe(200);
    expect((await api.get(`${w}/handouts/${h.id}/thumbnail`)).statusCode).toBe(200);
    expect((await player.api.get(`${w}/handouts/${h.id}/image`)).statusCode).toBe(404);

    await api.patch(`${w}/handouts/${h.id}`, { visibility: 'player' });
    const file = await player.api.get(`${w}/handouts/${h.id}/image`);
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('image/webp');
    expect((await reader.api.get(`${w}/handouts/${h.id}/image`)).statusCode).toBe(404);

    // Replacing the picture bumps its version; removing it empties the handout again.
    const again = (await uploadImage(h.id, await png(30, 30))).json<Handout>();
    expect(again).toMatchObject({ imageWidth: 30, imageVersion: 2 });
    const removed = await api.delete(`${w}/handouts/${h.id}/image`);
    expect(removed.json<Handout>()).toMatchObject({ hasImage: false, imageVersion: 3 });
    expect((await player.api.get(`${w}/handouts/${h.id}/image`)).statusCode).toBe(404);
  });

  it('refuse a file that is not a picture, and leave the handout as it was', async () => {
    const { make, uploadImage, api, w } = await setup();
    const h = await make('Scrap');
    const res = await uploadImage(h.id, Buffer.from('not a picture'));
    expect(res.statusCode).toBe(400);
    expect((await api.get(`${w}/handouts/${h.id}`)).json<Handout>().hasImage).toBe(false);
  });

  it('delete with their picture', async () => {
    const { make, uploadImage, api, w, world } = await setup();
    const h = await make('Scrap');
    await uploadImage(h.id, await png());
    expect(existsSync(fullPath(world.id, h.id))).toBe(true);
    expect((await api.delete(`${w}/handouts/${h.id}`)).statusCode).toBe(204);
    expect(existsSync(fullPath(world.id, h.id))).toBe(false);
    expect((await api.get(`${w}/handouts/${h.id}`)).statusCode).toBe(404);
    expect((await api.delete(`${w}/handouts/${h.id}`)).statusCode).toBe(404);
  });

  it('check titles and lengths', async () => {
    const { api, w } = await setup();
    for (const body of [
      { title: '' },
      { title: '   ' },
      { title: 'x'.repeat(121) },
      { title: 'ok', body: 'x'.repeat(10_001) },
    ]) {
      expect(
        (await api.post(`${w}/handouts`, body)).statusCode,
        JSON.stringify(body).slice(0, 40),
      ).toBe(400);
    }
  });

  it('can only be changed by editors, and not while previewing', async () => {
    const { make, player, coGm, cookie, w } = await setup();
    const h = await make('Scrap', { visibility: 'player' });
    expect((await player.api.post(`${w}/handouts`, { title: 'x' })).statusCode).toBe(403);
    expect((await player.api.patch(`${w}/handouts/${h.id}`, { title: 'y' })).statusCode).toBe(403);
    expect((await player.api.delete(`${w}/handouts/${h.id}`)).statusCode).toBe(403);
    const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
    expect((await preview.patch(`${w}/handouts/${h.id}`, { title: 'y' })).statusCode).toBe(403);
    // A preview as a player lists what a player would see, including the revealed one.
    expect((await preview.get(`${w}/handouts`)).json<Handout[]>().map((x) => x.id)).toEqual([h.id]);
    expect((await coGm.api.patch(`${w}/handouts/${h.id}`, { title: 'By co-GM' })).statusCode).toBe(
      200,
    );
  });

  it('stay inside their world and go into the export', async () => {
    const mine = await setup();
    const h = await mine.make('Secret', { body: 'for my table' });
    const other = await signUpWithWorld(app, 'Elsewhere');
    expect((await other.api.get(`${mine.w}/handouts/${h.id}`)).statusCode).toBe(404);
    expect((await other.api.get(`${other.w}/handouts/${h.id}`)).statusCode).toBe(404);
    expect(
      (await other.api.patch(`${other.w}/handouts/${h.id}`, { title: 'stolen' })).statusCode,
    ).toBe(404);
    expect(await mine.list(other.api).catch(() => null)).toBeNull();
    const data = (await mine.api.get(`${mine.w}/export`)).json<WorldExport>();
    expect(data.handouts.map((x) => x.title)).toEqual(['Secret']);
  });
});

describe('handouts tied to entries, scenes and map pins', () => {
  /** A world with one of each thing a handout can be tied to, all the GM's until shared. */
  async function tied() {
    const ctx = await setup();
    const { api, w, typeId } = ctx;
    const entry = (
      await api.post(`${w}/entities`, { typeId: typeId('character'), name: 'Captain Vey' })
    ).json<Entity>();
    const book = (
      await api.post(`${w}/manuscript/nodes`, { kind: 'book', title: 'Book' })
    ).json<ManuscriptNode>();
    const chapter = (
      await api.post(`${w}/manuscript/nodes`, { kind: 'chapter', title: 'One', parentId: book.id })
    ).json<ManuscriptNode>();
    const scene = (
      await api.post(`${w}/manuscript/nodes`, {
        kind: 'scene',
        title: 'The docks',
        parentId: chapter.id,
      })
    ).json<ManuscriptNode>();
    const mapRes = await api.post(`${w}/maps/blank`, { name: 'Harbour' });
    expect(mapRes.statusCode, mapRes.body).toBe(201);
    const map = mapRes.json<AtlasMap>();
    await tilingIdle();
    const pinRes = await api.post(`${w}/maps/${map.id}/features`, {
      kind: 'pin',
      points: [[0.4, 0.4]],
      label: 'Smugglers’ cove',
    });
    expect(pinRes.statusCode, pinRes.body).toBe(201);
    const pin = pinRes.json<MapFeature>();
    const tie = { entityId: entry.id, sceneId: scene.id, mapFeatureId: pin.id };
    const share = async (visibility: 'player' | 'gm' = 'player') => {
      expect((await api.patch(`${w}/entities/${entry.id}`, { visibility })).statusCode).toBe(200);
    };
    const showMap = async () => {
      await api.patch(`${w}/maps/${map.id}`, { visibility: 'player' });
      await api.patch(`${w}/maps/${map.id}/features/${pin.id}`, { visibility: 'player' });
    };
    return { ...ctx, entry, scene, map, pin, tie, share, showMap };
  }

  it('can be tied to an entry, a scene and a pin, and tell the GM what they are', async () => {
    const { make, api, w, tie, entry, scene, map, pin } = await tied();
    const h = await make('The cove note', tie);
    expect(h.entity).toEqual({ id: entry.id, name: 'Captain Vey', typeId: entry.typeId });
    expect(h.scene).toEqual({ id: scene.id, title: 'The docks' });
    expect(h.pin).toEqual({
      id: pin.id,
      mapId: map.id,
      mapName: 'Harbour',
      label: 'Smugglers’ cove',
    });

    // Untied is the default, and a tie can be changed or cleared one at a time.
    const plain = await make('Plain');
    expect(plain).toMatchObject({ entity: null, scene: null, pin: null });
    const cleared = await api.patch(`${w}/handouts/${h.id}`, { sceneId: null });
    expect(cleared.json<Handout>()).toMatchObject({ scene: null, entity: { id: entry.id } });
    const tiedLater = await api.patch(`${w}/handouts/${plain.id}`, { entityId: entry.id });
    expect(tiedLater.json<Handout>().entity?.name).toBe('Captain Vey');
  });

  it('refuse a tie to something that is not in the world, or not the right kind', async () => {
    const { make, api, w, tie } = await tied();
    const h = await make('Note');
    const other = await tied();
    for (const body of [
      { entityId: other.entry.id },
      { sceneId: other.scene.id },
      { mapFeatureId: other.pin.id },
      // A chapter is not a scene.
      {
        sceneId: (await api.get(`${w}/manuscript`))
          .json<ManuscriptNode[]>()
          .find((n) => n.kind === 'chapter')!.id,
      },
    ]) {
      expect(
        (await api.patch(`${w}/handouts/${h.id}`, body)).statusCode,
        JSON.stringify(body),
      ).toBe(404);
      expect((await api.post(`${w}/handouts`, { title: 'x', ...body })).statusCode).toBe(404);
    }
    expect((await api.patch(`${w}/handouts/${h.id}`, { entityId: 'nope' })).statusCode).toBe(400);
    expect((await api.get(`${w}/handouts/${h.id}`)).json<Handout>().entity).toBeNull();
    expect(tie.entityId).toBeTruthy();
  });

  it('never tell a player about a tie to something they cannot see', async () => {
    const { make, api, w, player, tie, entry, share, showMap, list } = await tied();
    const h = await make('The cove note', { ...tie, visibility: 'player' });

    // Everything it is tied to is the GM's, so a player gets the handout with no ties at all.
    const [seen] = await list(player.api);
    expect(seen).toMatchObject({ id: h.id, entity: null, scene: null, pin: null });
    expect(JSON.stringify(seen)).not.toContain('Captain Vey');
    expect(JSON.stringify(seen)).not.toContain('Smugglers');
    const one = (await player.api.get(`${w}/handouts/${h.id}`)).json<Handout>();
    expect(one).toMatchObject({ entity: null, scene: null, pin: null });

    // Sharing the entry and the pin brings those ties back; the scene never does.
    await share();
    await showMap();
    const after = (await list(player.api))[0]!;
    expect(after.entity).toMatchObject({ id: entry.id, name: 'Captain Vey' });
    expect(after.pin).toMatchObject({ mapName: 'Harbour', label: 'Smugglers’ cove' });
    expect(after.scene).toBeNull();

    // Taking the entry back off the table drops its tie again.
    await share('gm');
    expect((await list(player.api))[0]!.entity).toBeNull();
    // The GM still has every tie.
    expect((await api.get(`${w}/handouts/${h.id}`)).json<Handout>()).toMatchObject({
      entity: { id: entry.id },
      scene: { title: 'The docks' },
      pin: { label: 'Smugglers’ cove' },
    });
  });

  it('keeps a pin tied to a handout hidden while its map is hidden or the pin is under fog', async () => {
    const { make, player, tie, showMap, list, api, w, map, pin } = await tied();
    await make('Cove', { mapFeatureId: tie.mapFeatureId, visibility: 'player' });
    // Only the pin is shared; the map is still the GM's.
    await api.patch(`${w}/maps/${map.id}/features/${pin.id}`, { visibility: 'player' });
    expect((await list(player.api))[0]!.pin).toBeNull();
    await showMap();
    expect((await list(player.api))[0]!.pin).not.toBeNull();
    // Fog of war with nothing uncovered hides the pin again.
    await api.patch(`${w}/maps/${map.id}`, { fogEnabled: true });
    expect((await list(player.api))[0]!.pin).toBeNull();
  });

  it('only list hidden handouts to the GM, even when asked for by what they are tied to', async () => {
    const { make, list, player, reader, tie, share, api, w } = await tied();
    const hidden = await make('Hidden', tie);
    const shown = await make('Shown', { ...tie, visibility: 'player' });
    const other = await make('Elsewhere', { visibility: 'player' });
    await share();

    const byEntry = `${w}/handouts?entityId=${tie.entityId}`;
    expect(
      (await api.get(byEntry))
        .json<Handout[]>()
        .map((x) => x.id)
        .sort(),
    ).toEqual([hidden.id, shown.id].sort());
    expect((await player.api.get(byEntry)).json<Handout[]>().map((x) => x.id)).toEqual([shown.id]);
    expect((await reader.api.get(byEntry)).json<Handout[]>()).toEqual([]);
    expect(
      (await player.api.get(`${w}/handouts?mapFeatureId=${tie.mapFeatureId}`)).json<Handout[]>(),
    ).toEqual([]);

    // Scenes belong to the author, so a player asking about one finds nothing.
    const byScene = `${w}/handouts?sceneId=${tie.sceneId}`;
    expect((await api.get(byScene)).json<Handout[]>()).toHaveLength(2);
    expect((await player.api.get(byScene)).json<Handout[]>()).toEqual([]);
    expect((await list(player.api)).map((x) => x.id).sort()).toEqual([shown.id, other.id].sort());

    // An entry the player cannot see answers with nothing, not with the handouts tied to it.
    await share('gm');
    expect((await player.api.get(byEntry)).json<Handout[]>()).toEqual([]);
    expect((await api.get(`${w}/handouts?entityId=nope`)).statusCode).toBe(400);
  });

  it('survive their entry, scene or pin being deleted, with that tie cleared', async () => {
    const { make, api, w, tie, map, pin, scene, entry } = await tied();
    const h = await make('Keepsake', tie);
    const get = async () => (await api.get(`${w}/handouts/${h.id}`)).json<Handout>();

    expect((await api.delete(`${w}/maps/${map.id}/features/${pin.id}`)).statusCode).toBe(204);
    expect(await get()).toMatchObject({
      pin: null,
      scene: { id: scene.id },
      entity: { id: entry.id },
    });

    expect((await api.delete(`${w}/manuscript/nodes/${scene.id}`)).statusCode).toBe(204);
    expect(await get()).toMatchObject({ scene: null, entity: { id: entry.id } });

    // In the trash the tie reads as nothing, and comes back when the entry does.
    expect((await api.delete(`${w}/entities/${entry.id}`)).statusCode).toBe(204);
    expect((await get()).entity).toBeNull();
    expect((await api.post(`${w}/trash/${entry.id}/restore`)).statusCode).toBe(200);
    expect((await get()).entity).toMatchObject({ id: entry.id });

    // Deleted for good, the column itself is cleared and the handout stays.
    await api.delete(`${w}/entities/${entry.id}`);
    expect((await api.delete(`${w}/trash/${entry.id}`)).statusCode).toBe(204);
    const [row] = await db.select().from(handouts).where(eq(handouts.id, h.id));
    expect(row).toMatchObject({ entityId: null, sceneId: null, mapFeatureId: null });
    expect(await get()).toMatchObject({ title: 'Keepsake', entity: null, scene: null, pin: null });
  });

  it('cannot be tied, shown or hidden by a player or from a preview', async () => {
    const { make, player, cookie, w, tie } = await tied();
    const h = await make('Note');
    expect(
      (await player.api.patch(`${w}/handouts/${h.id}`, { entityId: tie.entityId })).statusCode,
    ).toBe(403);
    expect((await player.api.post(`${w}/handouts`, { title: 'x', ...tie })).statusCode).toBe(403);
    const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
    expect(
      (await preview.patch(`${w}/handouts/${h.id}`, { entityId: tie.entityId })).statusCode,
    ).toBe(403);
    expect(
      (await preview.patch(`${w}/handouts/${h.id}`, { visibility: 'player' })).statusCode,
    ).toBe(403);
    expect((await preview.post(`${w}/handouts`, { title: 'x', ...tie })).statusCode).toBe(403);
  });

  it('keep their ties in the export, but not for an audience that cannot see them', async () => {
    const { make, api, w, tie, entry, share, showMap } = await tied();
    await make('Cove note', { ...tie, visibility: 'player' });
    const full = (await api.get(`${w}/export`)).json<WorldExport>();
    expect(full.handouts[0]).toMatchObject({
      entity: { id: entry.id },
      scene: { title: 'The docks' },
      pin: { label: 'Smugglers’ cove' },
    });

    const hidden = (await api.get(`${w}/export?audience=player`)).json<WorldExport>();
    expect(hidden.handouts[0]).toMatchObject({ entity: null, scene: null, pin: null });
    expect(JSON.stringify(hidden)).not.toContain('Captain Vey');

    await share();
    await showMap();
    const open = (await api.get(`${w}/export?audience=player`)).json<WorldExport>();
    expect(open.handouts[0]).toMatchObject({ entity: { id: entry.id }, scene: null });
    expect(open.handouts[0]!.pin).not.toBeNull();
  });
});
