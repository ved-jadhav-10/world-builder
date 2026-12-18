import { and, asc, count, desc, eq, inArray, ne, or, sql, sum, type SQL } from 'drizzle-orm';
import {
  MAX_LIBRARY_BYTES,
  MAX_LIBRARY_ITEMS,
  MAX_LIBRARY_ITEM_BYTES,
  MAX_LIBRARY_MEMBERS,
  MAX_SHARED_LIBRARIES,
  PERSONAL_LIBRARY_NAME,
  type GameSystem,
  type LibraryItem,
  type LibraryItemKind,
  type libraryItemListQuerySchema,
  type LibraryItemPage,
  type LibraryItemSummary,
  type LibraryMember,
  type LibraryMemberRole,
  type LibraryPerson,
  type LibraryRole,
  type LibrarySnapshot,
  type LibrarySummary,
} from '@atlas/shared';
import type { z } from 'zod';
import { user } from '../../db/auth-schema';
import type { DbOrTx } from '../../db/client';
import {
  contentLibraries,
  contentLibraryItems,
  contentLibraryMembers,
  worldMembers,
  worlds,
} from '../../db/schema';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../../errors';

type LibraryRow = typeof contentLibraries.$inferSelect;
type ItemRow = typeof contentLibraryItems.$inferSelect;

/** What a person is in a library, and the library. Not a member: "not found", never "forbidden". */
export interface LibraryAccess {
  library: LibraryRow;
  role: LibraryRole;
}

const canWrite = (role: LibraryRole) => role === 'owner' || role === 'editor';

/** The person's personal library, made the first time it is asked for. */
export async function ensurePersonalLibrary(db: DbOrTx, userId: string): Promise<LibraryRow> {
  const find = async () =>
    (
      await db
        .select()
        .from(contentLibraries)
        .where(and(eq(contentLibraries.ownerId, userId), eq(contentLibraries.kind, 'personal')))
    )[0];
  const existing = await find();
  if (existing) return existing;
  // Two first requests at once: the unique index lets one in, and the other reads what it made.
  await db
    .insert(contentLibraries)
    .values({ ownerId: userId, name: PERSONAL_LIBRARY_NAME, kind: 'personal' })
    .onConflictDoNothing();
  const made = await find();
  if (!made) throw new Error('The personal library could not be made');
  return made;
}

export async function getAccess(
  db: DbOrTx,
  userId: string,
  libraryId: string,
): Promise<LibraryAccess> {
  const [library] = await db
    .select()
    .from(contentLibraries)
    .where(eq(contentLibraries.id, libraryId));
  if (!library) throw notFound('Library');
  if (library.ownerId === userId) return { library, role: 'owner' };
  const [member] = await db
    .select({ role: contentLibraryMembers.role })
    .from(contentLibraryMembers)
    .where(
      and(eq(contentLibraryMembers.libraryId, libraryId), eq(contentLibraryMembers.userId, userId)),
    );
  if (!member) throw notFound('Library');
  return { library, role: member.role === 'editor' ? 'editor' : 'viewer' };
}

/** Access that must be allowed to add and remove items. */
export async function getWritableAccess(
  db: DbOrTx,
  userId: string,
  libraryId: string,
): Promise<LibraryAccess> {
  const access = await getAccess(db, userId, libraryId);
  if (!canWrite(access.role)) {
    throw forbidden(
      'You can copy from this library but not change it. Ask its owner to make you an editor.',
    );
  }
  return access;
}

// ---- What a person may be shown ----------------------------------------------------------------

/**
 * Items that hold the GM's secrets belong to the GMs of the world they came from: they are shown
 * to someone who is (still) an owner or co-GM of that world, and to whoever saved them. To anyone
 * else, a member of the library included, they do not exist. Everything else is shown to every
 * member. (When a GM saved into a library of co-GMs only and a member was later added who is not
 * one, this is what keeps the secrets from them.)
 */
export function itemsShownTo(userId: string): SQL {
  const gmWorlds = sql`select ${worldMembers.worldId} from ${worldMembers} inner join ${worlds} on ${worlds.id} = ${worldMembers.worldId} where ${worldMembers.userId} = ${userId} and ${worldMembers.role} in ('owner', 'editor') and ${worlds.deletedAt} is null`;
  return sql`(${contentLibraryItems.gmContent} = false or ${contentLibraryItems.addedBy} = ${userId} or ${contentLibraryItems.sourceWorldId} in (${gmWorlds}))`;
}

// ---- Libraries ---------------------------------------------------------------------------------

/** Every library the person is in, their own first. */
export async function listLibraries(db: DbOrTx, userId: string): Promise<LibrarySummary[]> {
  await ensurePersonalLibrary(db, userId);
  const owner = user;
  const rows = await db
    .select({
      library: contentLibraries,
      ownerName: owner.name,
      memberRole: contentLibraryMembers.role,
    })
    .from(contentLibraries)
    .innerJoin(owner, eq(owner.id, contentLibraries.ownerId))
    .leftJoin(
      contentLibraryMembers,
      and(
        eq(contentLibraryMembers.libraryId, contentLibraries.id),
        eq(contentLibraryMembers.userId, userId),
      ),
    )
    .where(or(eq(contentLibraries.ownerId, userId), eq(contentLibraryMembers.userId, userId)));
  const ids = rows.map((row) => row.library.id);
  const memberCounts = new Map<string, number>();
  const itemCounts = new Map<string, number>();
  if (ids.length > 0) {
    for (const row of await db
      .select({ id: contentLibraryMembers.libraryId, n: count() })
      .from(contentLibraryMembers)
      .where(inArray(contentLibraryMembers.libraryId, ids))
      .groupBy(contentLibraryMembers.libraryId)) {
      memberCounts.set(row.id, row.n);
    }
    for (const row of await db
      .select({ id: contentLibraryItems.libraryId, n: count() })
      .from(contentLibraryItems)
      .where(and(inArray(contentLibraryItems.libraryId, ids), itemsShownTo(userId)))
      .groupBy(contentLibraryItems.libraryId)) {
      itemCounts.set(row.id, row.n);
    }
  }
  return rows
    .map(({ library, ownerName, memberRole }): LibrarySummary => {
      const role: LibraryRole =
        library.ownerId === userId ? 'owner' : memberRole === 'editor' ? 'editor' : 'viewer';
      return {
        id: library.id,
        name: library.name,
        kind: library.kind === 'personal' ? 'personal' : 'shared',
        role,
        owner: { id: library.ownerId, name: ownerName },
        memberCount: memberCounts.get(library.id) ?? 0,
        itemCount: itemCounts.get(library.id) ?? 0,
        createdAt: library.createdAt.toISOString(),
      };
    })
    .sort(
      (a, b) =>
        Number(b.kind === 'personal') - Number(a.kind === 'personal') ||
        a.name.localeCompare(b.name),
    );
}

export async function getLibrarySummary(
  db: DbOrTx,
  userId: string,
  libraryId: string,
): Promise<LibrarySummary> {
  const found = (await listLibraries(db, userId)).find((library) => library.id === libraryId);
  if (!found) throw notFound('Library');
  return found;
}

export async function createSharedLibrary(
  db: DbOrTx,
  userId: string,
  name: string,
): Promise<LibrarySummary> {
  const [{ n } = { n: 0 }] = await db
    .select({ n: count() })
    .from(contentLibraries)
    .where(and(eq(contentLibraries.ownerId, userId), eq(contentLibraries.kind, 'shared')));
  if (n >= MAX_SHARED_LIBRARIES) {
    throw conflict(`You can own up to ${MAX_SHARED_LIBRARIES} shared libraries.`);
  }
  const [row] = await db
    .insert(contentLibraries)
    .values({ ownerId: userId, name, kind: 'shared' })
    .returning({ id: contentLibraries.id });
  return getLibrarySummary(db, userId, row!.id);
}

export async function renameLibrary(
  db: DbOrTx,
  userId: string,
  libraryId: string,
  name: string,
): Promise<LibrarySummary> {
  const { library, role } = await getAccess(db, userId, libraryId);
  if (role !== 'owner') throw forbidden('Only the owner can rename a library');
  if (library.kind === 'personal') throw badRequest('Your personal library keeps its name');
  await db.update(contentLibraries).set({ name }).where(eq(contentLibraries.id, libraryId));
  return getLibrarySummary(db, userId, libraryId);
}

export async function deleteLibrary(db: DbOrTx, userId: string, libraryId: string): Promise<void> {
  const { library, role } = await getAccess(db, userId, libraryId);
  if (role !== 'owner') throw forbidden('Only the owner can delete a library');
  if (library.kind === 'personal') {
    throw badRequest(
      'Your personal library goes when your account does. Remove its items instead.',
    );
  }
  await db.delete(contentLibraries).where(eq(contentLibraries.id, libraryId));
}

// ---- Members -----------------------------------------------------------------------------------

export async function listMembers(
  db: DbOrTx,
  userId: string,
  libraryId: string,
): Promise<LibraryMember[]> {
  const { library } = await getAccess(db, userId, libraryId);
  const [owner] = await db
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, library.ownerId));
  const members = await db
    .select({
      userId: contentLibraryMembers.userId,
      name: user.name,
      role: contentLibraryMembers.role,
      joinedAt: contentLibraryMembers.createdAt,
    })
    .from(contentLibraryMembers)
    .innerJoin(user, eq(user.id, contentLibraryMembers.userId))
    .where(eq(contentLibraryMembers.libraryId, libraryId))
    .orderBy(asc(contentLibraryMembers.createdAt), asc(user.name));
  return [
    {
      userId: library.ownerId,
      name: owner?.name ?? 'Someone',
      role: 'owner',
      joinedAt: library.createdAt.toISOString(),
    },
    ...members.map((m): LibraryMember => ({
      userId: m.userId,
      name: m.name,
      role: m.role === 'editor' ? 'editor' : 'viewer',
      joinedAt: m.joinedAt.toISOString(),
    })),
  ];
}

/** People who share at least one world (not in the trash) with this person, in any role. */
export async function listPeople(db: DbOrTx, userId: string): Promise<LibraryPerson[]> {
  const mine = db
    .select({ worldId: worldMembers.worldId })
    .from(worldMembers)
    .where(eq(worldMembers.userId, userId));
  return db
    .selectDistinct({ id: user.id, name: user.name })
    .from(worldMembers)
    .innerJoin(worlds, eq(worlds.id, worldMembers.worldId))
    .innerJoin(user, eq(user.id, worldMembers.userId))
    .where(
      and(
        inArray(worldMembers.worldId, mine),
        ne(worldMembers.userId, userId),
        sql`${worlds.deletedAt} is null`,
      ),
    )
    .orderBy(asc(user.name), asc(user.id));
}

/** Does the other person share a world with this one? Only such people can be added. */
async function sharesAWorld(db: DbOrTx, userId: string, otherId: string): Promise<boolean> {
  const mine = db
    .select({ worldId: worldMembers.worldId })
    .from(worldMembers)
    .where(eq(worldMembers.userId, userId));
  const [row] = await db
    .select({ one: sql<number>`1` })
    .from(worldMembers)
    .innerJoin(worlds, eq(worlds.id, worldMembers.worldId))
    .where(
      and(
        eq(worldMembers.userId, otherId),
        inArray(worldMembers.worldId, mine),
        sql`${worlds.deletedAt} is null`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function addMember(
  db: DbOrTx,
  userId: string,
  libraryId: string,
  input: { userId: string; role: LibraryMemberRole },
): Promise<LibraryMember[]> {
  const { library, role } = await getAccess(db, userId, libraryId);
  if (role !== 'owner') throw forbidden('Only the owner can add people');
  if (library.kind === 'personal') throw badRequest('Your personal library is only for you');
  if (input.userId === userId) throw badRequest('You are already in this library');
  // The same answer for a person who does not exist and one who shares no world: no probing.
  if (!(await sharesAWorld(db, userId, input.userId))) {
    throw badRequest('You can only add people who are in a world with you');
  }
  const [{ n } = { n: 0 }] = await db
    .select({ n: count() })
    .from(contentLibraryMembers)
    .where(eq(contentLibraryMembers.libraryId, libraryId));
  if (n >= MAX_LIBRARY_MEMBERS) {
    throw conflict(`A library holds up to ${MAX_LIBRARY_MEMBERS} people besides its owner.`);
  }
  const inserted = await db
    .insert(contentLibraryMembers)
    .values({ libraryId, userId: input.userId, role: input.role })
    .onConflictDoNothing()
    .returning({ userId: contentLibraryMembers.userId });
  if (inserted.length === 0) throw conflict('They are already in this library');
  return listMembers(db, userId, libraryId);
}

export async function updateMember(
  db: DbOrTx,
  userId: string,
  libraryId: string,
  memberId: string,
  role: LibraryMemberRole,
): Promise<LibraryMember[]> {
  const access = await getAccess(db, userId, libraryId);
  if (access.role !== 'owner') throw forbidden('Only the owner can change what people can do');
  const updated = await db
    .update(contentLibraryMembers)
    .set({ role })
    .where(
      and(
        eq(contentLibraryMembers.libraryId, libraryId),
        eq(contentLibraryMembers.userId, memberId),
      ),
    )
    .returning({ userId: contentLibraryMembers.userId });
  if (updated.length === 0) throw notFound('Member');
  return listMembers(db, userId, libraryId);
}

/** The owner removes someone, or a member leaves (their own id). The owner cannot leave. */
export async function removeMember(
  db: DbOrTx,
  userId: string,
  libraryId: string,
  memberId: string,
): Promise<void> {
  const access = await getAccess(db, userId, libraryId);
  if (memberId === access.library.ownerId) {
    throw badRequest('The owner cannot leave. Delete the library instead.');
  }
  if (access.role !== 'owner' && memberId !== userId) {
    throw forbidden('Only the owner can remove other people');
  }
  const removed = await db
    .delete(contentLibraryMembers)
    .where(
      and(
        eq(contentLibraryMembers.libraryId, libraryId),
        eq(contentLibraryMembers.userId, memberId),
      ),
    )
    .returning({ userId: contentLibraryMembers.userId });
  if (removed.length === 0) throw notFound('Member');
}

// ---- Items -------------------------------------------------------------------------------------

function toSummary(
  row: Omit<ItemRow, 'snapshot'>,
  addedBy: { id: string; name: string } | null,
): LibraryItemSummary {
  return {
    id: row.id,
    libraryId: row.libraryId,
    kind: row.kind as LibraryItemKind,
    name: row.name,
    note: row.note,
    detail: row.detail,
    typeName: row.typeName,
    gameSystem:
      row.gameSystem === 'dnd5e_2024' || row.gameSystem === 'pf2e_remaster'
        ? (row.gameSystem as GameSystem)
        : null,
    leftOut: row.leftOut,
    gmContent: row.gmContent,
    sourceWorldName: row.sourceWorldName,
    addedBy,
    bytes: row.bytes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');

export async function listItems(
  db: DbOrTx,
  userId: string,
  libraryId: string,
  query: z.output<typeof libraryItemListQuerySchema>,
): Promise<LibraryItemPage> {
  await getAccess(db, userId, libraryId);
  const where = and(
    eq(contentLibraryItems.libraryId, libraryId),
    itemsShownTo(userId),
    query.kind ? eq(contentLibraryItems.kind, query.kind) : undefined,
    query.q ? sql`${contentLibraryItems.name} ilike ${`%${escapeLike(query.q)}%`}` : undefined,
  );
  const limit = query.limit ?? 50;
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(contentLibraryItems)
    .where(where);
  const rows = await db
    .select({
      item: {
        id: contentLibraryItems.id,
        libraryId: contentLibraryItems.libraryId,
        kind: contentLibraryItems.kind,
        name: contentLibraryItems.name,
        note: contentLibraryItems.note,
        bytes: contentLibraryItems.bytes,
        detail: contentLibraryItems.detail,
        typeName: contentLibraryItems.typeName,
        gameSystem: contentLibraryItems.gameSystem,
        leftOut: contentLibraryItems.leftOut,
        gmContent: contentLibraryItems.gmContent,
        sourceWorldId: contentLibraryItems.sourceWorldId,
        sourceWorldName: contentLibraryItems.sourceWorldName,
        addedBy: contentLibraryItems.addedBy,
        createdAt: contentLibraryItems.createdAt,
        updatedAt: contentLibraryItems.updatedAt,
      },
      addedByName: user.name,
    })
    .from(contentLibraryItems)
    .leftJoin(user, eq(user.id, contentLibraryItems.addedBy))
    .where(where)
    .orderBy(asc(sql`lower(${contentLibraryItems.name})`), asc(contentLibraryItems.id))
    .limit(limit)
    .offset(query.cursor ?? 0);
  const offset = (query.cursor ?? 0) + rows.length;
  return {
    items: rows.map(({ item, addedByName }) =>
      toSummary(item, item.addedBy ? { id: item.addedBy, name: addedByName ?? 'Someone' } : null),
    ),
    nextCursor: offset < total ? offset : null,
    total,
  };
}

/** One item with its snapshot; an item the person may not be shown answers "not found". */
export async function getItemRow(
  db: DbOrTx,
  userId: string,
  libraryId: string,
  itemId: string,
): Promise<ItemRow> {
  await getAccess(db, userId, libraryId);
  const [row] = await db
    .select()
    .from(contentLibraryItems)
    .where(
      and(
        eq(contentLibraryItems.id, itemId),
        eq(contentLibraryItems.libraryId, libraryId),
        itemsShownTo(userId),
      ),
    );
  if (!row) throw notFound('Library item');
  return row;
}

export async function getItem(
  db: DbOrTx,
  userId: string,
  libraryId: string,
  itemId: string,
): Promise<LibraryItem> {
  const row = await getItemRow(db, userId, libraryId, itemId);
  return toItem(db, row);
}

async function toItem(db: DbOrTx, row: ItemRow): Promise<LibraryItem> {
  let addedBy: { id: string; name: string } | null = null;
  if (row.addedBy) {
    const [who] = await db.select({ name: user.name }).from(user).where(eq(user.id, row.addedBy));
    addedBy = { id: row.addedBy, name: who?.name ?? 'Someone' };
  }
  return { ...toSummary(row, addedBy), snapshot: row.snapshot };
}

export async function updateItem(
  db: DbOrTx,
  userId: string,
  libraryId: string,
  itemId: string,
  input: { name?: string; note?: string },
): Promise<LibraryItem> {
  await getWritableAccess(db, userId, libraryId);
  await getItemRow(db, userId, libraryId, itemId);
  const [row] = await db
    .update(contentLibraryItems)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    })
    .where(eq(contentLibraryItems.id, itemId))
    .returning();
  return toItem(db, row!);
}

export async function deleteItem(
  db: DbOrTx,
  userId: string,
  libraryId: string,
  itemId: string,
): Promise<void> {
  await getWritableAccess(db, userId, libraryId);
  await getItemRow(db, userId, libraryId, itemId);
  await db.delete(contentLibraryItems).where(eq(contentLibraryItems.id, itemId));
}

/**
 * Puts a finished snapshot into a library, enforcing the caps. The library row is locked while
 * the counts are read, so two saves at once cannot both squeeze past the last place.
 */
export async function insertItem(
  db: DbOrTx,
  input: {
    libraryId: string;
    kind: LibraryItemKind;
    name: string;
    note: string;
    snapshot: LibrarySnapshot;
    detail: string;
    typeName: string | null;
    leftOut: boolean;
    gmContent: boolean;
    sourceWorldId: string;
    sourceWorldName: string;
    addedBy: string;
  },
): Promise<LibraryItem> {
  const bytes = Buffer.byteLength(JSON.stringify(input.snapshot));
  if (bytes > MAX_LIBRARY_ITEM_BYTES) {
    throw new HttpError(
      413,
      `That is too big to keep in a library (${Math.round(bytes / 1024)} KB; the most is ${MAX_LIBRARY_ITEM_BYTES / 1024} KB).`,
    );
  }
  await db
    .select({ id: contentLibraries.id })
    .from(contentLibraries)
    .where(eq(contentLibraries.id, input.libraryId))
    .for('update');
  const [{ n, total } = { n: 0, total: null }] = await db
    .select({ n: count(), total: sum(contentLibraryItems.bytes) })
    .from(contentLibraryItems)
    .where(eq(contentLibraryItems.libraryId, input.libraryId));
  if (n >= MAX_LIBRARY_ITEMS) {
    throw conflict(`A library holds up to ${MAX_LIBRARY_ITEMS} items. Remove some first.`);
  }
  if (Number(total ?? 0) + bytes > MAX_LIBRARY_BYTES) {
    throw conflict(
      `This library is full (${MAX_LIBRARY_BYTES / 1024 / 1024} MB of items). Remove some first.`,
    );
  }
  const [row] = await db
    .insert(contentLibraryItems)
    .values({
      libraryId: input.libraryId,
      kind: input.kind,
      name: input.name,
      note: input.note,
      snapshot: input.snapshot,
      bytes,
      detail: input.detail,
      typeName: input.typeName,
      gameSystem: input.snapshot.gameSystem,
      leftOut: input.leftOut,
      gmContent: input.gmContent,
      sourceWorldId: input.sourceWorldId,
      sourceWorldName: input.sourceWorldName,
      addedBy: input.addedBy,
    })
    .returning();
  return toItem(db, row!);
}

/** Every person in a library, owner first (to judge who may be shown what a GM saved). */
export async function libraryPeopleIds(db: DbOrTx, library: LibraryRow): Promise<string[]> {
  const rows = await db
    .select({ userId: contentLibraryMembers.userId })
    .from(contentLibraryMembers)
    .where(eq(contentLibraryMembers.libraryId, library.id));
  return [library.ownerId, ...rows.map((row) => row.userId)];
}

// ---- When an account is deleted ------------------------------------------------------------------

/** Who each shared library of this person would go to if their account went, or null to be deleted. */
async function successors(db: DbOrTx, userId: string) {
  const owned = await db
    .select()
    .from(contentLibraries)
    .where(and(eq(contentLibraries.ownerId, userId), eq(contentLibraries.kind, 'shared')));
  const out: { library: LibraryRow; next: { userId: string; name: string } | null }[] = [];
  for (const library of owned) {
    const [next] = await db
      .select({ userId: contentLibraryMembers.userId, name: user.name })
      .from(contentLibraryMembers)
      .innerJoin(user, eq(user.id, contentLibraryMembers.userId))
      .where(eq(contentLibraryMembers.libraryId, library.id))
      .orderBy(
        // Editors first, then whoever has been in longest.
        desc(sql`${contentLibraryMembers.role} = 'editor'`),
        asc(contentLibraryMembers.createdAt),
        asc(contentLibraryMembers.userId),
      )
      .limit(1);
    out.push({ library, next: next ?? null });
  }
  return out;
}

export interface LibraryHandOver {
  handedOver: { name: string; to: string }[];
  deleted: string[];
}

/**
 * Before an account goes: each shared library it owns is handed to the person who has been in it
 * longest (an editor before a viewer), who becomes its owner; a library nobody else is in is
 * deleted with the account, like the personal library. Items the person added to other
 * libraries stay (they are no longer credited to anyone), and so do items in the libraries
 * handed over.
 */
export async function passLibrariesOn(db: DbOrTx, userId: string): Promise<LibraryHandOver> {
  const result: LibraryHandOver = { handedOver: [], deleted: [] };
  for (const { library, next } of await successors(db, userId)) {
    if (!next) {
      result.deleted.push(library.name);
      continue;
    }
    await db
      .delete(contentLibraryMembers)
      .where(
        and(
          eq(contentLibraryMembers.libraryId, library.id),
          eq(contentLibraryMembers.userId, next.userId),
        ),
      );
    await db
      .update(contentLibraries)
      .set({ ownerId: next.userId })
      .where(eq(contentLibraries.id, library.id));
    result.handedOver.push({ name: library.name, to: next.name });
  }
  return result;
}

/** What deleting the account would do to libraries, without doing it (for the warning). */
export async function previewLibraryHandOver(db: DbOrTx, userId: string): Promise<LibraryHandOver> {
  const result: LibraryHandOver = { handedOver: [], deleted: [] };
  for (const { library, next } of await successors(db, userId)) {
    if (next) result.handedOver.push({ name: library.name, to: next.name });
    else result.deleted.push(library.name);
  }
  return result;
}
