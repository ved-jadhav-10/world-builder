/*
 * A big, made-up world for testing how the app copes at size (Milestone 92).
 *
 *   pnpm --filter @atlas/api seed:scale                     make it (a few minutes)
 *   pnpm --filter @atlas/api seed:scale -- --delete         remove it again
 *
 * What it makes, at the default size (--scale 1):
 *   about 10,000 entries of the built-in types plus three custom ones, with fields, tags,
 *   summaries and articles (a fifth with a GM-only secret block, names of other entries woven in),
 *   20,000 relationships (with a few hubs of several hundred and some family trees),
 *   a manuscript of 3 books, 500 chapters and 2,000 scenes of about 1,000 words,
 *   50 small maps (nested, three of them fogged) with 5,000 pins plus labels, paths, regions and
 *   journeys (one map holds 1,500 pins), dated entries and scenes for the timeline, three plot
 *   boards, about 2,000 comments in threads, handouts, roll tables and boards,
 *   and a player and a reader who are members of the world.
 *
 * Options (after `--`):
 *   --owner <email>    who owns the world (default scale-gm@atlas.local; made if missing)
 *   --password <pw>    password for accounts it creates (default scale-password)
 *   --name <text>      the world's name (default "Scale test world")
 *   --seed <number>    the seed; the same seed writes the same words and links (default 92)
 *   --scale <factor>   0.05 makes a twentieth of everything, to try the script quickly
 *   --delete           delete the world(s) of that name that this owner has, and the accounts
 *                      the script made (scale-player@ and scale-reader@) if they have nothing else
 *
 * It reads DATABASE_URL like the rest of the API, so point it at a throwaway database
 * (DATABASE_URL=postgres://atlas:atlas@localhost:5432/atlas_scale) or at the dev one with a
 * fresh owner. Map pictures and tiles go to STORAGE_DIR; deleting the world removes them.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import {
  boardDocSchema,
  buildMentionMatcher,
  countMentions,
  countWords,
  dateToDay,
  DEFAULT_CALENDAR,
  deriveGmSearchText,
  deriveSearchText,
  gmOnlyFieldKeys,
  mapCreateSchema,
  parseFieldValues,
  richTextBlocks,
  seeded,
  type FieldDefinition,
  type MapPoint,
  type Visibility,
  worldCreateSchema,
} from '@atlas/shared';
import { auth } from '../auth';
import { removeWorldMapFiles } from '../modules/atlas/files';
import { createMap } from '../modules/atlas/service';
import { tilingIdle } from '../modules/atlas/tiling';
import { createEntityType, listEntityTypes } from '../modules/entity-types/service';
import { listRelationshipTypes } from '../modules/relationships/service';
import { createWorld } from '../modules/worlds/service';
import { uploadsDir } from '../lib/storage';
import sharp from '../lib/sharp';
import { db, sql } from './client';
import { makeText, type TextMaker } from './scale-text';
import {
  comments,
  entities,
  entityTags,
  handouts,
  manuscriptNodes,
  mapFeatures,
  mapLayers,
  maps,
  plotBeats,
  plotBoards,
  plotCards,
  plotThreads,
  progressions,
  relationships,
  rollTableRows,
  rollTables,
  sceneMentions,
  tags,
  boards,
  user,
  worldMembers,
  worlds,
} from './schema';

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const OWNER_EMAIL = option('owner') ?? 'scale-gm@atlas.local';
const PASSWORD = option('password') ?? 'scale-password';
const WORLD_NAME = option('name') ?? 'Scale test world';
const SEED = Number(option('seed') ?? 92);
const SCALE = Number(option('scale') ?? 1);
const GUESTS = [
  { email: 'scale-player@atlas.local', name: 'Scale Player', role: 'player' },
  { email: 'scale-reader@atlas.local', name: 'Scale Reader', role: 'reader' },
] as const;

/** How many of something, at the chosen scale, never fewer than `least`. */
const count = (base: number, least = 1) => Math.max(least, Math.round(base * SCALE));

const started = Date.now();
const log = (message: string) =>
  console.info(`[${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s] ${message}`);

/** Inserts rows a batch at a time, so no statement grows too large. */
async function insertBatches<T extends object>(
  insert: (rows: T[]) => PromiseLike<unknown>,
  rows: T[],
  size = 500,
) {
  for (let at = 0; at < rows.length; at += size) await insert(rows.slice(at, at + size));
}

const day = (year: number, month: number, dayOfMonth: number) =>
  dateToDay(DEFAULT_CALENDAR, { year, month, day: dayOfMonth });

async function findOrCreateUser(email: string, name: string): Promise<string> {
  const [existing] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
  if (existing) return existing.id;
  const { user: created } = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name },
  });
  return created.id;
}

async function deleteScaleWorlds() {
  const [owner] = await db.select({ id: user.id }).from(user).where(eq(user.email, OWNER_EMAIL));
  if (!owner) {
    console.info(`No account for ${OWNER_EMAIL}; nothing to delete.`);
    return;
  }
  const found = await db
    .select({ id: worlds.id })
    .from(worlds)
    .where(and(eq(worlds.ownerId, owner.id), eq(worlds.name, WORLD_NAME)));
  for (const world of found) {
    // Entries, scenes, maps and everything else in the world go with it (cascading deletes).
    await db.delete(worlds).where(eq(worlds.id, world.id));
    await removeWorldMapFiles(world.id);
  }
  console.info(`Deleted ${found.length} world(s) named "${WORLD_NAME}".`);
  // The accounts this script makes by default go too, if they are in no other world.
  for (const email of [OWNER_EMAIL, ...GUESTS.map((g) => g.email)]) {
    if (email !== 'scale-gm@atlas.local' && !GUESTS.some((g) => g.email === email)) continue;
    const [account] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
    if (!account) continue;
    const [stillInWorld] = await db
      .select({ id: worldMembers.worldId })
      .from(worldMembers)
      .where(eq(worldMembers.userId, account.id))
      .limit(1);
    if (!stillInWorld) await db.delete(user).where(eq(user.id, account.id));
  }
}

/** A made-up picture for a map: sea, a few islands and a grid, small so tiling is quick. */
async function drawMapPicture(text: TextMaker, index: number, width: number, height: number) {
  const blobs = Array.from({ length: text.between(6, 14) }, () => {
    const cx = text.between(0, width);
    const cy = text.between(0, height);
    const rx = text.between(width / 20, width / 5);
    const ry = text.between(height / 20, height / 5);
    const green = text.between(110, 170);
    return `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="rgb(${green - 40},${green},${green - 60})"/>`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="rgb(${40 + (index % 5) * 6},${80 + (index % 7) * 4},${110 + (index % 3) * 10})"/>
    ${blobs.join('')}
    <text x="24" y="48" font-size="32" fill="white" opacity="0.7">Map ${index + 1}</text>
  </svg>`;
  const directory = uploadsDir();
  await mkdir(directory, { recursive: true });
  const path = join(directory, randomUUID());
  await sharp(Buffer.from(svg)).png().toFile(path);
  return path;
}

async function main() {
  if (args.includes('--delete')) {
    await deleteScaleWorlds();
    return;
  }

  const rand = seeded(SEED);
  const text = makeText(rand);
  const { pick, chance, between } = text;

  const ownerId = await findOrCreateUser(OWNER_EMAIL, 'Scale GM');
  const [already] = await db
    .select({ id: worlds.id })
    .from(worlds)
    .where(and(eq(worlds.ownerId, ownerId), eq(worlds.name, WORLD_NAME)));
  if (already) {
    throw new Error(
      `${OWNER_EMAIL} already has a world named "${WORLD_NAME}". Run with --delete first, or give it another --name.`,
    );
  }
  const world = await createWorld(
    db,
    ownerId,
    worldCreateSchema.parse({
      name: WORLD_NAME,
      description: 'Ten thousand entries, five hundred chapters and fifty maps, all made up.',
    }),
  );
  const worldId = world.id;
  log(`World ${worldId} created (owner ${OWNER_EMAIL}).`);

  const playerIds: string[] = [];
  for (const guest of GUESTS) {
    const id = await findOrCreateUser(guest.email, guest.name);
    await db
      .insert(worldMembers)
      .values({ worldId, userId: id, role: guest.role })
      .onConflictDoNothing();
    if (guest.role === 'player') playerIds.push(id);
  }
  await db
    .update(worlds)
    .set({
      wikiEnabled: true,
      wikiIntro: 'A very large made-up world, for testing speed.',
    })
    .where(eq(worlds.id, worldId));

  /* ---- Types ---- */
  const customTypes: {
    name: string;
    icon: string;
    fieldSchema: FieldDefinition[];
  }[] = [
    {
      name: 'Spell',
      icon: 'sparkles',
      fieldSchema: [
        {
          key: 'school',
          label: 'School',
          type: 'select',
          options: ['Tide', 'Ash', 'Glass', 'Thread'],
        },
        { key: 'cost', label: 'Cost', type: 'text' },
        { key: 'effect', label: 'Effect', type: 'long_text' },
      ],
    },
    {
      name: 'Ship',
      icon: 'sailboat',
      fieldSchema: [
        { key: 'class', label: 'Class', type: 'text' },
        { key: 'crew', label: 'Crew', type: 'number' },
        { key: 'history', label: 'History', type: 'long_text' },
      ],
    },
    {
      name: 'Rumour',
      icon: 'message-circle',
      fieldSchema: [
        { key: 'heard_in', label: 'Heard in', type: 'text' },
        { key: 'truth', label: 'The truth', type: 'long_text', gmOnly: true },
      ],
    },
  ];
  for (const type of customTypes) {
    await createEntityType(db, worldId, {
      name: type.name,
      icon: type.icon,
      color: '#8a6a3a',
      fieldSchema: type.fieldSchema,
    } as Parameters<typeof createEntityType>[2]);
  }
  const types = await listEntityTypes(db, worldId);
  const typeByKey = new Map(types.map((t) => [t.key, t]));
  const relTypes = new Map((await listRelationshipTypes(db, worldId)).map((t) => [t.key, t.id]));

  /* ---- Entries ---- */
  // The mix of types, as shares of the whole.
  const MIX: [string, number][] = [
    ['character', 22],
    ['location', 22],
    ['faction', 6],
    ['item', 10],
    ['species', 3],
    ['culture', 3],
    ['event', 8],
    ['quest', 4],
    ['lore_article', 8],
    ['religion', 2],
    ['language', 1],
    ['system', 1],
    ['glossary_term', 4],
    ['spell', 2],
    ['ship', 2],
    ['rumour', 2],
  ];
  const TOTAL_ENTRIES = count(10_000, 40);
  const wheel = MIX.flatMap(([key, share]) => Array<string>(share).fill(key));
  const DAY_RANGE = 400 * 360;
  const now = Date.now();
  const longAgo = () => new Date(now - between(0, 90 * 24 * 3600) * 1000);

  const fieldValues = (fieldSchema: readonly FieldDefinition[]) => {
    const values: Record<string, unknown> = {};
    for (const field of fieldSchema) {
      if (chance(0.25)) continue;
      switch (field.type) {
        case 'text':
          values[field.key] = text.cap(`${text.word()} ${text.word()}`);
          break;
        case 'long_text':
          values[field.key] = text.paragraph(between(1, 3));
          break;
        case 'number':
          values[field.key] = between(1, 500);
          break;
        case 'select':
          values[field.key] = pick(field.options ?? ['']);
          break;
        case 'multi_select':
          values[field.key] = [pick(field.options ?? [''])];
          break;
        default:
          break;
      }
    }
    return values;
  };

  interface Planned {
    id: string;
    typeKey: string;
    name: string;
    visibility: Visibility;
  }
  const planned: Planned[] = [];
  const allNames: string[] = [];
  for (let i = 0; i < TOTAL_ENTRIES; i++) {
    const typeKey = wheel[rand(wheel.length)]!;
    const name = text.nameFor(typeKey);
    const roll = rand(100);
    planned.push({
      id: randomUUID(),
      typeKey,
      name,
      visibility: roll < 40 ? 'public' : roll < 65 ? 'player' : 'gm',
    });
    allNames.push(name);
  }
  // Sample of names that article text points at; kept short so mentions stay believable.
  const mentionable = planned.filter((p) =>
    ['character', 'location', 'faction'].includes(p.typeKey),
  );
  const namesFor = () => Array.from({ length: between(2, 6) }, () => pick(mentionable).name);

  const entityRows: (typeof entities.$inferInsert)[] = [];
  const aliasOf = new Map<string, string[]>();
  for (const p of planned) {
    const type = typeByKey.get(p.typeKey)!;
    const fields = parseFieldValues(type.fieldSchema, fieldValues(type.fieldSchema));
    const aliases = p.typeKey === 'character' && chance(0.4) ? [text.alias()] : ([] as string[]);
    aliasOf.set(p.id, aliases);
    const length = text.articleLength();
    const body =
      length === 0
        ? null
        : text.article(length, namesFor(), { secret: chance(0.2), headings: length > 300 });
    const summary = chance(0.85) ? text.paragraph(between(1, 2)) : '';
    // Dates for the timelines: events always, people and places and groups often.
    const dated =
      p.typeKey === 'event' ||
      (['character', 'faction', 'location'].includes(p.typeKey) && chance(0.2));
    const startDay = dated ? between(0, DAY_RANGE) : null;
    const endDay = dated && chance(0.5) ? startDay! + between(1, 3000) : null;
    const created = longAgo();
    entityRows.push({
      id: p.id,
      worldId,
      typeId: type.id,
      name: p.name,
      aliases,
      summary,
      fields,
      body,
      searchText: deriveSearchText(
        { name: p.name, aliases, summary, body, fields },
        gmOnlyFieldKeys(type.fieldSchema),
      ),
      gmSearchText: deriveGmSearchText({ body, fields }, gmOnlyFieldKeys(type.fieldSchema)),
      visibility: p.visibility,
      startDay,
      endDay,
      createdBy: ownerId,
      createdAt: created,
      updatedAt: new Date(created.getTime() + between(0, 30 * 24 * 3600) * 1000),
    });
  }
  await insertBatches((rows) => db.insert(entities).values(rows), entityRows, 300);
  log(`${entityRows.length} entries inserted.`);

  const idsOfType = (key: string) => planned.filter((p) => p.typeKey === key).map((p) => p.id);
  const characters = idsOfType('character');
  const locations = idsOfType('location');
  const factions = idsOfType('faction');
  const items = idsOfType('item');
  const speciesIds = idsOfType('species');
  const cultures = idsOfType('culture');
  const events = idsOfType('event');
  const quests = idsOfType('quest');

  /* ---- Tags ---- */
  const tagRows = Array.from({ length: count(80, 8) }, (_, i) => ({
    id: randomUUID(),
    worldId,
    name: `${text.cap(text.word())} ${i + 1}`,
    color: `#${(0x400000 + rand(0xb0ffff)).toString(16).padStart(6, '0')}`,
  }));
  await db.insert(tags).values(tagRows);
  const tagLinks: { entityId: string; tagId: string }[] = [];
  for (const p of planned) {
    if (!chance(0.55)) continue;
    const chosen = new Set<string>();
    for (let n = between(1, 3); n > 0; n--) chosen.add(pick(tagRows).id);
    for (const tagId of chosen) tagLinks.push({ entityId: p.id, tagId });
  }
  await insertBatches((rows) => db.insert(entityTags).values(rows), tagLinks, 2000);
  log(`${tagRows.length} tags, ${tagLinks.length} tag links.`);

  /* ---- Relationships ---- */
  const TOTAL_LINKS = count(20_000, 20);
  const seen = new Set<string>();
  const linkRows: (typeof relationships.$inferInsert)[] = [];
  const addLink = (sourceId: string, key: string, targetId: string) => {
    if (sourceId === targetId) return;
    const typeId = relTypes.get(key);
    const mark = `${sourceId}|${key}|${targetId}`;
    if (!typeId || seen.has(mark)) return;
    seen.add(mark);
    linkRows.push({
      worldId,
      sourceId,
      targetId,
      typeId,
      notes: chance(0.2) ? text.sentence() : '',
      ...(chance(0.05) ? { validFromDay: between(0, DAY_RANGE / 2) } : {}),
    });
  };
  const pickFrom = (ids: string[]) => ids[rand(ids.length)]!;
  // Hubs: a few entries tied to hundreds of others, like a capital city or a great house.
  const hubs = [...locations.slice(0, 2), ...factions.slice(0, 1), ...characters.slice(0, 1)];
  for (const hub of hubs) {
    const fanOut = Math.min(count(500, 10), characters.length);
    for (let i = 0; i < fanOut; i++) {
      const other = pickFrom(characters);
      if (locations.includes(hub)) addLink(other, 'located_in', hub);
      else if (factions.includes(hub)) addLink(other, 'member_of', hub);
      else addLink(hub, pick(['ally_of', 'enemy_of']), other);
    }
  }
  // Family trees: generations of parents, children, siblings and spouses.
  const familyCount = Math.min(Math.floor(characters.length / 12), count(250, 2));
  for (let f = 0; f < familyCount; f++) {
    const founders = [pickFrom(characters), pickFrom(characters)];
    addLink(founders[0]!, 'spouse_of', founders[1]!);
    let generation = founders;
    for (let g = 0; g < 3; g++) {
      const kids = Array.from({ length: between(2, 4) }, () => pickFrom(characters));
      for (const kid of kids) for (const parent of generation) addLink(parent, 'parent_of', kid);
      for (let k = 1; k < kids.length; k++) addLink(kids[0]!, 'sibling_of', kids[k]!);
      generation = [kids[0]!, pickFrom(characters)];
      addLink(generation[0]!, 'spouse_of', generation[1]!);
    }
  }
  // The rest, shaped like a world: people in places and groups, things owned, events attended.
  while (linkRows.length < TOTAL_LINKS) {
    const roll = rand(100);
    if (roll < 22) addLink(pickFrom(characters), 'located_in', pickFrom(locations));
    else if (roll < 34) addLink(pickFrom(locations), 'located_in', pickFrom(locations));
    else if (roll < 46) addLink(pickFrom(characters), 'member_of', pickFrom(factions));
    else if (roll < 54) addLink(pickFrom(characters), 'owns', pickFrom(items));
    else if (roll < 60) addLink(pickFrom(characters), 'of_species', pickFrom(speciesIds));
    else if (roll < 66) addLink(pickFrom(characters), 'of_culture', pickFrom(cultures));
    else if (roll < 76) addLink(pickFrom(characters), 'took_part_in', pickFrom(events));
    else if (roll < 80) addLink(pickFrom(quests), 'given_by', pickFrom(characters));
    else if (roll < 88)
      addLink(
        pickFrom(planned.map((p) => p.id)),
        pick(['ally_of', 'enemy_of']),
        pickFrom(factions),
      );
    else
      addLink(
        pickFrom(characters),
        pick(['ally_of', 'enemy_of', 'sibling_of']),
        pickFrom(characters),
      );
  }
  await insertBatches((rows) => db.insert(relationships).values(rows), linkRows, 1000);
  log(`${linkRows.length} relationships.`);

  /* ---- Manuscript ---- */
  const BOOKS = 3;
  const PARTS = 4;
  const CHAPTERS = count(500, 3);
  const SCENES_PER_CHAPTER = 4;
  const nodeRows: (typeof manuscriptNodes.$inferInsert)[] = [];
  const sceneIds: string[] = [];
  const chapterIds: string[] = [];
  const nodeBase = { worldId } as const;
  const perPart = Math.ceil(CHAPTERS / (BOOKS * PARTS));
  let chapterNumber = 0;
  let sceneDay = day(300, 0, 1);
  for (let b = 0; b < BOOKS && chapterNumber < CHAPTERS; b++) {
    const bookId = randomUUID();
    nodeRows.push({
      ...nodeBase,
      id: bookId,
      kind: 'book',
      title: `Book ${b + 1}: ${text.title()}`,
      sortOrder: b,
    });
    for (let p = 0; p < PARTS && chapterNumber < CHAPTERS; p++) {
      const partId = randomUUID();
      nodeRows.push({
        ...nodeBase,
        id: partId,
        kind: 'part',
        parentId: bookId,
        title: `Part ${p + 1}`,
        sortOrder: p,
      });
      for (let c = 0; c < perPart && chapterNumber < CHAPTERS; c++, chapterNumber++) {
        const chapterId = randomUUID();
        chapterIds.push(chapterId);
        nodeRows.push({
          ...nodeBase,
          id: chapterId,
          kind: 'chapter',
          parentId: partId,
          title: `Chapter ${chapterNumber + 1}: ${text.title()}`,
          summary: chance(0.5) ? text.sentence() : '',
          sortOrder: c,
        });
        for (let s = 0; s < SCENES_PER_CHAPTER; s++) {
          const length = between(850, 1200);
          const body = text.article(length, [
            ...Array.from({ length: between(4, 10) }, () => pick(mentionable).name),
          ]);
          const plainText = richTextBlocks(body).join('\n');
          const id = randomUUID();
          sceneIds.push(id);
          sceneDay += between(0, 3);
          nodeRows.push({
            ...nodeBase,
            id,
            kind: 'scene',
            parentId: chapterId,
            title: text.title(),
            summary: chance(0.6) ? text.sentence() : '',
            sortOrder: s,
            body,
            plainText,
            wordCount: countWords(plainText),
            povId: chance(0.8) ? pickFrom(characters) : null,
            locationId: chance(0.8) ? pickFrom(locations) : null,
            inWorldDay: sceneDay,
          });
        }
      }
    }
  }
  await insertBatches((rows) => db.insert(manuscriptNodes).values(rows), nodeRows, 60);
  log(
    `${nodeRows.length} manuscript nodes (${chapterIds.length} chapters, ${sceneIds.length} scenes).`,
  );

  // Who each scene mentions, found the way the app finds it (see manuscript/mentions.ts).
  const matcher = buildMentionMatcher(
    entityRows.map((e) => ({ id: e.id!, name: e.name, aliases: e.aliases ?? [] })),
  );
  const mentionRows: (typeof sceneMentions.$inferInsert)[] = [];
  for (const node of nodeRows) {
    if (node.kind !== 'scene') continue;
    for (const [entityId, n] of countMentions(matcher, (node.plainText ?? '').split('\n'))) {
      mentionRows.push({ sceneId: node.id!, entityId, count: n });
    }
  }
  await insertBatches((rows) => db.insert(sceneMentions).values(rows), mentionRows, 3000);
  log(`${mentionRows.length} scene mentions.`);

  // A few entries held back until a late chapter, for the reader wiki.
  const lateChapter = chapterIds[Math.floor(chapterIds.length * 0.8)]!;
  await db
    .update(entities)
    .set({ revealNodeId: lateChapter })
    .where(
      inArray(
        entities.id,
        planned.filter((p) => p.visibility === 'public' && chance(0.01)).map((p) => p.id),
      ),
    );

  /* ---- Changes over time ---- */
  const progressionRows = Array.from({ length: count(600, 3) }, () => ({
    worldId,
    entityId: pickFrom(characters),
    title: text.title(),
    note: chance(0.3) ? text.sentence() : '',
    day: between(0, DAY_RANGE),
    changes: { summary: text.sentence() },
    visibility: pick<Visibility>(['gm', 'player', 'public']),
  }));
  await insertBatches((rows) => db.insert(progressions).values(rows), progressionRows);
  log(`${progressionRows.length} changes by date.`);

  /* ---- Maps ---- */
  const MAPS = count(50, 2);
  const TOTAL_PINS = count(5_000, 20);
  const mapIds: string[] = [];
  const mapVisibility: Visibility[] = [];
  for (let m = 0; m < MAPS; m++) {
    const width = between(900, 1400);
    const height = between(700, 1000);
    const path = await drawMapPicture(text, m, width, height);
    const visibility: Visibility = m % 5 === 0 ? 'gm' : m % 5 === 1 ? 'player' : 'public';
    try {
      const map = await createMap(
        db,
        worldId,
        mapCreateSchema.parse({
          name: `${text.cap(text.word())} ${text.cap(pick(['coast', 'reach', 'marches', 'vale', 'isles']))}`,
          description: text.sentence(),
          entityId: m < locations.length ? locations[m]! : undefined,
          parentId: m >= 5 ? mapIds[rand(Math.min(m, 10))] : undefined,
          visibility,
        }),
        { path, width, height },
        { error: (details, message) => console.error(message, details) },
      );
      mapIds.push(map.id);
      mapVisibility.push(visibility);
    } finally {
      await rm(path, { force: true });
    }
  }
  log(`${mapIds.length} maps created (tiling in the background).`);

  // Three maps have fog of war; the rest do not.
  const fogged = mapIds.slice(2, 5);
  await db.update(maps).set({ fogEnabled: true }).where(inArray(maps.id, fogged));
  const layerRows = mapIds.slice(0, 8).flatMap((mapId) =>
    ['Politics', 'Trade routes', 'Secrets'].map((name, i) => ({
      id: randomUUID(),
      worldId,
      mapId,
      name,
      sortOrder: i,
    })),
  );
  await db.insert(mapLayers).values(layerRows);

  const point = (centres: MapPoint[]): MapPoint => {
    const [cx, cy] = pick(centres);
    const spread = () => (rand(1000) + rand(1000) + rand(1000)) / 3000 - 0.5;
    const clamp = (n: number) => Math.min(0.99, Math.max(0.01, n));
    return [clamp(cx + spread() * 0.4), clamp(cy + spread() * 0.4)];
  };
  const featureRows: (typeof mapFeatures.$inferInsert)[] = [];
  const pinBudget: number[] = mapIds.map((_, m) =>
    m === 0 ? Math.round(TOTAL_PINS * 0.3) : m === 1 ? Math.round(TOTAL_PINS * 0.16) : 0,
  );
  const rest = TOTAL_PINS - pinBudget[0]! - pinBudget[1]!;
  const restMaps = Math.max(1, mapIds.length - 2);
  for (let m = 2; m < mapIds.length; m++) pinBudget[m] = Math.round(rest / restMaps);
  const featureVisibility = () => {
    const roll = rand(100);
    return roll < 45 ? 'public' : roll < 70 ? 'player' : 'gm';
  };
  mapIds.forEach((mapId, m) => {
    const centres: MapPoint[] = Array.from({ length: between(5, 12) }, () => [
      0.1 + rand(800) / 1000,
      0.1 + rand(800) / 1000,
    ]);
    const base = { worldId, mapId } as const;
    for (let i = 0; i < pinBudget[m]!; i++) {
      const linked = chance(0.7);
      const entityId = linked ? pickFrom(chance(0.7) ? locations : characters) : null;
      featureRows.push({
        ...base,
        kind: 'pin',
        points: [point(centres)],
        label: linked ? '' : text.cap(`${text.word()} ${text.word()}`),
        notes: chance(0.2) ? text.sentence() : '',
        gmNotes: chance(0.1) ? text.sentence() : '',
        entityId,
        size: pick(['sm', 'md', 'md', 'lg'] as const),
        minZoom: chance(0.3) ? between(1, 3) : 0,
        layerId: m < 8 && chance(0.3) ? pick(layerRows.filter((l) => l.mapId === mapId)).id : null,
        visibility: featureVisibility(),
      });
    }
    const extras = Math.max(2, Math.round(pinBudget[m]! / 10));
    for (let i = 0; i < extras; i++) {
      featureRows.push({
        ...base,
        kind: 'label',
        points: [point(centres)],
        label: text.cap(text.word()),
        visibility: featureVisibility(),
      });
      featureRows.push({
        ...base,
        kind: 'path',
        points: Array.from({ length: between(3, 8) }, () => point(centres)),
        label: `The ${text.cap(text.word())} road`,
        lineStyle: pick(['solid', 'dashed'] as const),
        visibility: featureVisibility(),
      });
      if (chance(0.5)) {
        featureRows.push({
          ...base,
          kind: 'region',
          points: Array.from({ length: between(4, 9) }, () => point(centres)),
          label: text.cap(`${text.word()} lands`),
          visibility: featureVisibility(),
        });
      }
      if (chance(0.2)) {
        const stops = between(3, 6);
        featureRows.push({
          ...base,
          kind: 'journey',
          points: Array.from({ length: stops }, () => point(centres)),
          pointDays: Array.from({ length: stops }, (_, s) => day(310, s, 1)),
          label: `${text.cap(text.word())} voyage`,
          visibility: 'player',
        });
      }
    }
    if (fogged.includes(mapId)) {
      // The areas the GM has uncovered so far: players see only what is inside them.
      for (let i = 0; i < 4; i++) {
        const [cx, cy] = pick(centres);
        featureRows.push({
          ...base,
          kind: 'reveal',
          points: [
            [Math.max(0, cx - 0.12), Math.max(0, cy - 0.12)],
            [Math.min(1, cx + 0.12), Math.max(0, cy - 0.12)],
            [Math.min(1, cx + 0.12), Math.min(1, cy + 0.12)],
            [Math.max(0, cx - 0.12), Math.min(1, cy + 0.12)],
          ],
          visibility: 'gm',
        });
      }
    }
  });
  await insertBatches((rows) => db.insert(mapFeatures).values(rows), featureRows, 400);
  const pins = featureRows.filter((f) => f.kind === 'pin').length;
  log(`${featureRows.length} map features (${pins} pins).`);

  /* ---- Plot boards: the story's own timelines ---- */
  for (let b = 0; b < 3; b++) {
    const boardId = randomUUID();
    await db.insert(plotBoards).values({ id: boardId, worldId, name: `Plot board ${b + 1}` });
    const beats = Array.from({ length: 12 }, (_, i) => ({
      id: randomUUID(),
      boardId,
      title: `Beat ${i + 1}`,
      sortOrder: i,
    }));
    const threads = Array.from({ length: 6 }, (_, i) => ({
      id: randomUUID(),
      boardId,
      name: `Storyline ${i + 1}`,
      color: pick(['#b3361f', '#2f5d62', '#c98b3a', '#6b4e9b', '#3c7a3c', '#8a6a3a']),
      sortOrder: i,
    }));
    await db.insert(plotBeats).values(beats);
    await db.insert(plotThreads).values(threads);
    const order = new Map<string, number>();
    const cards = Array.from({ length: count(60, 4) }, () => {
      const beat = pick(beats);
      const thread = pick(threads);
      const key = `${beat.id}${thread.id}`;
      const sortOrder = order.get(key) ?? 0;
      order.set(key, sortOrder + 1);
      return {
        boardId,
        beatId: beat.id,
        threadId: thread.id,
        title: text.title(),
        text: text.sentence(),
        sceneId: chance(0.5) ? pickFrom(sceneIds) : null,
        sortOrder,
      };
    });
    await db.insert(plotCards).values(cards);
  }
  log('3 plot boards.');

  /* ---- Comments ---- */
  const commentTotal = count(2_000, 10);
  const authors = [ownerId, ...playerIds];
  const visibleToPlayers = planned.filter((p) => p.visibility !== 'gm');
  const roots: (typeof comments.$inferInsert)[] = [];
  for (let i = 0; i < Math.round(commentTotal * 0.75); i++) {
    const onEntry = chance(0.7);
    const subject = onEntry ? pick(visibleToPlayers).id : pickFrom(sceneIds);
    const at = longAgo();
    roots.push({
      id: randomUUID(),
      worldId,
      ...(onEntry ? { entityId: subject } : { nodeId: subject }),
      authorId: onEntry ? pick(authors) : ownerId,
      body: text.paragraph(between(1, 2)),
      resolvedAt: chance(0.25) ? new Date(at.getTime() + 3_600_000) : null,
      createdAt: at,
    });
  }
  await insertBatches((rows) => db.insert(comments).values(rows), roots, 1000);
  const replies = Array.from({ length: commentTotal - roots.length }, () => {
    const parent = pick(roots);
    return {
      worldId,
      entityId: parent.entityId ?? null,
      nodeId: parent.nodeId ?? null,
      parentId: parent.id!,
      authorId: parent.nodeId ? ownerId : pick(authors),
      body: text.sentence(),
      createdAt: new Date((parent.createdAt as Date).getTime() + between(60, 40_000) * 1000),
    };
  });
  await insertBatches((rows) => db.insert(comments).values(rows), replies, 1000);
  log(`${roots.length + replies.length} comments.`);

  /* ---- Handouts, roll tables and boards ---- */
  const handoutRows = Array.from({ length: count(60, 3) }, (_, i) => {
    const visible = chance(0.4);
    return {
      worldId,
      title: `Handout ${i + 1}: ${text.title()}`,
      body: text.paragraph(between(2, 6)),
      visibility: (visible ? 'player' : 'gm') as Visibility,
      revealedAt: visible ? longAgo() : null,
      revealedBy: visible ? ownerId : null,
      entityId: chance(0.5) ? pickFrom(characters) : null,
      sceneId: chance(0.2) ? pickFrom(sceneIds) : null,
      createdBy: ownerId,
    };
  });
  await db.insert(handouts).values(handoutRows);

  for (let t = 0; t < count(40, 2); t++) {
    const tableId = randomUUID();
    await db.insert(rollTables).values({
      id: tableId,
      worldId,
      name: `${text.cap(text.word())} table ${t + 1}`,
      description: text.sentence(),
      visibility: pick<Visibility>(['gm', 'player']),
      createdBy: ownerId,
    });
    await db.insert(rollTableRows).values(
      Array.from({ length: between(20, 200) }, (_, i) => ({
        tableId,
        sortOrder: i,
        weight: between(1, 5),
        text: text.sentence(),
      })),
    );
  }

  const entryIds = planned.map((p) => p.id);
  for (let b = 0; b < count(40, 2); b++) {
    const entryItems = Array.from({ length: between(10, 150) }, (_, i) => ({
      id: `e${i}`,
      type: 'entry' as const,
      entityId: pickFrom(entryIds),
      x: (i % 12) * 310,
      y: Math.floor(i / 12) * 140,
      w: 290,
      h: 120,
    }));
    const noteItems = Array.from({ length: between(3, 30) }, (_, i) => ({
      id: `n${i}`,
      type: 'note' as const,
      color: 'vellum' as const,
      x: (i % 8) * 260,
      y: -200 - Math.floor(i / 8) * 170,
      w: 220,
      h: 150,
      text: text.sentence(),
    }));
    const doc = boardDocSchema.parse({
      items: [...entryItems, ...noteItems],
      links: entryItems.slice(1, 40).map((item, i) => ({
        id: `l${i}`,
        from: entryItems[i]!.id,
        to: item.id,
        label: chance(0.4) ? text.word() : '',
      })),
    });
    await db.insert(boards).values({
      worldId,
      name: `Board ${b + 1}: ${text.title()}`,
      kind: 'canvas',
      shared: chance(0.5),
      doc,
      createdBy: ownerId,
    });
  }
  log('Handouts, tables and boards.');

  // The map pictures are cut into tiles in the background; wait, since this script exits when done.
  await tilingIdle();
  log('Map tiles are ready.');

  console.info(
    `\nDone. World "${WORLD_NAME}" (${world.slug}).\n` +
      `  GM:     ${OWNER_EMAIL} / ${PASSWORD}  (only if the account was made by this script)\n` +
      `  Player: ${GUESTS[0].email} / ${PASSWORD}\n` +
      `  Reader: ${GUESTS[1].email} / ${PASSWORD}\n` +
      `  Public wiki: /wiki/${world.slug}\n` +
      `  Remove it with: pnpm --filter @atlas/api seed:scale -- --delete` +
      (OWNER_EMAIL === 'scale-gm@atlas.local' ? '' : ` --owner ${OWNER_EMAIL}`),
  );
}

try {
  await main();
} finally {
  await sql.end();
}
