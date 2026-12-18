import type { Audience } from './audience';
import { DEFAULT_CALENDAR, formatDate } from './calendar';
import { BAND_LABELS, readDifficulty, readEncounter } from './encounter';
import { describeFieldValue, isGmOnlyField } from './fields';
import {
  DND5E_MINIMUM_VERSION,
  DND5E_TARGET_VERSION,
  statBlockToNpc,
  unmappedHtml,
} from './foundry-actor';
import {
  contentLink,
  foundryTableRanges,
  plainTextToHtml,
  richTextToFoundryHtml,
  tableRowToFoundryText,
  type FoundryLinkTarget,
} from './foundry-html';
import { escapeXml } from './manuscript-html';
import { buildMentionMatcher } from './mentions';
import type { Visibility } from './schemas/common';
import type { FieldDefinition } from './schemas/entity-type';
import { slugify } from './slug';
import {
  PF2E_BAND_LABELS,
  PF2E_DIFFICULTY_LABELS,
  pf2eCreatureXp,
  pf2eReadDifficulty,
} from './pf2e-encounter';
import { isPf2eStatBlockValue, readPf2eStatBlock, type Pf2eStatBlock } from './pf2e-stat-block';
import { readStatBlock, statBlockXp, type StatBlock } from './stat-block';
import { anyStatBlockText, readAnyStatBlock } from './stat-block-any';
import { tableFinder } from './tables';
import type { MapFeature, WorldExport } from './types';

/*
 * A world as the documents of a Foundry VTT module: journal entries for entries and handouts,
 * scenes for maps (pins as map notes), rollable tables, and NPC actors of the dnd5e system for
 * entries with a stat block, each ready to be written as a source
 * file for Foundry's own pack compiler. This file only builds the documents; the server compiles
 * them into compendium packs and zips the module.
 *
 * Format notes (from Foundry's v13 API documentation and the official foundryvtt-cli):
 * - every document has a 16-character alphanumeric `_id`, and a `_key` the pack compiler uses:
 *   `!journal!id`, and for embedded documents `!journal.pages!entryId.pageId`;
 * - journal pages hold HTML (`text.format` 1); a scene's picture is `background.src`, and a grid
 *   type of 0 means no grid; a note's `entryId` is a JournalEntry in the world;
 * - a roll table has a `formula` and each result a `range` of `[from, to]`.
 */

/** The Foundry version the documents are written for (the data layout of version 13). */
export const FOUNDRY_CORE_VERSION = '13.351';

export type FoundryDoc = Record<string, unknown> & { _id: string; _key: string };

export const FOUNDRY_PACKS = ['journal', 'scenes', 'tables', 'actors', 'macros'] as const;
export type FoundryPackName = (typeof FOUNDRY_PACKS)[number];

/** Where each picture sits inside the module (relative, forward slashes). */
export interface FoundryAssets {
  /** Gallery image id -> path. Only pictures listed here are included. */
  images: ReadonlyMap<string, string>;
  /** Handout id -> path. */
  handouts: ReadonlyMap<string, string>;
  /** Map id -> the picture as exported (its size in pixels is that of the exported file). */
  maps: ReadonlyMap<string, { path: string; width: number; height: number; thumb?: string }>;
}

export interface FoundryBuildOptions {
  audience?: Audience;
  assets?: FoundryAssets;
  /** Things the server already left out (such as pictures over the size limit), for the notes. */
  notes?: string[];
}

export interface FoundryBuild {
  moduleId: string;
  title: string;
  manifest: Record<string, unknown>;
  readme: string;
  packs: Record<FoundryPackName, FoundryDoc[]>;
  /** What could not be brought across, in plain words, for the readme and the person exporting. */
  notes: string[];
  counts: {
    entries: number;
    handouts: number;
    maps: number;
    tables: number;
    notes: number;
    actors: number;
  };
}

// ---- Ids ---------------------------------------------------------------------------------------

const ID_CHARS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Four 32-bit words from a string (cyrb128). Not secret; it only has to spread names evenly. */
function hash128(text: string): number[] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

/**
 * A Foundry document id (16 letters and digits) made from a name, so the same world always gets
 * the same ids and a new export updates what was installed before. `taken` keeps them unique.
 */
export function foundryId(seed: string, taken: Set<string> = new Set()): string {
  for (let attempt = 0; ; attempt++) {
    let value = hash128(attempt === 0 ? seed : `${seed}#${attempt}`).reduce(
      (sum, word) => (sum << BigInt(24)) ^ BigInt(word),
      BigInt(0),
    );
    let id = '';
    for (let i = 0; i < 16; i++) {
      id += ID_CHARS[Number(value % BigInt(62))];
      value /= BigInt(62);
    }
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
  }
}

/** Foundry module ids are lower case with hyphens. The audience is part of it, so copies coexist. */
export function foundryModuleId(slug: string, audience: Audience = 'gm'): string {
  const base = slugify(slug, '-', 40) || 'world';
  return `atlas-ink-${base}${audience === 'gm' ? '' : `-${audience}`}`;
}

// ---- Small pieces ------------------------------------------------------------------------------

const INHERIT = -1;
const NONE = 0;
const OBSERVER = 2;

const GRID_GRIDLESS = 0;
const HTML_FORMAT = 1;
/** Foundry's own picture for a map note. */
const NOTE_ICON = 'icons/svg/book.svg';
const SORT_STEP = 100_000;
const ICON_SIZES = { sm: 32, md: 40, lg: 56 } as const;

/** Who a copy is for, in the words used in titles and the readme. */
const COPY_FOR: Record<Audience, string> = {
  gm: 'the GM',
  player: 'players',
  reader: 'readers',
  public: 'the public',
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "a", "a and b", "a, b and c". */
const joinWords = (words: string[]) =>
  words.length < 2
    ? words.join('')
    : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;

const newlineToBreak = (text: string) => escapeXml(text).replace(/\r?\n/g, '<br>');

function fieldValueHtml(def: FieldDefinition, value: unknown): string {
  if (def.type === 'url' && typeof value === 'string') {
    return /^https?:\/\//i.test(value)
      ? `<a href="${escapeXml(value)}">${escapeXml(value)}</a>`
      : escapeXml(value);
  }
  // A Pathfinder 2e stat block has no actor (the module only maps the dnd5e system), so it is
  // written out in full here instead of as a one-line summary.
  if (def.type === 'statBlock') {
    const any = readAnyStatBlock(value);
    if (any?.system === 'pf2e') return newlineToBreak(anyStatBlockText(any));
  }
  // Lists, stat blocks and encounters are put in words; anything else is shown as it is.
  return newlineToBreak(typeof value === 'object' ? describeFieldValue(value) : String(value));
}

/** One build of a module: hands out ids, keeps the documents, and remembers what was left out. */
export function buildFoundryModule(
  data: WorldExport,
  options: FoundryBuildOptions = {},
): FoundryBuild {
  const audience = options.audience ?? 'gm';
  const isGm = audience === 'gm';
  const assets: FoundryAssets = options.assets ?? {
    images: new Map(),
    handouts: new Map(),
    maps: new Map(),
  };
  const moduleId = foundryModuleId(data.world.slug, audience);
  const modulePath = (path: string) => `modules/${moduleId}/${path}`;
  const stamp = Date.parse(data.exportedAt) || 0;
  const taken = new Set<string>();
  // The same name always gives the same id within a build, so documents can point at each other.
  const made = new Map<string, string>();
  const idFor = (kind: string, key: string) => {
    const seed = `${moduleId}:${kind}:${key}`;
    let id = made.get(seed);
    if (!id) {
      id = foundryId(seed, taken);
      made.set(seed, id);
    }
    return id;
  };
  const notes: string[] = [...(options.notes ?? [])];

  const stats = () => ({
    coreVersion: FOUNDRY_CORE_VERSION,
    systemId: null,
    systemVersion: null,
    createdTime: stamp,
    modifiedTime: stamp,
    lastModifiedBy: null,
  });
  const actorStats = () => ({
    ...stats(),
    systemId: 'dnd5e',
    systemVersion: DND5E_TARGET_VERSION,
  });
  /** Who may open a document when it is imported: the app's own sharing, mapped to Foundry's. */
  const ownershipFor = (visibility: Visibility) => ({
    default: !isGm || visibility === 'public' || visibility === 'player' ? OBSERVER : NONE,
  });
  const flagsFor = (id: string) => ({ [moduleId]: { id } });

  const calendar = data.calendar?.definition ?? DEFAULT_CALENDAR;
  const typeById = new Map(data.entityTypes.map((type) => [type.id, type]));
  const relTypeById = new Map(data.relationshipTypes.map((type) => [type.id, type]));
  const tagById = new Map(data.tags.map((tag) => [tag.id, tag.name]));
  const entityById = new Map(data.entities.map((entity) => [entity.id, entity]));
  // Each entry's links and pictures found once, not by reading every link for every entry.
  const linksOf = new Map<string, WorldExport['relationships']>();
  for (const link of data.relationships) {
    for (const id of link.sourceId === link.targetId
      ? [link.sourceId]
      : [link.sourceId, link.targetId]) {
      const list = linksOf.get(id);
      if (list) list.push(link);
      else linksOf.set(id, [link]);
    }
  }
  const picturesOf = new Map<string, WorldExport['gallery']>();
  for (const image of data.gallery) {
    if (image.entityId === null) continue;
    const list = picturesOf.get(image.entityId);
    if (list) list.push(image);
    else picturesOf.set(image.entityId, [image]);
  }
  const featuresOf = new Map<string, WorldExport['atlas']['features']>();
  for (const feature of data.atlas.features) {
    const list = featuresOf.get(feature.mapId);
    if (list) list.push(feature);
    else featuresOf.set(feature.mapId, [feature]);
  }

  // Every document's id first, so links can point forward.
  const entryIds = new Map(data.entities.map((e) => [e.id, idFor('entry', e.id)]));
  const tables = data.rollTables.filter((table) => table.rows.length > 0);
  const tableIds = new Map(tables.map((t) => [t.id, idFor('table', t.id)]));
  // A map under fog of war would show a player what they have not uncovered, so it never goes out.
  const maps = data.atlas.maps.filter(
    (map) => assets.maps.has(map.id) && (isGm || !map.fogEnabled),
  );
  const sceneIds = new Map(maps.map((m) => [m.id, idFor('scene', m.id)]));
  const mapById = new Map(maps.map((m) => [m.id, m]));
  const tableById = new Map(tables.map((t) => [t.id, t]));
  const mapsByEntity = new Map<string, typeof maps>();
  for (const map of maps) {
    if (map.entityId === null) continue;
    const list = mapsByEntity.get(map.entityId);
    if (list) list.push(map);
    else mapsByEntity.set(map.entityId, [map]);
  }

  // Entries with a stat block become actors. A field only the GM may see is never read for another
  // audience (the copy was already redacted; this is a second lock), and a value that is not a
  // readable stat block is left out and said so.
  const statBlocks = new Map<string, StatBlock>();
  // Whether the stat block sits in a field only the GM may see.
  const hiddenStatBlocks = new Set<string>();
  let unreadableStatBlocks = 0;
  // Pathfinder 2e stat blocks: written as text on the Details page, with no actor.
  let textStatBlocks = 0;
  const pf2eBlocks = new Map<string, Pf2eStatBlock>();
  for (const entity of data.entities) {
    for (const def of typeById.get(entity.typeId)?.fieldSchema ?? []) {
      if (def.type !== 'statBlock' || (!isGm && isGmOnlyField(def))) continue;
      const value = entity.fields[def.key];
      if (value === undefined || value === null || value === '') continue;
      if (isPf2eStatBlockValue(value)) {
        const pf2e = readPf2eStatBlock(value);
        if (!pf2e) unreadableStatBlocks++;
        else {
          textStatBlocks++;
          if (!pf2eBlocks.has(entity.id)) pf2eBlocks.set(entity.id, pf2e);
        }
        continue;
      }
      const block = readStatBlock(value);
      if (!block) unreadableStatBlocks++;
      else if (!statBlocks.has(entity.id)) {
        statBlocks.set(entity.id, block);
        if (isGmOnlyField(def)) hiddenStatBlocks.add(entity.id);
      }
    }
  }
  const actorIds = new Map(
    [...statBlocks.keys()].map((entityId) => [entityId, idFor('actor', entityId)]),
  );

  const uuid = (pack: string, type: string, id: string) =>
    `Compendium.${moduleId}.${pack}.${type}.${id}`;
  const actorTarget = (entityId: string): FoundryLinkTarget | null => {
    const id = actorIds.get(entityId);
    const entity = entityById.get(entityId);
    return id && entity ? { uuid: uuid('actors', 'Actor', id), name: entity.name } : null;
  };
  const entryTarget = (entityId: string): FoundryLinkTarget | null => {
    const id = entryIds.get(entityId);
    const entity = entityById.get(entityId);
    return id && entity ? { uuid: uuid('journal', 'JournalEntry', id), name: entity.name } : null;
  };
  const mapTarget = (mapId: string): FoundryLinkTarget | null => {
    const id = sceneIds.get(mapId);
    const map = mapById.get(mapId);
    return id && map ? { uuid: uuid('scenes', 'Scene', id), name: map.name } : null;
  };
  const tableTarget = (tableId: string): FoundryLinkTarget | null => {
    const id = tableIds.get(tableId);
    const table = tableById.get(tableId);
    return id && table ? { uuid: uuid('tables', 'RollTable', id), name: table.name } : null;
  };
  const matcher = buildMentionMatcher(
    data.entities.map((e) => ({ id: e.id, name: e.name, aliases: e.aliases })),
  );

  const journal: FoundryDoc[] = [];
  const scenes: FoundryDoc[] = [];
  const tableDocs: FoundryDoc[] = [];
  const actors: FoundryDoc[] = [];
  const macros: FoundryDoc[] = [];

  // ---- Folders: one per kind of entry that has entries in it ----
  const folders = new Map<string, string>();
  const folderFor = (key: string, name: string, color: string | null): string => {
    const existing = folders.get(key);
    if (existing) return existing;
    const id = idFor('folder', key);
    folders.set(key, id);
    journal.push({
      _id: id,
      _key: `!folders!${id}`,
      name,
      type: 'JournalEntry',
      folder: null,
      description: '',
      sorting: 'a',
      sort: 0,
      color,
      flags: {},
      _stats: stats(),
    });
    return id;
  };

  interface PageInput {
    key: string;
    name: string;
    html?: string;
    image?: { src: string; caption: string };
    showTitle?: boolean;
  }
  /** A journal entry from pages; the pages are numbered in the order given. */
  const addEntry = (
    entryId: string,
    name: string,
    folder: string | null,
    visibility: Visibility,
    pages: PageInput[],
    sourceId: string,
  ) => {
    const docs = pages.map((page, index): FoundryDoc => {
      const id = idFor('page', `${entryId}:${page.key}`);
      const common = {
        _id: id,
        _key: `!journal.pages!${entryId}.${id}`,
        name: page.name,
        title: { show: page.showTitle ?? index > 0, level: 1 },
        sort: (index + 1) * SORT_STEP,
        ownership: { default: INHERIT },
        flags: {},
        _stats: stats(),
      };
      return page.image
        ? {
            ...common,
            type: 'image',
            src: page.image.src,
            image: { caption: page.image.caption },
            text: { format: HTML_FORMAT },
          }
        : { ...common, type: 'text', text: { format: HTML_FORMAT, content: page.html ?? '' } };
    });
    journal.push({
      _id: entryId,
      _key: `!journal!${entryId}`,
      name,
      pages: docs,
      folder,
      sort: 0,
      ownership: ownershipFor(visibility),
      flags: flagsFor(sourceId),
      _stats: stats(),
    });
  };

  // ---- Actors: an entry with a stat block, as an NPC of the dnd5e system ----
  const addActor = (
    entity: WorldExport['entities'][number],
    block: StatBlock,
    overviewHtml: string,
    portrait: string | null,
  ) => {
    const actorId = actorIds.get(entity.id)!;
    const npc = statBlockToNpc(block, {
      id: (key) => idFor('actoritem', `${entity.id}:${key}`),
      img: portrait,
    });
    const img = npc.img ?? 'icons/svg/mystery-man.svg';
    const system = npc.system as { details: { biography: { value: string } } };
    system.details.biography.value = overviewHtml + unmappedHtml(npc.unmapped);
    const items = npc.items.map((item): FoundryDoc => {
      const itemId = idFor('actoritem', `${entity.id}:${item.key}:doc`);
      return {
        _id: itemId,
        _key: `!actors.items!${actorId}.${itemId}`,
        name: item.name,
        type: item.type,
        img: item.img,
        system: item.system,
        effects: [],
        folder: null,
        sort: item.sort,
        ownership: { default: NONE },
        flags: {},
        _stats: actorStats(),
      };
    });
    actors.push({
      _id: actorId,
      _key: `!actors!${actorId}`,
      name: entity.name,
      type: 'npc',
      img,
      system: npc.system,
      prototypeToken: {
        name: entity.name,
        actorLink: false,
        width: npc.tokenSize,
        height: npc.tokenSize,
        texture: { src: img },
        disposition: -1,
        bar1: { attribute: 'attributes.hp' },
      },
      items,
      effects: [],
      folder: null,
      sort: 0,
      // An actor shows its whole sheet to whoever may open it, so a stat block that is the GM's
      // (even in the GM copy, whose packs the players are not meant to import) is closed to players.
      ownership: hiddenStatBlocks.has(entity.id)
        ? { default: NONE }
        : ownershipFor(entity.visibility),
      flags: flagsFor(entity.id),
      _stats: actorStats(),
    });
  };

  const pf2eEncounterHtml = (encounter: NonNullable<ReturnType<typeof readEncounter>>): string => {
    const levels = encounter.party.map((member) => member.level);
    const target = encounter.pf2eTarget ?? 'moderate';
    const reading = pf2eReadDifficulty(
      levels,
      encounter.creatures.flatMap((creature) => {
        const block = pf2eBlocks.get(creature.entityId);
        return block ? [{ level: block.level, count: creature.count }] : [];
      }),
      target,
    );
    const rows: string[] = [];
    for (const creature of encounter.creatures) {
      const entity = entityById.get(creature.entityId);
      if (!entity) continue;
      const block = pf2eBlocks.get(entity.id);
      const link = entryTarget(entity.id);
      const xp =
        block && reading.partyLevel !== null
          ? pf2eCreatureXp(block.level, reading.partyLevel)
          : null;
      rows.push(
        `<tr><td>${link ? contentLink(link) : escapeXml(entity.name)}</td><td>${creature.count}</td><td>${
          block ? block.level : '—'
        }</td><td>${xp ?? '—'}</td></tr>`,
      );
    }
    if (rows.length === 0) return '';
    const budget = reading.budget;
    const party = encounter.party.length
      ? `<p>Party of ${encounter.party.length}, level ${reading.partyLevel}. XP budget: trivial ${budget.trivial}, low ${budget.low}, moderate ${budget.moderate}, severe ${budget.severe}, extreme ${budget.extreme}. Aiming for ${escapeXml(PF2E_DIFFICULTY_LABELS[target].toLowerCase())}.</p>`
      : '';
    const left = reading.outOfRange
      ? ` ${plural(reading.outOfRange, 'creature is', 'creatures are')} too far from the party level to count.`
      : '';
    return `<section class="secret"><p><strong>GM only</strong></p><table><thead><tr><th>Creature</th><th>Count</th><th>Level</th><th>XP each</th></tr></thead><tbody>${rows.join('')}</tbody></table><p>Total XP: ${reading.total}. ${escapeXml(PF2E_BAND_LABELS[reading.band])}.${left}</p>${party}</section>`;
  };

  /** The encounter as a table of creatures, with the XP budget. GM copy only, in a secret section. */
  const encounterHtml = (encounter: NonNullable<ReturnType<typeof readEncounter>>): string => {
    // Creatures with a Pathfinder 2e stat block: that game's budget and XP (they have no actors).
    if (encounter.creatures.some((creature) => pf2eBlocks.has(creature.entityId))) {
      return pf2eEncounterHtml(encounter);
    }
    const rows: string[] = [];
    const xpEntries: { xp: number; count: number }[] = [];
    for (const creature of encounter.creatures) {
      const entity = entityById.get(creature.entityId);
      if (!entity) continue;
      const block = statBlocks.get(entity.id);
      const target = actorTarget(entity.id) ?? entryTarget(entity.id);
      if (block) xpEntries.push({ xp: statBlockXp(block), count: creature.count });
      rows.push(
        `<tr><td>${target ? contentLink(target) : escapeXml(entity.name)}</td><td>${creature.count}</td><td>${
          block ? escapeXml(block.cr) : '—'
        }</td><td>${block ? statBlockXp(block) : '—'}</td></tr>`,
      );
    }
    if (rows.length === 0) return '';
    const levels = encounter.party.map((member) => member.level);
    const reading = readDifficulty(levels, xpEntries, encounter.target);
    const party = encounter.party.length
      ? `<p>Party of ${encounter.party.length}, levels ${escapeXml(levels.join(', '))}. XP budget: low ${reading.budget.low}, moderate ${reading.budget.moderate}, high ${reading.budget.high}.</p>`
      : '';
    return `<section class="secret"><p><strong>GM only</strong></p><table><thead><tr><th>Creature</th><th>Count</th><th>CR</th><th>XP each</th></tr></thead><tbody>${rows.join('')}</tbody></table><p>Total XP: ${reading.total}. ${escapeXml(BAND_LABELS[reading.band])}.</p>${party}</section>`;
  };

  // ---- Entries ----
  const sortedEntities = [...data.entities].sort((a, b) =>
    a.name.toLowerCase() < b.name.toLowerCase()
      ? -1
      : a.name.toLowerCase() > b.name.toLowerCase()
        ? 1
        : 0,
  );
  const mapsShowing = (entityId: string) => [
    ...(mapsByEntity.get(entityId) ?? []).map((m) => `${m.name} (the map of this place)`),
  ];
  for (const entity of sortedEntities) {
    const entryId = entryIds.get(entity.id)!;
    const type = typeById.get(entity.typeId);
    const folder = folderFor(`type:${entity.typeId}`, type?.name ?? 'Entries', type?.color ?? null);
    const htmlOptions = {
      entry: entryTarget,
      map: mapTarget,
      table: tableTarget,
      mentions: matcher,
      selfId: entity.id,
    };
    const pages: PageInput[] = [];

    const overview =
      (entity.summary ? `<p><em>${escapeXml(entity.summary)}</em></p>` : '') +
      richTextToFoundryHtml(entity.body, htmlOptions);
    pages.push({ key: 'overview', name: entity.name, html: overview, showTitle: false });

    // The fields (the GM-only ones in a secret section), dates, aliases and tags.
    const rows: string[] = [];
    const secretRows: string[] = [];
    const row = (label: string, html: string) =>
      `<tr><th>${escapeXml(label)}</th><td>${html}</td></tr>`;
    if (entity.aliases.length)
      rows.push(row('Also known as', escapeXml(entity.aliases.join(', '))));
    for (const [label, day] of [
      [type?.startLabel || 'Starts', entity.startDay],
      [type?.endLabel || 'Ends', entity.endDay],
    ] as const) {
      if (day !== null) rows.push(row(label, escapeXml(formatDate(calendar, day))));
    }
    for (const def of type?.fieldSchema ?? []) {
      const value = entity.fields[def.key];
      if (value === undefined || value === null || value === '') continue;
      let html = fieldValueHtml(def, value);
      if (!html) continue;
      const actor = def.type === 'statBlock' ? actorTarget(entity.id) : null;
      if (actor) html += ` ${contentLink(actor, 'Open the actor')}`;
      // An encounter is the GM's whatever its flag says, like everywhere else.
      (isGmOnlyField(def) ? secretRows : rows).push(row(def.label, html));
    }
    const tagNames = entity.tagIds.map((id) => tagById.get(id)).filter(Boolean);
    if (tagNames.length) rows.push(row('Tags', escapeXml(tagNames.join(', '))));
    const shown = mapsShowing(entity.id);
    if (shown.length) rows.push(row('On the map', escapeXml(shown.join(', '))));
    const table = (list: string[]) => `<table><tbody>${list.join('')}</tbody></table>`;
    const details =
      (rows.length ? table(rows) : '') +
      (secretRows.length
        ? `<section class="secret"><p><strong>GM only</strong></p>${table(secretRows)}</section>`
        : '');
    if (details) pages.push({ key: 'details', name: 'Details', html: details });

    // An encounter: only in the GM copy, where its creatures link to their actors.
    if (isGm) {
      for (const def of type?.fieldSchema ?? []) {
        if (def.type !== 'encounter') continue;
        const encounter = readEncounter(entity.fields[def.key]);
        const html = encounter ? encounterHtml(encounter) : '';
        if (html) pages.push({ key: `encounter:${def.key}`, name: 'Encounter', html });
      }
    }

    // Relationships, linked to the other entry when it is in the module.
    const links = (linksOf.get(entity.id) ?? [])
      .map((r) => {
        const outgoing = r.sourceId === entity.id;
        const relType = relTypeById.get(r.typeId);
        const otherId = outgoing ? r.targetId : r.sourceId;
        const other = entryTarget(otherId);
        if (!other) return '';
        const label = (outgoing ? relType?.label : relType?.inverseLabel) ?? 'linked to';
        const period =
          r.validFromDay === null && r.validToDay === null
            ? ''
            : ` (${r.validFromDay === null ? '…' : formatDate(calendar, r.validFromDay)} to ${
                r.validToDay === null ? '…' : formatDate(calendar, r.validToDay)
              })`;
        return `<li>${escapeXml(label)} ${contentLink(other)}${escapeXml(period)}${
          r.notes ? ` — ${escapeXml(r.notes)}` : ''
        }</li>`;
      })
      .filter(Boolean);
    if (links.length) {
      pages.push({
        key: 'relationships',
        name: 'Relationships',
        html: `<ul>${links.join('')}</ul>`,
      });
    }

    // Pictures: the portrait first.
    const pictures = (picturesOf.get(entity.id) ?? [])
      .filter((image) => assets.images.has(image.id))
      .sort((a, b) => Number(b.isPortrait) - Number(a.isPortrait));
    for (const image of pictures) {
      pages.push({
        key: `image:${image.id}`,
        name: image.caption || entity.name,
        image: { src: modulePath(assets.images.get(image.id)!), caption: image.caption },
      });
    }
    addEntry(entryId, entity.name, folder, entity.visibility, pages, entity.id);

    const block = statBlocks.get(entity.id);
    if (block) {
      const portrait = pictures.find((image) => image.isPortrait) ?? pictures[0];
      addActor(
        entity,
        block,
        overview,
        portrait ? modulePath(assets.images.get(portrait.id)!) : null,
      );
    }
  }

  // The world's own pictures, not tied to an entry.
  const looseImages = data.gallery.filter(
    (image) => image.entityId === null && assets.images.has(image.id),
  );
  if (looseImages.length) {
    const entryId = idFor('entry', 'gallery');
    addEntry(
      entryId,
      'Gallery',
      folderFor('gallery', 'Gallery', null),
      'public',
      looseImages.map((image, index) => ({
        key: `image:${image.id}`,
        name: image.caption || `Picture ${index + 1}`,
        image: { src: modulePath(assets.images.get(image.id)!), caption: image.caption },
      })),
      'gallery',
    );
  }

  // ---- Handouts ----
  const handoutIds = new Map(data.handouts.map((h) => [h.id, idFor('entry', `handout:${h.id}`)]));
  let handoutCount = 0;
  for (const handout of data.handouts) {
    const pages: PageInput[] = [];
    const tie = handout.entity ? entryTarget(handout.entity.id) : null;
    const text = plainTextToHtml(handout.body) + (tie ? `<p>About ${contentLink(tie)}</p>` : '');
    if (text) pages.push({ key: 'text', name: handout.title, html: text, showTitle: false });
    const picture = assets.handouts.get(handout.id);
    if (picture) {
      pages.push({
        key: 'image',
        name: pages.length ? 'Picture' : handout.title,
        image: { src: modulePath(picture), caption: handout.title },
      });
    }
    if (!pages.length) pages.push({ key: 'text', name: handout.title, html: '' });
    addEntry(
      handoutIds.get(handout.id)!,
      handout.title,
      folderFor('handouts', 'Handouts', null),
      handout.visibility,
      pages,
      handout.id,
    );
    handoutCount++;
  }

  // ---- Rollable tables ----
  const findTable = tableFinder(tables);
  const foundryTables = (name: string): FoundryLinkTarget | undefined => {
    const found = findTable(name);
    return found ? (tableTarget(found.id) ?? undefined) : undefined;
  };
  for (const table of tables) {
    const id = tableIds.get(table.id)!;
    const { formula, ranges } = foundryTableRanges(table.rows);
    tableDocs.push({
      _id: id,
      _key: `!tables!${id}`,
      name: table.name,
      description: plainTextToHtml(table.description),
      formula,
      replacement: true,
      displayRoll: true,
      folder: null,
      sort: 0,
      results: table.rows.map((row, index): FoundryDoc => {
        const resultId = idFor('result', row.id);
        return {
          _id: resultId,
          _key: `!tables.results!${id}.${resultId}`,
          type: 'text',
          text: tableRowToFoundryText(row.text, foundryTables, isGm ? 'name' : 'hide'),
          img: 'icons/svg/d20-black.svg',
          weight: row.weight,
          range: ranges[index]!,
          drawn: false,
          flags: {},
          _stats: stats(),
        };
      }),
      ownership: ownershipFor(table.visibility),
      flags: flagsFor(table.id),
      _stats: stats(),
    });
  }
  const emptyTables = data.rollTables.length - tables.length;
  if (emptyTables) {
    notes.push(
      `${plural(emptyTables, 'rollable table has', 'rollable tables have')} no rows and ${emptyTables === 1 ? 'was' : 'were'} left out.`,
    );
  }

  // ---- Maps as scenes, pins as notes ----
  const layerById = new Map(data.atlas.layers.map((layer) => [layer.id, layer]));
  let noteCount = 0;
  let skippedShapes = 0;
  let skippedLayers = 0;
  for (const map of maps) {
    const asset = assets.maps.get(map.id)!;
    const sceneId = sceneIds.get(map.id)!;
    const features = featuresOf.get(map.id) ?? [];

    // Notes for pins and text labels. A pin tied to an entry opens it; every pin with a note gets a
    // page of its own in a journal entry for the map (a linked one keeps its words there too).
    const pinPages: PageInput[] = [];
    const mapEntryId = idFor('entry', `mapnotes:${map.id}`);
    const about =
      plainTextToHtml(map.description) +
      (map.entityId && entryTarget(map.entityId)
        ? `<p>Shows ${contentLink(entryTarget(map.entityId)!)}</p>`
        : '');
    if (about) pinPages.push({ key: 'about', name: map.name, html: about, showTitle: false });

    const noteInputs: { feature: MapFeature; entryId: string | null; pageKey: string | null }[] =
      [];
    for (const feature of features) {
      if (feature.kind !== 'pin' && feature.kind !== 'label') {
        if (feature.kind !== 'reveal') skippedShapes++;
        continue;
      }
      const layer = feature.layerId ? layerById.get(feature.layerId) : undefined;
      if (!isGm && layer && !layer.visibleByDefault) {
        skippedLayers++;
        continue;
      }
      const linked = feature.entityId ? (entryIds.get(feature.entityId) ?? null) : null;
      const pinNote = feature.notes || feature.gmNotes;
      if (feature.kind === 'pin' && pinNote) {
        // The note opens the linked entry when there is one, so the pin's own words go on a page
        // of the map's notes entry (which says which entry the pin is for).
        const target = feature.entityId ? entryTarget(feature.entityId) : null;
        const html =
          (target ? `<p>Pin for ${contentLink(target)}</p>` : '') +
          plainTextToHtml(feature.notes) +
          (feature.gmNotes
            ? `<section class="secret">${plainTextToHtml(feature.gmNotes)}</section>`
            : '');
        pinPages.push({
          key: `pin:${feature.id}`,
          name: feature.label || `Pin ${pinPages.length + 1}`,
          html,
        });
        noteInputs.push({
          feature,
          entryId: linked ?? mapEntryId,
          pageKey: linked ? null : `pin:${feature.id}`,
        });
      } else {
        noteInputs.push({ feature, entryId: linked, pageKey: null });
      }
    }
    if (pinPages.length) {
      addEntry(
        mapEntryId,
        `${map.name}: pins and notes`,
        folderFor('mapnotes', 'Map notes', null),
        map.visibility,
        pinPages,
        `${map.id}:notes`,
      );
    }
    const pageIdOf = (key: string) => idFor('page', `${mapEntryId}:${key}`);
    const aboutPage = pinPages.some((p) => p.key === 'about');

    const noteDocs = noteInputs.map(({ feature, entryId, pageKey }): FoundryDoc => {
      const id = idFor('note', feature.id);
      const [px, py] = feature.points[0] ?? [0, 0];
      noteCount++;
      const layer = feature.layerId ? layerById.get(feature.layerId) : undefined;
      return {
        _id: id,
        _key: `!scenes.notes!${sceneId}.${id}`,
        entryId,
        pageId: pageKey ? pageIdOf(pageKey) : null,
        x: Math.round(px * asset.width),
        y: Math.round(py * asset.height),
        elevation: 0,
        sort: 0,
        texture: { src: NOTE_ICON, tint: feature.color ?? null },
        iconSize: ICON_SIZES[feature.size] ?? 40,
        // An empty label lets the note read as the entry it opens.
        text: feature.label || (entryId ? '' : 'Pin'),
        fontFamily: 'Signika',
        fontSize: 32,
        textAnchor: 1,
        textColor: '#ffffff',
        global: true,
        flags: { [moduleId]: { id: feature.id, ...(layer ? { layer: layer.name } : {}) } },
        _stats: stats(),
      };
    });

    const scale = map.scale;
    const gridSize = 100;
    scenes.push({
      _id: sceneId,
      _key: `!scenes!${sceneId}`,
      name: map.name,
      active: false,
      navigation: false,
      background: { src: modulePath(asset.path) },
      thumb: asset.thumb ? modulePath(asset.thumb) : null,
      width: asset.width,
      height: asset.height,
      // No grid, so the picture is seen as drawn; the distance still follows the map's own scale.
      grid: {
        type: GRID_GRIDLESS,
        size: gridSize,
        ...(scale && scale.width > 0
          ? {
              distance: Math.round(((scale.width * gridSize) / asset.width) * 1000) / 1000,
              units: scale.unit,
            }
          : {}),
      },
      tokenVision: false,
      journal: aboutPage ? mapEntryId : null,
      notes: noteDocs,
      folder: null,
      sort: 0,
      ownership: ownershipFor(map.visibility),
      flags: flagsFor(map.id),
      _stats: stats(),
    });
  }
  const skippedMaps = data.atlas.maps.length - maps.length;
  if (skippedMaps) {
    notes.push(
      `${skippedMaps} ${skippedMaps === 1 ? 'map was' : 'maps were'} left out: ${
        isGm
          ? 'its picture could not be included'
          : 'it is hidden by fog of war, or its picture could not be included'
      }.`,
    );
  }
  if (skippedShapes) {
    notes.push(
      `${plural(skippedShapes, 'path, region, journey, arrow or circle was', 'paths, regions, journeys, arrows and circles were')} left out of the maps; only pins and text labels become notes.`,
    );
  }
  if (skippedLayers) {
    notes.push(
      `${plural(skippedLayers, 'pin or label on a layer that is', 'pins and labels on layers that are')} switched off by default ${skippedLayers === 1 ? 'was' : 'were'} left out.`,
    );
  }

  // ---- The import macro ----
  const worldTitle = data.world.name;
  const title = isGm ? worldTitle : `${worldTitle} (for ${COPY_FOR[audience]})`;
  if (journal.length || scenes.length || tableDocs.length || actors.length) {
    const id = idFor('macro', 'import');
    macros.push({
      _id: id,
      _key: `!macros!${id}`,
      name: `Import ${worldTitle}`,
      type: 'script',
      author: null,
      img: NOTE_ICON,
      scope: 'global',
      command: importMacro(moduleId, title, actors.length > 0),
      folder: null,
      sort: 0,
      ownership: { default: NONE },
      flags: {},
      _stats: stats(),
    });
  }

  const packLabel = (name: string) => `${title}: ${name}`;
  // Keep the world's pictures private to the GM's own copy: players never see this compendium.
  const packOwnership = isGm
    ? { PLAYER: 'NONE', TRUSTED: 'NONE', ASSISTANT: 'OWNER' }
    : { PLAYER: 'OBSERVER', TRUSTED: 'OBSERVER', ASSISTANT: 'OWNER' };
  const packs: Record<FoundryPackName, FoundryDoc[]> = {
    journal,
    scenes,
    tables: tableDocs,
    actors,
    macros,
  };
  const packEntries: [FoundryPackName, string, string][] = [
    ['journal', 'Journal', 'JournalEntry'],
    ['scenes', 'Maps', 'Scene'],
    ['tables', 'Tables', 'RollTable'],
    ['actors', 'Actors', 'Actor'],
    ['macros', 'Import', 'Macro'],
  ];
  const manifest = {
    id: moduleId,
    title: `${title} (Atlas & Ink)`,
    description: `${worldTitle} from Atlas & Ink: ${joinWords([
      'journal entries',
      ...(scenes.length ? ['maps as scenes'] : []),
      ...(tableDocs.length ? ['rollable tables'] : []),
      ...(actors.length ? ['NPC actors for dnd5e'] : []),
    ])} (a copy for ${COPY_FOR[audience]}).`,
    version: '1.0.0',
    compatibility: { minimum: '13', verified: '13' },
    authors: [{ name: 'Atlas & Ink' }],
    packs: packEntries
      .filter(([name]) => packs[name].length > 0)
      .map(([name, label, type]) => ({
        name,
        label: packLabel(label),
        path: `packs/${name}`,
        type,
        // Actors only make sense in a dnd5e world, so Foundry shows that pack only there.
        ...(name === 'actors' ? { system: 'dnd5e' } : {}),
        ownership: packOwnership,
      })),
    // The Actors pack uses the dnd5e data model, so the module says which system it is for.
    ...(actors.length > 0
      ? {
          relationships: {
            systems: [
              {
                id: 'dnd5e',
                type: 'system',
                compatibility: { minimum: DND5E_MINIMUM_VERSION, verified: DND5E_TARGET_VERSION },
                reason: 'The Actors pack holds dnd5e NPCs.',
              },
            ],
          },
        }
      : {}),
    flags: { 'atlas-ink': { audience, exportedAt: data.exportedAt } },
  };

  const counts = {
    entries: data.entities.length,
    handouts: handoutCount,
    maps: maps.length,
    tables: tables.length,
    notes: noteCount,
    actors: actors.length,
  };
  if (textStatBlocks) {
    notes.push(
      `${plural(textStatBlocks, 'Pathfinder 2e stat block is', 'Pathfinder 2e stat blocks are')} written out as text on the entry's Details page: the actors are made for the dnd5e system only.`,
    );
  }
  if (unreadableStatBlocks) {
    notes.push(
      `${plural(unreadableStatBlocks, 'stat block could not be read and was', 'stat blocks could not be read and were')} left out of the actors.`,
    );
  }
  return {
    moduleId,
    title,
    manifest,
    readme: buildReadme({ moduleId, title, audience, counts, notes }),
    packs,
    notes,
    counts,
  };
}

/** The macro that brings the packs into a world, keeping each document's id so pins still open. */
function importMacro(moduleId: string, title: string, withActors: boolean): string {
  return [
    `const moduleId = ${JSON.stringify(moduleId)};`,
    `const folderName = ${JSON.stringify(title)};`,
    'const done = [];',
    `for (const name of [${(withActors ? ['journal', 'scenes', 'tables', 'actors'] : ['journal', 'scenes', 'tables']).map((name) => JSON.stringify(name)).join(', ')}]) {`,
    '  const pack = game.packs.get(`${moduleId}.${name}`);',
    '  if (!pack) continue;',
    '  const imported = await pack.importAll({ keepId: true, folderName });',
    '  done.push(`${imported.length} from ${pack.title}`);',
    '}',
    'ui.notifications.info(`Atlas & Ink: imported ${done.join(", ")}.`);',
  ].join('\n');
}

function buildReadme(input: {
  moduleId: string;
  title: string;
  audience: Audience;
  counts: FoundryBuild['counts'];
  notes: string[];
}): string {
  const { moduleId, title, audience, counts, notes } = input;
  const lines = [
    `# ${title}`,
    '',
    `A Foundry VTT module made by Atlas & Ink: a copy for ${COPY_FOR[audience]}.`,
    `It holds ${plural(counts.entries, 'entry', 'entries')} and ${plural(counts.handouts, 'handout', 'handouts')} as journal entries, ${plural(counts.maps, 'map', 'maps')} as scenes (${plural(counts.notes, 'map note', 'map notes')}) and ${plural(counts.tables, 'rollable table', 'rollable tables')}.`,
    '',
    '## Install',
    '',
    `1. Unzip this file into Foundry's Data/modules folder, so that Data/modules/${moduleId}/module.json exists. (On a hosted service, upload and unzip it into the same place.)`,
    '2. Restart Foundry or return to the setup screen. It is written for Foundry version 13.',
    '3. In your world, open Manage Modules and switch the module on.',
    '',
    '## Use',
    '',
    `- The Compendium tab now has packs for ${joinWords(['the journal', ...(counts.maps > 0 ? ['the maps'] : []), ...(counts.tables > 0 ? ['the tables'] : []), ...(counts.actors > 0 ? ['the actors'] : [])])}. Content links between entries point into the compendium, so they work as soon as the module is on.`,
    `- To bring everything into the world at once, open the "${title}: Import" pack and run the macro in it. It imports every pack with the original ids, which is what lets map notes open their entries.`,
    '- Maps come in as scenes with no grid. Each pin or text label is a map note; a pin tied to an entry opens that entry once the journal has been imported into the world.',
    counts.actors > 0
      ? `- ${plural(counts.actors, 'entry with a stat block comes', 'entries with stat blocks come')} in a second time as an NPC actor of the D&D 5th edition system (dnd5e, version 5 or newer), in the Actors pack, which Foundry shows only in dnd5e worlds. Traits and actions are feature items on the actor. The entry's text is the actor's biography.`
      : '- Characters and creatures come in as journal entries, not actors: actors need a game system, which this module does not assume.',
    audience === 'gm'
      ? "- This is the GM copy. It holds secret blocks (as Foundry secret sections) and GM-only entries; the packs are hidden from players. Give players the players' copy instead."
      : '- This copy holds only what that audience can see: no GM-only entries, secret blocks, GM notes or hidden tables, and no maps hidden by fog.',
  ];
  if (notes.length) lines.push('', '## Left out', '', ...notes.map((note) => `- ${note}`));
  lines.push('');
  return lines.join('\n');
}
