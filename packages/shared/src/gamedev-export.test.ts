import { describe, expect, it } from 'vitest';
import { redactWorldExport } from './export-redact';
import {
  buildGameDevExport,
  fieldJsonSchema,
  gameFieldValue,
  richTextToGameText,
  typeJsonSchema,
  type GameDevRecord,
} from './gamedev-export';
import { csvCell, unrealArray, unrealColumns } from './gamedev-helpers';
import { FIELD_TYPES, type FieldDefinition } from './schemas/entity-type';
import type { WorldExport } from './types';

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

const fieldSchema: FieldDefinition[] = [
  { key: 'age', label: 'Age', type: 'number' },
  { key: 'title', label: 'Title', type: 'text' },
  { key: 'history', label: 'History', type: 'long_text' },
  { key: 'born', label: 'Born', type: 'date' },
  { key: 'role', label: 'Role', type: 'select', options: ['Hero', 'Villain'] },
  { key: 'traits', label: 'Traits', type: 'multi_select', options: ['Brave', 'Sly'] },
  { key: 'alive', label: 'Alive', type: 'boolean' },
  { key: 'site', label: 'Site', type: 'url' },
  { key: 'colours', label: 'Colours', type: 'palette' },
  { key: 'powers', label: 'Powers', type: 'abilities' },
  { key: 'interview', label: 'Interview', type: 'qa' },
  { key: 'wares', label: 'Wares', type: 'inventory' },
  { key: 'refs', label: 'Refs', type: 'links' },
  { key: 'secret_plan', label: 'Secret plan', type: 'text', gmOnly: true },
  { key: 'class', label: 'Class', type: 'text' },
];

const sample: Record<string, unknown> = {
  age: 41,
  title: 'Captain',
  history: 'Long ago.',
  born: '3rd of Frostfall',
  role: 'Hero',
  traits: ['Brave', 'Sly'],
  alive: true,
  site: 'https://example.com',
  colours: ['#aabbcc'],
  powers: [
    { name: 'Dash', description: 'Fast', charges: { max: 2, current: 1, recharge: 'dawn' } },
  ],
  interview: [{ question: 'Why?', answer: 'Because.' }],
  wares: [{ name: 'Rope', price: '1 gp', stock: null, description: '' }],
  refs: [{ label: 'Song', url: 'https://example.com/song' }],
  secret_plan: 'Betray the king',
  class: 'Rogue',
};

const world = (): WorldExport =>
  ({
    format: 'atlas-ink.world',
    version: 1,
    exportedAt: '2026-12-10T10:00:00.000Z',
    world: { id: 'w1', name: 'Aerth', slug: 'aerth', description: '', createdAt: '' },
    entityTypes: [
      {
        id: 't1',
        key: 'character',
        name: 'Character',
        icon: 'user',
        color: '#000000',
        fieldSchema,
        isBuiltin: true,
        sortOrder: 0,
        startLabel: 'Born',
        endLabel: 'Died',
      },
      {
        id: 't2',
        key: 'location',
        name: 'Location',
        icon: 'map',
        color: '#000000',
        fieldSchema: [],
        isBuiltin: true,
        sortOrder: 1,
        startLabel: 'Founded',
        endLabel: 'Fallen',
      },
    ],
    relationshipTypes: [
      { id: 'r1', key: 'lives_in', label: 'lives in', inverseLabel: 'home of', isBuiltin: true },
    ],
    tags: [
      { id: 'g1', name: 'Crew', color: '#111111' },
      { id: 'g2', name: 'Unused', color: '#222222' },
    ],
    entities: [
      {
        id: 'e1',
        typeId: 't1',
        name: 'Mira Vey',
        aliases: ['The Eel'],
        summary: 'Owner of the Eel.',
        visibility: 'public',
        scopeBookIds: [],
        fields: sample,
        body: {
          type: 'doc',
          content: [
            p('Mira drinks at Vesh.'),
            { type: 'secretBlock', content: [p('She is the Duke’s spy.')] },
            {
              type: 'conditionalBlock',
              attrs: { condition: 'act >= 2' },
              content: [p('Act two news.')],
            },
          ],
        },
        startDay: 0,
        endDay: null,
        revealNodeId: null,
        tagIds: ['g1'],
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'e2',
        typeId: 't2',
        name: 'Vesh',
        aliases: [],
        summary: '',
        visibility: 'player',
        scopeBookIds: [],
        fields: {},
        body: null,
        startDay: null,
        endDay: null,
        revealNodeId: null,
        tagIds: [],
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'e3',
        typeId: 't1',
        name: 'Duke Morrow',
        aliases: [],
        summary: 'The hidden patron.',
        visibility: 'gm',
        scopeBookIds: [],
        fields: { title: 'Duke' },
        body: null,
        startDay: null,
        endDay: null,
        revealNodeId: null,
        tagIds: [],
        createdAt: '',
        updatedAt: '',
      },
    ],
    relationships: [
      {
        id: 'l1',
        sourceId: 'e1',
        targetId: 'e2',
        typeId: 'r1',
        notes: 'Since the war.',
        validFromDay: 366,
        validToDay: null,
      },
      {
        id: 'l2',
        sourceId: 'e1',
        targetId: 'e3',
        typeId: 'r1',
        notes: '',
        validFromDay: null,
        validToDay: null,
      },
    ],
    manuscript: [],
    atlas: { maps: [], features: [], layers: [] },
    calendar: null,
    progressions: [],
    gallery: [],
    rollTables: [],
    plotBoards: [],
    handouts: [],
    todos: [],
    boards: [],
    entryTemplates: [],
    comments: [],
    diplomacy: [],
  }) as unknown as WorldExport;

const file = (build: ReturnType<typeof buildGameDevExport>, path: string) => {
  const found = build.files.find((f) => f.path === path);
  if (!found) throw new Error(`No file ${path}; have ${build.files.map((f) => f.path).join(', ')}`);
  return found.content;
};
const records = (build: ReturnType<typeof buildGameDevExport>, key: string) =>
  JSON.parse(file(build, `types/${key}.json`)) as GameDevRecord[];

/** A small checker for the parts of JSON Schema this export uses, so the schemas are really run. */
type Schema = Record<string, unknown>;
function validate(schema: Schema, value: unknown, root: Schema, path = '$'): string[] {
  if (typeof schema.$ref === 'string') {
    const target = (schema.$ref as string)
      .replace('#/', '')
      .split('/')
      .reduce<unknown>((node, part) => (node as Schema)[part], root);
    return validate(target as Schema, value, root, path);
  }
  const errors: string[] = [];
  const kind = (v: unknown) =>
    v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v;
  const is = (type: string) =>
    type === 'number' ? typeof value === 'number' : kind(value) === type;
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
    if (!types.some(is)) return [`${path}: expected ${types.join('|')}, got ${kind(value)}`];
  }
  if (schema.const !== undefined && value !== schema.const) errors.push(`${path}: not const`);
  if (Array.isArray(schema.enum) && !schema.enum.includes(value))
    errors.push(`${path}: not in enum`);
  if (Array.isArray(schema.oneOf)) {
    const ok = (schema.oneOf as Schema[]).filter((s) => !validate(s, value, root, path).length);
    if (ok.length !== 1) errors.push(`${path}: oneOf matched ${ok.length}`);
  }
  if (typeof schema.pattern === 'string' && typeof value === 'string') {
    if (!new RegExp(schema.pattern).test(value)) errors.push(`${path}: pattern`);
  }
  if (Array.isArray(value)) {
    if (schema.items) {
      value.forEach((item, i) =>
        errors.push(...validate(schema.items as Schema, item, root, `${path}[${i}]`)),
      );
    }
    if (schema.uniqueItems && new Set(value).size !== value.length) errors.push(`${path}: dupes`);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const object = value as Record<string, unknown>;
    for (const key of (schema.required as string[] | undefined) ?? []) {
      if (!(key in object)) errors.push(`${path}: missing ${key}`);
    }
    const properties = (schema.properties ?? {}) as Record<string, Schema>;
    for (const [key, item] of Object.entries(object)) {
      if (properties[key]) errors.push(...validate(properties[key], item, root, `${path}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${path}: extra ${key}`);
    }
  }
  return errors;
}

describe('richTextToGameText', () => {
  it('writes paragraphs, lists and labelled blocks as plain text', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Title' }] },
        p('First.'),
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [p('one')] },
            { type: 'listItem', content: [p('two')] },
          ],
        },
        { type: 'secretBlock', content: [p('Hush.')] },
        { type: 'mapEmbed' },
      ],
    };
    expect(richTextToGameText(doc)).toBe('Title\n\nFirst.\n\n- one\n- two\n\n[Secret] Hush.');
    expect(richTextToGameText(null)).toBe('');
  });
});

describe('gameFieldValue', () => {
  const def = (type: FieldDefinition['type']): FieldDefinition => ({
    key: 'f',
    label: 'F',
    type,
    options: type === 'select' || type === 'multi_select' ? ['a'] : undefined,
  });

  it('keeps plain values as they are and leaves empty ones out', () => {
    expect(gameFieldValue(def('number'), 4)).toBe(4);
    expect(gameFieldValue(def('number'), '4')).toBeUndefined();
    expect(gameFieldValue(def('boolean'), false)).toBe(false);
    expect(gameFieldValue(def('select'), 'a')).toBe('a');
    expect(gameFieldValue(def('multi_select'), ['a'])).toEqual(['a']);
    expect(gameFieldValue(def('multi_select'), [])).toBeUndefined();
    expect(gameFieldValue(def('text'), '')).toBeUndefined();
    expect(gameFieldValue(def('text'), null)).toBeUndefined();
    expect(gameFieldValue(def('abilities'), [{ name: 'x' }])).toEqual([{ name: 'x' }]);
    expect(gameFieldValue(def('statBlock'), [])).toBeUndefined();
  });
});

describe('field JSON Schema', () => {
  it('has a schema for every field type, and the sample values satisfy it', () => {
    const types = new Set(fieldSchema.map((f) => f.type));
    // The two system pack types are checked below; every other field type is in the sample.
    for (const type of FIELD_TYPES) {
      if (type === 'statBlock' || type === 'encounter') continue;
      expect(types.has(type), type).toBe(true);
    }
    const root: Schema = {};
    for (const def of fieldSchema) {
      const schema = fieldJsonSchema(def);
      expect(schema.title).toBe(def.label);
      expect(validate(schema, sample[def.key], root), def.key).toEqual([]);
    }
  });

  it('rejects wrong values', () => {
    const find = (key: string) => fieldJsonSchema(fieldSchema.find((f) => f.key === key)!);
    expect(validate(find('age'), 'old', {})).not.toEqual([]);
    expect(validate(find('role'), 'Nobody', {})).not.toEqual([]);
    expect(validate(find('traits'), ['Brave', 'Brave'], {})).not.toEqual([]);
    expect(validate(find('colours'), ['red'], {})).not.toEqual([]);
    expect(validate(find('powers'), [{ description: 'no name' }], {})).not.toEqual([]);
  });

  it('describes a stat block and an encounter', () => {
    const block = fieldJsonSchema({ key: 's', label: 'S', type: 'statBlock' });
    expect(validate(block, { kind: 'Beast', ac: 12, hp: 9, abilities: { str: 10 } }, {})).toEqual(
      [],
    );
    expect(validate(block, { kind: 'Beast', ac: 'x', hp: 9 }, {})).not.toEqual([]);
    const encounter = fieldJsonSchema({ key: 'e', label: 'E', type: 'encounter' });
    expect(
      validate(
        encounter,
        { creatures: [{ entityId: 'a', count: 2 }], party: [], target: 'high' },
        {},
      ),
    ).toEqual([]);
    expect(validate(encounter, { target: 'deadly' }, {})).not.toEqual([]);
  });

  it('builds a draft 2020-12 schema for a type that every record satisfies', () => {
    const data = world();
    const build = buildGameDevExport(data);
    const schema = JSON.parse(file(build, 'schema/character.schema.json')) as Schema;
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    const props = (((schema.$defs as Schema).record as Schema).properties as Record<string, Schema>)
      .fields!.properties as Record<string, Schema>;
    expect(Object.keys(props)).toEqual(fieldSchema.map((f) => f.key));
    expect(validate(schema, records(build, 'character'), schema)).toEqual([]);
    expect(
      validate(
        JSON.parse(file(build, 'schema/location.schema.json')),
        records(build, 'location'),
        JSON.parse(file(build, 'schema/location.schema.json')),
      ),
    ).toEqual([]);
    // A GM-only field is in the GM schema; a wrong record fails it.
    expect(typeJsonSchema({ key: 'x', name: 'X', fieldSchema: [] }).type).toBe('array');
    const broken = [{ ...records(build, 'character')[0]!, fields: { age: 'old' } }];
    expect(validate(schema, broken, schema)).not.toEqual([]);
  });
});

describe('buildGameDevExport', () => {
  it('writes every file the brief names, and a README and helpers', () => {
    const build = buildGameDevExport(world());
    const paths = build.files.map((f) => f.path).sort();
    expect(paths).toEqual(
      [
        'README.md',
        'calendar.json',
        'godot/atlas_ink.gd',
        'godot/atlas_record.gd',
        'manifest.json',
        'relationships.json',
        'schema/character.schema.json',
        'schema/location.schema.json',
        'types/character.json',
        'types/location.json',
        'unity/AtlasInk.cs',
        'unity/AtlasTypes.cs',
        'unreal/AtlasRows.h',
        'unreal/character.csv',
        'unreal/location.csv',
      ].sort(),
    );
    expect(JSON.parse(file(build, 'manifest.json'))).toMatchObject({
      format: 'atlas-ink.gamedev',
      formatVersion: 1,
      world: { id: 'w1', name: 'Aerth', slug: 'aerth' },
      exportedAt: '2026-12-10T10:00:00.000Z',
      audience: 'gm',
      counts: { types: 2, entries: 3, relationships: 2 },
    });
    expect(build.manifest.types.map((t) => [t.key, t.count])).toEqual([
      ['character', 2],
      ['location', 1],
    ]);
  });

  it('gives a record a stable id, typed fields, dates in day numbers and links', () => {
    const build = buildGameDevExport(world());
    const [mira, duke] = records(build, 'character');
    expect(mira).toMatchObject({
      id: 'e1',
      name: 'Mira Vey',
      type: 'character',
      aliases: ['The Eel'],
      summary: 'Owner of the Eel.',
      tags: ['Crew'],
      dates: {
        startLabel: 'Born',
        startDay: 0,
        startText: '1 Frostmoon, Year 0',
        endLabel: 'Died',
        endDay: null,
        endText: '',
      },
    });
    expect(mira!.fields).toMatchObject({
      age: 41,
      alive: true,
      role: 'Hero',
      traits: ['Brave', 'Sly'],
      class: 'Rogue',
      secret_plan: 'Betray the king',
    });
    expect(mira!.body.text).toContain('Mira drinks at Vesh.');
    expect(mira!.body.markdown).toContain('Mira drinks at Vesh.');
    expect(mira!.links).toEqual([
      expect.objectContaining({
        type: 'lives_in',
        label: 'lives in',
        targetId: 'e2',
        direction: 'outgoing',
        notes: 'Since the war.',
        validFromDay: 366,
        validToDay: null,
        validToText: '',
      }),
      expect.objectContaining({ targetId: 'e3', direction: 'outgoing' }),
    ]);
    expect(mira!.links[0]!.validFromText).not.toBe('');
    expect(duke!.fields).toEqual({ title: 'Duke' });
    const [vesh] = records(build, 'location');
    expect(vesh!.links).toEqual([
      expect.objectContaining({ label: 'home of', targetId: 'e1', direction: 'incoming' }),
    ]);
    const relationships = JSON.parse(file(build, 'relationships.json'));
    expect(relationships.types).toEqual([
      { key: 'lives_in', label: 'lives in', inverseLabel: 'home of' },
    ]);
    expect(relationships.relationships[0]).toMatchObject({
      id: 'l1',
      sourceId: 'e1',
      targetId: 'e2',
    });
  });

  it('keeps secret and conditional blocks in the GM copy only', () => {
    const gm = records(buildGameDevExport(world()), 'character')[0]!;
    expect(gm.body.text).toContain('[Secret] She is the Duke’s spy.');
    expect(gm.body.text).toContain('[Only when act >= 2] Act two news.');
    expect(gm.body.markdown).toContain('Secret');
    const player = records(buildGameDevExport(world(), { audience: 'player' }), 'character')[0]!;
    expect(player.body.text).toBe('Mira drinks at Vesh.');
    expect(player.body.markdown).toBe('Mira drinks at Vesh.');
  });

  it('leaves hidden entries, GM-only fields and their links out of an audience copy', () => {
    for (const audience of ['player', 'reader', 'public'] as const) {
      // Whether or not the data was redacted first, the copy holds only what the audience sees.
      for (const data of [world(), redactWorldExport(world(), audience)]) {
        const build = buildGameDevExport(data, { audience });
        const everything = build.files.map((f) => f.content).join('\n');
        expect(everything, audience).not.toContain('Duke Morrow');
        expect(everything, audience).not.toContain('Betray the king');
        expect(everything, audience).not.toContain('secret_plan');
        expect(everything, audience).not.toContain('Secret plan');
        expect(everything, audience).not.toContain('Duke’s spy');
        expect(everything, audience).not.toContain('The hidden patron');
        expect(everything, audience).not.toContain('"e3"');
        expect(build.manifest.audience).toBe(audience);
        const mira = records(build, 'character').find((r) => r.id === 'e1');
        const vesh = records(build, 'location')[0];
        if (audience === 'public') {
          expect(mira).toBeDefined();
          expect(vesh).toBeUndefined();
        }
        for (const record of records(build, 'character')) {
          expect(record.id).not.toBe('e3');
          expect(record.links.every((link) => link.targetId !== 'e3')).toBe(true);
        }
      }
    }
  });

  it('lets a GM copy with a hidden entry pass its own schema', () => {
    const data = world();
    data.entities.push({ ...data.entities[2]!, id: 'e4', name: 'Lost one', visibility: 'hidden' });
    const build = buildGameDevExport(data);
    const schema = JSON.parse(file(build, 'schema/character.schema.json')) as Schema;
    const rows = records(build, 'character');
    expect(rows.find((r) => r.id === 'e4')?.visibility).toBe('hidden');
    expect(validate(schema, rows, schema)).toEqual([]);
  });

  it('keeps a link type used only on a link to a hidden entry out of audience copies', () => {
    const data = world();
    data.relationshipTypes.push({
      id: 'r2',
      key: 'sworn_to',
      label: 'sworn to the shadow',
      inverseLabel: 'shadow patron of',
      isBuiltin: false,
    } as WorldExport['relationshipTypes'][number]);
    data.relationships.find((link) => link.id === 'l2')!.typeId = 'r2';
    const typesIn = (build: ReturnType<typeof buildGameDevExport>) =>
      (JSON.parse(file(build, 'relationships.json')) as { types: { key: string }[] }).types.map(
        (type) => type.key,
      );
    // The GM copy lists both; the other copies only the one a surviving link uses.
    expect(typesIn(buildGameDevExport(data))).toEqual(['lives_in', 'sworn_to']);
    for (const audience of ['player', 'reader', 'public'] as const) {
      // Whether or not the data was redacted first.
      for (const input of [data, redactWorldExport(data, audience)]) {
        const build = buildGameDevExport(input, { audience });
        const everything = build.files.map((f) => f.content).join('\n');
        expect(everything, audience).not.toContain('sworn to the shadow');
        expect(everything, audience).not.toContain('shadow patron of');
        expect(everything, audience).not.toContain('sworn_to');
        expect(typesIn(build), audience).toEqual(audience === 'player' ? ['lives_in'] : []);
      }
    }
  });

  it('writes the calendar and counts a link only when both ends are in the copy', () => {
    const gm = buildGameDevExport(world());
    const calendar = JSON.parse(file(gm, 'calendar.json'));
    expect(calendar).toMatchObject({ isDefault: true });
    expect(Array.isArray(calendar.months)).toBe(true);
    expect(Array.isArray(calendar.weekdays)).toBe(true);
    const player = buildGameDevExport(world(), { audience: 'player' });
    expect(player.manifest.counts).toEqual({ types: 2, entries: 2, relationships: 1 });
  });

  it('survives odd type keys and an empty world', () => {
    const data = world();
    data.entityTypes[1]!.key = 'Location!';
    data.entityTypes.push({ ...data.entityTypes[0]!, id: 't3', key: 'character' });
    const build = buildGameDevExport(data);
    expect(build.manifest.types.map((t) => t.key)).toEqual([
      'character',
      'location',
      'character_2',
    ]);
    const empty = buildGameDevExport({
      ...world(),
      entityTypes: [],
      entities: [],
      relationships: [],
    });
    expect(JSON.parse(file(empty, 'manifest.json')).counts).toEqual({
      types: 0,
      entries: 0,
      relationships: 0,
    });
  });
});

describe('engine helpers', () => {
  it('writes an Unreal CSV that lines up with the row struct', () => {
    const build = buildGameDevExport(world());
    const csv = file(build, 'unreal/character.csv');
    const header = csv.split('\n')[0]!.split(',');
    const columns = unrealColumns(fieldSchema).map((c) => c.name);
    expect(header).toEqual(['RowName', ...columns]);
    expect(columns).toContain('Age');
    expect(columns).not.toContain('Powers');
    expect(csv).toContain('"(""Brave"",""Sly"")"');
    expect(csv).toContain('Mira_Vey_e1');
    expect(csv).toContain('Mira drinks at Vesh.');
    const header_h = file(build, 'unreal/AtlasRows.h');
    expect(header_h).toContain('struct FAtlasCharacterRow : public FTableRowBase');
    for (const name of columns) expect(header_h).toContain(` ${name};`);
    expect(header_h).toContain('double Age;');
    expect(header_h).toContain('TArray<FString> Traits;');
    expect(header_h).toContain('Only in the JSON, not in the CSV: powers, interview, wares, refs');
    expect(file(build, 'README.md')).toContain('struct FAtlasCharacterRow');
  });

  it('quotes CSV cells and Unreal arrays', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(unrealArray(['a', 'b"c'])).toBe('("a","b\\"c")');
  });

  it('writes Unity classes for the plain fields and escapes C# keywords', () => {
    const build = buildGameDevExport(world());
    const types = file(build, 'unity/AtlasTypes.cs');
    expect(types).toContain('public class CharacterRecord : AtlasEntry');
    expect(types).toContain('public double age;');
    expect(types).toContain('public string[] traits;');
    expect(types).toContain('public string @class;');
    expect(types).not.toContain('public string[] powers');
    expect(types).toContain('Not here (read them with Newtonsoft): powers, interview, wares, refs');
    expect(file(build, 'unity/AtlasInk.cs')).toContain('JsonUtility');
    expect(file(build, 'README.md')).toContain('Newtonsoft');
  });

  it('writes the Godot loader and resource', () => {
    const build = buildGameDevExport(world());
    expect(file(build, 'godot/atlas_ink.gd')).toContain('class_name AtlasInk');
    expect(file(build, 'godot/atlas_ink.gd')).toContain('static func load_type');
    expect(file(build, 'godot/atlas_record.gd')).toContain('extends Resource');
  });

  it('names the audience in the README', () => {
    expect(file(buildGameDevExport(world()), 'README.md')).toContain('GM copy');
    expect(file(buildGameDevExport(world(), { audience: 'player' }), 'README.md')).toContain(
      'only what players can see',
    );
  });
});
