import { z } from 'zod';
import type { FieldDefinition } from './entity-type';
import { idSchema } from './common';
import type { RichTextDoc } from './entity';
import type { GameSystem } from '../system-pack';

/*
 * The content library (M111). A person keeps reusable things once (a monster with its stat block,
 * an NPC, a rollable table, an entry type, an entry template) and pulls them into any world they
 * edit. Everyone has a personal library; a person can also make shared libraries and add people
 * they share a world with. Libraries live outside worlds.
 *
 * An item is a frozen copy, a "snapshot", taken through the audience of whoever saved it: a
 * player's copy holds only what that player could see. See library.ts for how a snapshot is made.
 */

export const LIBRARY_KINDS = ['personal', 'shared'] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

/** What a person is in a library: its owner, or a member who can add and remove, or only copy. */
export const LIBRARY_ROLES = ['owner', 'editor', 'viewer'] as const;
export type LibraryRole = (typeof LIBRARY_ROLES)[number];
export const LIBRARY_ROLE_LABELS: Record<LibraryRole, string> = {
  owner: 'Owner',
  editor: 'Editor',
  viewer: 'Viewer',
};
/** The roles a member can be given. */
export const LIBRARY_MEMBER_ROLES = ['editor', 'viewer'] as const;
export type LibraryMemberRole = (typeof LIBRARY_MEMBER_ROLES)[number];
export const LIBRARY_MEMBER_ROLE_HELP: Record<LibraryMemberRole, string> = {
  editor: 'Can add and remove items, and copy them into worlds',
  viewer: 'Can look and copy items into worlds',
};

export const LIBRARY_ITEM_KINDS = ['entry', 'table', 'type', 'template'] as const;
export type LibraryItemKind = (typeof LIBRARY_ITEM_KINDS)[number];
export const LIBRARY_ITEM_KIND_LABELS: Record<LibraryItemKind, string> = {
  entry: 'Entry',
  table: 'Table',
  type: 'Entry type',
  template: 'Template',
};

/** How many items one library holds. */
export const MAX_LIBRARY_ITEMS = 2000;
/** The most one item's snapshot can take up once written out (the API body limit is 2 MB). */
export const MAX_LIBRARY_ITEM_BYTES = 256 * 1024;
/** The most all the snapshots of one library add up to. */
export const MAX_LIBRARY_BYTES = 64 * 1024 * 1024;
/** Shared libraries one person can own, and people in one (besides its owner). */
export const MAX_SHARED_LIBRARIES = 20;
export const MAX_LIBRARY_MEMBERS = 50;
export const MAX_LIBRARY_NOTE = 500;
export const LIBRARY_ITEM_PAGE = 50;

/** Shown wherever someone saves into a shared library. */
export const SHARED_LIBRARY_NOTE =
  'Secret blocks and GM-only fields are left out of shared libraries';
export const PERSONAL_LIBRARY_NAME = 'My library';

const nameSchema = z.string().trim().min(1, 'Give it a name').max(120);
const libraryNameSchema = z.string().trim().min(1, 'Give the library a name').max(80);

export const libraryCreateSchema = z.object({ name: libraryNameSchema });
export type LibraryCreateInput = z.input<typeof libraryCreateSchema>;
export const libraryUpdateSchema = z.object({ name: libraryNameSchema });
export type LibraryUpdateInput = z.input<typeof libraryUpdateSchema>;

export const libraryMemberAddSchema = z.object({
  userId: z.string().min(1).max(200),
  role: z.enum(LIBRARY_MEMBER_ROLES).default('viewer'),
});
export type LibraryMemberAddInput = z.input<typeof libraryMemberAddSchema>;
export const libraryMemberUpdateSchema = z.object({ role: z.enum(LIBRARY_MEMBER_ROLES) });
export type LibraryMemberUpdateInput = z.input<typeof libraryMemberUpdateSchema>;

export const libraryParamsSchema = z.object({ libraryId: idSchema });
export const libraryMemberParamsSchema = z.object({
  libraryId: idSchema,
  userId: z.string().min(1).max(200),
});
export const libraryItemParamsSchema = z.object({ libraryId: idSchema, itemId: idSchema });

export const libraryItemUpdateSchema = z
  .object({
    name: nameSchema.optional(),
    note: z.string().trim().max(MAX_LIBRARY_NOTE).optional(),
  })
  .refine((value) => value.name !== undefined || value.note !== undefined, {
    message: 'Nothing to change',
  });
export type LibraryItemUpdateInput = z.input<typeof libraryItemUpdateSchema>;

export const libraryItemListQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  kind: z.enum(LIBRARY_ITEM_KINDS).optional(),
  /** Where the last page ended (an offset); left out for the first page. */
  cursor: z.coerce.number().int().min(0).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(LIBRARY_ITEM_PAGE),
});
export type LibraryItemListQuery = z.input<typeof libraryItemListQuerySchema>;

/** Saving something of a world into a library: the item's kind and the id it has in that world. */
export const librarySaveSchema = z.object({
  libraryId: idSchema,
  kind: z.enum(LIBRARY_ITEM_KINDS),
  sourceId: idSchema,
  /** Left out, the item keeps the name it has. */
  name: nameSchema.optional(),
  note: z.string().trim().max(MAX_LIBRARY_NOTE).default(''),
});
export type LibrarySaveInput = z.input<typeof librarySaveSchema>;

/** Which of the world's own libraries the world pages ask about. */
export const libraryPlanQuerySchema = z.object({ libraryId: idSchema, itemId: idSchema });

/**
 * Copying an item into the world. For an entry or a template, `typeId` picks an existing type
 * (fields are matched by key) and `bringType` makes the type from the item first; with neither,
 * the world's type with the same key is used if there is one.
 */
export const libraryCopySchema = z.object({
  libraryId: idSchema,
  itemId: idSchema,
  typeId: idSchema.optional(),
  bringType: z.boolean().default(false),
});
export type LibraryCopyInput = z.input<typeof libraryCopySchema>;

// ---- What is stored ---------------------------------------------------------------------------

interface SnapshotBase {
  /** The game system a stat block in this item is for; null when there is none. */
  gameSystem: GameSystem | null;
}

/** The look of the type an item was saved with, so it can be made again in another world. */
export interface SnapshotType {
  key: string;
  name: string;
  icon: string;
  color: string;
  startLabel: string;
  endLabel: string;
  /** Only the fields the saver could see (see library.ts), with nothing that points into a world. */
  fieldSchema: FieldDefinition[];
}

export interface EntrySnapshot extends SnapshotBase {
  kind: 'entry';
  type: SnapshotType;
  aliases: string[];
  summary: string;
  fields: Record<string, unknown>;
  body: RichTextDoc | null;
  /** Tags by name; they are found or made in the world the entry is copied into. */
  tags: string[];
}

export interface TableSnapshot extends SnapshotBase {
  kind: 'table';
  description: string;
  rows: { weight: number; text: string }[];
  /** The tables its rows roll into (`{{Other table}}`), by name. */
  chained: string[];
}

export interface TypeSnapshot extends SnapshotBase {
  kind: 'type';
  type: SnapshotType;
}

export interface TemplateSnapshot extends SnapshotBase {
  kind: 'template';
  type: SnapshotType;
  summary: string;
  fields: Record<string, unknown>;
  body: RichTextDoc | null;
}

export type LibrarySnapshot = EntrySnapshot | TableSnapshot | TypeSnapshot | TemplateSnapshot;

// ---- What the pages are sent ------------------------------------------------------------------

export interface LibrarySummary {
  id: string;
  name: string;
  kind: LibraryKind;
  /** What the signed-in person is here. */
  role: LibraryRole;
  owner: { id: string; name: string };
  /** People besides the owner. */
  memberCount: number;
  /** Items the person can see (some GM-only items of a shared library are not shown to everyone). */
  itemCount: number;
  createdAt: string;
}

export interface LibraryMember {
  userId: string;
  name: string;
  role: LibraryRole;
  joinedAt: string;
}

/** Someone who shares at least one world with the signed-in person: a name to pick from. */
export interface LibraryPerson {
  id: string;
  name: string;
}

export interface LibraryItemSummary {
  id: string;
  libraryId: string;
  kind: LibraryItemKind;
  name: string;
  note: string;
  /** A line about what is in it: the type of an entry, the rows of a table, the fields of a type. */
  detail: string;
  /** The type of an entry or template (its name), for filtering and for the copy dialog. */
  typeName: string | null;
  gameSystem: GameSystem | null;
  /** Something was left out because of who saved it: secret blocks, GM-only fields. */
  leftOut: boolean;
  /** Holds the GM's secrets too: saved by a GM into a library only co-GMs of that world are in. */
  gmContent: boolean;
  sourceWorldName: string | null;
  addedBy: { id: string; name: string } | null;
  bytes: number;
  createdAt: string;
  updatedAt: string;
}

export interface LibraryItem extends LibraryItemSummary {
  snapshot: LibrarySnapshot;
}

export interface LibraryItemPage {
  items: LibraryItemSummary[];
  nextCursor: number | null;
  /** How many items match, over all pages. */
  total: number;
}

/** What came of a save: the item, and short notes about what was left out. */
export interface LibrarySaveResult {
  item: LibraryItemSummary;
  notes: string[];
}

/** What copying an item into a world would do, so the dialog can ask the right questions. */
export interface LibraryCopyPlan {
  kind: LibraryItemKind;
  name: string;
  /** An entry or template: the type of the item. */
  itemType: { key: string; name: string } | null;
  /** The world's type with the same key, if there is one. */
  matchTypeId: string | null;
  /** The world's types, to pick one when there is no match (or to pick another). */
  types: { id: string; key: string; name: string }[];
  /** The item's type can be made in the world. */
  canBringType: boolean;
  /** An entry type or table: the name is already used in the world, so it gets a number. */
  nameTaken: boolean;
  /** Tables the item's rows roll into that the world does not have. */
  missingTables: string[];
  gameSystem: GameSystem | null;
  /** The world has no game system switched on, and the item has a stat block. */
  noPackNote: string | null;
  notes: string[];
}

export interface LibraryCopyResult {
  kind: LibraryItemKind;
  /** The id of what was made in the world. */
  id: string;
  name: string;
  /** Where to find it, as a path under the world. */
  path: string;
  notes: string[];
}
