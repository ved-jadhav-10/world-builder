import { describe, expect, it } from 'vitest';
import {
  buildEntrySnapshot,
  buildTableSnapshot,
  buildTemplateSnapshot,
  buildTypeSnapshot,
  chainedTableNames,
  docForLibrary,
  freeName,
  gameSystemOf,
  matchFieldValues,
  snapshotDetail,
  type SaveView,
  type TypeSource,
} from './library';
import type { FieldDefinition } from './schemas/entity-type';
import type { RichTextDoc } from './schemas/entity';

const ID = '11111111-2222-4333-8444-555555555555';
const STAT = {
  size: 'Medium',
  kind: 'Humanoid',
  alignment: 'Neutral',
  ac: 12,
  acNote: '',
  hp: 9,
  hpFormula: '2d8',
  speed: '30 ft.',
  abilities: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  cr: '1/4',
};

const schema: FieldDefinition[] = [
  { key: 'role', label: 'Role', type: 'text' },
  { key: 'secret_plan', label: 'Secret plan', type: 'long_text', gmOnly: true },
  { key: 'stat_block', label: 'Stat block', type: 'statBlock', gmOnly: true },
  { key: 'encounter', label: 'Encounter', type: 'encounter', gmOnly: true },
  { key: 'wares', label: 'Wares', type: 'inventory' },
  { key: 'rumour', label: 'Rumour', type: 'text', revealDay: 100 },
  { key: 'chapter_note', label: 'Chapter note', type: 'text', revealChapterId: ID },
];
const type: TypeSource = {
  key: 'creature',
  name: 'Creature',
  icon: 'paw-print',
  color: '#b91c1c',
  startLabel: 'Born',
  endLabel: 'Died',
  fieldSchema: schema,
};
const values = {
  role: 'Scout',
  secret_plan: 'Betray the king',
  stat_block: STAT,
  encounter: { creatures: [{ entityId: ID, count: 2 }], party: [] },
  wares: [{ name: 'Rope', price: '1 gp', stock: null, description: '', entityId: ID }],
  rumour: 'Seen at the docks',
  chapter_note: 'Meets the king',
};
const body = (...content: unknown[]): RichTextDoc => ({ type: 'doc', content });
const para = (text: string, marks?: unknown[]) => ({
  type: 'paragraph',
  content: [{ type: 'text', text, ...(marks ? { marks } : {}) }],
});
const secret = (text: string) => ({ type: 'secretBlock', content: [para(text)] });
const cond = (condition: string, text: string) => ({
  type: 'conditionalBlock',
  attrs: { condition },
  content: [para(text)],
});
const entry = {
  name: 'Scout',
  aliases: ['The Eye'],
  summary: 'A watcher.',
  fields: values,
  body: body(
    para('Public words'),
    secret('GM secret text'),
    cond('war', 'Only in war'),
    para('Friend', [{ type: 'link', attrs: { href: `/w/aerth/e/${ID}` } }]),
    para('Docs', [{ type: 'link', attrs: { href: 'https://example.com/x' } }]),
    { type: 'mapEmbed', attrs: { mapId: ID } },
    { type: 'tableRoll', attrs: { tableId: ID } },
  ),
};
const gm: SaveView = { audience: 'gm', today: null, variables: null };
const asPlayer: SaveView = { audience: 'player', today: null, variables: null, revealed: [] };

const text = (value: unknown) => JSON.stringify(value);

describe('docForLibrary', () => {
  it('turns links into the world into plain text and takes out embeds', () => {
    const result = docForLibrary(entry.body);
    const json = text(result.doc);
    expect(json).not.toContain(ID);
    expect(json).not.toContain('mapEmbed');
    expect(json).toContain('Friend');
    // A link elsewhere on the web stays.
    expect(json).toContain('https://example.com/x');
    expect(result.linksRemoved).toBe(true);
    expect(result.embedsRemoved).toBe(true);
  });

  it('forgets the chapter a spoiler block waits for and keeps its day', () => {
    const doc = body({
      type: 'spoilerBlock',
      attrs: { chapterId: ID, revealDay: 5 },
      content: [para('x')],
    });
    const out = docForLibrary(doc).doc as RichTextDoc;
    expect(text(out)).not.toContain(ID);
    expect(text(out)).toContain('"revealDay":5');
  });

  it('leaves a missing article missing and does not change its input', () => {
    expect(docForLibrary(null).doc).toBeNull();
    const before = text(entry.body);
    docForLibrary(entry.body);
    expect(text(entry.body)).toBe(before);
  });
});

describe('an entry saved by the GM for themselves', () => {
  const built = buildEntrySnapshot(entry, type, ['Hero'], gm);

  it('keeps every field, secret blocks and conditions', () => {
    const { snapshot } = built;
    expect(Object.keys(snapshot.fields).sort()).toEqual(
      ['chapter_note', 'role', 'rumour', 'secret_plan', 'stat_block', 'wares'].sort(),
    );
    expect(text(snapshot.body)).toContain('GM secret text');
    expect(text(snapshot.body)).toContain('Only in war');
    expect(built.gmContent).toBe(true);
    expect(built.leftOut).toBe(false);
    expect(snapshot.tags).toEqual(['Hero']);
    expect(snapshot.gameSystem).toBe('dnd5e_2024');
  });

  it('still forgets what points into the world', () => {
    const { snapshot } = built;
    expect(text(snapshot)).not.toContain(ID);
    expect(snapshot.fields.encounter).toBeUndefined();
    expect(snapshot.type.fieldSchema.find((f) => f.key === 'chapter_note')?.revealChapterId).toBe(
      undefined,
    );
    expect(built.notes).toContain('An encounter’s list of creatures is not kept');
    expect(built.notes).toContain('Pictures are not kept in the library');
  });
});

describe('an entry saved through an audience', () => {
  it('gives a player no GM-only fields (values or names), no secrets, no held-back day', () => {
    const built = buildEntrySnapshot(entry, type, [], asPlayer);
    const json = text(built.snapshot);
    expect(Object.keys(built.snapshot.fields).sort()).toEqual(['chapter_note', 'role', 'wares']);
    expect(json).not.toContain('Betray the king');
    expect(json).not.toContain('Secret plan');
    expect(json).not.toContain('stat_block');
    expect(json).not.toContain('Stat block');
    expect(json).not.toContain('Seen at the docks');
    expect(json).not.toContain('Rumour');
    expect(json).not.toContain('GM secret text');
    expect(json).not.toContain('Only in war');
    expect(json).toContain('Public words');
    expect(built.snapshot.gameSystem).toBeNull();
    expect(built.leftOut).toBe(true);
    expect(built.gmContent).toBe(false);
    expect(built.notes).toContain('Secret blocks and GM-only fields were left out');
  });

  it('opens a held-back field once today has reached its day', () => {
    const later = buildEntrySnapshot(entry, type, [], { ...asPlayer, today: 100 });
    expect(later.snapshot.fields.rumour).toBe('Seen at the docks');
    // The day itself is the GM's business and is not kept.
    expect(text(later.snapshot.type.fieldSchema)).not.toContain('revealDay');
  });

  it('judges "show only when" blocks by the variables, and keeps the branch that shows', () => {
    const variables = new Map<string, boolean>([['war', true]]);
    const built = buildEntrySnapshot(entry, type, [], { ...asPlayer, variables });
    expect(text(built.snapshot.body)).toContain('Only in war');
    expect(text(built.snapshot.body)).not.toContain('conditionalBlock');
  });

  it('shows a player the GM-only fields the GM showed on this entry, and a reader none', () => {
    const shown = { ...asPlayer, revealed: ['secret_plan'] };
    const player = buildEntrySnapshot(entry, type, [], shown);
    expect(player.snapshot.fields.secret_plan).toBe('Betray the king');
    expect(player.snapshot.type.fieldSchema.find((f) => f.key === 'secret_plan')?.gmOnly).toBe(
      undefined,
    );
    const reader = buildEntrySnapshot(entry, type, [], {
      ...shown,
      audience: 'reader',
    });
    expect(reader.snapshot.fields.secret_plan).toBeUndefined();
    const safe = buildEntrySnapshot(entry, type, [], asPlayer);
    expect(safe.snapshot.fields.secret_plan).toBeUndefined();
  });

  it('is the same cut a world export for that audience makes', () => {
    // fieldValuesFor and bodyForAudience are what the exports use; the snapshot must agree.
    const built = buildEntrySnapshot(entry, type, [], asPlayer);
    expect(text(built.snapshot.body)).not.toContain('secretBlock');
    expect(built.snapshot.fields.role).toBe('Scout');
  });

  it('makes no change to the entry it read', () => {
    const before = text(entry);
    buildEntrySnapshot(entry, type, [], asPlayer);
    buildEntrySnapshot(entry, type, [], gm);
    expect(text(entry)).toBe(before);
  });
});

describe('types, templates and tables', () => {
  it('keeps every field of a type for the GM and only visible ones for others', () => {
    const full = buildTypeSnapshot(type, gm);
    expect(full.snapshot.type.fieldSchema).toHaveLength(schema.length);
    expect(full.leftOut).toBe(false);
    const safe = buildTypeSnapshot(type, asPlayer);
    expect(safe.snapshot.type.fieldSchema.map((f) => f.key)).toEqual([
      'role',
      'wares',
      'chapter_note',
    ]);
    expect(safe.leftOut).toBe(true);
    expect(text(safe.snapshot)).not.toContain('Secret plan');
    expect(safe.snapshot.gameSystem).toBeNull();
  });

  it('cuts a template like an entry', () => {
    const made = buildTemplateSnapshot(
      { name: 'T', summary: 's', fields: values, body: entry.body },
      type,
      asPlayer,
    );
    expect(text(made.snapshot)).not.toContain('Betray the king');
    expect(text(made.snapshot)).not.toContain('GM secret text');
  });

  it('keeps a table whole and names the tables it rolls into once', () => {
    const rows = [
      { weight: 1, text: 'A {{Weather}} day' },
      { weight: 2, text: 'Then {{weather}} and {{ask: Name}} and [[2d6]] and {{Loot}}' },
    ];
    expect(chainedTableNames(rows)).toEqual(['Weather', 'Loot']);
    const made = buildTableSnapshot({ description: 'd', rows }, { audience: 'player' });
    expect(made.snapshot.rows).toEqual(rows);
    expect(made.snapshot.chained).toEqual(['Weather', 'Loot']);
    expect(made.gmContent).toBe(false);
    expect(buildTableSnapshot({ description: '', rows: [] }, { audience: 'gm' }).gmContent).toBe(
      true,
    );
  });
});

describe('small helpers', () => {
  it('describes an item in a line', () => {
    const built = buildEntrySnapshot(entry, type, [], gm);
    expect(snapshotDetail(built.snapshot)).toContain('Creature');
    expect(snapshotDetail(built.snapshot)).toContain('CR 1/4');
    expect(snapshotDetail(buildTypeSnapshot(type, gm).snapshot)).toBe('7 fields');
    expect(
      snapshotDetail(
        buildTableSnapshot({ description: '', rows: [{ weight: 1, text: 'a' }] }, gm).snapshot,
      ),
    ).toBe('1 row');
  });

  it('finds the game system from stat blocks only', () => {
    expect(gameSystemOf(schema, values)).toBe('dnd5e_2024');
    expect(gameSystemOf(schema, { role: 'x' })).toBeNull();
    expect(gameSystemOf([{ key: 'a', label: 'A', type: 'text' }], null)).toBeNull();
    expect(gameSystemOf(schema, null)).toBe('dnd5e_2024');
  });

  it('knows a Pathfinder stat block and describes it', () => {
    const pf2e = {
      system: 'pf2e',
      level: 2,
      perception: 6,
      abilityMods: { str: 1, dex: 3, con: 1, int: 0, wis: 1, cha: 0 },
      ac: 17,
      saves: { fortitude: 6, reflex: 9, will: 5 },
      hp: 30,
    };
    const pfValues = { ...values, stat_block: pf2e };
    expect(gameSystemOf(schema, pfValues)).toBe('pf2e_remaster');
    const built = buildEntrySnapshot({ ...entry, fields: pfValues }, type, [], gm);
    expect(built.snapshot.gameSystem).toBe('pf2e_remaster');
    expect(snapshotDetail(built.snapshot)).toContain('Level 2');
  });

  it('matches field values by key and leaves out what the target cannot hold', () => {
    const target: FieldDefinition[] = [
      { key: 'role', label: 'Role', type: 'text' },
      { key: 'mood', label: 'Mood', type: 'select', options: ['calm', 'angry'] },
      { key: 'wares', label: 'Wares', type: 'number' },
    ];
    const { values: kept, leftOut } = matchFieldValues(target, {
      role: 'Scout',
      mood: 'sad',
      wares: [{ name: 'x' }],
      stat_block: STAT,
    });
    expect(kept).toEqual({ role: 'Scout' });
    expect(leftOut.sort()).toEqual(['mood', 'stat_block', 'wares']);
  });

  it('numbers a name that is taken', () => {
    expect(freeName('Goblin', new Set())).toBe('Goblin');
    expect(freeName('Goblin', new Set(['goblin']))).toBe('Goblin (2)');
    expect(freeName('Goblin', new Set(['goblin', 'goblin (2)']))).toBe('Goblin (3)');
    expect(freeName('x'.repeat(10), new Set(['x'.repeat(10)]), 10)).toHaveLength(10);
  });
});
