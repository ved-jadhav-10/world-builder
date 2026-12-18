import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  discoverBlurb,
  type DiscoverPage,
  type DiscoverSort,
  type DiscoverWorld,
  type FeaturedDiscoverWorld,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities, images } from '../../db/schema';
import { env } from '../../env';

/*
 * The discover page lists worlds whose owner ticked "List this world on the discover page". A
 * world is listed only while all of these hold, checked on every request (nothing is stored as
 * "listed" that could go stale): the server has public wikis on, the world is not deleted, its
 * wiki is open, it has no password, the owner opted in, and it has at least one entry anyone can
 * read. The numbers count only what a reader sees from the start of the wiki (public entries not
 * held back until a chapter), so a GM-only or held-back entry adds nothing, not even to a count.
 *
 * The Featured row (M110) is worlds a site administrator picked (`featured_worlds`). It is the
 * same list with the same checks, so a featured world that is closed, given a password, unlisted,
 * emptied or deleted is simply not in the row; nothing about it is shown. Nothing is stored or
 * cached that could outlive that, so featuring and unfeaturing show on the next request.
 */

interface Row {
  id: string;
  name: string;
  slug: string;
  description: string;
  entry_count: number;
  last_updated: string;
  followers: number;
  total: number;
  note?: string;
}

/** What makes a world listable, as one condition on `worlds w` (the entry count is checked apart). */
const listedWorld = sql`w.deleted_at is null and w.wiki_enabled and w.wiki_listed
  and w.wiki_password_hash is null`;

export async function discoverWorlds(
  db: DbOrTx,
  query: { sort: DiscoverSort; q?: string | undefined; limit: number; offset: number },
): Promise<DiscoverPage> {
  if (!env.publicWikis) return { available: false, items: [], total: 0, featured: [] };
  const search = query.q?.toLowerCase();
  const order =
    query.sort === 'followed'
      ? sql`followers desc, last_updated desc, id`
      : sql`last_updated desc, followers desc, id`;
  const rows = (await db.execute(sql`
    select * from (
      select w.id, w.name, w.slug, w.description,
        (select count(*)::int from entities e
          where e.world_id = w.id and e.deleted_at is null and e.visibility = 'public'
            and e.reveal_node_id is null) as entry_count,
        (select max(e.updated_at) from entities e
          where e.world_id = w.id and e.deleted_at is null and e.visibility = 'public'
            and e.reveal_node_id is null) as last_updated,
        (select count(*)::int from wiki_follows f where f.world_id = w.id) as followers
      from worlds w
      where ${listedWorld}
        ${search ? sql`and position(${search} in lower(w.name)) > 0` : sql``}
    ) listed
    where entry_count > 0
    order by ${order}
    limit ${query.limit} offset ${query.offset}
  `)) as unknown as Row[];

  // The count is its own query, so a page past the end still reports how many there are.
  const [counted] = (await db.execute(sql`
    select count(*)::int as total from worlds w
    where ${listedWorld}
      ${search ? sql`and position(${search} in lower(w.name)) > 0` : sql``}
      and exists (select 1 from entities e where e.world_id = w.id and e.deleted_at is null
        and e.visibility = 'public' and e.reveal_node_id is null)
  `)) as unknown as { total: number }[];

  const covers = await coverImages(
    db,
    rows.map((row) => row.id),
  );
  const toWorld = (row: Row, cover: string | null): DiscoverWorld => ({
    slug: row.slug,
    name: row.name,
    description: discoverBlurb(row.description),
    coverImageId: cover,
    entryCount: row.entry_count,
    followers: row.followers,
    updatedAt: new Date(row.last_updated).toISOString(),
  });
  const items = rows.map((row) => toWorld(row, covers.get(row.id) ?? null));

  // The Featured row: the administrator's picks that still qualify, newest pick first.
  const featuredRows = await featuredRowsOf(db);
  const featuredCovers = await coverImages(
    db,
    featuredRows.map((row) => row.id),
  );
  const featured = featuredRows.map((row): FeaturedDiscoverWorld => ({
    ...toWorld(row, featuredCovers.get(row.id) ?? null),
    note: row.note ?? '',
  }));
  return { available: true, items, total: counted?.total ?? 0, featured };
}

/** The featured worlds that qualify right now, each with its note, newest pick first. */
async function featuredRowsOf(db: DbOrTx, slug?: string): Promise<Row[]> {
  const rows = (await db.execute(sql`
    select * from (
      select w.id, w.name, w.slug, w.description, f.note, f.created_at as picked_at,
        (select count(*)::int from entities e
          where e.world_id = w.id and e.deleted_at is null and e.visibility = 'public'
            and e.reveal_node_id is null) as entry_count,
        (select max(e.updated_at) from entities e
          where e.world_id = w.id and e.deleted_at is null and e.visibility = 'public'
            and e.reveal_node_id is null) as last_updated,
        (select count(*)::int from wiki_follows x where x.world_id = w.id) as followers,
        0 as total
      from featured_worlds f
      join worlds w on w.id = f.world_id
      where ${listedWorld} ${slug ? sql`and w.slug = ${slug}` : sql``}
    ) listed
    where entry_count > 0
    order by picked_at desc, id
  `)) as unknown as Row[];
  return rows;
}

/** Whether a world is on the Featured row right now: picked, and still open, listed and readable. */
export async function isFeaturedNow(db: DbOrTx, slug: string): Promise<boolean> {
  if (!env.publicWikis) return false;
  return (await featuredRowsOf(db, slug)).length > 0;
}

/** Whether a world could be featured: it is on the discover page (so it qualifies for the row). */
export async function isListedNow(db: DbOrTx, slug: string): Promise<boolean> {
  if (!env.publicWikis) return false;
  const [row] = (await db.execute(sql`
    select 1 as ok from worlds w
    where ${listedWorld} and w.slug = ${slug}
      and exists (select 1 from entities e where e.world_id = w.id and e.deleted_at is null
        and e.visibility = 'public' and e.reveal_node_id is null)
  `)) as unknown as { ok: number }[];
  return Boolean(row);
}

/**
 * A picture for each world's card: a public picture of a public, readable entry, not tied to a
 * scene or a date (those wait for a chapter, so they are not shown to everyone), preferring a
 * wide one and then the oldest. Pages with their own password are passed over. The wiki's own picture route serves it, which checks the same.
 */
async function coverImages(db: DbOrTx, worldIds: string[]): Promise<Map<string, string>> {
  if (worldIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([images.worldId], { worldId: images.worldId, id: images.id })
    .from(images)
    .innerJoin(entities, eq(entities.id, images.entityId))
    .where(
      and(
        inArray(images.worldId, worldIds),
        eq(images.visibility, 'public'),
        isNull(images.sceneId),
        isNull(images.day),
        eq(entities.visibility, 'public'),
        isNull(entities.deletedAt),
        isNull(entities.revealNodeId),
        isNull(entities.revealDay),
        // A picture on a page with its own password is that page's content, not a cover.
        sql`not exists (select 1 from wiki_page_passwords p where p.entity_id = ${entities.id})`,
      ),
    )
    .orderBy(
      asc(images.worldId),
      desc(sql`${images.width} >= ${images.height}`),
      asc(images.createdAt),
    );
  return new Map(rows.map((row) => [row.worldId, row.id]));
}
