import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { and, asc, eq, getTableColumns, isNull, or } from 'drizzle-orm';
import {
  applyProgressions,
  buildSceneIndex,
  chapterLabel,
  describeFieldValue,
  fieldSchemaFor,
  fieldValuesFor,
  hasConditionalBlocks,
  isActiveAt,
  isRevealedByDay,
  isRevealedToReader,
  isSpoilerRevealed,
  placeProgression,
  readerPoint,
  READER_START,
  redactWareLinks,
  resolveConditionalBlocks,
  resolveSpoilerBlocks,
  stripSecretBlocks,
  toStoryPoint,
  withoutFieldKeys,
  wikiHeldBackFieldKeys,
  wikiChapters,
  wikiReaderDay,
  wikiTimelineYears,
  type Progression,
  type SceneIndex,
  type StoryPoint,
  type WikiChapter,
  type WikiDatedEntry,
  type WikiEntry,
  type WikiEntryCard,
  type WikiHome,
  type WikiProgress,
  type WikiSavedProgress,
  type WikiSettings,
  type WikiSettingsInput,
  type WikiTimeline,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import {
  entities,
  entityTypes,
  images,
  progressions,
  readerProgress,
  relationships,
  relationshipTypes,
  wikiPagePasswords,
  worlds,
} from '../../db/schema';
import { env } from '../../env';
import { badRequest, notFound } from '../../errors';
import { getCalendar } from '../calendar/service';
import { listTree } from '../manuscript/service';
import { loadVariableValues } from '../variables/service';
import { isFeaturedNow } from './discover';

/*
 * The reader wiki's server side. Everything a visitor sees is what the "public" audience sees,
 * worked out at the point in the book the visitor says they have reached (packages/shared
 * wiki.ts). Scene ids, chapter contents and anything not public never leave this module.
 */

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

type WorldRow = typeof worlds.$inferSelect;

export async function hashWikiPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function checkWikiPassword(password: string, stored: string): Promise<boolean> {
  const [saltHex, keyHex] = stored.split(':');
  if (!saltHex || !keyHex) return false;
  const expected = Buffer.from(keyHex, 'hex');
  const given = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(given, expected);
}

const PASS_DAYS = 30;

/**
 * A pass for a password-protected wiki, kept in a cookie. It is signed with the server's secret
 * and with the password's hash, so changing the password ends every pass handed out before.
 */
export function signWikiPass(world: WorldRow, now = Date.now()): string {
  const expires = now + PASS_DAYS * 86_400_000;
  return `${expires}.${passSignature(world, expires)}`;
}

function passSignature(world: WorldRow, expires: number): string {
  return createHmac('sha256', env.BETTER_AUTH_SECRET)
    .update(`wiki:${world.id}:${world.wikiPasswordHash ?? ''}:${expires}`)
    .digest('hex');
}

export function wikiPassValid(world: WorldRow, pass: string | undefined, now = Date.now()) {
  if (!pass) return false;
  const [expiresText, signature] = pass.split('.');
  const expires = Number(expiresText);
  if (!signature || !Number.isFinite(expires) || expires < now) return false;
  const expected = Buffer.from(passSignature(world, expires));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export const wikiPassSeconds = PASS_DAYS * 86_400;

/*
 * A password on one page. A reader who gives it gets a pass for that page, kept in one cookie
 * next to the others (`entry.expires.signature`, joined by `~`). Each is signed with the server's
 * secret and the page's current password hash, so changing or removing the password ends every
 * pass for that page, and a pass for one page opens no other.
 */

const PAGE_PASS_JOIN = '~';
const MAX_PAGE_PASSES = 30;

function pagePassSignature(world: WorldRow, entityId: string, hash: string, expires: number) {
  return createHmac('sha256', env.BETTER_AUTH_SECRET)
    .update(`wiki-page:${world.id}:${entityId}:${hash}:${expires}`)
    .digest('hex');
}

export function signPagePass(
  world: WorldRow,
  entityId: string,
  hash: string,
  now = Date.now(),
): string {
  const expires = now + PASS_DAYS * 86_400_000;
  return `${entityId}.${expires}.${pagePassSignature(world, entityId, hash, expires)}`;
}

/** The pages (of those with a password: id to hash) that this cookie holds a good pass for. */
export function unlockedPages(
  world: WorldRow,
  locks: ReadonlyMap<string, string>,
  cookie: string | undefined,
  now = Date.now(),
): Set<string> {
  const open = new Set<string>();
  if (!cookie) return open;
  for (const part of cookie.split(PAGE_PASS_JOIN)) {
    const [entityId, expiresText, signature] = part.split('.');
    const hash = entityId ? locks.get(entityId) : undefined;
    const expires = Number(expiresText);
    if (!entityId || !signature || hash === undefined) continue;
    if (!Number.isFinite(expires) || expires < now) continue;
    const expected = Buffer.from(pagePassSignature(world, entityId, hash, expires));
    const given = Buffer.from(signature);
    if (given.length === expected.length && timingSafeEqual(given, expected)) open.add(entityId);
  }
  return open;
}

/** The cookie value with a fresh pass added (replacing an earlier one for the same page). */
export function addPagePass(cookie: string | undefined, entityId: string, pass: string): string {
  const kept = (cookie ?? '')
    .split(PAGE_PASS_JOIN)
    .filter((part) => part && !part.startsWith(`${entityId}.`));
  return [...kept, pass].slice(-MAX_PAGE_PASSES).join(PAGE_PASS_JOIN);
}

/** The pages of a world that have a password: entry id to hash. */
export async function pageLocks(db: DbOrTx, worldId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ entityId: wikiPagePasswords.entityId, hash: wikiPagePasswords.passwordHash })
    .from(wikiPagePasswords)
    .where(eq(wikiPagePasswords.worldId, worldId));
  return new Map(rows.map((row) => [row.entityId, row.hash]));
}

/* Settings, for the owner and co-GMs. */

function toSettings(world: WorldRow, featured: boolean): WikiSettings {
  return {
    enabled: world.wikiEnabled,
    intro: world.wikiIntro,
    showChapterTitles: world.wikiShowChapterTitles,
    hasPassword: world.wikiPasswordHash !== null,
    // Listing needs an open wiki without a password; anything else reads as "not listed".
    listed: world.wikiListed && world.wikiEnabled && world.wikiPasswordHash === null,
    searchEngines: world.wikiSearchEngines && world.wikiEnabled && world.wikiPasswordHash === null,
    available: env.publicWikis,
    featured,
  };
}

async function worldRow(db: DbOrTx, worldId: string): Promise<WorldRow> {
  const [row] = await db
    .select()
    .from(worlds)
    .where(and(eq(worlds.id, worldId), isNull(worlds.deletedAt)));
  if (!row) throw notFound('World');
  return row;
}

export async function getWikiSettings(db: DbOrTx, worldId: string): Promise<WikiSettings> {
  const world = await worldRow(db, worldId);
  return toSettings(world, await isFeaturedNow(db, world.slug));
}

export async function updateWikiSettings(
  db: DbOrTx,
  worldId: string,
  input: WikiSettingsInput,
): Promise<WikiSettings> {
  const current = await worldRow(db, worldId);
  const password =
    input.password === undefined
      ? {}
      : { wikiPasswordHash: input.password === '' ? null : await hashWikiPassword(input.password) };
  // The discover page is for open wikis anyone can read: closing the wiki or locking it with a
  // password takes the world off the page, and it cannot be put on while either is so.
  const enabled = input.enabled ?? current.wikiEnabled;
  const locked =
    'wikiPasswordHash' in password
      ? password.wikiPasswordHash !== null
      : current.wikiPasswordHash !== null;
  if (input.listed === true && (!enabled || locked)) {
    throw badRequest(
      !enabled
        ? 'Open the wiki before listing it on the discover page'
        : 'A wiki with a password cannot be listed on the discover page',
    );
  }
  if (input.searchEngines === true && (!enabled || locked)) {
    throw badRequest(
      !enabled
        ? 'Open the wiki before letting search engines find it'
        : 'A wiki with a password cannot be found by search engines',
    );
  }
  const listed = !enabled || locked ? false : (input.listed ?? current.wikiListed);
  const searchEngines =
    !enabled || locked ? false : (input.searchEngines ?? current.wikiSearchEngines);
  const [row] = await db
    .update(worlds)
    .set({
      ...(input.enabled === undefined ? {} : { wikiEnabled: input.enabled }),
      ...(input.intro === undefined ? {} : { wikiIntro: input.intro }),
      ...(input.showChapterTitles === undefined
        ? {}
        : { wikiShowChapterTitles: input.showChapterTitles }),
      ...password,
      wikiListed: listed,
      wikiSearchEngines: searchEngines,
    })
    .where(eq(worlds.id, worldId))
    .returning();
  return toSettings(row!, await isFeaturedNow(db, row!.slug));
}

/* Reading. */

/** The world behind a wiki address, or "not found" when it has no wiki (or wikis are off). */
export async function wikiWorld(db: DbOrTx, slug: string): Promise<WorldRow> {
  if (!env.publicWikis) throw notFound('Wiki');
  const [row] = await db
    .select()
    .from(worlds)
    .where(and(eq(worlds.slug, slug), isNull(worlds.deletedAt), eq(worlds.wikiEnabled, true)));
  if (!row) throw notFound('Wiki');
  return row;
}

/** Past every scene and every date: the point of someone who has read it all. */
const THE_END: StoryPoint = { sceneIndex: Number.MAX_SAFE_INTEGER, day: Number.MAX_SAFE_INTEGER };

export interface Book {
  chapters: WikiChapter[];
  scenes: SceneIndex;
  /** Null at the end of the book. */
  reader: ReturnType<typeof readerPoint>;
  point: StoryPoint;
  /**
   * The in-world day the reader has reached (see wikiReaderDay): what entries, blocks and fields
   * that wait for a date are judged by. Null while no scene read so far has a day.
   */
  day: number | null;
  progress: WikiProgress;
}

export async function openBook(db: DbOrTx, worldId: string, progress: WikiProgress): Promise<Book> {
  const nodes = await listTree(db, worldId);
  const scenes = buildSceneIndex(nodes);
  const chapters = wikiChapters(nodes);
  const known =
    progress === READER_START ||
    progress === 'end' ||
    chapters.some((chapter) => chapter.id === progress);
  const safe = known ? progress : READER_START;
  const reader = readerPoint(safe, chapters, scenes);
  return {
    chapters,
    scenes,
    reader,
    point: reader ? toStoryPoint(reader) : THE_END,
    day: wikiReaderDay(reader, scenes),
    progress: safe,
  };
}

type TypeRow = typeof entityTypes.$inferSelect;
type EntityRow = Omit<
  typeof entities.$inferSelect,
  'body' | 'searchText' | 'searchVector' | 'gmSearchText' | 'gmSearchVector'
>;

export interface Shelf {
  types: Map<string, TypeRow>;
  /** Entries the reader may see, each as it stands at their point in the book. */
  entries: Map<string, { row: EntityRow; state: ReturnType<typeof applyProgressions> }>;
  /** Pages with their own password (entry id to hash), whether or not the reader has the pass. */
  locks: Map<string, string>;
}

function toProgression(row: typeof progressions.$inferSelect): Progression {
  return {
    id: row.id,
    entityId: row.entityId,
    title: row.title,
    note: row.note,
    sceneId: row.sceneId,
    day: row.day,
    changes: row.changes,
    visibility: row.visibility,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const {
  body: _body,
  searchText: _searchText,
  searchVector: _searchVector,
  gmSearchText: _gmSearchText,
  gmSearchVector: _gmSearchVector,
  ...shelfColumns
} = getTableColumns(entities);

/** Every public entry the reader has reached, resolved at their point. */
export async function fillShelf(db: DbOrTx, worldId: string, book: Book): Promise<Shelf> {
  const [typeRows, entityRows, progressionRows, locks] = await Promise.all([
    db.select().from(entityTypes).where(eq(entityTypes.worldId, worldId)),
    // Not the article or the search text: the shelf is every public entry, and only the one being
    // read needs its article (wikiEntry fetches it).
    db
      .select(shelfColumns)
      .from(entities)
      .where(
        and(
          eq(entities.worldId, worldId),
          isNull(entities.deletedAt),
          eq(entities.visibility, 'public'),
        ),
      ),
    db
      .select()
      .from(progressions)
      .where(and(eq(progressions.worldId, worldId), eq(progressions.visibility, 'public')))
      .orderBy(asc(progressions.createdAt)),
    pageLocks(db, worldId),
  ]);
  const types = new Map(typeRows.map((type) => [type.id, type]));
  const changes = new Map<string, Progression[]>();
  for (const row of progressionRows) {
    changes.set(row.entityId, [...(changes.get(row.entityId) ?? []), toProgression(row)]);
  }

  const entries: Shelf['entries'] = new Map();
  for (const row of entityRows) {
    if (!isRevealedToReader(row.revealNodeId, book.reader, book.chapters, book.scenes)) continue;
    // An entry that waits for an in-world date is not here until the reader's chapter reaches it.
    if (!isRevealedByDay(row.revealDay, book.day)) continue;
    const type = types.get(row.typeId);
    if (!type) continue;
    // GM-only fields are the author's, and a field that waits for a chapter the reader has not
    // reached is not theirs yet: neither the values nor later changes to them are used, so no
    // page, card, link or picture can carry them.
    const held = new Set(
      wikiHeldBackFieldKeys(type.fieldSchema, book.reader, book.chapters, book.scenes),
    );
    // Fields that wait for a date are open once the reader's date has reached it. GM-only fields
    // stay out, whatever the GM showed to players at the table.
    const visibleValues = (values: Record<string, unknown>) =>
      withoutFieldKeys(
        fieldValuesFor(type.fieldSchema, values, 'public', { today: book.day }),
        held,
      );
    const own = (changes.get(row.id) ?? []).map((item) =>
      item.changes.fields
        ? {
            ...item,
            changes: { ...item.changes, fields: visibleValues(item.changes.fields) },
          }
        : item,
    );
    const state = applyProgressions(
      {
        fields: visibleValues(row.fields),
        summary: row.summary,
        name: row.name,
        aliases: row.aliases,
      },
      own,
      book.point,
      book.scenes,
    );
    entries.set(row.id, { row, state });
  }
  // A ware or possession may link to another entry (an Item, say). A link to one this reader
  // cannot see (private, or held back until a later chapter) is taken off, so its id never leaves.
  for (const entry of entries.values()) {
    const schema = types.get(entry.row.typeId)?.fieldSchema ?? [];
    entry.state.fields = redactWareLinks(schema, entry.state.fields, (id) => entries.has(id));
  }
  return { types, entries, locks };
}

/** The shelf's pages that have a password this reader has not given (their cookie decides). */
export function closedPages(world: WorldRow, shelf: Shelf, pass: string | undefined): Set<string> {
  if (shelf.locks.size === 0) return new Set();
  const open = unlockedPages(world, shelf.locks, pass);
  return new Set([...shelf.locks.keys()].filter((id) => !open.has(id)));
}

/**
 * A card for the lists. A page still locked for this reader keeps its name and type (so links,
 * maps and the timeline still lead somewhere) but not its summary or other names, which are the
 * page's content.
 */
function toCard(
  entry: Shelf['entries'] extends Map<string, infer V> ? V : never,
  type: TypeRow,
  closed = false,
) {
  const card: WikiEntryCard = {
    id: entry.row.id,
    typeKey: type.key,
    name: entry.state.name || entry.row.name,
    aliases: closed ? [] : entry.state.aliases,
    summary: closed ? '' : entry.state.summary,
    locked: closed,
  };
  return card;
}

export async function wikiHome(
  db: DbOrTx,
  world: WorldRow,
  progress: WikiProgress,
  pass?: string,
): Promise<WikiHome> {
  const book = await openBook(db, world.id, progress);
  const shelf = await fillShelf(db, world.id, book);
  const closed = closedPages(world, shelf, pass);
  const cards = [...shelf.entries.values()]
    .map((entry) => toCard(entry, shelf.types.get(entry.row.typeId)!, closed.has(entry.row.id)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const counts = new Map<string, number>();
  for (const card of cards) counts.set(card.typeKey, (counts.get(card.typeKey) ?? 0) + 1);
  const types = [...shelf.types.values()]
    .filter((type) => counts.has(type.key))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    .map((type) => ({
      key: type.key,
      name: type.name,
      icon: type.icon,
      color: type.color,
      count: counts.get(type.key) ?? 0,
    }));
  return {
    world: {
      name: world.name,
      slug: world.slug,
      description: world.description,
      intro: world.wikiIntro,
    },
    chapters: book.chapters.map((chapter) => ({
      id: chapter.id,
      label: chapterLabel(chapter, world.wikiShowChapterTitles),
    })),
    progress: book.progress,
    types,
    entries: cards,
  };
}

export async function wikiEntry(
  db: DbOrTx,
  world: WorldRow,
  entryId: string,
  progress: WikiProgress,
  pass?: string,
): Promise<WikiEntry> {
  const book = await openBook(db, world.id, progress);
  const shelf = await fillShelf(db, world.id, book);
  const entry = shelf.entries.get(entryId);
  // Not public, not reached yet, or not there at all: the same answer for each.
  if (!entry) throw notFound('Entry');
  const type = shelf.types.get(entry.row.typeId)!;
  const closed = closedPages(world, shelf, pass);
  // A page with a password the reader has not given: the name and type, and nothing of the page.
  // The article is not even read from the database.
  if (closed.has(entryId)) {
    return {
      ...toCard(entry, type, true),
      type: { key: type.key, name: type.name, icon: type.icon, color: type.color },
      fields: [],
      body: null,
      links: [],
      images: [],
    };
  }
  // The shelf holds no articles (see fillShelf); this entry is on it, so it is public and reached.
  const [{ body: article = null } = { body: null }] = await db
    .select({ body: entities.body })
    .from(entities)
    .where(eq(entities.id, entry.row.id));

  const fields = fieldSchemaFor(type.fieldSchema, 'public', { today: book.day }).flatMap(
    (definition) => {
      const text = describeFieldValue(entry.state.fields[definition.key]);
      return text ? [{ key: definition.key, label: definition.label, text }] : [];
    },
  );

  // Links, from both sides, to entries the reader can also see, as they stand at this point.
  const linkRows = await db
    .select({
      id: relationships.id,
      sourceId: relationships.sourceId,
      targetId: relationships.targetId,
      typeId: relationships.typeId,
      notes: relationships.notes,
      validFromDay: relationships.validFromDay,
      validToDay: relationships.validToDay,
    })
    .from(relationships)
    .where(
      and(
        eq(relationships.worldId, world.id),
        isNull(relationships.deletedAt),
        or(eq(relationships.sourceId, entryId), eq(relationships.targetId, entryId)),
      ),
    );
  const linkTypes = new Map(
    (await db.select().from(relationshipTypes).where(eq(relationshipTypes.worldId, world.id))).map(
      (linkType) => [linkType.id, linkType],
    ),
  );
  const links: WikiEntry['links'] = [];
  for (const link of linkRows) {
    const outgoing = link.sourceId === entryId;
    const other = shelf.entries.get(outgoing ? link.targetId : link.sourceId);
    if (!other) continue;
    // A change recorded on either entry may have ended or renamed the link by now.
    const change = { ...other.state.links.get(link.id), ...entry.state.links.get(link.id) };
    if (change.ended) continue;
    if (!isActiveAt(link.validFromDay, link.validToDay, book.reader ? book.point : null)) continue;
    const linkType = linkTypes.get(change.typeId ?? link.typeId);
    if (!linkType) continue;
    links.push({
      label: outgoing ? linkType.label : linkType.inverseLabel,
      // A note belongs to the link, so it is left out when the page at the other end is locked.
      notes: closed.has(other.row.id) ? '' : (change.notes ?? link.notes),
      other: { id: other.row.id, name: other.state.name || other.row.name },
    });
  }
  links.sort((a, b) => a.label.localeCompare(b.label) || a.other.name.localeCompare(b.other.name));

  // Pictures tagged to a later scene or date wait until the reader gets there.
  const pictureRows = await db
    .select()
    .from(images)
    .where(
      and(
        eq(images.worldId, world.id),
        eq(images.entityId, entryId),
        eq(images.visibility, 'public'),
      ),
    )
    .orderBy(asc(images.createdAt));
  const pictures = pictureRows
    .filter(
      (image) =>
        (image.sceneId === null && image.day === null) ||
        placeProgression(image, book.point, book.scenes) === 'applied',
    )
    .sort((a, b) => Number(b.isPortrait) - Number(a.isPortrait))
    .map((image) => ({
      id: image.id,
      caption: image.caption,
      width: image.width,
      height: image.height,
      isPortrait: image.isPortrait,
    }));

  return {
    ...toCard(entry, type),
    type: { key: type.key, name: type.name, icon: type.icon, color: type.color },
    fields,
    // Secret blocks go for everyone; a spoiler block stays only if the reader has reached its
    // chapter (or the date it waits for), and then only its content is sent, never the node or the chapter it waited for.
    // Conditional blocks are judged by the world's variables: a false one is gone, a true one is
    // unwrapped, so neither the condition nor a hidden branch reaches the page.
    body: resolveSpoilerBlocks(
      resolveConditionalBlocks(
        stripSecretBlocks(article),
        hasConditionalBlocks(article) ? await loadVariableValues(db, world.id) : null,
      ),
      (chapterId, revealDay) =>
        revealDay === null
          ? isSpoilerRevealed(chapterId, book.reader, book.chapters, book.scenes)
          : isRevealedByDay(revealDay, book.day),
    ),
    links,
    images: pictures,
  };
}

/**
 * The dated public entries as of the reader's chapter. An entry that is private or held back is
 * not on the shelf, so it is not here; names are as they stood at that point. The cut-off by date
 * is in `wikiTimelineYears`.
 */
export async function wikiTimeline(
  db: DbOrTx,
  world: WorldRow,
  progress: WikiProgress,
  pass?: string,
): Promise<WikiTimeline> {
  const book = await openBook(db, world.id, progress);
  const [shelf, calendar] = await Promise.all([
    fillShelf(db, world.id, book),
    getCalendar(db, world.id),
  ]);
  const closed = closedPages(world, shelf, pass);
  const dated: WikiDatedEntry[] = [];
  const typesUsed = new Set<string>();
  for (const { row, state } of shelf.entries.values()) {
    const type = shelf.types.get(row.typeId);
    if (!type || (row.startDay === null && row.endDay === null)) continue;
    dated.push({
      id: row.id,
      typeKey: type.key,
      name: state.name || row.name,
      summary: closed.has(row.id) ? '' : state.summary,
      startDay: row.startDay,
      endDay: row.endDay,
    });
  }
  const years = wikiTimelineYears(calendar.definition, dated, book.reader);
  for (const year of years) for (const event of year.events) typesUsed.add(event.typeKey);
  return {
    world: { name: world.name, slug: world.slug },
    progress: book.progress,
    types: [...shelf.types.values()]
      .filter((type) => typesUsed.has(type.key))
      .map((type) => ({ key: type.key, name: type.name, icon: type.icon, color: type.color })),
    years,
  };
}

/** Proves a picture is public and belongs to this world's wiki before its file is sent. */
export async function wikiImageWorld(
  db: DbOrTx,
  world: WorldRow,
  imageId: string,
  pass?: string,
): Promise<void> {
  const [row] = await db
    .select({ id: images.id, entityId: entities.id })
    .from(images)
    .innerJoin(entities, eq(entities.id, images.entityId))
    .where(
      and(
        eq(images.id, imageId),
        eq(images.worldId, world.id),
        eq(images.visibility, 'public'),
        eq(entities.visibility, 'public'),
        isNull(entities.deletedAt),
      ),
    );
  if (!row) throw notFound('Image');
  // A picture on a page with a password is the page's content: not without the pass.
  const [lock] = await db
    .select({ hash: wikiPagePasswords.passwordHash })
    .from(wikiPagePasswords)
    .where(eq(wikiPagePasswords.entityId, row.entityId));
  if (lock && !unlockedPages(world, new Map([[row.entityId, lock.hash]]), pass).has(row.entityId)) {
    throw notFound('Image');
  }
}

/* A signed-in reader's saved place. Private to them: every query here is keyed by their own id. */

/** What is saved for this person in this wiki; nothing for someone who is not signed in. */
export async function getSavedProgress(
  db: DbOrTx,
  world: WorldRow,
  userId: string | null,
): Promise<WikiSavedProgress> {
  if (!userId) return { signedIn: false, chapter: null };
  const [row] = await db
    .select({ chapter: readerProgress.chapter })
    .from(readerProgress)
    .where(and(eq(readerProgress.userId, userId), eq(readerProgress.worldId, world.id)));
  return { signedIn: true, chapter: row ? (row.chapter as WikiProgress) : null };
}

/**
 * Saves the place the reader chose, forward or back. Only a chapter of this book (or the start
 * or the end) is kept, so nothing odd is stored. Nothing here is ever called on its own: the
 * place only changes when the reader picks one.
 */
export async function saveProgress(
  db: DbOrTx,
  world: WorldRow,
  userId: string,
  chapter: WikiProgress,
): Promise<WikiSavedProgress> {
  const book = await openBook(db, world.id, chapter);
  if (book.progress !== chapter) throw badRequest('That chapter is not in this book');
  await db
    .insert(readerProgress)
    .values({ userId, worldId: world.id, chapter })
    .onConflictDoUpdate({
      target: [readerProgress.userId, readerProgress.worldId],
      set: { chapter, updatedAt: new Date() },
    });
  return { signedIn: true, chapter };
}
