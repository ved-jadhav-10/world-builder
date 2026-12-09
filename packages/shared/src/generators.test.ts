import { describe, expect, it } from 'vitest';
import {
  describeProblems,
  isGeneratorToken,
  matchEntries,
  parseCurly,
  parseEntryQuery,
  poolHasType,
  substituteVariables,
  type EntryPool,
} from './generators';
import { parseDice } from './dice';

describe('parseCurly', () => {
  it('keeps plain table names as they were', () => {
    expect(parseCurly('Other table')).toEqual({ kind: 'table', name: 'Other table' });
    expect(parseCurly('  Weather  ')).toEqual({ kind: 'table', name: 'Weather' });
    expect(parseCurly('  ')).toMatchObject({ kind: 'error' });
  });

  it('reads variables', () => {
    expect(parseCurly('$Culture')).toEqual({ kind: 'var', name: 'Culture' });
    expect(parseCurly('$(Home region)')).toEqual({ kind: 'var', name: 'Home region' });
  });

  it('reads an entry pick with tags and a field', () => {
    expect(parseCurly('entry: Creature')).toEqual({
      kind: 'entry',
      query: { type: 'Creature', tags: [], field: null },
    });
    expect(parseCurly('Entry:Lore Article #Forest #"deep woods" where Habitat = bog')).toEqual({
      kind: 'entry',
      query: {
        type: 'Lore Article',
        tags: ['forest', 'deep woods'],
        field: { name: 'Habitat', op: 'is', value: 'bog' },
      },
    });
    expect(parseEntryQuery('Creature where Diet ~ "raw meat"')).toEqual({
      type: 'Creature',
      tags: [],
      field: { name: 'Diet', op: 'has', value: 'raw meat' },
    });
    expect(parseEntryQuery('Creature where Diet contains fish')).toMatchObject({
      field: { op: 'has', value: 'fish' },
    });
  });

  it('explains a malformed entry pick in words', () => {
    for (const bad of [
      'entry:',
      'entry: #forest',
      'entry: Creature #',
      'entry: Creature where Habitat',
      'entry: Creature where',
    ]) {
      const token = parseCurly(bad);
      expect(token.kind, bad).toBe('error');
      expect('message' in token && token.message.length).toBeGreaterThan(5);
    }
    expect(parseEntryQuery('Creature where Habitat =')).toHaveProperty('error');
    expect(parseEntryQuery('Creature nonsense')).toMatchObject({ type: 'Creature nonsense' });
  });

  it('reads questions with a list, a table, or nothing', () => {
    expect(parseCurly('ask: Culture')).toEqual({
      kind: 'ask',
      name: 'Culture',
      list: null,
      listTable: null,
    });
    expect(parseCurly('ask: Culture | Elvish, Dwarven , Elvish')).toEqual({
      kind: 'ask',
      name: 'Culture',
      list: ['Elvish', 'Dwarven'],
      listTable: null,
    });
    expect(parseCurly('ask: Culture | Peoples')).toEqual({
      kind: 'ask',
      name: 'Culture',
      list: null,
      listTable: 'Peoples',
    });
    expect(parseCurly('ask:')).toMatchObject({ kind: 'error' });
    expect(parseCurly('ask: Culture |')).toMatchObject({ kind: 'error' });
  });

  it('reads name generators', () => {
    expect(parseCurly('name: Elvish names')).toEqual({
      kind: 'name',
      from: { kind: 'table', name: 'Elvish names' },
    });
    expect(parseCurly('name: entries Character #elf')).toEqual({
      kind: 'name',
      from: { kind: 'entries', query: { type: 'Character', tags: ['elf'], field: null } },
    });
    expect(parseCurly('name: entries Character where Culture = Elvish')).toMatchObject({
      from: { kind: 'entries', query: { field: { name: 'Culture', value: 'Elvish' } } },
    });
    expect(parseCurly('name:')).toMatchObject({ kind: 'error' });
    expect(parseCurly('name: entries')).toMatchObject({ kind: 'error' });
  });

  it('knows which text is one of the new tokens', () => {
    expect(isGeneratorToken('entry: x')).toBe(true);
    expect(isGeneratorToken('$x')).toBe(true);
    expect(isGeneratorToken('Weather')).toBe(false);
    expect(isGeneratorToken('Entry list')).toBe(false);
  });
});

describe('substituteVariables', () => {
  const answers = new Map([
    ['culture', 'Elvish'],
    ['home region', 'the Glade'],
  ]);
  it('fills $Name and $(Two words), ignoring case', () => {
    expect(substituteVariables('name: $Culture names', answers)).toEqual({
      ok: true,
      text: 'name: Elvish names',
    });
    expect(substituteVariables('entry: Place where Region = $(home region)', answers)).toEqual({
      ok: true,
      text: 'entry: Place where Region = the Glade',
    });
  });
  it('names the first variable with no answer', () => {
    expect(substituteVariables('$Culture and $Mood', answers)).toEqual({
      ok: false,
      missing: 'Mood',
    });
  });
});

describe('matching entries', () => {
  const pool: EntryPool = {
    types: [['creature', 'creatures'], ['character']],
    entries: [
      {
        id: '1',
        name: 'Wolf',
        typeKeys: ['creature'],
        tags: ['forest'],
        fields: { habitat: ['Forest'] },
      },
      {
        id: '2',
        name: 'Bog beast',
        typeKeys: ['creature'],
        tags: ['swamp', 'night'],
        fields: { habitat: ['Swamp', 'Bog'], diet: ['raw fish and meat'] },
      },
      { id: '3', name: 'Aelindra', typeKeys: ['character'], tags: ['elf'], fields: {} },
    ],
  };
  const ids = (q: string) => {
    const query = parseEntryQuery(q);
    if ('error' in query) throw new Error(query.error);
    return matchEntries(pool, query).map((entry) => entry.id);
  };
  it('filters by type (plural too), tag and field', () => {
    expect(ids('Creature')).toEqual(['1', '2']);
    expect(ids('Creatures')).toEqual(['1', '2']);
    expect(ids('creature #swamp')).toEqual(['2']);
    expect(ids('creature #swamp #forest')).toEqual([]);
    expect(ids('creature where habitat = bog')).toEqual(['2']);
    expect(ids('creature where Habitat is forest')).toEqual(['1']);
    expect(ids('creature where diet ~ FISH')).toEqual(['2']);
    expect(ids('creature where diet = fish')).toEqual([]);
    expect(ids('creature where size = big')).toEqual([]);
    expect(ids('character #elf')).toEqual(['3']);
  });
  it('tells a mistyped type from an empty result', () => {
    expect(poolHasType(pool, 'Creatures')).toBe(true);
    expect(poolHasType(pool, 'Monster')).toBe(false);
  });
});

describe('describeProblems', () => {
  const check = (text: string) =>
    describeProblems(text, (expression) => {
      const parsed = parseDice(expression);
      return parsed.ok ? null : parsed.error;
    });
  it('finds nothing wrong with good rows', () => {
    expect(
      check(
        '[[2d6]] {{entry: Creature #forest}} {{ask: Culture | A, B}} {{name: Elvish names}} {{$Culture}}',
      ),
    ).toEqual([]);
    expect(check('Plain {{Other table}}')).toEqual([]);
  });
  it('explains unclosed and malformed tokens', () => {
    expect(check('{{entry: Creature')).toHaveLength(1);
    expect(check('[[2d6')).toHaveLength(1);
    expect(check('[[2x6]]')[0]).toMatch(/^\[\[2x6\]\]/);
    expect(check('{{entry: #forest}}')[0]).toMatch(/entry/);
    expect(check('{{ask:}}')).toHaveLength(1);
  });
});
