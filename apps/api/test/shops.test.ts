import { readFileSync } from 'node:fs';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  Entity,
  RevisionDetail,
  RevisionSummary,
  ShopItem,
  WareSaleResult,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { entityTypes } from '../src/db/schema';
import { apiClient, joinWorld, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

type Gm = Awaited<ReturnType<typeof signUpWithWorld>>;

async function make(gm: Gm, typeKey: string, name: string, extra: object = {}) {
  const res = await gm.api.post(`${gm.w}/entities`, {
    typeId: gm.typeId(typeKey),
    name,
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<Entity>();
}

const itemsOf = (entity: Entity, key: string) => (entity.fields[key] ?? []) as ShopItem[];

/** A visible shop with a limited and an unlimited ware, a hero to buy, and a sword entry. */
async function build() {
  const gm = await signUpWithWorld(app);
  const sword = await make(gm, 'item', 'Moonblade', { visibility: 'player' });
  const shop = await make(gm, 'location', 'The Rusty Anchor', {
    visibility: 'player',
    fields: {
      wares: [
        { name: 'Moonblade', price: '300 gp', stock: 2, entityId: sword.id },
        { name: 'Rope', price: '1 gp' },
      ],
    },
  });
  const hero = await make(gm, 'character', 'Mira', { visibility: 'player' });
  const sell = (body: object, index = 0, shopId = shop.id, api = gm.api) =>
    api.post(`${gm.w}/entities/${shopId}/wares/${index}/sell`, body);
  return { gm, sword, shop, hero, sell };
}

describe('wares linked to entries', () => {
  it('keeps the link for the GM and for players who can see the entry', async () => {
    const { gm, shop, sword } = await build();
    const player = await joinWorld(app, gm.world.id, 'player');
    for (const api of [gm.api, player.api]) {
      const seen = (await api.get(`${gm.w}/entities/${shop.id}`)).json<Entity>();
      expect(itemsOf(seen, 'wares')[0]!.entityId).toBe(sword.id);
    }
  });

  it('drops the link for players when the entry is hidden from them, keeping the ware', async () => {
    const { gm, shop, sword } = await build();
    const player = await joinWorld(app, gm.world.id, 'player');
    const hidden = await gm.api.patch(`${gm.w}/entities/${sword.id}`, { visibility: 'gm' });
    expect(hidden.statusCode, hidden.body).toBe(200);

    const url = `${gm.w}/entities/${shop.id}`;
    const seen = itemsOf((await player.api.get(url)).json<Entity>(), 'wares');
    expect(seen[0]).toMatchObject({ name: 'Moonblade', price: '300 gp', stock: 2 });
    expect(seen[0]).not.toHaveProperty('entityId');
    expect(JSON.stringify((await player.api.get(url)).json())).not.toContain(sword.id);

    // The GM, and a GM previewing as a player (who sees what a player sees), differ.
    expect(itemsOf((await gm.api.get(url)).json<Entity>(), 'wares')[0]!.entityId).toBe(sword.id);
    const preview = apiClient(app, gm.cookie, { 'x-view-as': 'player' });
    expect(itemsOf((await preview.get(url)).json<Entity>(), 'wares')[0]).not.toHaveProperty(
      'entityId',
    );
  });

  it('drops the link for players when the entry is in the Trash', async () => {
    const { gm, shop, sword } = await build();
    const player = await joinWorld(app, gm.world.id, 'player');
    expect((await gm.api.delete(`${gm.w}/entities/${sword.id}`)).statusCode).toBe(204);
    const seen = (await player.api.get(`${gm.w}/entities/${shop.id}`)).json<Entity>();
    expect(itemsOf(seen, 'wares')[0]).not.toHaveProperty('entityId');
  });

  it('refuses a link that is not a uuid', async () => {
    const { gm, shop } = await build();
    const res = await gm.api.patch(`${gm.w}/entities/${shop.id}`, {
      fields: { wares: [{ name: 'Rope', entityId: 'moonblade' }] },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('selling a ware to a character', () => {
  it('lowers the stock and adds the item to the buyer in one go', async () => {
    const { gm, shop, hero, sword, sell } = await build();
    const res = await sell({ name: 'Moonblade', buyerId: hero.id, qty: 1 });
    expect(res.statusCode, res.body).toBe(200);
    const { seller, buyer } = res.json<WareSaleResult>();
    expect(itemsOf(seller, 'wares')[0]!.stock).toBe(1);
    expect(itemsOf(buyer, 'possessions')).toEqual([
      { name: 'Moonblade', price: '300 gp', stock: 1, description: '', entityId: sword.id },
    ]);

    // What was sent is what is stored.
    const stored = (await gm.api.get(`${gm.w}/entities/${hero.id}`)).json<Entity>();
    expect(itemsOf(stored, 'possessions')).toHaveLength(1);
    const shopNow = (await gm.api.get(`${gm.w}/entities/${shop.id}`)).json<Entity>();
    expect(itemsOf(shopNow, 'wares')[0]!.stock).toBe(1);
  });

  it('never runs out of a ware with no limit, and can sell several at once', async () => {
    const { shop, hero, sell } = await build();
    const res = await sell({ name: 'Rope', buyerId: hero.id, qty: 5 }, 1);
    expect(res.statusCode, res.body).toBe(200);
    const { seller, buyer } = res.json<WareSaleResult>();
    expect(itemsOf(seller, 'wares')[1]).toMatchObject({ name: 'Rope', stock: null });
    expect(itemsOf(buyer, 'possessions')[0]).toMatchObject({ name: 'Rope', stock: 5 });
    expect(shop.id).toBe(seller.id);
  });

  it('merges repeat purchases by link, and by name when there is no link', async () => {
    const { hero, sell } = await build();
    await sell({ name: 'Moonblade', buyerId: hero.id });
    const again = await sell({ name: 'Moonblade', buyerId: hero.id });
    expect(itemsOf(again.json<WareSaleResult>().buyer, 'possessions')).toMatchObject([
      { name: 'Moonblade', stock: 2 },
    ]);

    await sell({ name: 'Rope', buyerId: hero.id, qty: 2 }, 1);
    const more = await sell({ name: 'Rope', buyerId: hero.id, qty: 3 }, 1);
    const owned = itemsOf(more.json<WareSaleResult>().buyer, 'possessions');
    expect(owned).toHaveLength(2);
    expect(owned[1]).toMatchObject({ name: 'Rope', stock: 5, price: '1 gp' });
  });

  it('refuses more than the stock, changing nothing', async () => {
    const { gm, shop, hero, sell } = await build();
    const res = await sell({ name: 'Moonblade', buyerId: hero.id, qty: 3 });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ message: string }>().message).toContain('Only 2');
    const stored = (await gm.api.get(`${gm.w}/entities/${shop.id}`)).json<Entity>();
    expect(itemsOf(stored, 'wares')[0]!.stock).toBe(2);
    const buyer = (await gm.api.get(`${gm.w}/entities/${hero.id}`)).json<Entity>();
    expect(itemsOf(buyer, 'possessions')).toHaveLength(0);

    await sell({ name: 'Moonblade', buyerId: hero.id, qty: 2 });
    const soldOut = await sell({ name: 'Moonblade', buyerId: hero.id });
    expect(soldOut.statusCode).toBe(409);
    expect(soldOut.json<{ message: string }>().message).toContain('sold out');
  });

  it('refuses when the list changed since the page loaded', async () => {
    const { hero, sell } = await build();
    expect((await sell({ name: 'Rope', buyerId: hero.id }, 0)).statusCode).toBe(409);
    expect((await sell({ name: 'Moonblade', buyerId: hero.id }, 9)).statusCode).toBe(409);
  });

  it('refuses an unknown buyer, a buyer that cannot own things and selling to itself', async () => {
    const { gm, shop, sell } = await build();
    const nobody = await sell({ name: 'Rope', buyerId: '6f1c1f0e-8f3b-4c0e-9a7b-2f2d5a3c9b11' }, 1);
    expect(nobody.statusCode).toBe(404);

    const place = await make(gm, 'location', 'Harbour');
    const noPossessions = await sell({ name: 'Rope', buyerId: place.id }, 1);
    expect(noPossessions.statusCode).toBe(400);
    expect(noPossessions.json<{ message: string }>().message).toContain('Possessions');

    expect((await sell({ name: 'Rope', buyerId: shop.id }, 1)).statusCode).toBe(400);
  });

  it('refuses a field that is not a list of wares', async () => {
    const { hero, sell } = await build();
    const res = await sell({ fieldKey: 'age', name: 'Rope', buyerId: hero.id }, 1);
    expect(res.statusCode).toBe(400);
  });

  it('is for editors only, and not while previewing', async () => {
    const { gm, shop, hero, sell } = await build();
    const player = await joinWorld(app, gm.world.id, 'player');
    const asPlayer = await sell({ name: 'Rope', buyerId: hero.id }, 1, shop.id, player.api);
    expect(asPlayer.statusCode).toBe(403);

    const preview = apiClient(app, gm.cookie, { 'x-view-as': 'player' });
    const previewed = await sell({ name: 'Rope', buyerId: hero.id }, 1, shop.id, preview);
    expect(previewed.statusCode).toBe(403);

    const stored = (await gm.api.get(`${gm.w}/entities/${hero.id}`)).json<Entity>();
    expect(itemsOf(stored, 'possessions')).toHaveLength(0);
  });

  it('records a history version for both entries', async () => {
    const { gm, shop, hero, sell } = await build();
    await sell({ name: 'Moonblade', buyerId: hero.id });
    for (const id of [shop.id, hero.id]) {
      const list = (await gm.api.get(`${gm.w}/entities/${id}/revisions`)).json<RevisionSummary[]>();
      expect(list.length, id).toBeGreaterThan(0);
    }
    // The shop's earliest version is from before the sale.
    const list = (await gm.api.get(`${gm.w}/entities/${shop.id}/revisions`)).json<
      RevisionSummary[]
    >();
    const earliest = (
      await gm.api.get(`${gm.w}/entities/${shop.id}/revisions/${list.at(-1)!.id}`)
    ).json<RevisionDetail<{ fields: { wares: ShopItem[] } }>>();
    const before = earliest.content.fields.wares;
    expect(before[0]!.stock).toBe(2);
  });
});

describe('possessions on new and existing characters', () => {
  it('is a built-in field of the Character type', async () => {
    const gm = await signUpWithWorld(app);
    const fields = gm.types.find((t) => t.key === 'character')!.fieldSchema;
    expect(fields.find((f) => f.key === 'possessions')).toMatchObject({
      label: 'Possessions',
      type: 'inventory',
    });
  });

  it('is added by the migration to worlds made before it, once', async () => {
    const gm = await signUpWithWorld(app);
    const character = gm.types.find((t) => t.key === 'character')!;
    const without = character.fieldSchema.filter((f) => f.key !== 'possessions');
    await db
      .update(entityTypes)
      .set({ fieldSchema: without })
      .where(eq(entityTypes.id, character.id));

    const migration = readFileSync(
      new URL('../drizzle/0033_possessions.sql', import.meta.url),
      'utf8',
    );
    await db.execute(sql.raw(migration));
    await db.execute(sql.raw(migration));

    const [row] = await db
      .select({ fieldSchema: entityTypes.fieldSchema })
      .from(entityTypes)
      .where(and(eq(entityTypes.id, character.id)));
    expect(row!.fieldSchema.filter((f) => f.key === 'possessions')).toHaveLength(1);
    expect(row!.fieldSchema).toHaveLength(without.length + 1);
  });
});
