import { canSee, type Audience } from './audience';
import { bodyForAudience } from './conditional-blocks';
import { DEFAULT_CALENDAR, formatDate } from './calendar';
import { fieldSchemaFor, fieldValuesFor } from './fields';
import { richTextToMarkdown } from './markdown';
import type { CalendarDef } from './schemas/calendar';
import { VISIBILITIES } from './schemas/common';
import type { FieldDefinition } from './schemas/entity-type';
import type { WorldExport } from './types';
import { buildGameDevHelpers, csvCell, unrealArray, unrealColumns } from './gamedev-helpers';

/*
 * The world as plain files for game engines: one JSON file for each entry type, a JSON Schema for
 * each, the relationships, the calendar and a manifest, plus small helpers for Unity, Godot and
 * Unreal. Everything here is a pure function of a world export, so the audience copies are built
 * from the same redacted data as the other exports (and the builder checks the audience again, so
 * a GM-only field or a hidden entry cannot get in even if it was handed unredacted data).
 */

export const GAMEDEV_FORMAT = 'atlas-ink.gamedev';
export const GAMEDEV_FORMAT_VERSION = 1;

export interface GameDevFile {
  /** Path inside the export, with forward slashes. */
  path: string;
  content: string;
}

/** A date as the world's calendar counts it: the day number and the same day written out. */
export interface GameDevDates {
  startLabel: string;
  startDay: number | null;
  /** Empty when the entry has no start date. */
  startText: string;
  endLabel: string;
  endDay: number | null;
  endText: string;
}

export interface GameDevLink {
  /** The relationship type's key, such as `ally_of`. */
  type: string;
  /** The link as this record reads it ("ally of", or the inverse label for an incoming link). */
  label: string;
  targetId: string;
  direction: 'outgoing' | 'incoming';
  notes: string;
  validFromDay: number | null;
  validFromText: string;
  validToDay: number | null;
  validToText: string;
}

export interface GameDevRecord {
  id: string;
  name: string;
  /** The type's key; the same for every record in a type's file. */
  type: string;
  visibility: string;
  aliases: string[];
  summary: string;
  /** Tag names. */
  tags: string[];
  dates: GameDevDates;
  /** Field values by field key. A field with no value is left out. */
  fields: Record<string, unknown>;
  body: { text: string; markdown: string };
  links: GameDevLink[];
}

export interface GameDevTypeInfo {
  key: string;
  name: string;
  /** The type's file in the export, like `types/character.json`. */
  file: string;
  schema: string;
  /** The Unreal DataTable CSV. */
  csv: string;
  count: number;
  startLabel: string;
  endLabel: string;
  fields: { key: string; label: string; type: string; options?: string[] }[];
}

export interface GameDevOptions {
  audience?: Audience;
}

export interface GameDevBuild {
  files: GameDevFile[];
  manifest: GameDevManifest;
}

export interface GameDevManifest {
  format: typeof GAMEDEV_FORMAT;
  formatVersion: number;
  world: { id: string; name: string; slug: string };
  exportedAt: string;
  audience: Audience;
  types: GameDevTypeInfo[];
  counts: { types: number; entries: number; relationships: number };
}

// ---- Plain text from the editor's document -----------------------------------------------------

interface Node {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: Node[];
}

const inlineText = (nodes: Node[] = []): string =>
  nodes
    .map((node) => {
      if (node.type === 'text') return node.text ?? '';
      if (node.type === 'hardBreak') return '\n';
      return inlineText(node.content);
    })
    .join('');

const blockTexts = (nodes: Node[] = []): string[] =>
  nodes.map((node) => blockText(node)).filter((text): text is string => !!text);

function prefixFirst(text: string, prefix: string): string {
  return text ? `${prefix}${text}` : prefix.trim();
}

function blockText(node: Node): string | null {
  switch (node.type) {
    case 'paragraph':
    case 'heading':
      return inlineText(node.content).trim();
    case 'bulletList':
    case 'orderedList': {
      const start = typeof node.attrs?.start === 'number' ? node.attrs.start : 1;
      return (node.content ?? [])
        .map((item, index) => {
          const marker = node.type === 'orderedList' ? `${start + index}. ` : '- ';
          return prefixFirst(blockTexts(item.content).join('\n'), marker);
        })
        .join('\n');
    }
    case 'codeBlock':
      return (node.content ?? []).map((n) => n.text ?? '').join('');
    case 'horizontalRule':
    case 'mapEmbed':
    case 'timelineEmbed':
    case 'tableRoll':
      return null;
    case 'secretBlock':
      // Only the GM's copy still holds one; it stays labelled.
      return prefixFirst(blockTexts(node.content).join('\n\n'), '[Secret] ');
    case 'conditionalBlock': {
      const condition = String(node.attrs?.condition ?? '').trim();
      return prefixFirst(blockTexts(node.content).join('\n\n'), `[Only when ${condition}] `);
    }
    default:
      return node.content
        ? blockTexts(node.content).join('\n\n') || inlineText(node.content)
        : null;
  }
}

/**
 * The editor's document as plain text: paragraphs apart by a blank line, list items with their
 * markers, no formatting. Secret and conditional blocks (only in a GM copy) are labelled.
 */
export function richTextToGameText(doc: unknown): string {
  if (!doc || typeof doc !== 'object') return '';
  return blockTexts(((doc as Node).content ?? []) as Node[])
    .join('\n\n')
    .trim();
}

// ---- Names -------------------------------------------------------------------------------------

/** A key that is safe as a file name and as an identifier part. */
export const gamedevKey = (key: string, fallback: string): string =>
  key
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '') || fallback;

// ---- Field values ------------------------------------------------------------------------------

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/**
 * One field value in a plain form an engine can read: text, numbers, booleans and choices as they
 * are, a multiple choice or a palette as a list of strings, and the list fields (abilities,
 * questions, wares, links) and the stat block as the objects they are. Empty values come back as
 * undefined, so the field is left out.
 */
export function gameFieldValue(def: FieldDefinition, value: unknown): unknown {
  if (value === null || value === undefined || value === '') return undefined;
  switch (def.type) {
    case 'text':
    case 'long_text':
    case 'url':
    case 'date':
    case 'select':
      return typeof value === 'string' ? value : undefined;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined;
    case 'multi_select':
    case 'palette': {
      const list = strings(value);
      return list.length ? list : undefined;
    }
    case 'abilities':
    case 'qa':
    case 'inventory':
    case 'links': {
      const list = Array.isArray(value) ? value.filter(isObject) : [];
      return list.length ? list : undefined;
    }
    case 'statBlock':
    case 'encounter':
      return isObject(value) ? value : undefined;
  }
}

// ---- JSON Schema -------------------------------------------------------------------------------

type Schema = Record<string, unknown>;

const STAT_ABILITIES = { type: 'integer', minimum: 1, maximum: 30 };

/** The JSON Schema (draft 2020-12) of one field's value. */
export function fieldJsonSchema(def: FieldDefinition): Schema {
  const base = { title: def.label };
  switch (def.type) {
    case 'text':
      return { ...base, type: 'string', maxLength: 2000 };
    case 'long_text':
      return { ...base, type: 'string', maxLength: 20_000 };
    case 'date':
      // A date field holds what the author typed, in the world's own words.
      return { ...base, type: 'string', maxLength: 100 };
    case 'url':
      return { ...base, type: 'string', format: 'uri' };
    case 'number':
      return { ...base, type: 'number' };
    case 'boolean':
      return { ...base, type: 'boolean' };
    case 'select':
      return { ...base, type: 'string', ...(def.options?.length ? { enum: def.options } : {}) };
    case 'multi_select':
      return {
        ...base,
        type: 'array',
        uniqueItems: true,
        items: { type: 'string', ...(def.options?.length ? { enum: def.options } : {}) },
      };
    case 'palette':
      return {
        ...base,
        type: 'array',
        items: { type: 'string', pattern: '^#[0-9a-f]{6}$' },
        maxItems: 12,
      };
    case 'abilities':
      return {
        ...base,
        type: 'array',
        items: {
          type: 'object',
          required: ['name'],
          properties: {
            name: { type: 'string' },
            description: { type: 'string' },
            charges: {
              oneOf: [
                { type: 'null' },
                {
                  type: 'object',
                  required: ['max', 'current'],
                  properties: {
                    max: { type: 'integer', minimum: 1 },
                    current: { type: 'integer', minimum: 0 },
                    recharge: { type: 'string' },
                  },
                },
              ],
            },
          },
        },
      };
    case 'qa':
      return {
        ...base,
        type: 'array',
        items: {
          type: 'object',
          required: ['question'],
          properties: { question: { type: 'string' }, answer: { type: 'string' } },
        },
      };
    case 'inventory':
      return {
        ...base,
        type: 'array',
        items: {
          type: 'object',
          required: ['name'],
          properties: {
            name: { type: 'string' },
            price: { type: 'string' },
            stock: { type: ['integer', 'null'], minimum: 0 },
            description: { type: 'string' },
            entityId: { type: 'string', description: 'The id of the entry this item is' },
          },
        },
      };
    case 'links':
      return {
        ...base,
        type: 'array',
        items: {
          type: 'object',
          required: ['url'],
          properties: { label: { type: 'string' }, url: { type: 'string', format: 'uri' } },
        },
      };
    case 'statBlock':
      return {
        ...base,
        type: 'object',
        description:
          'A creature stat block. A value with "system": "pf2e" is a Pathfinder 2e one; any other is a D&D 5th edition one.',
        oneOf: [
          {
            type: 'object',
            description: 'A creature stat block of the D&D 5th edition system pack.',
            required: ['kind', 'ac', 'hp'],
            properties: {
              size: { type: 'string' },
              kind: { type: 'string' },
              alignment: { type: 'string' },
              ac: { type: 'integer' },
              hp: { type: 'integer' },
              speed: { type: 'string' },
              cr: { type: 'string' },
              abilities: {
                type: 'object',
                properties: {
                  str: STAT_ABILITIES,
                  dex: STAT_ABILITIES,
                  con: STAT_ABILITIES,
                  int: STAT_ABILITIES,
                  wis: STAT_ABILITIES,
                  cha: STAT_ABILITIES,
                },
              },
            },
          },
          {
            type: 'object',
            description: 'A creature stat block of the Pathfinder 2e system pack.',
            required: ['system', 'level', 'perception', 'ac', 'hp'],
            properties: {
              system: { const: 'pf2e' },
              level: { type: 'integer' },
              rarity: { enum: ['common', 'uncommon', 'rare', 'unique'] },
              size: { type: 'string' },
              traits: { type: 'array', items: { type: 'string' } },
              perception: { type: 'integer', description: 'The Perception modifier.' },
              ac: { type: 'integer' },
              hp: { type: 'integer' },
              hardness: { type: 'integer' },
              speed: { type: 'string' },
              abilityMods: {
                type: 'object',
                description: 'Ability modifiers, not scores.',
                properties: {
                  str: { type: 'integer' },
                  dex: { type: 'integer' },
                  con: { type: 'integer' },
                  int: { type: 'integer' },
                  wis: { type: 'integer' },
                  cha: { type: 'integer' },
                },
              },
              saves: {
                type: 'object',
                properties: {
                  fortitude: { type: 'integer' },
                  reflex: { type: 'integer' },
                  will: { type: 'integer' },
                },
              },
              strikes: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['name', 'bonus'],
                  properties: {
                    name: { type: 'string' },
                    kind: { enum: ['melee', 'ranged'] },
                    bonus: { type: 'integer' },
                    traits: { type: 'string' },
                    damage: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: { dice: { type: 'string' }, type: { type: 'string' } },
                      },
                    },
                  },
                },
              },
              actions: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['name'],
                  properties: {
                    name: { type: 'string' },
                    cost: { enum: ['one', 'two', 'three', 'reaction', 'free', 'none'] },
                    traits: { type: 'string' },
                    text: { type: 'string' },
                  },
                },
              },
            },
          },
        ],
      };
    case 'encounter':
      return {
        ...base,
        type: 'object',
        properties: {
          creatures: {
            type: 'array',
            items: {
              type: 'object',
              required: ['entityId', 'count'],
              properties: {
                entityId: { type: 'string', description: 'The id of a creature entry' },
                count: { type: 'integer', minimum: 1 },
              },
            },
          },
          party: {
            type: 'array',
            items: {
              type: 'object',
              required: ['level'],
              properties: {
                entityId: { type: 'string' },
                name: { type: 'string' },
                level: { type: 'integer', minimum: 1, maximum: 20 },
              },
            },
          },
          target: { enum: ['low', 'moderate', 'high'] },
        },
      };
  }
}

const NULLABLE_DAY = { type: ['integer', 'null'] };

const LINK_SCHEMA: Schema = {
  type: 'object',
  required: ['type', 'label', 'targetId', 'direction'],
  properties: {
    type: { type: 'string' },
    label: { type: 'string' },
    targetId: { type: 'string' },
    direction: { enum: ['outgoing', 'incoming'] },
    notes: { type: 'string' },
    validFromDay: NULLABLE_DAY,
    validFromText: { type: 'string' },
    validToDay: NULLABLE_DAY,
    validToText: { type: 'string' },
  },
};

/**
 * The JSON Schema (draft 2020-12) of a type's file: an array of records whose `fields` follow the
 * type's field definitions. Fields are optional, since an empty field is left out of a record.
 */
export function typeJsonSchema(type: {
  key: string;
  name: string;
  fieldSchema: readonly FieldDefinition[];
}): Schema {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: `${type.name} (${type.key})`,
    type: 'array',
    items: { $ref: '#/$defs/record' },
    $defs: {
      record: {
        type: 'object',
        required: [
          'id',
          'name',
          'type',
          'visibility',
          'aliases',
          'summary',
          'tags',
          'dates',
          'fields',
          'body',
          'links',
        ],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          type: { const: type.key },
          visibility: { enum: [...VISIBILITIES] },
          aliases: { type: 'array', items: { type: 'string' } },
          summary: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          dates: {
            type: 'object',
            required: ['startLabel', 'startDay', 'startText', 'endLabel', 'endDay', 'endText'],
            properties: {
              startLabel: { type: 'string' },
              startDay: NULLABLE_DAY,
              startText: { type: 'string' },
              endLabel: { type: 'string' },
              endDay: NULLABLE_DAY,
              endText: { type: 'string' },
            },
          },
          fields: {
            type: 'object',
            properties: Object.fromEntries(
              type.fieldSchema.map((def) => [def.key, fieldJsonSchema(def)]),
            ),
            additionalProperties: false,
          },
          body: {
            type: 'object',
            required: ['text', 'markdown'],
            properties: { text: { type: 'string' }, markdown: { type: 'string' } },
          },
          links: { type: 'array', items: LINK_SCHEMA },
        },
      },
    },
  };
}

// ---- Records, relationships and the calendar ---------------------------------------------------

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** The calendar as the helpers read it: the main calendar's months, weekdays, leap rules, eras and moons. */
function calendarFile(data: WorldExport, calendar: CalendarDef) {
  return {
    format: GAMEDEV_FORMAT,
    name: data.calendar?.name ?? 'Default calendar',
    isDefault: data.calendar === null,
    note: 'Day numbers count from the first day of year 0 and can be negative. Every date in this export is a day number of this calendar, with the same day written out in a Text field.',
    ...calendar,
  };
}

/**
 * Builds every file of the game-dev export from a world export. For an audience other than the
 * GM it only holds what that audience may see.
 */
export function buildGameDevExport(data: WorldExport, options: GameDevOptions = {}): GameDevBuild {
  const audience = options.audience ?? 'gm';
  const calendar: CalendarDef = data.calendar?.definition ?? DEFAULT_CALENDAR;
  const when = (day: number | null) => (day === null ? '' : formatDate(calendar, day));

  const typeKeys = new Map<string, string>();
  const takenKeys = new Set<string>();
  for (const type of data.entityTypes) {
    let key = gamedevKey(type.key, 'type');
    for (let n = 2; takenKeys.has(key); n++) key = `${gamedevKey(type.key, 'type')}_${n}`;
    takenKeys.add(key);
    typeKeys.set(type.id, key);
  }
  const tagName = new Map(data.tags.map((tag) => [tag.id, tag.name]));
  const relType = new Map(data.relationshipTypes.map((type) => [type.id, type]));

  // The audience is checked here as well as by the redaction the caller did.
  const entries = data.entities.filter((entity) => canSee(audience, entity.visibility));
  const entryIds = new Set(entries.map((entity) => entity.id));
  const relationships = data.relationships.filter(
    (link) =>
      entryIds.has(link.sourceId) && entryIds.has(link.targetId) && relType.has(link.typeId),
  );

  // Other audiences only get the link types that a link in their copy uses.
  const usedTypeIds = new Set(relationships.map((link) => link.typeId));
  const listedTypes =
    audience === 'gm'
      ? data.relationshipTypes
      : data.relationshipTypes.filter((type) => usedTypeIds.has(type.id));

  const linksOf = new Map<string, GameDevLink[]>();
  const addLink = (entryId: string, link: GameDevLink) => {
    const list = linksOf.get(entryId);
    if (list) list.push(link);
    else linksOf.set(entryId, [link]);
  };
  for (const link of relationships) {
    const type = relType.get(link.typeId)!;
    const timing = {
      notes: link.notes,
      validFromDay: link.validFromDay,
      validFromText: when(link.validFromDay),
      validToDay: link.validToDay,
      validToText: when(link.validToDay),
    };
    addLink(link.sourceId, {
      type: type.key,
      label: type.label,
      targetId: link.targetId,
      direction: 'outgoing',
      ...timing,
    });
    addLink(link.targetId, {
      type: type.key,
      label: type.inverseLabel || type.label,
      targetId: link.sourceId,
      direction: 'incoming',
      ...timing,
    });
  }

  const files: GameDevFile[] = [];
  const typeInfos: GameDevTypeInfo[] = [];
  const csvRows: { key: string; schema: FieldDefinition[]; records: GameDevRecord[] }[] = [];

  for (const type of data.entityTypes) {
    const key = typeKeys.get(type.id)!;
    const schema = fieldSchemaFor(type.fieldSchema, audience);
    const records: GameDevRecord[] = entries
      .filter((entity) => entity.typeId === type.id)
      .map((entity) => {
        const values = fieldValuesFor(schema, entity.fields, audience);
        const fields: Record<string, unknown> = {};
        for (const def of schema) {
          const value = gameFieldValue(def, values[def.key]);
          if (value !== undefined) fields[def.key] = value;
        }
        const body = audience === 'gm' ? entity.body : bodyForAudience(entity.body, null, null);
        return {
          id: entity.id,
          name: entity.name,
          type: key,
          visibility: entity.visibility,
          aliases: entity.aliases,
          summary: entity.summary,
          tags: entity.tagIds.map((id) => tagName.get(id)).filter((name): name is string => !!name),
          dates: {
            startLabel: type.startLabel,
            startDay: entity.startDay,
            startText: when(entity.startDay),
            endLabel: type.endLabel,
            endDay: entity.endDay,
            endText: when(entity.endDay),
          },
          fields,
          body: { text: richTextToGameText(body), markdown: richTextToMarkdown(body) },
          links: linksOf.get(entity.id) ?? [],
        };
      });
    const info: GameDevTypeInfo = {
      key,
      name: type.name,
      file: `types/${key}.json`,
      schema: `schema/${key}.schema.json`,
      csv: `unreal/${key}.csv`,
      count: records.length,
      startLabel: type.startLabel,
      endLabel: type.endLabel,
      fields: schema.map((def) => ({
        key: def.key,
        label: def.label,
        type: def.type,
        ...(def.options ? { options: def.options } : {}),
      })),
    };
    typeInfos.push(info);
    csvRows.push({ key, schema, records });
    files.push({ path: info.file, content: json(records) });
    files.push({
      path: info.schema,
      content: json(typeJsonSchema({ key, name: type.name, fieldSchema: schema })),
    });
  }

  files.push({
    path: 'relationships.json',
    content: json({
      types: listedTypes.map((type) => ({
        key: type.key,
        label: type.label,
        inverseLabel: type.inverseLabel,
      })),
      relationships: relationships.map((link) => {
        const type = relType.get(link.typeId)!;
        return {
          id: link.id,
          type: type.key,
          label: type.label,
          inverseLabel: type.inverseLabel,
          sourceId: link.sourceId,
          targetId: link.targetId,
          notes: link.notes,
          validFromDay: link.validFromDay,
          validFromText: when(link.validFromDay),
          validToDay: link.validToDay,
          validToText: when(link.validToDay),
        };
      }),
    }),
  });
  files.push({ path: 'calendar.json', content: json(calendarFile(data, calendar)) });

  // Unreal reads a DataTable from a CSV: one row per entry, the fields that are plain values.
  for (const { key, schema, records } of csvRows) {
    files.push({ path: `unreal/${key}.csv`, content: unrealCsv(schema, records) });
  }

  const manifest: GameDevManifest = {
    format: GAMEDEV_FORMAT,
    formatVersion: GAMEDEV_FORMAT_VERSION,
    world: { id: data.world.id, name: data.world.name, slug: data.world.slug },
    exportedAt: data.exportedAt,
    audience,
    types: typeInfos,
    counts: {
      types: typeInfos.length,
      entries: entries.length,
      relationships: relationships.length,
    },
  };
  files.push({ path: 'manifest.json', content: json(manifest) });

  const typeSchemas = typeInfos.map((info) => ({
    info,
    fields: csvRows.find((row) => row.key === info.key)!.schema,
  }));
  files.push(...buildGameDevHelpers(manifest, typeSchemas));

  return { files, manifest };
}

// ---- Unreal CSV --------------------------------------------------------------------------------

/** A DataTable row name: letters, digits and underscores, with part of the id to keep it unique. */
function rowName(record: GameDevRecord, used: Set<string>): string {
  const base = record.name.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Entry';
  let name = `${base}_${record.id.replace(/-/g, '').slice(0, 8)}`;
  if (used.has(name)) name = `${base}_${record.id.replace(/-/g, '')}`;
  used.add(name);
  return name;
}

function unrealCsv(schema: readonly FieldDefinition[], records: readonly GameDevRecord[]): string {
  const columns = unrealColumns(schema);
  const used = new Set<string>();
  const lines = [['RowName', ...columns.map((column) => column.name)].map(csvCell).join(',')];
  for (const record of records) {
    const cells = columns.map(({ name, field }): string => {
      if (field) {
        const value = record.fields[field.key];
        if (value === undefined) return '';
        if (Array.isArray(value)) return unrealArray(value as string[]);
        return String(value);
      }
      switch (name) {
        case 'EntryId':
          return record.id;
        case 'DisplayName':
          return record.name;
        case 'Aliases':
          return record.aliases.length ? unrealArray(record.aliases) : '';
        case 'Tags':
          return record.tags.length ? unrealArray(record.tags) : '';
        case 'Summary':
          return record.summary;
        case 'StartDay':
          return record.dates.startDay === null ? '' : String(record.dates.startDay);
        case 'StartText':
          return record.dates.startText;
        case 'EndDay':
          return record.dates.endDay === null ? '' : String(record.dates.endDay);
        case 'EndText':
          return record.dates.endText;
        default:
          return record.body.text;
      }
    });
    lines.push([rowName(record, used), ...cells].map(csvCell).join(','));
  }
  return lines.join('\n') + '\n';
}
