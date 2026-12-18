import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  BOARD_CATEGORIES,
  FEATURE_KINDS,
  FEATURE_SIZES,
  LINE_STYLES,
  MAP_STATUSES,
  NODE_KINDS,
  REVISION_KINDS,
  VARIABLE_KINDS,
  ROLES,
  VISIBILITIES,
  type BoardDoc,
  type CalendarDef,
  type CommentAnchor,
  type FieldDefinition,
  type GmWidget,
  type LabelledLink,
  type LibrarySnapshot,
  type MapPoint,
  type MapScale,
  type Relief,
  type ProgressionChanges,
  type RichTextDoc,
} from '@atlas/shared';
import { user } from './auth-schema';

export * from './auth-schema';

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

export const roleEnum = pgEnum('world_role', ROLES);
export const visibilityEnum = pgEnum('visibility', VISIBILITIES);

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const deletedAt = () => timestamp('deleted_at', { withTimezone: true });

export const worlds = pgTable('worlds', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: text('owner_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  description: text('description').notNull().default(''),
  /** The in-world "today" as a day number, for calendar reminders. */
  currentDay: bigint('current_day', { mode: 'number' }),
  /** The public reader wiki (modules/wiki): off until the owner turns it on. */
  wikiEnabled: boolean('wiki_enabled').notNull().default(false),
  /** A scrypt hash; when set, readers must give the password before they see anything. */
  wikiPasswordHash: text('wiki_password_hash'),
  wikiIntro: text('wiki_intro').notNull().default(''),
  wikiShowChapterTitles: boolean('wiki_show_chapter_titles').notNull().default(false),
  /** On the public discover page (modules/wiki/discover): opt-in, open wikis without a password only. */
  wikiListed: boolean('wiki_listed').notNull().default(false),
  /**
   * Search engines may index the wiki (modules/wiki/seo): pages are sent with their content, and a
   * sitemap lists them. Opt-in, and open wikis without a password only, like the discover page.
   */
  wikiSearchEngines: boolean('wiki_search_engines').notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: deletedAt(),
});

export const worldMembers = pgTable(
  'world_members',
  {
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: roleEnum('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.worldId, t.userId] }),
    index('world_members_user_idx').on(t.userId),
  ],
);

/**
 * A link that lets whoever holds it join a world with a fixed role. Only a SHA-256 hash of the
 * secret is kept, so a leaked database does not leak working links. Cancelling deletes the row.
 */
export const worldInvites = pgTable(
  'world_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    role: roleEnum('role').notNull(),
    label: text('label').notNull().default(''),
    tokenHash: text('token_hash').notNull().unique(),
    /** Null = unlimited. */
    maxUses: integer('max_uses'),
    uses: integer('uses').notNull().default(0),
    /** Null = never expires. */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    /** Set for an invitation to one email address (stored in lower case); null for a plain link. */
    email: text('email'),
    /** When the person an emailed invitation was for turned it down. */
    declinedAt: timestamp('declined_at', { withTimezone: true }),
  },
  (t) => [
    index('world_invites_world_idx').on(t.worldId),
    index('world_invites_email_idx').on(t.email),
    // Whatever the code does, a link can never make an owner or be used past its limit.
    check('world_invites_not_owner_chk', sql`${t.role} <> 'owner'`),
    check('world_invites_uses_chk', sql`${t.maxUses} IS NULL OR ${t.uses} <= ${t.maxUses}`),
  ],
);

/**
 * Who joined, changed role, left, was removed, or took over a world. Names are copied in, so the
 * trail still reads right after an account is renamed or deleted.
 */
export const worldMemberEvents = pgTable(
  'world_member_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    userName: text('user_name').notNull(),
    role: text('role'),
    /** The invite link's note for a join, or "Player to Co-GM" for a role change. */
    detail: text('detail').notNull().default(''),
    actorName: text('actor_name'),
    createdAt: createdAt(),
  },
  (t) => [index('world_member_events_world_idx').on(t.worldId, t.createdAt)],
);

export const entityTypes = pgTable(
  'entity_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    name: text('name').notNull(),
    icon: text('icon').notNull(),
    color: text('color').notNull(),
    fieldSchema: jsonb('field_schema').$type<FieldDefinition[]>().notNull().default([]),
    isBuiltin: boolean('is_builtin').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    /** What the entry's two dates are called for this type: Born and Died, Founded and Fallen… */
    startLabel: text('start_label').notNull().default('Starts'),
    endLabel: text('end_label').notNull().default('Ends'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('entity_types_world_key_uq').on(t.worldId, t.key)],
);

export const entities = pgTable(
  'entities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    // Restrict: a type cannot be deleted while entities (including trashed ones) use it.
    typeId: uuid('type_id')
      .notNull()
      .references(() => entityTypes.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    aliases: text('aliases')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    summary: text('summary').notNull().default(''),
    fields: jsonb('fields').$type<Record<string, unknown>>().notNull().default({}),
    body: jsonb('body').$type<RichTextDoc>(),
    /** Derived from name, aliases, summary, body and fields on every write. */
    searchText: text('search_text').notNull().default(''),
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      sql`to_tsvector('simple'::regconfig, search_text)`,
    ),
    /**
     * The words only the GM can search by (M103): GM-only and date-held field values and the text
     * of date spoiler blocks, which the shared `search_text` leaves out. Empty or null for the
     * almost all entries that have none. Never read for any audience but the GM.
     */
    gmSearchText: text('gm_search_text'),
    /** Everything in `search_text` plus `gm_search_text`, but only where the latter is not empty. */
    gmSearchVector: tsvector('gm_search_vector').generatedAlwaysAs(
      sql`CASE WHEN coalesce(gm_search_text, '') = '' THEN ''::tsvector ELSE to_tsvector('simple'::regconfig, search_text || ' ' || gm_search_text) END`,
    ),
    visibility: visibilityEnum('visibility').notNull().default('gm'),
    /** Book nodes this entry is for; empty = shared across every book. */
    scopeBookIds: uuid('scope_book_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** In-world day numbers (see calendars): born/died, founded/fallen, begins/ends. */
    startDay: bigint('start_day', { mode: 'number' }),
    endDay: bigint('end_day', { mode: 'number' }),
    /**
     * Spoiler gate for the reader wiki: a chapter (or scene) of the manuscript. Readers who have
     * not read that far are not shown the entry. Null = never held back.
     */
    revealNodeId: uuid('reveal_node_id').references((): AnyPgColumn => manuscriptNodes.id, {
      onDelete: 'set null',
    }),
    /**
     * Reveal by in-world date (M100): the day number (same scale as startDay) from which players
     * and readers inside the app may see the entry, once the world's "today" has reached it. The
     * reader wiki shows it once the reader's chapter has reached that date. Null = no date gate.
     */
    revealDay: bigint('reveal_day', { mode: 'number' }),
    /**
     * Keys of GM-only fields the GM has shown to players for this entry (M100). Only meaningful
     * for fields the type marks GM-only; an encounter never opens up this way.
     */
    revealedFields: text('revealed_fields')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    index('entities_world_type_idx').on(t.worldId, t.typeId),
    index('entities_world_deleted_idx').on(t.worldId, t.deletedAt),
    index('entities_search_idx').using('gin', t.searchVector),
    index('entities_gm_search_idx').using('gin', t.gmSearchVector),
    index('entities_world_start_idx').on(t.worldId, t.startDay),
    // The entry lists page by name or by recent change; these let a page of 50 come straight off
    // the index in a world of any size.
    index('entities_world_name_idx')
      .on(t.worldId, sql`lower(${t.name})`, t.id)
      .where(sql`${t.deletedAt} is null`),
    index('entities_world_updated_idx')
      .on(t.worldId, t.updatedAt.desc().nullsFirst(), t.id.desc().nullsFirst())
      .where(sql`${t.deletedAt} is null`),
  ],
);

export const relationshipTypes = pgTable(
  'relationship_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    label: text('label').notNull(),
    inverseLabel: text('inverse_label').notNull(),
    isBuiltin: boolean('is_builtin').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('relationship_types_world_key_uq').on(t.worldId, t.key)],
);

export const relationships = pgTable(
  'relationships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    targetId: uuid('target_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    typeId: uuid('type_id')
      .notNull()
      .references(() => relationshipTypes.id, { onDelete: 'restrict' }),
    notes: text('notes').notNull().default(''),
    /** In-world day numbers; set once custom calendars exist. */
    validFromDay: bigint('valid_from_day', { mode: 'number' }),
    validToDay: bigint('valid_to_day', { mode: 'number' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    index('relationships_source_idx').on(t.sourceId),
    index('relationships_target_idx').on(t.targetId),
    index('relationships_world_idx').on(t.worldId),
  ],
);

export const tags = pgTable(
  'tags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('tags_world_name_uq').on(t.worldId, sql`lower(${t.name})`)],
);

export const entityTags = pgTable(
  'entity_tags',
  {
    entityId: uuid('entity_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.entityId, t.tagId] }), index('entity_tags_tag_idx').on(t.tagId)],
);

export const nodeKindEnum = pgEnum('manuscript_node_kind', NODE_KINDS);

/** The manuscript tree: book > (part >) chapter > scene. Only scenes have a body. */
export const manuscriptNodes = pgTable(
  'manuscript_nodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    kind: nodeKindEnum('kind').notNull(),
    parentId: uuid('parent_id').references((): AnyPgColumn => manuscriptNodes.id, {
      onDelete: 'cascade',
    }),
    title: text('title').notNull(),
    summary: text('summary').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    body: jsonb('body').$type<RichTextDoc>(),
    /** Text of the body, one block per line; kept so mentions can be rescanned cheaply. */
    plainText: text('plain_text').notNull().default(''),
    wordCount: integer('word_count').notNull().default(0),
    povId: uuid('pov_id').references(() => entities.id, { onDelete: 'set null' }),
    locationId: uuid('location_id').references(() => entities.id, { onDelete: 'set null' }),
    inWorldDate: text('in_world_date').notNull().default(''),
    /** The same date as a day number in the world's calendar; the text above is a free note. */
    inWorldDay: bigint('in_world_day', { mode: 'number' }),
    /** Soundtrack links for a scene, the same shape as an entry's; null when it has none. */
    soundtrack: jsonb('soundtrack').$type<LabelledLink[]>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('manuscript_nodes_world_idx').on(t.worldId),
    index('manuscript_nodes_parent_idx').on(t.parentId, t.sortOrder),
  ],
);

/** Derived: which entities each scene mentions, by name or alias. Rebuilt on scene/entity edits. */
export const sceneMentions = pgTable(
  'scene_mentions',
  {
    sceneId: uuid('scene_id')
      .notNull()
      .references(() => manuscriptNodes.id, { onDelete: 'cascade' }),
    entityId: uuid('entity_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    count: integer('count').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sceneId, t.entityId] }),
    index('scene_mentions_entity_idx').on(t.entityId),
  ],
);

export const mapStatusEnum = pgEnum('map_status', MAP_STATUSES);
export const featureKindEnum = pgEnum('map_feature_kind', FEATURE_KINDS);
export const featureSizeEnum = pgEnum('map_feature_size', FEATURE_SIZES);
export const lineStyleEnum = pgEnum('map_line_style', LINE_STYLES);

/**
 * An uploaded map image. Maps nest through `parentId` (world > region > city), which gives
 * the breadcrumbs. The image and its tiles live in file storage, under the map's ID.
 */
export const maps = pgTable(
  'maps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    // Deleting a map lifts its child maps to the top level rather than deleting them.
    parentId: uuid('parent_id').references((): AnyPgColumn => maps.id, { onDelete: 'set null' }),
    /** The entry this map shows, such as the Location it covers. */
    entityId: uuid('entity_id').references(() => entities.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    /** Who can open the map; new maps are the GM's until revealed. */
    visibility: visibilityEnum('visibility').notNull().default('gm'),
    status: mapStatusEnum('status').notNull().default('processing'),
    error: text('error').notNull().default(''),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    /** Goes up when the image is replaced; tile URLs carry it so browsers drop old tiles. */
    imageVersion: integer('image_version').notNull().default(1),
    /** Distance scale and travel paces; null until the GM sets one. */
    scale: jsonb('scale').$type<MapScale>(),
    /** Fog of war: other audiences see only the areas of kind "reveal". */
    fogEnabled: boolean('fog_enabled').notNull().default(false),
    /** Goes up each time the height field (height.u16) is saved; null = the map has none. */
    heightVersion: integer('height_version'),
    /** Relief settings, stored partially; null = the defaults. */
    relief: jsonb('relief').$type<Partial<Relief>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('maps_world_idx').on(t.worldId),
    index('maps_parent_idx').on(t.parentId),
    index('maps_entity_idx').on(t.entityId),
  ],
);

/** A named group of features on one map (political, trade routes…) that can be switched off. */
export const mapLayers = pgTable(
  'map_layers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    mapId: uuid('map_id')
      .notNull()
      .references(() => maps.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    visibleByDefault: boolean('visible_by_default').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index('map_layers_map_idx').on(t.mapId)],
);

/** Pins, labels, paths and regions drawn on a map. Points are fractions of the map's size. */
export const mapFeatures = pgTable(
  'map_features',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    mapId: uuid('map_id')
      .notNull()
      .references(() => maps.id, { onDelete: 'cascade' }),
    kind: featureKindEnum('kind').notNull(),
    points: jsonb('points').$type<MapPoint[]>().notNull(),
    label: text('label').notNull().default(''),
    notes: text('notes').notNull().default(''),
    /** Prep notes only the GM is ever sent. */
    gmNotes: text('gm_notes').notNull().default(''),
    // Deleting a layer puts its features back on the base map rather than deleting them.
    layerId: uuid('layer_id').references(() => mapLayers.id, { onDelete: 'set null' }),
    entityId: uuid('entity_id').references(() => entities.id, { onDelete: 'set null' }),
    linkMapId: uuid('link_map_id').references(() => maps.id, { onDelete: 'set null' }),
    /** Null = take the linked entry's icon and colour. */
    icon: text('icon'),
    color: text('color'),
    size: featureSizeEnum('size').notNull().default('md'),
    lineStyle: lineStyleEnum('line_style').notNull().default('solid'),
    minZoom: integer('min_zoom').notNull().default(0),
    /** For a journey: the in-world day at each stop (null where a stop has no date). */
    pointDays: jsonb('point_days').$type<(number | null)[]>(),
    /** When the feature holds, in-world days; an open end means no limit that side. */
    validFromDay: bigint('valid_from_day', { mode: 'number' }),
    validToDay: bigint('valid_to_day', { mode: 'number' }),
    visibility: visibilityEnum('visibility').notNull().default('gm'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('map_features_map_idx').on(t.mapId),
    index('map_features_world_idx').on(t.worldId),
    index('map_features_entity_idx').on(t.entityId),
    index('map_features_layer_idx').on(t.layerId),
  ],
);

/** A world's calendar. One per world; worlds without a row use the default calendar. */
export const calendars = pgTable('calendars', {
  id: uuid('id').primaryKey().defaultRandom(),
  worldId: uuid('world_id')
    .notNull()
    .unique()
    .references(() => worlds.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  definition: jsonb('definition').$type<CalendarDef>().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Further calendars beside the world's main one: other cultures count the same days differently. */
export const extraCalendars = pgTable(
  'extra_calendars',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    definition: jsonb('definition').$type<CalendarDef>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('extra_calendars_world_idx').on(t.worldId)],
);

/**
 * A change to an entry that takes effect at a scene or on a day. If the scene is deleted the
 * progression is kept, but unplaced, rather than silently losing what the writer recorded.
 */
export const progressions = pgTable(
  'progressions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    entityId: uuid('entity_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    note: text('note').notNull().default(''),
    sceneId: uuid('scene_id').references(() => manuscriptNodes.id, { onDelete: 'set null' }),
    day: bigint('day', { mode: 'number' }),
    changes: jsonb('changes').$type<ProgressionChanges>().notNull().default({}),
    visibility: visibilityEnum('visibility').notNull().default('gm'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('progressions_entity_idx').on(t.entityId),
    index('progressions_world_idx').on(t.worldId),
  ],
);

/**
 * Gallery images: a portrait or appearance of an entry (optionally tagged to a scene or an
 * in-world day), or a picture in the world's own gallery when `entityId` is null. The files are
 * kept in storage under the image's ID; uploads are re-saved as WebP at a bounded size.
 */
export const images = pgTable(
  'images',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    entityId: uuid('entity_id').references(() => entities.id, { onDelete: 'cascade' }),
    caption: text('caption').notNull().default(''),
    visibility: visibilityEnum('visibility').notNull().default('gm'),
    sceneId: uuid('scene_id').references(() => manuscriptNodes.id, { onDelete: 'set null' }),
    day: bigint('day', { mode: 'number' }),
    isPortrait: boolean('is_portrait').notNull().default(false),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    bytes: integer('bytes').notNull(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('images_world_idx').on(t.worldId),
    index('images_entity_idx').on(t.entityId),
    // An entry has at most one portrait, whatever the code does.
    uniqueIndex('images_one_portrait_uq')
      .on(t.entityId)
      .where(sql`${t.isPortrait}`),
  ],
);

/** A rollable table. Its rows are in `roll_table_rows`; a row's weight sets how often it comes up. */
export const rollTables = pgTable(
  'roll_tables',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    visibility: visibilityEnum('visibility').notNull().default('gm'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  // Tables chain to each other by name, so a name means one table in a world.
  (t) => [uniqueIndex('roll_tables_world_name_uq').on(t.worldId, sql`lower(${t.name})`)],
);

export const rollTableRows = pgTable(
  'roll_table_rows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tableId: uuid('table_id')
      .notNull()
      .references(() => rollTables.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull(),
    weight: integer('weight').notNull().default(1),
    text: text('text').notNull(),
  },
  (t) => [
    index('roll_table_rows_table_idx').on(t.tableId, t.sortOrder),
    check('roll_table_rows_weight_chk', sql`${t.weight} >= 1`),
  ],
);

/** The roll log: the latest rolls in a world, newest first. Old ones are pruned as new arrive. */
export const rolls = pgTable(
  'rolls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(),
    label: text('label').notNull(),
    summary: text('summary').notNull(),
    detail: jsonb('detail').$type<unknown>().notNull(),
    /** Only 'gm' or 'player'; the GM can show a roll to the table. */
    visibility: visibilityEnum('visibility').notNull().default('gm'),
    createdAt: createdAt(),
  },
  (t) => [
    index('rolls_world_created_idx').on(t.worldId, t.createdAt),
    check('rolls_kind_chk', sql`${t.kind} IN ('dice', 'table')`),
    check('rolls_visibility_chk', sql`${t.visibility} IN ('gm', 'player')`),
  ],
);

/** One GM's arrangement of widgets on their screen for a world (see `gmScreenSchema`). */
export const gmScreens = pgTable(
  'gm_screens',
  {
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    widgets: jsonb('widgets').$type<GmWidget[]>().notNull().default([]),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.worldId, t.userId] })],
);

/** A plot board: beats as columns, storylines as rows, cards in the cells. The author's own. */
export const plotBoards = pgTable(
  'plot_boards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** The structure it started from, for showing; the beats can be changed freely. */
    templateKey: text('template_key').notNull().default('blank'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('plot_boards_world_idx').on(t.worldId)],
);

export const plotBeats = pgTable(
  'plot_beats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => plotBoards.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    index('plot_beats_board_idx').on(t.boardId, t.sortOrder),
    // Lets a card point at "this beat of this board", so a card can never sit in another board's.
    uniqueIndex('plot_beats_board_id_uq').on(t.boardId, t.id),
  ],
);

export const plotThreads = pgTable(
  'plot_threads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => plotBoards.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color').notNull(),
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    index('plot_threads_board_idx').on(t.boardId, t.sortOrder),
    uniqueIndex('plot_threads_board_id_uq').on(t.boardId, t.id),
  ],
);

export const plotCards = pgTable(
  'plot_cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => plotBoards.id, { onDelete: 'cascade' }),
    beatId: uuid('beat_id').notNull(),
    threadId: uuid('thread_id').notNull(),
    title: text('title').notNull(),
    text: text('text').notNull().default(''),
    sceneId: uuid('scene_id').references(() => manuscriptNodes.id, { onDelete: 'set null' }),
    color: text('color'),
    /** Place within its cell, counted from 0. */
    sortOrder: integer('sort_order').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('plot_cards_board_idx').on(t.boardId),
    index('plot_cards_scene_idx').on(t.sceneId),
    // Deleting a beat or a storyline takes its cards with it.
    foreignKey({
      columns: [t.boardId, t.beatId],
      foreignColumns: [plotBeats.boardId, plotBeats.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.boardId, t.threadId],
      foreignColumns: [plotThreads.boardId, plotThreads.id],
    }).onDelete('cascade'),
  ],
);

/** Findings of the continuity checker that the author has said are intended. */
export const continuityDismissals = pgTable(
  'continuity_dismissals',
  {
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    /** The finding's key, which changes if the facts behind it do. */
    key: text('key').notNull(),
    dismissedBy: text('dismissed_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.worldId, t.key] })],
);

export const revisionKindEnum = pgEnum('revision_kind', REVISION_KINDS);

/**
 * A saved version of an entry or a scene. Exactly one of `entityId` and `nodeId` is set; the
 * snapshot in `content` is the whole of what restoring brings back.
 */
export const revisions = pgTable(
  'revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    entityId: uuid('entity_id').references(() => entities.id, { onDelete: 'cascade' }),
    nodeId: uuid('node_id').references(() => manuscriptNodes.id, { onDelete: 'cascade' }),
    /** A board's arrangement (M106). */
    boardId: uuid('board_id').references((): AnyPgColumn => boards.id, { onDelete: 'cascade' }),
    kind: revisionKindEnum('kind').notNull(),
    label: text('label').notNull().default(''),
    content: jsonb('content').$type<Record<string, unknown>>().notNull(),
    /** Hash of `content`, so an unchanged save adds nothing. */
    contentHash: text('content_hash').notNull(),
    title: text('title').notNull().default(''),
    words: integer('words').notNull().default(0),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('revisions_entity_idx').on(t.entityId, t.createdAt),
    index('revisions_node_idx').on(t.nodeId, t.createdAt),
    index('revisions_board_idx').on(t.boardId, t.createdAt),
    index('revisions_world_idx').on(t.worldId, t.createdAt),
    check(
      'revisions_one_subject_chk',
      sql`num_nonnulls(${t.entityId}, ${t.nodeId}, ${t.boardId}) = 1`,
    ),
  ],
);

/** One person's writing goals in one world. */
export const writingGoals = pgTable(
  'writing_goals',
  {
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    dailyWords: integer('daily_words'),
    totalWords: integer('total_words'),
    deadline: date('deadline', { mode: 'string' }),
    /** The zone this person's days are counted in. */
    timezone: text('timezone').notNull().default('UTC'),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.worldId, t.userId] })],
);

/** Net words written by one person on one calendar day (in their own zone). */
export const writingDays = pgTable(
  'writing_days',
  {
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    words: integer('words').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.worldId, t.userId, t.day] })],
);

/** A finished timed writing sprint. */
export const writingSprints = pgTable(
  'writing_sprints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    minutes: integer('minutes').notNull(),
    words: integer('words').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('writing_sprints_user_idx').on(t.worldId, t.userId, t.createdAt)],
);

/** A handout the GM can reveal to the players: some text and, optionally, one picture. */
export const handouts = pgTable(
  'handouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    /** The GM's until revealed. */
    visibility: visibilityEnum('visibility').notNull().default('gm'),
    /** When it was first shown to anyone besides the GM; null while hidden. */
    revealedAt: timestamp('revealed_at', { withTimezone: true }),
    /** Who showed it (or showed it again) last; null for handouts shown before this was kept. */
    revealedBy: text('revealed_by').references(() => user.id, { onDelete: 'set null' }),
    /** The picture, if any, lives in file storage under this handout's own id. */
    imageWidth: integer('image_width'),
    imageHeight: integer('image_height'),
    imageVersion: integer('image_version').notNull().default(0),
    /** What the handout belongs to, so it can be shown from there; each is cleared if that goes. */
    entityId: uuid('entity_id').references(() => entities.id, { onDelete: 'set null' }),
    sceneId: uuid('scene_id').references(() => manuscriptNodes.id, { onDelete: 'set null' }),
    mapFeatureId: uuid('map_feature_id').references(() => mapFeatures.id, { onDelete: 'set null' }),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('handouts_world_idx').on(t.worldId, t.revealedAt),
    index('handouts_entity_idx').on(t.entityId),
    index('handouts_scene_idx').on(t.sceneId),
    index('handouts_map_feature_idx').on(t.mapFeatureId),
  ],
);

/** A task on the world's to-do list, optionally about one entry. */
export const todos = pgTable(
  'todos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    notes: text('notes').notNull().default(''),
    done: boolean('done').notNull().default(false),
    doneAt: timestamp('done_at', { withTimezone: true }),
    entityId: uuid('entity_id').references(() => entities.id, { onDelete: 'set null' }),
    /** A real-world calendar date with no time or zone, read and written as 'YYYY-MM-DD'. */
    dueOn: date('due_on', { mode: 'string' }),
    /** 'low', 'normal' or 'high'. */
    priority: text('priority').notNull().default('normal'),
    /** Manual order: a short key made by the server, compared as plain text. */
    sortKey: text('sort_key').notNull().default(''),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('todos_world_idx').on(t.worldId, t.done, t.createdAt)],
);

/** A reusable starting point for new entries of one type, made from an existing entry. */
export const entryTemplates = pgTable(
  'entry_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    typeId: uuid('type_id')
      .notNull()
      .references(() => entityTypes.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    summary: text('summary').notNull().default(''),
    fields: jsonb('fields').$type<Record<string, unknown>>().notNull().default({}),
    body: jsonb('body').$type<RichTextDoc>(),
    visibility: visibilityEnum('visibility').notNull().default('gm'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('entry_templates_world_idx').on(t.worldId, t.typeId)],
);

/** One person's saved filters for a type's list, per world. */
export const savedFilters = pgTable(
  'saved_filters',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    typeId: uuid('type_id')
      .notNull()
      .references(() => entityTypes.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // A filter on a tag goes away with the tag, since it would otherwise show everything.
    tagId: uuid('tag_id').references(() => tags.id, { onDelete: 'cascade' }),
    visibility: visibilityEnum('visibility'),
    sort: text('sort').notNull().default('name'),
    createdAt: createdAt(),
  },
  (t) => [index('saved_filters_user_idx').on(t.worldId, t.userId, t.typeId)],
);

/** A remark on an entry or a scene; a reply points at the comment that starts its thread. */
export const comments = pgTable(
  'comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    entityId: uuid('entity_id').references(() => entities.id, { onDelete: 'cascade' }),
    nodeId: uuid('node_id').references(() => manuscriptNodes.id, { onDelete: 'cascade' }),
    /** A board (M106); `itemId` then optionally names the card or item on it the thread is pinned to. */
    boardId: uuid('board_id').references((): AnyPgColumn => boards.id, { onDelete: 'cascade' }),
    itemId: text('item_id'),
    parentId: uuid('parent_id').references((): AnyPgColumn => comments.id, {
      onDelete: 'cascade',
    }),
    authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    /** The words a thread is about (kept here, never in the document); see comment-anchor.ts. */
    anchor: jsonb('anchor').$type<CommentAnchor>(),
    /** Set on the comment that starts a thread once the thread is marked as dealt with. */
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('comments_entity_idx').on(t.entityId, t.createdAt),
    index('comments_node_idx').on(t.nodeId, t.createdAt),
    index('comments_board_idx').on(t.boardId, t.createdAt),
    index('comments_world_idx').on(t.worldId, t.resolvedAt),
    index('comments_world_created_idx').on(t.worldId, t.createdAt),
    check(
      'comments_one_subject_chk',
      sql`num_nonnulls(${t.entityId}, ${t.nodeId}, ${t.boardId}) = 1`,
    ),
    check('comments_item_chk', sql`${t.itemId} IS NULL OR ${t.boardId} IS NOT NULL`),
  ],
);

/**
 * A thread on the party board (M101): where the people of a world talk between sessions. A GM-only
 * thread is for the owner and co-GMs; nothing about it may reach anyone else. Removing a thread
 * is soft, like a post, so the GM can see what was said.
 */
export const boardThreads = pgTable(
  'board_threads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    category: text('category').notNull().default('general'),
    pinned: boolean('pinned').notNull().default(false),
    locked: boolean('locked').notNull().default(false),
    gmOnly: boolean('gm_only').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** When the newest post was written; threads are listed by it. */
    lastPostAt: timestamp('last_post_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: deletedAt(),
    /** The title as words to search by (M105). Whether anyone may search it is the query's call. */
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      sql`to_tsvector('simple'::regconfig, title)`,
    ),
  },
  (t) => [
    index('board_threads_world_idx').on(t.worldId, t.lastPostAt),
    index('board_threads_search_idx').using('gin', t.searchVector),
    check(
      'board_threads_category_chk',
      sql`${t.category} IN (${sql.join(
        BOARD_CATEGORIES.map((c) => sql.raw(`'${c}'`)),
        sql`, `,
      )})`,
    ),
  ],
);

/** One post in a thread. Removing one keeps the row (so the thread reads in order) and clears it on the way out. */
export const boardPosts = pgTable(
  'board_posts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => boardThreads.id, { onDelete: 'cascade' }),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
    /** Plain text with mention and entry-link tokens (see shared party-board.ts). */
    body: text('body').notNull(),
    /** The entry this was posted as ("in character"); shown only to people who can see it. */
    asCharacterId: uuid('as_character_id').references(() => entities.id, { onDelete: 'set null' }),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    createdAt: createdAt(),
    deletedAt: deletedAt(),
    /**
     * The words of the body to search by (M105). An entry link holds only an id, so it adds
     * nothing, and a mention counts as the person's name. Whether anyone may search it (the
     * thread's audience, a removed post) is the query's call, never this column's.
     */
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      sql`to_tsvector('simple'::regconfig, regexp_replace(regexp_replace(body, '\\[\\[entry:[0-9A-Fa-f-]{36}\\]\\]', ' ', 'g'), '@\\[([^]]*)\\]\\(user:[^)]*\\)', '@\\1', 'g'))`,
    ),
  },
  (t) => [
    index('board_posts_thread_idx').on(t.threadId, t.createdAt),
    index('board_posts_search_idx').using('gin', t.searchVector),
  ],
);

/**
 * Who follows or has muted a thread, when that differs from the default (M105). By default a
 * thread's starter and everyone who has posted in it follow it. A 'follow' row adds someone else,
 * and a 'mute' row takes a default follower out. No row means the default.
 */
export const boardFollows = pgTable(
  'board_follows',
  {
    threadId: uuid('thread_id')
      .notNull()
      .references(() => boardThreads.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    mode: text('mode').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.threadId, t.userId] }),
    index('board_follows_user_idx').on(t.worldId, t.userId),
    check('board_follows_mode_chk', sql`${t.mode} IN ('follow', 'mute')`),
  ],
);

/** When a member last opened a thread; posts after it, by others, are their unread. */
export const boardReads = pgTable(
  'board_reads',
  {
    threadId: uuid('thread_id')
      .notNull()
      .references(() => boardThreads.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.threadId, t.userId] }),
    index('board_reads_user_idx').on(t.worldId, t.userId),
  ],
);

/**
 * Something a person should hear about in a world: a mention in a comment or on the party
 * board, or an answer in a comment thread they are in. One row for each person and comment or
 * post. It holds no text of its own; the comment or post and what it is about are read when it is listed, and only while the person can still
 * see that subject, so a change of visibility or role takes effect straight away.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    commentId: uuid('comment_id').references(() => comments.id, { onDelete: 'cascade' }),
    /** Set instead of `commentId` for a mention on the party board. */
    boardPostId: uuid('board_post_id').references(() => boardPosts.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').references(() => user.id, { onDelete: 'set null' }),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('notifications_user_comment_uq').on(t.userId, t.commentId),
    uniqueIndex('notifications_user_board_post_uq').on(t.userId, t.boardPostId),
    check('notifications_one_source_chk', sql`num_nonnulls(${t.commentId}, ${t.boardPostId}) = 1`),
    index('notifications_user_idx').on(t.userId, t.worldId, t.createdAt),
  ],
);

/**
 * A player's private notes on an entry. One row for each person and entry, kept by that person
 * and readable by the GM; other players never see them.
 */
export const entityJournals = pgTable(
  'entity_journals',
  {
    entityId: uuid('entity_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.entityId, t.userId] }),
    index('entity_journals_user_idx').on(t.worldId, t.userId),
  ],
);

/**
 * How two entries stand with each other. A pair is stored once, with the smaller id first, so
 * A and B is the same row as B and A.
 */
export const diplomacyScores = pgTable(
  'diplomacy_scores',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    lowId: uuid('low_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    highId: uuid('high_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    score: integer('score').notNull(),
    notes: text('notes').notNull().default(''),
    visibility: visibilityEnum('visibility').notNull().default('gm'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('diplomacy_scores_pair_uq').on(t.lowId, t.highId),
    index('diplomacy_scores_world_idx').on(t.worldId),
    check('diplomacy_scores_range', sql`${t.score} between -100 and 100`),
    check('diplomacy_scores_order', sql`${t.lowId} < ${t.highId}`),
  ],
);

/**
 * A board: a free canvas of entry cards, notes, pictures, frames and arrows, or a mood board. The
 * whole arrangement is one document (see `boardDocSchema`); `version` rises with every save of it
 * so that two people editing cannot silently overwrite each other.
 */
export const boards = pgTable(
  'boards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('canvas'),
    /** Shown to players, minus whatever they may not see. */
    shared: boolean('shared').notNull().default(false),
    doc: jsonb('doc').$type<BoardDoc>().notNull().default({ items: [], links: [] }),
    version: integer('version').notNull().default(0),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('boards_world_idx').on(t.worldId, t.updatedAt),
    check('boards_kind_chk', sql`${t.kind} IN ('canvas', 'mood')`),
  ],
);

/**
 * A Discord channel a world posts to. The address is a credential, so it is kept encrypted
 * (lib/secret-box.ts) and is never sent back to the client; see modules/webhooks.
 */
export const worldWebhooks = pgTable(
  'world_webhooks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    urlCiphertext: text('url_ciphertext').notNull(),
    /** Which things are posted: handout_shown, roll_shared, entry_posted. */
    events: text('events')
      .array()
      .notNull()
      .default(sql`'{handout_shown,roll_shared,entry_posted}'::text[]`),
    enabled: boolean('enabled').notNull().default(true),
    /** What Discord answered the last time something was sent, for the settings page. */
    lastStatus: integer('last_status'),
    lastError: text('last_error'),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('world_webhooks_world_idx').on(t.worldId)],
);

/**
 * How far a signed-in person has read in a world's reader wiki: one row per person and world, so
 * it follows them to another device. Private to the reader: no endpoint lists anyone else's. The
 * place is a chapter id, `start` or `end` (as in the wiki's `?chapter=`), with no foreign key so
 * a deleted chapter just reads as the start.
 */
export const readerProgress = pgTable(
  'reader_progress',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    chapter: text('chapter').notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.worldId] })],
);

/**
 * A world's variables: flags, numbers and words the GM sets (`war_started` = yes, `year` = 3) that
 * "show only when" blocks in articles read. Names are unique within a world whatever the case.
 * GM-only: no endpoint sends a variable, or its value, to anyone else. The value is kept as text
 * ("true"/"false", a number, or the words) and read by `kind`.
 */
export const worldVariables = pgTable(
  'world_variables',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind', { enum: VARIABLE_KINDS }).notNull(),
    value: text('value').notNull(),
    note: text('note').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('world_variables_world_name_uq').on(t.worldId, sql`lower(${t.name})`)],
);

/**
 * Page views of a world's public wiki, counted a day at a time (UTC) for each page. Nothing about
 * a reader is kept: no address, no browser, no identifier, only how many times a page was opened.
 * `target` is an entry's or map's id, or empty for the front page, timeline, connections and the
 * list of maps. It has no foreign key, so a deleted entry's past counts stay in the totals.
 * Rows older than 400 days are deleted.
 */
export const wikiViews = pgTable(
  'wiki_views',
  {
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    kind: text('kind').notNull(),
    target: text('target').notNull().default(''),
    count: integer('count').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.worldId, t.day, t.kind, t.target] })],
);

/** A rough count of different readers each day. A number only: the readers behind it are not kept. */
export const wikiVisitors = pgTable(
  'wiki_visitors',
  {
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.worldId, t.day] })],
);

/**
 * Someone who follows a world's public wiki. Followers are not members: they can read only what
 * the public wiki shows. The owner sees how many there are, never who. `seenAt` is when they last
 * cleared their notifications; `lastDigestAt` is when the last summary email went out.
 */
export const wikiFollows = pgTable(
  'wiki_follows',
  {
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    emailDigest: boolean('email_digest').notNull().default(false),
    seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastDigestAt: timestamp('last_digest_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.worldId, t.userId] }),
    index('wiki_follows_user_idx').on(t.userId),
  ],
);

/**
 * An entry that has just become readable on the public wiki, for the people following it. One row
 * for each entry (not for each follower), written by a trigger on `entities` whenever an entry
 * turns public, loses its chapter gate or comes back from the Trash while the world has
 * followers. It holds no text: the name is read when it is listed, and only if the entry is still
 * public, live and not held back, so a later change to private takes effect at once.
 */
export const wikiUpdates = pgTable(
  'wiki_updates',
  {
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    entityId: uuid('entity_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.worldId, t.entityId] }),
    index('wiki_updates_world_idx').on(t.worldId, t.createdAt),
  ],
);

/**
 * A password on one page of the public wiki, for beta readers. One row for each locked entry; a
 * scrypt hash, like the wiki's own password. It lives in its own table so it can never travel with
 * an entry row (exports, copies, search). Readers who give it keep a pass for that page, signed
 * with this hash, so changing or removing the password ends every pass.
 */
export const wikiPagePasswords = pgTable(
  'wiki_page_passwords',
  {
    entityId: uuid('entity_id')
      .primaryKey()
      .references(() => entities.id, { onDelete: 'cascade' }),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    passwordHash: text('password_hash').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('wiki_page_passwords_world_idx').on(t.worldId)],
);

/**
 * A proposal to play (M104): the GM suggests real-world times, members answer, the GM confirms
 * one. `label` is the name players, the calendar and Discord see; the linked session entry (which
 * may be GM-only) is never shown to anyone but a GM. Once confirmed, `startsAt` and `endsAt` hold
 * the chosen moment in UTC; cancelling keeps them (so a calendar feed can say it was cancelled).
 * `revision` goes up whenever the time changes or the session is cancelled (the calendar's SEQUENCE).
 * `reminderSentAt` claims the 24-hour reminder so two runs of the job never send it twice.
 */
export const sessionPolls = pgTable(
  'session_polls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    entityId: uuid('entity_id').references(() => entities.id, { onDelete: 'set null' }),
    label: text('label').notNull(),
    note: text('note').notNull().default(''),
    status: text('status').notNull().default('open'),
    chosenOptionId: uuid('chosen_option_id'),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    revision: integer('revision').notNull().default(0),
    reminderSentAt: timestamp('reminder_sent_at', { withTimezone: true }),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('session_polls_world_idx').on(t.worldId, t.status),
    index('session_polls_starts_idx').on(t.startsAt),
    check(
      'session_polls_status_chk',
      sql`${t.status} IN ('open', 'closed', 'scheduled', 'cancelled')`,
    ),
  ],
);

/** One time a poll proposes: a start (UTC) and a length. */
export const sessionPollOptions = pgTable(
  'session_poll_options',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pollId: uuid('poll_id')
      .notNull()
      .references(() => sessionPolls.id, { onDelete: 'cascade' }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    durationMinutes: integer('duration_minutes').notNull(),
    position: integer('position').notNull().default(0),
  },
  (t) => [
    index('session_poll_options_poll_idx').on(t.pollId, t.position),
    check('session_poll_options_duration_chk', sql`${t.durationMinutes} BETWEEN 15 AND 720`),
  ],
);

/** One person's answer to one time: yes, maybe or no, with a short comment. */
export const sessionPollAnswers = pgTable(
  'session_poll_answers',
  {
    optionId: uuid('option_id')
      .notNull()
      .references(() => sessionPollOptions.id, { onDelete: 'cascade' }),
    pollId: uuid('poll_id')
      .notNull()
      .references(() => sessionPolls.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    answer: text('answer').notNull(),
    comment: text('comment').notNull().default(''),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.optionId, t.userId] }),
    index('session_poll_answers_poll_idx').on(t.pollId),
    check('session_poll_answers_answer_chk', sql`${t.answer} IN ('yes', 'maybe', 'no')`),
  ],
);

/**
 * A person's private calendar feed: one link for the scheduled sessions of every world they are
 * in. Only a SHA-256 hash of the secret is kept, like invite links; making a new link or turning
 * the feed off replaces or deletes the row, so the old address stops working at once.
 */
export const sessionCalendarFeeds = pgTable('session_calendar_feeds', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: createdAt(),
});

/** Members who want an email about 24 hours before a scheduled session of a world. */
export const sessionReminderOptins = pgTable(
  'session_reminder_optins',
  {
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** The person's own time zone, so the email can give the time their way. */
    timeZone: text('time_zone'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.worldId, t.userId] }),
    index('session_optins_user_idx').on(t.userId),
  ],
);

/**
 * A person's content library (M111): reusable things kept once and copied into any world they
 * edit. Every user has one personal library, made on first use; shared libraries have members.
 * The owner is the user in `ownerId`; everyone else is in content_library_members. Deleting the
 * owner's account deletes the library (see modules/library/service.ts for the hand-over first).
 */
export const contentLibraries = pgTable(
  'content_libraries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('content_libraries_owner_idx').on(t.ownerId),
    // One personal library per person.
    uniqueIndex('content_libraries_personal_uq')
      .on(t.ownerId)
      .where(sql`${t.kind} = 'personal'`),
    check('content_libraries_kind_chk', sql`${t.kind} IN ('personal', 'shared')`),
  ],
);

/** A person in a shared library besides its owner: an editor adds and removes, a viewer only copies. */
export const contentLibraryMembers = pgTable(
  'content_library_members',
  {
    libraryId: uuid('library_id')
      .notNull()
      .references(() => contentLibraries.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.libraryId, t.userId] }),
    index('content_library_members_user_idx').on(t.userId),
    check('content_library_members_role_chk', sql`${t.role} IN ('editor', 'viewer')`),
  ],
);

/**
 * One thing in a library: a frozen copy (the snapshot) of an entry, table, entry type or template,
 * taken through the audience of whoever saved it. It points at nothing in any world: the source
 * world is kept as an id and a name for the page only, with no foreign key, so deleting a world
 * never touches what was saved from it.
 */
export const contentLibraryItems = pgTable(
  'content_library_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    libraryId: uuid('library_id')
      .notNull()
      .references(() => contentLibraries.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    note: text('note').notNull().default(''),
    snapshot: jsonb('snapshot').$type<LibrarySnapshot>().notNull(),
    /** What the snapshot takes up written out, for the size caps. */
    bytes: integer('bytes').notNull(),
    /** A line about what is in it, worked out when it was saved. */
    detail: text('detail').notNull().default(''),
    typeName: text('type_name'),
    gameSystem: text('game_system'),
    /** Something was left out of the snapshot because of who saved it. */
    leftOut: boolean('left_out').notNull().default(false),
    /**
     * The snapshot holds the GM's secrets (saved by a GM into a library only co-GMs of that world
     * are in). Only those who are owner or co-GM of the source world, and whoever saved it, are
     * shown the item; to anyone else it does not exist.
     */
    gmContent: boolean('gm_content').notNull().default(false),
    sourceWorldId: uuid('source_world_id'),
    sourceWorldName: text('source_world_name'),
    addedBy: text('added_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('content_library_items_library_idx').on(t.libraryId, t.kind),
    index('content_library_items_name_idx').on(t.libraryId, sql`lower(${t.name})`),
    check(
      'content_library_items_kind_chk',
      sql`${t.kind} IN ('entry', 'table', 'type', 'template')`,
    ),
  ],
);

/*
 * Prompts, challenges and featured worlds (M110). These belong to the whole site, not to a
 * world, except what a person links from their own world (`challenge_participants` and
 * `challenge_answers`), which goes with the world when it is deleted and is never copied.
 */

/** A writing prompt an administrator added. The built-in ones live in packages/shared. */
export const writingPrompts = pgTable('writing_prompts', {
  id: uuid('id').primaryKey().defaultRandom(),
  topic: text('topic').notNull(),
  text: text('text').notNull(),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
});

/** A challenge an administrator set up. Dates are UTC days; it runs through the end date. */
export const challenges = pgTable(
  'challenges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOn: date('ends_on', { mode: 'string' }).notNull(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('challenges_dates_idx').on(t.endsOn, t.startsOn),
    check('challenges_dates_chk', sql`${t.endsOn} >= ${t.startsOn}`),
  ],
);

/** One prompt of a challenge, with its words copied in so a later change to a list never moves it. */
export const challengePrompts = pgTable(
  'challenge_prompts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    challengeId: uuid('challenge_id')
      .notNull()
      .references(() => challenges.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    text: text('text').notNull(),
  },
  (t) => [index('challenge_prompts_challenge_idx').on(t.challengeId, t.position)],
);

/** A person taking part, with the world their answers come from. One row for each person. */
export const challengeParticipants = pgTable(
  'challenge_participants',
  {
    challengeId: uuid('challenge_id')
      .notNull()
      .references(() => challenges.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.challengeId, t.userId] }),
    index('challenge_participants_user_idx').on(t.userId),
    index('challenge_participants_world_idx').on(t.worldId),
  ],
);

/**
 * An entry linked as someone's answer to a prompt. It holds no text: what may be shown is worked
 * out when the page is read, from the entry as it is then. The entry leaving the database
 * removes the answer; the Trash does not, but a trashed entry is never shown.
 */
export const challengeAnswers = pgTable(
  'challenge_answers',
  {
    promptId: uuid('prompt_id')
      .notNull()
      .references(() => challengePrompts.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    challengeId: uuid('challenge_id')
      .notNull()
      .references(() => challenges.id, { onDelete: 'cascade' }),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    entityId: uuid('entity_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.promptId, t.userId] }),
    index('challenge_answers_challenge_idx').on(t.challengeId, t.userId),
    index('challenge_answers_world_idx').on(t.worldId),
    index('challenge_answers_entity_idx').on(t.entityId),
  ],
);

/** A world an administrator picked for the Featured row on the discover page, with a short note. */
export const featuredWorlds = pgTable('featured_worlds', {
  worldId: uuid('world_id')
    .primaryKey()
    .references(() => worlds.id, { onDelete: 'cascade' }),
  note: text('note').notNull().default(''),
  featuredBy: text('featured_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
});
