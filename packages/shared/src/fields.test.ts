import { describe, expect, it } from 'vitest';
import { fieldSchemaSchema, type FieldDefinition } from './schemas/entity-type';
import {
  addPossession,
  describeFieldValue,
  fieldSchemaFor,
  fieldValuesFor,
  gmOnlyFieldKeys,
  heldBackFieldKeys,
  parseFieldValues,
  redactWareLinks,
  sellWare,
  wareLinkIds,
  withoutFieldKeys,
  type ShopItem,
} from './fields';
import { deriveSearchText } from './search';

const schema: FieldDefinition[] = [
  { key: 'age', label: 'Age', type: 'number' },
  { key: 'status', label: 'Status', type: 'select', options: ['alive', 'dead'] },
  { key: 'traits', label: 'Traits', type: 'multi_select', options: ['brave', 'sly'] },
  { key: 'bio', label: 'Bio', type: 'long_text' },
  { key: 'wiki', label: 'Wiki', type: 'url' },
  { key: 'secret', label: 'Secret', type: 'boolean' },
];

describe('parseFieldValues', () => {
  it('accepts valid values and drops empty ones', () => {
    const result = parseFieldValues(schema, {
      age: 31,
      status: 'alive',
      traits: [],
      bio: '',
      wiki: 'https://example.com/mira',
      secret: false,
    });
    expect(result).toEqual({
      age: 31,
      status: 'alive',
      wiki: 'https://example.com/mira',
      secret: false,
    });
  });

  it('strips keys that are not in the schema', () => {
    expect(parseFieldValues(schema, { age: 2, removedField: 'x' })).toEqual({ age: 2 });
  });

  it('rejects values of the wrong type or outside the options', () => {
    expect(() => parseFieldValues(schema, { age: 'old' })).toThrow();
    expect(() => parseFieldValues(schema, { status: 'undead' })).toThrow();
    expect(() => parseFieldValues(schema, { traits: ['brave', 'loud'] })).toThrow();
  });

  it('only allows http(s) links', () => {
    expect(() => parseFieldValues(schema, { wiki: 'javascript:alert(1)' })).toThrow();
  });
});

describe('fieldSchemaSchema', () => {
  it('requires options for choice fields', () => {
    const result = fieldSchemaSchema.safeParse([{ key: 'mood', label: 'Mood', type: 'select' }]);
    expect(result.success).toBe(false);
  });

  it('rejects duplicate keys', () => {
    const result = fieldSchemaSchema.safeParse([
      { key: 'age', label: 'Age', type: 'number' },
      { key: 'age', label: 'Age again', type: 'text' },
    ]);
    expect(result.success).toBe(false);
  });
});

describe('character extras', () => {
  const extras: FieldDefinition[] = [
    { key: 'palette', label: 'Palette', type: 'palette' },
    { key: 'abilities', label: 'Abilities', type: 'abilities' },
    { key: 'interview', label: 'Interview', type: 'qa' },
  ];

  it('keeps colours, abilities with charges and questions', () => {
    const result = parseFieldValues(extras, {
      palette: ['#AA0000', '#00ff00'],
      abilities: [
        { name: 'Second wind', charges: { max: 2, current: 1, recharge: 'long rest' } },
        { name: 'Darkvision' },
      ],
      interview: [{ question: 'What do you fear?', answer: 'Deep water.' }],
    });
    expect(result.palette).toEqual(['#aa0000', '#00ff00']);
    expect(result.abilities).toEqual([
      {
        name: 'Second wind',
        description: '',
        charges: { max: 2, current: 1, recharge: 'long rest' },
      },
      { name: 'Darkvision', description: '', charges: null },
    ]);
    expect(result.interview).toEqual([{ question: 'What do you fear?', answer: 'Deep water.' }]);
  });

  it('refuses bad colours, charges above the maximum, and unnamed abilities', () => {
    expect(() => parseFieldValues(extras, { palette: ['red'] })).toThrow();
    expect(() => parseFieldValues(extras, { palette: Array(13).fill('#000000') })).toThrow();
    expect(() =>
      parseFieldValues(extras, { abilities: [{ name: 'X', charges: { max: 1, current: 2 } }] }),
    ).toThrow();
    expect(() => parseFieldValues(extras, { abilities: [{ name: '  ' }] })).toThrow();
    expect(() => parseFieldValues(extras, { interview: [{ question: '' }] })).toThrow();
  });

  it('describes the lists in words', () => {
    expect(describeFieldValue(['#aa0000', '#00ff00'])).toBe('#aa0000, #00ff00');
    expect(
      describeFieldValue([
        { name: 'Second wind', charges: { max: 2, current: 1 } },
        { name: 'Darkvision', charges: null },
      ]),
    ).toBe('Second wind (2 charges); Darkvision');
    expect(
      describeFieldValue([{ question: 'Fear?', answer: 'Water.' }, { question: 'Hope?' }]),
    ).toBe('Fear? Water.; Hope?');
    expect(describeFieldValue([])).toBe('');
    expect(describeFieldValue(true)).toBe('Yes');
  });
});

describe('shop wares', () => {
  const shop: FieldDefinition[] = [{ key: 'wares', label: 'Wares', type: 'inventory' }];

  it('keeps items with a price and optional stock, and fills the blanks', () => {
    const result = parseFieldValues(shop, {
      wares: [{ name: 'Rope', price: ' 1 gp ', stock: 3 }, { name: 'Lantern' }],
    });
    expect(result.wares).toEqual([
      { name: 'Rope', price: '1 gp', stock: 3, description: '' },
      { name: 'Lantern', price: '', stock: null, description: '' },
    ]);
  });

  it('refuses unnamed items, negative stock and fractions', () => {
    expect(() => parseFieldValues(shop, { wares: [{ name: ' ' }] })).toThrow();
    expect(() => parseFieldValues(shop, { wares: [{ name: 'A', stock: -1 }] })).toThrow();
    expect(() => parseFieldValues(shop, { wares: [{ name: 'A', stock: 1.5 }] })).toThrow();
    expect(() => parseFieldValues(shop, { wares: Array(101).fill({ name: 'A' }) })).toThrow();
  });

  it('describes wares with price and stock', () => {
    expect(
      describeFieldValue([
        { name: 'Rope', price: '1 gp', stock: 3 },
        { name: 'Lantern', price: '', stock: null },
        { name: 'Map', price: '5 sp', stock: 0 },
      ]),
    ).toBe('Rope (1 gp, 3 in stock); Lantern; Map (5 sp, 0 in stock)');
  });
});

describe('labelled links', () => {
  const music: FieldDefinition[] = [{ key: 'soundtrack', label: 'Soundtrack', type: 'links' }];

  it('keeps http(s) links with a name', () => {
    const result = parseFieldValues(music, {
      soundtrack: [
        { label: ' Tavern ', url: 'https://open.spotify.com/track/1' },
        { url: 'http://example.com/a' },
      ],
    });
    expect(result.soundtrack).toEqual([
      { label: 'Tavern', url: 'https://open.spotify.com/track/1' },
      { label: '', url: 'http://example.com/a' },
    ]);
  });

  it('refuses other schemes, blanks and extra keys', () => {
    expect(() =>
      parseFieldValues(music, { soundtrack: [{ url: 'javascript:alert(1)' }] }),
    ).toThrow();
    expect(() => parseFieldValues(music, { soundtrack: [{ url: '' }] })).toThrow();
    expect(() => parseFieldValues(music, { soundtrack: [{ url: 'ftp://x.example/a' }] })).toThrow();
    expect(() =>
      parseFieldValues(music, { soundtrack: [{ url: 'https://a.example', extra: 1 }] }),
    ).toThrow();
  });

  it('describes links by name and address', () => {
    expect(
      describeFieldValue([
        { label: 'Tavern', url: 'https://a.example' },
        { label: '', url: 'https://b.example' },
      ]),
    ).toBe('Tavern (https://a.example); https://b.example');
  });
});

describe('GM-only fields', () => {
  const sheet: FieldDefinition[] = [
    { key: 'age', label: 'Age', type: 'number' },
    { key: 'true_name', label: 'True name', type: 'text', gmOnly: true },
  ];
  const values = { age: 30, true_name: 'Zarahel' };

  it('are told apart, and hidden from everyone but the GM', () => {
    expect(gmOnlyFieldKeys(sheet)).toEqual(['true_name']);
    expect(fieldSchemaFor(sheet, 'gm')).toHaveLength(2);
    expect(fieldSchemaFor(sheet, 'player').map((f) => f.key)).toEqual(['age']);
    expect(fieldValuesFor(sheet, values, 'gm')).toBe(values);
    for (const audience of ['player', 'reader', 'public'] as const) {
      expect(fieldValuesFor(sheet, values, audience)).toEqual({ age: 30 });
    }
  });

  it('are accepted by the type schema and left out of search text when asked', () => {
    expect(fieldSchemaSchema.safeParse(sheet).success).toBe(true);
    const entity = { name: 'Mira', aliases: [], summary: '', body: null, fields: values };
    expect(deriveSearchText(entity)).toContain('Zarahel');
    expect(deriveSearchText(entity, ['true_name'])).not.toContain('Zarahel');
  });
});

describe('fields revealed after a chapter', () => {
  const chapter2 = '22222222-2222-4222-8222-222222222222';
  const sheet: FieldDefinition[] = [
    { key: 'age', label: 'Age', type: 'number' },
    { key: 'fate', label: 'Fate', type: 'text', revealChapterId: chapter2 },
    { key: 'true_name', label: 'True name', type: 'text', gmOnly: true, revealChapterId: chapter2 },
  ];

  it('are accepted by the type schema, and the chapter must be an id', () => {
    expect(fieldSchemaSchema.safeParse(sheet).success).toBe(true);
    const bad = [{ key: 'fate', label: 'Fate', type: 'text', revealChapterId: 'chapter 2' }];
    expect(fieldSchemaSchema.safeParse(bad).success).toBe(false);
    // The chapter survives a parse; it is not stripped as an unknown key.
    const parsed = fieldSchemaSchema.parse(sheet);
    expect(parsed[1]!.revealChapterId).toBe(chapter2);
  });

  it('are told apart by what a reader has reached', () => {
    expect(heldBackFieldKeys(sheet, () => false)).toEqual(['fate', 'true_name']);
    expect(heldBackFieldKeys(sheet, (id) => id === chapter2)).toEqual([]);
  });

  it('keep the chapter id to the GM: no one else is told which chapter a field waits for', () => {
    expect(fieldSchemaFor(sheet, 'gm')[1]!.revealChapterId).toBe(chapter2);
    for (const audience of ['player', 'reader', 'public'] as const) {
      const told = fieldSchemaFor(sheet, audience);
      expect(told.map((field) => field.key)).toEqual(['age', 'fate']);
      expect(JSON.stringify(told)).not.toContain(chapter2);
    }
  });

  it('do not hide the value from players and readers inside the app', () => {
    const values = { age: 30, fate: 'Drowned' };
    expect(fieldValuesFor(sheet, values, 'player')).toEqual(values);
    expect(fieldValuesFor(sheet, values, 'reader')).toEqual(values);
  });

  it('can be taken out of a set of values by key', () => {
    const values = { age: 30, fate: 'Drowned' };
    expect(withoutFieldKeys(values, new Set(['fate']))).toEqual({ age: 30 });
    expect(withoutFieldKeys(values, new Set())).toBe(values);
    expect(withoutFieldKeys(values, new Set(['other']))).toBe(values);
  });
});

describe('wares linked to entries', () => {
  const shop: FieldDefinition[] = [
    { key: 'wares', label: 'Wares', type: 'inventory' },
    { key: 'note', label: 'Note', type: 'text' },
  ];
  const sword = '6f1c1f0e-8f3b-4c0e-9a7b-2f2d5a3c9b11';
  const shield = '0b8a7c55-3e0d-4d7e-8a53-0f4a6c8e2d77';
  const values = {
    note: 'hi',
    wares: [
      { name: 'Sword', price: '5 gp', stock: 1, description: '', entityId: sword },
      { name: 'Shield', price: '', stock: null, description: '', entityId: shield },
      { name: 'Rope', price: '', stock: null, description: '' },
    ],
  };

  it('keeps a link to an entry and refuses one that is not an id', () => {
    expect(parseFieldValues(shop, { wares: [{ name: 'Sword', entityId: sword }] }).wares).toEqual([
      { name: 'Sword', price: '', stock: null, description: '', entityId: sword },
    ]);
    expect(() => parseFieldValues(shop, { wares: [{ name: 'A', entityId: 'sword' }] })).toThrow();
  });

  it('lists the linked entries', () => {
    expect(wareLinkIds(shop, values).sort()).toEqual([shield, sword].sort());
    expect(wareLinkIds(shop, { note: 'x' })).toEqual([]);
  });

  it('cuts the link of an entry that cannot be seen, and nothing else', () => {
    const seen = redactWareLinks(shop, values, (id) => id === shield);
    expect(seen.wares).toEqual([
      { name: 'Sword', price: '5 gp', stock: 1, description: '' },
      values.wares[1],
      values.wares[2],
    ]);
    expect(seen.note).toBe('hi');
    // The original is not changed, and nothing to cut gives back the same object.
    expect(values.wares[0]).toHaveProperty('entityId');
    expect(redactWareLinks(shop, values, () => true)).toBe(values);
  });
});

describe('selling wares', () => {
  const rope: ShopItem = { name: 'Rope', price: '1 gp', stock: 3, description: '' };
  const lamp: ShopItem = { name: 'Lamp', price: '2 gp', stock: null, description: 'Oil' };

  it('lowers a limited stock and leaves an unlimited one alone', () => {
    const sold = sellWare([rope, lamp], 0, 'Rope', 2);
    expect(sold).toMatchObject({ ok: true, sold: rope });
    expect(sold.ok && sold.items).toEqual([{ ...rope, stock: 1 }, lamp]);
    const lampSold = sellWare([rope, lamp], 1, 'Lamp', 50);
    expect(lampSold.ok && lampSold.items).toEqual([rope, lamp]);
  });

  it('refuses more than is in stock, a sold-out ware and a list that changed', () => {
    expect(sellWare([rope], 0, 'Rope', 4)).toEqual({ ok: false, reason: 'Only 3 Rope in stock' });
    expect(sellWare([{ ...rope, stock: 0 }], 0, 'Rope', 1)).toEqual({
      ok: false,
      reason: 'Rope is sold out',
    });
    expect(sellWare([rope], 0, 'Lamp', 1).ok).toBe(false);
    expect(sellWare([rope], 3, 'Rope', 1).ok).toBe(false);
  });

  it('adds a bought ware as a new possession with the count', () => {
    const added = addPossession([], { ...lamp, entityId: 'e1' }, 2);
    expect(added.ok && added.items).toEqual([
      { name: 'Lamp', price: '2 gp', stock: 2, description: 'Oil', entityId: 'e1' },
    ]);
    const unlinked = addPossession([], lamp, 1);
    expect(unlinked.ok && unlinked.items[0]).not.toHaveProperty('entityId');
  });

  it('merges with a possession of the same entry, or the same name when unlinked', () => {
    const owned: ShopItem[] = [
      { name: 'Old name', price: '1 gp', stock: 1, description: '', entityId: 'e1' },
      { name: 'Lamp', price: 'a favour', stock: 2, description: '' },
    ];
    const linked = addPossession(owned, { ...lamp, name: 'Moon lamp', entityId: 'e1' }, 3);
    expect(linked.ok && linked.items).toEqual([{ ...owned[0], stock: 4 }, owned[1]]);
    const byName = addPossession(owned, { ...lamp, name: ' lamp ' }, 1);
    expect(byName.ok && byName.items).toEqual([owned[0], { ...owned[1], stock: 3 }]);
    // A linked ware does not join an unlinked possession of the same name.
    const separate = addPossession(owned, { ...lamp, entityId: 'e2' }, 1);
    expect(separate.ok && separate.items).toHaveLength(3);
  });

  it('counts a possession with no count as one, and stops at the limits', () => {
    const owned: ShopItem[] = [{ name: 'Lamp', price: '', stock: null, description: '' }];
    const more = addPossession(owned, lamp, 2);
    expect(more.ok && more.items[0]!.stock).toBe(3);
    const lots: ShopItem[] = [{ ...lamp, stock: 99_999 }];
    expect(addPossession(lots, lamp, 1).ok).toBe(false);
    const full = Array.from({ length: 100 }, (_, i) => ({ ...lamp, name: `Thing ${i}` }));
    expect(addPossession(full, rope, 1).ok).toBe(false);
  });
});
