import { inArray } from 'drizzle-orm';
import type { z } from 'zod';
import {
  addPossession,
  POSSESSIONS_FIELD_KEY,
  sellWare,
  type ShopItem,
  type WareSaleResult,
  type wareSellSchema,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities } from '../../db/schema';
import { badRequest, conflict } from '../../errors';
import { getEntityTypeRow } from '../entity-types/service';
import { afterEdit } from '../revisions/service';
import { getEntityRow, updateEntity } from './service';

/** The items of an inventory field as stored; anything else (nothing yet) is an empty list. */
const itemsOf = (value: unknown): ShopItem[] => (Array.isArray(value) ? (value as ShopItem[]) : []);

/**
 * Sells some of a ware to a character: the shop's stock goes down and the item joins the
 * character's possessions, together or not at all. Both entries get a history version, like any
 * other edit. Run it inside a transaction, after `beforeEdit` for both entries (a version made
 * inside the transaction would share its timestamp, and so its place in the list, with the new one).
 */
export async function sellWareToEntity(
  db: DbOrTx,
  worldId: string,
  userId: string,
  sellerId: string,
  index: number,
  input: z.output<typeof wareSellSchema>,
): Promise<WareSaleResult> {
  if (input.buyerId === sellerId) throw badRequest('A shop cannot sell to itself');

  // Lock both entries, in a fixed order, so two sales at once cannot sell the same last item.
  await db
    .select({ id: entities.id })
    .from(entities)
    .where(inArray(entities.id, [sellerId, input.buyerId]))
    .orderBy(entities.id)
    .for('update');

  const seller = await getEntityRow(db, worldId, sellerId);
  const buyer = await getEntityRow(db, worldId, input.buyerId);

  const sellerType = await getEntityTypeRow(db, worldId, seller.typeId);
  const wares = sellerType.fieldSchema.find((field) => field.key === input.fieldKey);
  if (wares?.type !== 'inventory') {
    throw badRequest(`${seller.name} has no list of wares called "${input.fieldKey}"`);
  }
  const buyerType = await getEntityTypeRow(db, worldId, buyer.typeId);
  const possessions = buyerType.fieldSchema.find((field) => field.key === POSSESSIONS_FIELD_KEY);
  if (possessions?.type !== 'inventory') {
    throw badRequest(`${buyer.name} cannot own things: its type has no Possessions field`);
  }

  const sale = sellWare(itemsOf(seller.fields[wares.key]), index, input.name, input.qty);
  if (!sale.ok) throw conflict(sale.reason);
  const owned = addPossession(itemsOf(buyer.fields[possessions.key]), sale.sold, input.qty);
  if (!owned.ok) throw badRequest(owned.reason);

  const sellerAfter = await updateEntity(db, worldId, seller.id, {
    fields: { ...seller.fields, [wares.key]: sale.items },
  });
  const buyerAfter = await updateEntity(db, worldId, buyer.id, {
    fields: { ...buyer.fields, [possessions.key]: owned.items },
  });
  for (const id of [seller.id, buyer.id]) {
    await afterEdit(db, worldId, { kind: 'entity', id }, userId);
  }
  return { seller: sellerAfter, buyer: buyerAfter };
}
