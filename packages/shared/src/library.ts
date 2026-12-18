import type { Audience } from './audience';
import { bodyForAudience, hasConditionalBlocks } from './conditional-blocks';
import type { VariableValues } from './conditions';
import {
  buildFieldValuesSchema,
  fieldSchemaFor,
  fieldValuesFor,
  shownGmOnlyFields,
} from './fields';
import { hasSecretBlocks } from './secret-blocks';
import { isPf2eStatBlockValue } from './pf2e-stat-block';
import { anyStatBlockSummary, readAnyStatBlock } from './stat-block-any';
import type { RichTextDoc } from './schemas/entity';
import type { FieldDefinition } from './schemas/entity-type';
import { parseCurly } from './generators';
import type {
  EntrySnapshot,
  LibrarySnapshot,
  SnapshotType,
  TableSnapshot,
  TemplateSnapshot,
  TypeSnapshot,
} from './schemas/library';
import type { GameSystem } from './system-pack';

/*
 * Making library snapshots (M111). Everything here is a pure function of what the caller read,
 * so the rule that decides what a snapshot may hold is one place, tested without a database.
 *
 * The rule: a snapshot is made through the audience of whoever saves it. The GM's own copy (a
 * personal library, or a shared one only co-GMs of the world are in) keeps everything. Anyone
 * else gets the copy that audience would be sent: GM-only fields and their names, fields that wait
 * for a day that has not come, secret blocks, "show only when" blocks judged by the world's
 * variables, spoiler blocks that wait for a day.
 *
 * Whatever the audience, nothing in a snapshot points into the world it came from: links to other
 * entries become plain names, wares lose the entry they were linked to, an encounter's list of
 * creatures is not kept, embedded maps, tables and timelines are taken out of the text, and the
 * chapter a field or spoiler waits for is forgotten.
 */

/** Who the snapshot is made for, and what that audience may see of this entry. */
export interface SaveView {
  /** `gm` keeps everything; any other audience is cut down exactly as that audience would see it. */
  audience: Audience;
  /** The world's "today", which opens what waits for a day; null when it has none. */
  today: number | null;
  /** The world's variables, to judge "show only when" blocks; null leaves every such block out. */
  variables: VariableValues | null;
  /** GM-only fields the GM showed to players on this entry; read only for the player audience. */
  revealed?: readonly string[];
}

/** One snapshot with what it took to make it, for the notes shown after saving. */
export interface BuiltSnapshot<T extends LibrarySnapshot = LibrarySnapshot> {
  snapshot: T;
  /** Something was left out because of the audience (secret blocks, GM-only fields, a held-back day). */
  leftOut: boolean;
  /** The snapshot can hold the GM's secrets: only for the GM's own full copy. */
  gmContent: boolean;
  notes: string[];
}

export const LIBRARY_NOTE_PICTURES = 'Pictures are not kept in the library';
export const LIBRARY_NOTE_LINKS = 'Links to other entries are kept as plain names';
export const LIBRARY_NOTE_ENCOUNTER = 'An encounter’s list of creatures is not kept';
export const LIBRARY_NOTE_LEFT_OUT = 'Secret blocks and GM-only fields were left out';

// ---- Text ---------------------------------------------------------------------------------------

interface DocNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: unknown[];
  marks?: { type?: string; attrs?: Record<string, unknown> }[];
  [key: string]: unknown;
}

const isNode = (value: unknown): value is DocNode => Boolean(value) && typeof value === 'object';

/** Embeds that show something of the world they were written in. */
const WORLD_EMBEDS = new Set(['mapEmbed', 'tableRoll', 'timelineEmbed']);

/** An address inside the app: a page of a world (or its wiki), or any link that names an entry. */
const ENTRY_PATH = /\/e\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
function isWorldLink(href: unknown): boolean {
  if (typeof href !== 'string') return false;
  return /^\/(?:w|wiki)\//.test(href) || ENTRY_PATH.test(href);
}

/** What `docForLibrary` changed, for the notes. */
export interface DocCleanup {
  doc: RichTextDoc | null;
  /** A link to something in the world was turned into plain text. */
  linksRemoved: boolean;
  /** A map, table or timeline embed was taken out. */
  embedsRemoved: boolean;
}

/**
 * An article with nothing in it that points into the world it was written in: links to entries
 * (and any page of the world) become plain text, embedded maps, tables and timelines are taken
 * out, and the chapter a spoiler block waits for is forgotten (a block that waits for an in-world
 * day keeps the day). Secret and conditional blocks are not touched here; that is the audience's
 * decision (see `bodyForAudience`).
 */
export function docForLibrary(doc: RichTextDoc | null): DocCleanup {
  const state = { linksRemoved: false, embedsRemoved: false };
  if (!doc) return { doc: null, ...state };
  const clean = (list: unknown[]): unknown[] =>
    list.flatMap((child) => {
      if (!isNode(child)) return [child];
      if (child.type && WORLD_EMBEDS.has(child.type)) {
        state.embedsRemoved = true;
        return [];
      }
      let next: DocNode = child;
      if (Array.isArray(child.marks) && child.marks.length > 0) {
        const marks = child.marks.filter((mark) => {
          const drop = mark?.type === 'link' && isWorldLink(mark.attrs?.href);
          if (drop) state.linksRemoved = true;
          return !drop;
        });
        if (marks.length !== child.marks.length) {
          const { marks: _old, ...rest } = child;
          next = marks.length > 0 ? { ...rest, marks } : rest;
        }
      }
      if (next.type === 'spoilerBlock' && typeof next.attrs?.chapterId === 'string') {
        next = { ...next, attrs: { ...next.attrs, chapterId: '' } };
      }
      return Array.isArray(next.content) ? [{ ...next, content: clean(next.content) }] : [next];
    });
  const content = Array.isArray(doc.content) ? clean(doc.content) : doc.content;
  return { doc: { ...doc, ...(content ? { content } : {}) } as RichTextDoc, ...state };
}

// ---- Fields -------------------------------------------------------------------------------------

const hasValue = (value: unknown) =>
  value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && !value.length);

interface FieldsOut {
  schema: FieldDefinition[];
  values: Record<string, unknown>;
  /** A field the audience may not see was left out (it had a value, or it is in the type). */
  hidden: boolean;
  encounterDropped: boolean;
  /** A ware lost the entry it was linked to. */
  waresUnlinked: boolean;
}

/** The field definitions and values an audience gets, with nothing that names an entry of the world. */
function fieldsFor(
  fieldSchema: readonly FieldDefinition[],
  values: Record<string, unknown>,
  view: SaveView,
): FieldsOut {
  const access = { today: view.today, revealed: view.audience === 'player' ? view.revealed : [] };
  const everyone = view.audience === 'gm';
  const shown: FieldDefinition[] = everyone
    ? [...fieldSchema]
    : [
        ...fieldSchemaFor(fieldSchema, view.audience, { today: view.today }),
        ...shownGmOnlyFields(fieldSchema, view.audience, access.revealed ?? [], {
          today: view.today,
        }),
      ];
  // The GM's own copy forgets the chapter a field waits for, which is a place in a manuscript.
  const schema = shown.map(({ revealChapterId: _chapter, ...field }) => field);
  const keys = new Set(schema.map((field) => field.key));
  const allowed = fieldValuesFor(fieldSchema, values, view.audience, access);
  const out: Record<string, unknown> = {};
  let encounterDropped = false;
  let waresUnlinked = false;
  for (const field of schema) {
    const value = allowed[field.key];
    if (!hasValue(value)) continue;
    if (field.type === 'encounter') {
      // Its creatures are entries of the world; there is nothing to point them at elsewhere.
      encounterDropped = true;
      continue;
    }
    if (field.type === 'inventory' && Array.isArray(value)) {
      out[field.key] = value.map((item) => {
        if (!isNode(item) || !('entityId' in item)) return item;
        waresUnlinked = true;
        const { entityId: _entry, ...rest } = item as Record<string, unknown>;
        return rest;
      });
      continue;
    }
    out[field.key] = value;
  }
  const hidden = fieldSchema.some((field) => !keys.has(field.key) && hasValue(values[field.key]));
  return {
    schema,
    // Only fields the audience may have: a key the type no longer lists is not carried along.
    values: Object.fromEntries(Object.entries(out).filter(([key]) => keys.has(key))),
    hidden: !everyone && hidden,
    encounterDropped,
    waresUnlinked,
  };
}

/**
 * The game system a stat block belongs to, or none. A Pathfinder value says so; any other value,
 * and a type with no values to look at, counts as D&D.
 */
export function gameSystemOf(
  fieldSchema: readonly FieldDefinition[],
  values: Record<string, unknown> | null,
): GameSystem | null {
  const has = fieldSchema.some(
    (field) =>
      (field.type === 'statBlock' || field.type === 'encounter') &&
      (values === null || hasValue(values[field.key])),
  );
  if (!has) return null;
  const pf2e =
    values !== null &&
    fieldSchema.some(
      (field) => field.type === 'statBlock' && isPf2eStatBlockValue(values[field.key]),
    );
  return pf2e ? 'pf2e_remaster' : 'dnd5e_2024';
}

// ---- Snapshots ----------------------------------------------------------------------------------

/** What of an entry or template's type is kept: how it looks and the fields the audience may see. */
export interface TypeSource {
  key: string;
  name: string;
  icon: string;
  color: string;
  startLabel: string;
  endLabel: string;
  fieldSchema: readonly FieldDefinition[];
}

function snapshotType(type: TypeSource, schema: FieldDefinition[]): SnapshotType {
  return {
    key: type.key,
    name: type.name,
    icon: type.icon,
    color: type.color,
    startLabel: type.startLabel,
    endLabel: type.endLabel,
    fieldSchema: schema,
  };
}

/** The article as the audience may have it, ready to keep (see `docForLibrary`). */
function bodyFor(
  body: RichTextDoc | null,
  view: SaveView,
): { doc: RichTextDoc | null; secretsGone: boolean } & Omit<DocCleanup, 'doc'> {
  const secretsGone =
    view.audience !== 'gm' && (hasSecretBlocks(body) || hasConditionalBlocks(body));
  const seen = view.audience === 'gm' ? body : bodyForAudience(body, view.variables, view.today);
  const { doc, ...rest } = docForLibrary(seen);
  return { doc, secretsGone, ...rest };
}

function notesFor(parts: {
  leftOut: boolean;
  links: boolean;
  encounter: boolean;
  embeds: boolean;
  pictures: boolean;
}): string[] {
  return [
    ...(parts.leftOut ? [LIBRARY_NOTE_LEFT_OUT] : []),
    ...(parts.links ? [LIBRARY_NOTE_LINKS] : []),
    ...(parts.embeds ? ['Maps, tables and timelines shown in the text were taken out'] : []),
    ...(parts.encounter ? [LIBRARY_NOTE_ENCOUNTER] : []),
    ...(parts.pictures ? [LIBRARY_NOTE_PICTURES] : []),
  ];
}

export interface EntrySource {
  name: string;
  aliases: readonly string[];
  summary: string;
  fields: Record<string, unknown>;
  body: RichTextDoc | null;
}

/** An entry as the audience in `view` may have it. */
export function buildEntrySnapshot(
  entry: EntrySource,
  type: TypeSource,
  tagNames: readonly string[],
  view: SaveView,
): BuiltSnapshot<EntrySnapshot> {
  const fields = fieldsFor(type.fieldSchema, entry.fields, view);
  const text = bodyFor(entry.body, view);
  const leftOut = fields.hidden || text.secretsGone;
  const snapshot: EntrySnapshot = {
    kind: 'entry',
    type: snapshotType(type, fields.schema),
    aliases: [...entry.aliases],
    summary: entry.summary,
    fields: fields.values,
    body: text.doc,
    tags: [...tagNames],
    gameSystem: gameSystemOf(fields.schema, fields.values),
  };
  return {
    snapshot,
    leftOut,
    gmContent: view.audience === 'gm',
    notes: notesFor({
      leftOut,
      links: text.linksRemoved || fields.waresUnlinked,
      encounter: fields.encounterDropped,
      embeds: text.embedsRemoved,
      pictures: true,
    }),
  };
}

/** An entry template as the audience in `view` may have it (templates are the GM's, so only a GM saves one). */
export function buildTemplateSnapshot(
  template: {
    name: string;
    summary: string;
    fields: Record<string, unknown>;
    body: RichTextDoc | null;
  },
  type: TypeSource,
  view: SaveView,
): BuiltSnapshot<TemplateSnapshot> {
  const fields = fieldsFor(type.fieldSchema, template.fields, view);
  const text = bodyFor(template.body, view);
  const leftOut = fields.hidden || text.secretsGone;
  return {
    snapshot: {
      kind: 'template',
      type: snapshotType(type, fields.schema),
      summary: template.summary,
      fields: fields.values,
      body: text.doc,
      gameSystem: gameSystemOf(fields.schema, fields.values),
    },
    leftOut,
    gmContent: view.audience === 'gm',
    notes: notesFor({
      leftOut,
      links: text.linksRemoved,
      encounter: fields.encounterDropped,
      embeds: text.embedsRemoved,
      pictures: false,
    }),
  };
}

/** An entry type: how it looks and the fields the audience may be told about. */
export function buildTypeSnapshot(type: TypeSource, view: SaveView): BuiltSnapshot<TypeSnapshot> {
  const fields = fieldsFor(type.fieldSchema, {}, view);
  const hidden = view.audience !== 'gm' && fields.schema.length < type.fieldSchema.length;
  return {
    snapshot: {
      kind: 'type',
      type: snapshotType(type, fields.schema),
      gameSystem: gameSystemOf(fields.schema, null),
    },
    leftOut: hidden,
    gmContent: view.audience === 'gm',
    notes: hidden ? ['GM-only fields were left out'] : [],
  };
}

/** The names of the tables a table's rows roll into (`{{Other table}}`), each once. */
export function chainedTableNames(rows: readonly { text: string }[]): string[] {
  const names = new Map<string, string>();
  for (const row of rows) {
    for (const match of row.text.matchAll(/\{\{([^}]*)\}\}/g)) {
      const token = parseCurly(match[1]!);
      if (token.kind === 'table' && !names.has(token.name.toLowerCase())) {
        names.set(token.name.toLowerCase(), token.name);
      }
    }
  }
  return [...names.values()];
}

/** A rollable table. It has no secrets inside: what the saver could see is the whole of it. */
export function buildTableSnapshot(
  table: { description: string; rows: readonly { weight: number; text: string }[] },
  view: Pick<SaveView, 'audience'>,
): BuiltSnapshot<TableSnapshot> {
  const rows = table.rows.map(({ weight, text }) => ({ weight, text }));
  const chained = chainedTableNames(rows);
  return {
    snapshot: {
      kind: 'table',
      description: table.description,
      rows,
      chained,
      gameSystem: null,
    },
    leftOut: false,
    gmContent: view.audience === 'gm',
    notes:
      chained.length > 0 ? [`Rolls into ${chained.map((n) => `“${n}”`).join(', ')} by name`] : [],
  };
}

/** One line about what is in an item, for the list. */
export function snapshotDetail(snapshot: LibrarySnapshot): string {
  switch (snapshot.kind) {
    case 'entry': {
      const stat = Object.values(snapshot.fields)
        .map((value) => readAnyStatBlock(value))
        .find((block) => block !== null);
      return [snapshot.type.name, stat ? anyStatBlockSummary(stat) : snapshot.summary.slice(0, 100)]
        .filter(Boolean)
        .join(' · ');
    }
    case 'table':
      return `${snapshot.rows.length} ${snapshot.rows.length === 1 ? 'row' : 'rows'}`;
    case 'type': {
      const n = snapshot.type.fieldSchema.length;
      return `${n} ${n === 1 ? 'field' : 'fields'}`;
    }
    case 'template':
      return snapshot.type.name;
  }
}

/** The type an entry or template item is about, by name; null for tables and types. */
export function snapshotTypeName(snapshot: LibrarySnapshot): string | null {
  return snapshot.kind === 'entry' || snapshot.kind === 'template' ? snapshot.type.name : null;
}

// ---- Putting values into a world's type -------------------------------------------------------

/**
 * Field values of a snapshot placed into another type, matched by key. A value the target field
 * cannot hold (another kind of field with the same key, a choice it does not offer) is left out,
 * as is every value with no field of that key.
 */
export function matchFieldValues(
  targetSchema: readonly FieldDefinition[],
  values: Record<string, unknown>,
): { values: Record<string, unknown>; leftOut: string[] } {
  const kept: Record<string, unknown> = {};
  const leftOut: string[] = [];
  for (const [key, value] of Object.entries(values)) {
    const field = targetSchema.find((f) => f.key === key);
    if (!field) {
      leftOut.push(key);
      continue;
    }
    const parsed = buildFieldValuesSchema([field]).safeParse({ [key]: value });
    const result = parsed.success ? (parsed.data as Record<string, unknown>)[key] : undefined;
    if (hasValue(result)) kept[key] = result;
    else leftOut.push(key);
  }
  return { values: kept, leftOut };
}

/** A name that is not in `taken` (compared without case): "Name", then "Name (2)", "Name (3)"… */
export function freeName(name: string, taken: ReadonlySet<string>, max = 200): string {
  const lower = (value: string) => value.trim().toLowerCase();
  if (!taken.has(lower(name))) return name;
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = `${name.slice(0, Math.max(1, max - suffix.length))}${suffix}`;
    if (!taken.has(lower(candidate))) return candidate;
  }
}
