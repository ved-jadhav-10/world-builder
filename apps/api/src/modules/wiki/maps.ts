import {
  wikiMapItems,
  wikiMapLayers,
  type WikiMapCard,
  type WikiMapEntry,
  type WikiMaps,
  type WikiMapView,
  type WikiProgress,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import type { worlds } from '../../db/schema';
import { notFound } from '../../errors';
import { listFeatures, listLayers, listMaps } from '../atlas/service';
import { fillShelf, openBook } from './service';

/*
 * The maps on the reader wiki. A map is shown when its visibility is Public, and what is on it is
 * what the public audience sees (the atlas module's own rules, fog of war included), narrowed to
 * the reader's place in the book by `wikiMapItems` in packages/shared. Tiles and thumbnails come
 * from the same atlas code the app uses, called for the public audience. The height field, GM
 * notes, reveal areas and a map's other settings are never part of an answer here.
 */

type WorldRow = typeof worlds.$inferSelect;

const base = (world: WorldRow, mapId: string) => `/api/wiki/${world.slug}/maps/${mapId}`;

/** The public maps whose picture is ready; anything else answers as if it did not exist. */
async function openMaps(db: DbOrTx, world: WorldRow) {
  const all = await listMaps(db, world.id, 'public');
  return all.filter((map) => map.status === 'ready');
}

export async function wikiMaps(
  db: DbOrTx,
  world: WorldRow,
  progress: WikiProgress,
): Promise<WikiMaps> {
  const [book, maps] = await Promise.all([openBook(db, world.id, progress), openMaps(db, world)]);
  const cards: WikiMapCard[] = maps.map((map) => ({
    id: map.id,
    name: map.name,
    description: map.description,
    width: map.width,
    height: map.height,
    imageVersion: map.imageVersion,
    thumbnailUrl: `${base(world, map.id)}/thumbnail?v=${map.imageVersion}`,
  }));
  return { world: { name: world.name, slug: world.slug }, progress: book.progress, maps: cards };
}

export async function wikiMapView(
  db: DbOrTx,
  world: WorldRow,
  mapId: string,
  progress: WikiProgress,
): Promise<WikiMapView> {
  const maps = await openMaps(db, world);
  const map = maps.find((candidate) => candidate.id === mapId);
  // Private, not ready, in another world or not there at all: the same answer for each.
  if (!map) throw notFound('Map');

  const book = await openBook(db, world.id, progress);
  const [shelf, candidates, layers] = await Promise.all([
    fillShelf(db, world.id, book),
    // The pins of entries that wait for an in-world date are judged by the reader's own date
    // below (the shelf only holds entries the reader has reached), not by the world's today.
    listFeatures(db, world.id, mapId, 'public', undefined, true),
    listLayers(db, world.id, mapId, 'public'),
  ]);
  const typeKeys = new Map([...shelf.types.values()].map((type) => [type.id, type]));
  const entries = new Map<string, WikiMapEntry>();
  for (const { row, state } of shelf.entries.values()) {
    const type = typeKeys.get(row.typeId);
    if (type) entries.set(row.id, { id: row.id, name: state.name || row.name, typeKey: type.key });
  }

  const items = wikiMapItems(candidates, entries, book.reader, new Set(maps.map((m) => m.id)));
  const used = new Set<string>();
  for (const item of items) if (item.entry) used.add(item.entry.typeKey);
  const mapEntry = map.entityId ? (entries.get(map.entityId) ?? null) : null;
  if (mapEntry) used.add(mapEntry.typeKey);
  const parent = map.parentId ? maps.find((candidate) => candidate.id === map.parentId) : undefined;

  return {
    world: { name: world.name, slug: world.slug },
    progress: book.progress,
    map: {
      id: map.id,
      name: map.name,
      description: map.description,
      width: map.width,
      height: map.height,
      imageVersion: map.imageVersion,
      tileUrl: `${base(world, map.id)}/tiles/{z}/{x}/{y}?v=${map.imageVersion}`,
      parent: parent ? { id: parent.id, name: parent.name } : null,
      fogged: map.fogEnabled,
      entry: mapEntry,
    },
    items,
    layers: wikiMapLayers(layers, items),
    types: [...shelf.types.values()]
      .filter((type) => used.has(type.key))
      .map((type) => ({ key: type.key, icon: type.icon, color: type.color })),
  };
}
