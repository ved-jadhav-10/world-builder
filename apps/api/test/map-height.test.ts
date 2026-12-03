import { existsSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_RELIEF,
  heightRasterSize,
  rasterFromBytes,
  rasterToBytes,
  seaLevelValue,
  type AtlasMap,
  type HeightRaster,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { heightPath } from '../src/modules/atlas/files';
import { tilingIdle } from '../src/modules/atlas/tiling';
import {
  apiClient,
  joinWorld,
  multipartForm,
  signUp,
  signUpWithWorld,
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

/** A raster the size a map of `width` x `height` needs, with each cell's value from `value`. */
function raster(
  width: number,
  height: number,
  value: (x: number, y: number) => number,
): HeightRaster {
  const size = heightRasterSize(width, height);
  const data = new Uint16Array(size.width * size.height);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) data[y * size.width + x] = value(x, y);
  }
  return { ...size, data };
}

/** PATCHes just the relief settings. */
const patchRelief = (client: ReturnType<typeof apiClient>, w: string, id: string, relief: object) =>
  client.patch(`${w}/maps/${id}`, { relief });

/**
 * A real 16-bit greyscale PNG, written by hand: sharp can make 8-bit pictures from raw bytes, but
 * not 16-bit ones.
 */
function grey16Png(width: number, height: number, values: Uint16Array): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 16; // bit depth
  header[9] = 0; // greyscale
  const rows = Buffer.alloc(height * (1 + width * 2));
  for (let y = 0; y < height; y++) {
    const start = y * (1 + width * 2);
    rows[start] = 0; // no filter
    for (let x = 0; x < width; x++) rows.writeUInt16BE(values[y * width + x]!, start + 1 + x * 2);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w, cookie } = ctx;
  const player = await joinWorld(app, ctx.world.id, 'player');
  const reader = await joinWorld(app, ctx.world.id, 'reader');
  const commenter = await joinWorld(app, ctx.world.id, 'commenter');
  const preview = apiClient(app, cookie, { 'x-view-as': 'player' });

  const post = (url: string, fields: Record<string, string>, data: Buffer, as = cookie) => {
    const form = multipartForm(fields, { name: 'map.png', type: 'image/png', data });
    return app.inject({
      method: 'POST',
      url: `/api${url}`,
      headers: { cookie: as, ...form.headers },
      payload: form.payload,
    });
  };
  const makeMap = async (name: string, width = 600, height = 400) => {
    const res = await post(`${w}/maps`, { name }, await png(width, height));
    expect(res.statusCode, res.body).toBe(201);
    await tilingIdle();
    return (await api.get(`${w}/maps/${res.json<AtlasMap>().id}`)).json<AtlasMap>();
  };

  /** PUT/GET the raw bytes, as any member (the cookie), optionally with extra headers. */
  const put = (
    mapId: string,
    body: Uint8Array | string,
    as = cookie,
    headers: Record<string, string> = {},
  ) =>
    app.inject({
      method: 'PUT',
      url: `/api${w}/maps/${mapId}/height`,
      headers: { cookie: as, 'content-type': 'application/octet-stream', ...headers },
      payload: typeof body === 'string' ? body : Buffer.from(body),
    });
  const get = (mapId: string, as = cookie, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'GET',
      url: `/api${w}/maps/${mapId}/height`,
      headers: { cookie: as, ...headers },
    });
  const save = async (map: AtlasMap, field: HeightRaster) => {
    const res = await put(map.id, rasterToBytes(field));
    expect(res.statusCode, res.body).toBe(200);
    return res.json<{ heightVersion: number }>();
  };
  const importImage = (mapId: string, data: Buffer, as = cookie, type = 'image/png') => {
    const form = multipartForm({}, { name: 'height.png', type, data });
    return app.inject({
      method: 'POST',
      url: `/api${w}/maps/${mapId}/height/import`,
      headers: { cookie: as, ...form.headers },
      payload: form.payload,
    });
  };
  const values = (res: { rawPayload: Buffer }, size: { width: number; height: number }) =>
    rasterFromBytes(new Uint8Array(res.rawPayload), size);

  return {
    ...ctx,
    player,
    reader,
    commenter,
    preview,
    post,
    makeMap,
    put,
    get,
    save,
    importImage,
    values,
  };
}

describe('saving and reading the height field', () => {
  it('starts with none, and round-trips what the GM saves', async () => {
    const { api, w, makeMap, get, save, values } = await setup();
    const map = await makeMap('Aerth');
    expect(map.heightVersion).toBeNull();
    expect(map.relief).toEqual(DEFAULT_RELIEF);
    expect((await get(map.id)).statusCode).toBe(404);

    const field = raster(map.width, map.height, (x, y) => (x * 100 + y) % 65536);
    expect(await save(map, field)).toEqual({ heightVersion: 1 });
    const res = await get(map.id);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['x-height-width']).toBe(String(field.width));
    expect(res.headers['x-height-height']).toBe(String(field.height));
    expect(res.headers['cache-control']).toBe('private, no-cache');
    expect(res.rawPayload).toHaveLength(field.width * field.height * 2);
    expect([...values(res, field).data]).toEqual([...field.data]);

    expect((await api.get(`${w}/maps/${map.id}`)).json<AtlasMap>().heightVersion).toBe(1);
    expect(await save(map, field)).toEqual({ heightVersion: 2 });
    expect((await api.get(`${w}/maps`)).json<AtlasMap[]>()[0]!.heightVersion).toBe(2);
  });

  it('stores the bytes little-endian', async () => {
    const { makeMap, save, get } = await setup();
    const map = await makeMap('Aerth', 40, 30);
    await save(
      map,
      raster(map.width, map.height, () => 0x1234),
    );
    const res = await get(map.id);
    expect([...res.rawPayload.subarray(0, 4)]).toEqual([0x34, 0x12, 0x34, 0x12]);
  });

  it('refuses the wrong number of bytes, and anything that is not raw bytes', async () => {
    const { makeMap, put } = await setup();
    const map = await makeMap('Aerth');
    const size = heightRasterSize(map.width, map.height);
    const right = size.width * size.height * 2;
    expect((await put(map.id, new Uint8Array(right - 2))).statusCode).toBe(400);
    expect((await put(map.id, new Uint8Array(right + 2))).statusCode).toBe(400);
    expect((await put(map.id, new Uint8Array(0))).statusCode).toBe(400);
    expect(
      (await put(map.id, '{"a":1}', undefined, { 'content-type': 'application/json' })).statusCode,
    ).toBe(400);
    expect((await put(map.id, new Uint8Array(right))).statusCode).toBe(200);
  });

  it('sizes the field to the map: long side 1024, shape kept', async () => {
    const { makeMap, put, get } = await setup();
    const map = await makeMap('Wide', 2400, 1200);
    expect((await put(map.id, new Uint8Array(1024 * 512 * 2))).statusCode).toBe(200);
    const res = await get(map.id);
    expect([res.headers['x-height-width'], res.headers['x-height-height']]).toEqual([
      '1024',
      '512',
    ]);
  });

  it('can be removed', async () => {
    const { api, w, world, makeMap, save, get, cookie } = await setup();
    const map = await makeMap('Aerth');
    await save(
      map,
      raster(map.width, map.height, () => 30_000),
    );
    expect(existsSync(heightPath(world.id, map.id))).toBe(true);
    const res = await api.delete(`${w}/maps/${map.id}/height`);
    expect(res.statusCode).toBe(204);
    expect(existsSync(heightPath(world.id, map.id))).toBe(false);
    expect((await get(map.id, cookie)).statusCode).toBe(404);
    expect((await api.get(`${w}/maps/${map.id}`)).json<AtlasMap>().heightVersion).toBeNull();
    // Saving again starts over.
    expect(
      await save(
        map,
        raster(map.width, map.height, () => 1),
      ),
    ).toEqual({ heightVersion: 1 });
  });

  it('goes with the map when it is deleted', async () => {
    const { api, w, world, makeMap, save } = await setup();
    const map = await makeMap('Aerth');
    await save(
      map,
      raster(map.width, map.height, () => 30_000),
    );
    expect(existsSync(heightPath(world.id, map.id))).toBe(true);
    expect((await api.delete(`${w}/maps/${map.id}`)).statusCode).toBe(204);
    expect(existsSync(heightPath(world.id, map.id))).toBe(false);
  });
});

describe('who can use it', () => {
  it('lets players and previews read but not change', async () => {
    const { api, w, makeMap, save, put, get, player, preview, cookie } = await setup();
    const map = await makeMap('Aerth');
    await api.patch(`${w}/maps/${map.id}`, { visibility: 'player' });
    const field = raster(map.width, map.height, () => 40_000);
    await save(map, field);
    const bytes = rasterToBytes(field);

    const seen = await get(map.id, player.cookie);
    expect(seen.statusCode).toBe(200);
    expect(seen.headers['cache-control']).toBe('private, no-cache');
    expect(seen.rawPayload).toHaveLength(bytes.length);

    expect((await put(map.id, bytes, player.cookie)).statusCode).toBe(403);
    expect((await api.delete(`${w}/maps/${map.id}/height`)).statusCode).toBe(204); // the GM can
    await save(map, field);
    expect(
      (await player.api.delete(`${w}/maps/${map.id}/height`)).statusCode,
      'players cannot delete',
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api${w}/maps/${map.id}/height/import`,
          headers: { cookie: player.cookie },
        })
      ).statusCode,
    ).toBe(403);

    // A GM previewing as a player can read, but not write.
    expect((await get(map.id, cookie, { 'x-view-as': 'player' })).statusCode).toBe(200);
    const forbidden = await put(map.id, bytes, cookie, { 'x-view-as': 'player' });
    expect(forbidden.statusCode).toBe(403);
    expect((await preview.delete(`${w}/maps/${map.id}/height`)).statusCode).toBe(403);
    expect(
      (await patchRelief(preview, w, map.id, { seaLevel: 0.5 })).statusCode,
      'previews cannot change relief',
    ).toBe(403);
  });

  it('shows maps to readers and commenters only when they can see the map', async () => {
    const { api, w, makeMap, save, get, reader, commenter, player } = await setup();
    const map = await makeMap('Aerth');
    await save(
      map,
      raster(map.width, map.height, () => 40_000),
    );

    // A GM-only map is not theirs to see, nor a player-only one a reader's.
    for (const who of [player, reader, commenter]) {
      expect((await get(map.id, who.cookie)).statusCode, 'gm-only').toBe(404);
    }
    await api.patch(`${w}/maps/${map.id}`, { visibility: 'player' });
    expect((await get(map.id, player.cookie)).statusCode).toBe(200);
    expect((await get(map.id, reader.cookie)).statusCode).toBe(404);
    expect((await get(map.id, commenter.cookie)).statusCode).toBe(404);

    await api.patch(`${w}/maps/${map.id}`, { visibility: 'reader' });
    expect((await get(map.id, player.cookie)).statusCode).toBe(404);
    expect((await get(map.id, reader.cookie)).statusCode).toBe(200);
    expect((await get(map.id, commenter.cookie)).statusCode).toBe(200);

    await api.patch(`${w}/maps/${map.id}`, { visibility: 'public' });
    for (const who of [player, reader, commenter]) {
      expect((await get(map.id, who.cookie)).statusCode, 'public').toBe(200);
    }
  });

  it('keeps outsiders and other worlds out', async () => {
    const { api, w, makeMap, save, get, put } = await setup();
    const map = await makeMap('Aerth');
    await api.patch(`${w}/maps/${map.id}`, { visibility: 'public' });
    await save(
      map,
      raster(map.width, map.height, () => 40_000),
    );

    // Someone who is not in the world at all.
    const stranger = await signUp(app);
    expect((await get(map.id, stranger.cookie)).statusCode).toBe(404);
    expect((await put(map.id, new Uint8Array(4), stranger.cookie)).statusCode).toBe(404);

    // Someone with a world of their own, asking for this map by way of theirs.
    const other = await signUpWithWorld(app, 'Elsewhere');
    const crossed = await app.inject({
      method: 'GET',
      url: `/api${other.w}/maps/${map.id}/height`,
      headers: { cookie: other.cookie },
    });
    expect(crossed.statusCode).toBe(404);
    const crossedPut = await app.inject({
      method: 'PUT',
      url: `/api${other.w}/maps/${map.id}/height`,
      headers: { cookie: other.cookie, 'content-type': 'application/octet-stream' },
      payload: Buffer.from(new Uint8Array(map.width * map.height * 2)),
    });
    expect(crossedPut.statusCode).toBe(404);
    expect((await get(map.id)).statusCode, 'the owner still has it').toBe(200);
  });
});

describe('fog of war', () => {
  const square = [
    [0.1, 0.1],
    [0.5, 0.1],
    [0.5, 0.5],
    [0.1, 0.5],
  ];

  async function fogged() {
    const ctx = await setup();
    const { api, w, makeMap, save } = ctx;
    const map = await makeMap('Wilds', 512, 512);
    await api.patch(`${w}/maps/${map.id}`, { visibility: 'player', fogEnabled: true });
    await save(
      map,
      raster(512, 512, () => 40_000),
    );
    return { ...ctx, map };
  }
  const at = (field: HeightRaster, fx: number, fy: number) =>
    field.data[Math.floor(fy * field.height) * field.width + Math.floor(fx * field.width)]!;

  it('sends players sea outside the revealed areas and the true values inside them', async () => {
    const { api, w, map, get, player, values } = await fogged();
    const revealed = await api.post(`${w}/maps/${map.id}/features`, {
      kind: 'reveal',
      points: square,
      label: 'Start',
    });
    expect(revealed.statusCode, revealed.body).toBe(201);

    const size = { width: 512, height: 512 };
    const sea = seaLevelValue(DEFAULT_RELIEF.seaLevel) - 1;
    const seen = await get(map.id, player.cookie);
    expect(seen.statusCode).toBe(200);
    expect(seen.headers['cache-control']).toBe('private, no-cache');
    const field = values(seen, size);
    expect(at(field, 0.3, 0.3)).toBe(40_000);
    expect(at(field, 0.12, 0.48)).toBe(40_000);
    expect(at(field, 0.8, 0.8)).toBe(sea);
    expect(at(field, 0.7, 0.2)).toBe(sea);
    expect(at(field, 0.05, 0.3)).toBe(sea);
    expect(at(field, 0.3, 0.6)).toBe(sea);

    // The GM, and an editor, get everything.
    const gm = values(await get(map.id), size);
    expect(at(gm, 0.8, 0.8)).toBe(40_000);
    // And so does a GM previewing as a player: they see what a player sees.
    const preview = values(await get(map.id, undefined, { 'x-view-as': 'player' }), size);
    expect(at(preview, 0.8, 0.8)).toBe(sea);
    expect(at(preview, 0.3, 0.3)).toBe(40_000);
  });

  it('puts the fog at the map’s own sea level', async () => {
    const { api, w, map, get, player, values } = await fogged();
    await patchRelief(api, w, map.id, { seaLevel: 0.5 });
    const field = values(await get(map.id, player.cookie), { width: 512, height: 512 });
    // No area is revealed yet, so it is all sea.
    expect(new Set(field.data)).toEqual(new Set([seaLevelValue(0.5) - 1]));
  });

  it('shows a player only sea when nothing is revealed, and everything once fog is off', async () => {
    const { api, w, map, get, player, values } = await fogged();
    const size = { width: 512, height: 512 };
    const sea = seaLevelValue(DEFAULT_RELIEF.seaLevel) - 1;
    expect(new Set(values(await get(map.id, player.cookie), size).data)).toEqual(new Set([sea]));

    await api.patch(`${w}/maps/${map.id}`, { fogEnabled: false });
    const open = await get(map.id, player.cookie);
    expect(new Set(values(open, size).data)).toEqual(new Set([40_000]));
    expect(open.headers['cache-control']).toBe('private, no-cache');
  });

  it('does not change what is stored', async () => {
    const { get, map, player, values } = await fogged();
    await get(map.id, player.cookie);
    const gm = values(await get(map.id), { width: 512, height: 512 });
    expect(new Set(gm.data)).toEqual(new Set([40_000]));
  });
});

describe('importing a picture as a height map', () => {
  /** A 600 x 100 greyscale gradient, black on the left to white on the right, 8 or 16 bit. */
  const gradient8 = () => {
    const data = Buffer.alloc(600 * 100);
    for (let y = 0; y < 100; y++) {
      for (let x = 0; x < 600; x++) data[y * 600 + x] = Math.round((x / 599) * 255);
    }
    return sharp(data, { raw: { width: 600, height: 100, channels: 1 } })
      .png()
      .toBuffer();
  };
  const gradient16 = () => {
    const values = new Uint16Array(600 * 100);
    for (let y = 0; y < 100; y++) {
      for (let x = 0; x < 600; x++) values[y * 600 + x] = Math.round((x / 599) * 65535);
    }
    return grey16Png(600, 100, values);
  };

  it('turns an 8-bit picture into a height field, lighter being higher', async () => {
    const { makeMap, importImage, get, values } = await setup();
    const map = await makeMap('Aerth', 600, 100);
    const res = await importImage(map.id, await gradient8());
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ heightVersion: 1 });

    const field = values(await get(map.id), { width: 600, height: 100 });
    const row = (y: number) => [...field.data.subarray(y * 600, (y + 1) * 600)];
    for (const y of [0, 50, 99]) {
      const cells = row(y);
      for (let x = 1; x < cells.length; x++) expect(cells[x]).toBeGreaterThanOrEqual(cells[x - 1]!);
      expect(cells[0]).toBeLessThan(2000);
      expect(cells[599]).toBeGreaterThan(63_000);
      expect(Math.abs(cells[300]! - 32_800)).toBeLessThan(1500);
    }
  });

  it('smooths the stairs of an 8-bit picture into a ramp, within half a level of the picture', async () => {
    const { makeMap, importImage, get, values } = await setup();
    const map = await makeMap('Aerth', 600, 100);
    expect((await importImage(map.id, await gradient8())).statusCode).toBe(200);
    const field = values(await get(map.id), { width: 600, height: 100 });
    const cells = [...field.data.subarray(50 * 600, 51 * 600)];
    const ideal = 65_535 / 599;
    // Away from the two ends (where the blur has less to lean on): no flat run longer than a few
    // cells, and no step much bigger than the ideal one. Raw 8-bit stairs run 2 to 3 cells flat
    // and then jump by 257, 2.4 times the ideal step.
    let run = 1;
    let longest = 1;
    let biggest = 0;
    for (let x = 12; x < 588; x++) {
      const step = cells[x]! - cells[x - 1]!;
      biggest = Math.max(biggest, Math.abs(step));
      run = step === 0 ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    expect(longest).toBeLessThanOrEqual(2);
    expect(biggest).toBeLessThan(ideal * 1.5);
    // And each cell is still where the picture put it, to within half a level or so.
    for (let x = 0; x < 600; x++) {
      expect(Math.abs(cells[x]! - (x / 599) * 65_535)).toBeLessThan(257 * 0.75);
    }
  });

  it('leaves a 16-bit picture exactly as it was', async () => {
    const { makeMap, importImage, get, values } = await setup();
    const map = await makeMap('Aerth', 600, 100);
    expect((await importImage(map.id, await gradient16())).statusCode).toBe(200);
    const field = values(await get(map.id), { width: 600, height: 100 });
    for (const y of [0, 40, 99]) {
      for (let x = 0; x < 600; x++) {
        expect(field.data[y * 600 + x]).toBe(Math.round((x / 599) * 65_535));
      }
    }
  });

  it('keeps all 16 bits of a 16-bit picture', async () => {
    const { makeMap, importImage, get, values } = await setup();
    const map = await makeMap('Aerth', 600, 100);
    const res = await importImage(map.id, await gradient16());
    expect(res.statusCode, res.body).toBe(200);
    const field = values(await get(map.id), { width: 600, height: 100 });
    const cells = [...field.data.subarray(0, 600)];
    for (let x = 1; x < cells.length; x++) expect(cells[x]).toBeGreaterThan(cells[x - 1]!);
    expect(cells[0]).toBe(0);
    expect(cells[599]).toBe(65_535);
    expect(Math.abs(cells[300]! - Math.round((300 / 599) * 65535))).toBeLessThan(40);
    // More than 256 distinct levels: it was not squeezed into 8 bits on the way.
    expect(new Set(cells).size).toBeGreaterThan(256);
  });

  it('stretches the picture to the map’s raster size', async () => {
    const { makeMap, importImage, get } = await setup();
    const map = await makeMap('Aerth', 2000, 1000);
    const res = await importImage(map.id, await gradient8());
    expect(res.statusCode, res.body).toBe(200);
    const read = await get(map.id);
    expect([read.headers['x-height-width'], read.headers['x-height-height']]).toEqual([
      '1024',
      '512',
    ]);
    expect(read.rawPayload).toHaveLength(1024 * 512 * 2);
  });

  it('reads a colour picture as its brightness, and a JPEG too', async () => {
    const { makeMap, importImage, get, values } = await setup();
    const map = await makeMap('Aerth', 100, 100);
    const white = await sharp({
      create: { width: 50, height: 50, channels: 3, background: '#ffffff' },
    })
      .jpeg()
      .toBuffer();
    expect((await importImage(map.id, white, undefined, 'image/jpeg')).statusCode).toBe(200);
    const field = values(await get(map.id), { width: 100, height: 100 });
    expect(Math.min(...field.data)).toBeGreaterThan(64_000);
  });

  it('rejects anything that is not a picture, and a request with no picture', async () => {
    const { makeMap, importImage, api, w, get } = await setup();
    const map = await makeMap('Aerth');
    const res = await importImage(map.id, Buffer.from('this is not an image'));
    expect(res.statusCode).toBe(400);
    const empty = await api.post(`${w}/maps/${map.id}/height/import`, {});
    expect(empty.statusCode).toBe(400);
    expect((await get(map.id)).statusCode, 'nothing was saved').toBe(404);
  });
});

describe('relief settings', () => {
  it('start as the defaults and merge in what is sent', async () => {
    const { api, w, makeMap } = await setup();
    const map = await makeMap('Aerth');
    expect(map.relief).toEqual(DEFAULT_RELIEF);

    const first = await patchRelief(api, w, map.id, { seaLevel: 0.35, shadingOn: false });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json<AtlasMap>().relief).toEqual({
      ...DEFAULT_RELIEF,
      seaLevel: 0.35,
      shadingOn: false,
    });

    const second = await patchRelief(api, w, map.id, { exaggeration: 3 });
    expect(second.json<AtlasMap>().relief).toEqual({
      ...DEFAULT_RELIEF,
      seaLevel: 0.35,
      shadingOn: false,
      exaggeration: 3,
    });
    expect((await api.get(`${w}/maps/${map.id}`)).json<AtlasMap>().relief.seaLevel).toBe(0.35);

    // Along with other settings in the same request.
    const both = await api.patch(`${w}/maps/${map.id}`, {
      name: 'Aerth, in relief',
      relief: { sunAzimuth: 90 },
    });
    expect(both.json<AtlasMap>()).toMatchObject({
      name: 'Aerth, in relief',
      relief: { seaLevel: 0.35, sunAzimuth: 90 },
    });
  });

  it('refuse values out of range', async () => {
    const { api, w, makeMap } = await setup();
    const map = await makeMap('Aerth');
    for (const bad of [
      { seaLevel: 1.2 },
      { seaLevel: -0.1 },
      { shading: 2 },
      { exaggeration: 0 },
      { sunAzimuth: 361 },
      { shadingOn: 'yes' },
    ]) {
      expect((await patchRelief(api, w, map.id, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await api.get(`${w}/maps/${map.id}`)).json<AtlasMap>().relief).toEqual(DEFAULT_RELIEF);
  });

  it('can be changed by editors, and are shown to players with the defaults filled in', async () => {
    const { api, w, makeMap, player } = await setup();
    const map = await makeMap('Aerth');
    await api.patch(`${w}/maps/${map.id}`, { visibility: 'player' });
    await patchRelief(api, w, map.id, { seaLevel: 0.4 });
    const seen = (await player.api.get(`${w}/maps/${map.id}`)).json<AtlasMap>();
    expect(seen.relief).toEqual({ ...DEFAULT_RELIEF, seaLevel: 0.4 });
    expect((await patchRelief(player.api, w, map.id, { seaLevel: 0.9 })).statusCode).toBe(403);
  });
});

describe('replacing the map image', () => {
  it('keeps the height field when the raster stays the same size', async () => {
    const { api, w, makeMap, save, get, post, values } = await setup();
    const map = await makeMap('Aerth', 600, 400);
    const field = raster(600, 400, (x) => x * 50);
    await save(map, field);
    // A different picture of the same shape.
    const res = await post(`${w}/maps/${map.id}/image`, {}, await png(600, 400));
    expect(res.statusCode, res.body).toBe(200);
    await tilingIdle();
    const after = (await api.get(`${w}/maps/${map.id}`)).json<AtlasMap>();
    expect(after.heightVersion).toBe(1);
    expect([...values(await get(map.id), field).data]).toEqual([...field.data]);
  });

  it('stretches the height field to a new shape', async () => {
    const { api, w, makeMap, save, get, post, values } = await setup();
    const map = await makeMap('Aerth', 600, 400);
    // Low on the left, high on the right.
    await save(
      map,
      raster(600, 400, (x) => Math.round((x / 599) * 60_000)),
    );
    const res = await post(`${w}/maps/${map.id}/image`, {}, await png(1200, 400));
    expect(res.statusCode, res.body).toBe(200);
    await tilingIdle();
    const after = (await api.get(`${w}/maps/${map.id}`)).json<AtlasMap>();
    expect([after.width, after.height]).toEqual([1200, 400]);
    expect(after.heightVersion).toBe(2);

    const size = heightRasterSize(1200, 400);
    expect(size).toEqual({ width: 1024, height: 341 });
    const read = await get(map.id);
    expect(read.statusCode).toBe(200);
    expect([read.headers['x-height-width'], read.headers['x-height-height']]).toEqual([
      '1024',
      '341',
    ]);
    const field = values(read, size);
    const row = [...field.data.subarray(100 * size.width, 101 * size.width)];
    for (let x = 1; x < row.length; x++) expect(row[x]).toBeGreaterThanOrEqual(row[x - 1]! - 1);
    expect(row[0]).toBeLessThan(1000);
    expect(row.at(-1)).toBeGreaterThan(59_000);
    // The next save has to match the new size.
    expect((await get(map.id)).rawPayload).toHaveLength(size.width * size.height * 2);
  });

  it('leaves a map without a height field without one', async () => {
    const { api, w, makeMap, post } = await setup();
    const map = await makeMap('Aerth', 600, 400);
    expect((await post(`${w}/maps/${map.id}/image`, {}, await png(1200, 400))).statusCode).toBe(
      200,
    );
    await tilingIdle();
    expect((await api.get(`${w}/maps/${map.id}`)).json<AtlasMap>().heightVersion).toBeNull();
  });
});
