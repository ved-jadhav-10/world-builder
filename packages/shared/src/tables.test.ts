import { describe, expect, it } from 'vitest';
import type { Rand } from './dice';
import { describeProblems, type EntryPool } from './generators';
import { seeded } from './seeded-rand';
import { TABLE_EXAMPLES } from './table-examples';
import {
  MAX_CHAIN_DEPTH,
  MAX_INLINE_TOKENS,
  MAX_RESULT_LENGTH,
  MAX_ROW_TEXT,
  MAX_TABLE_ROWS,
} from './schemas/tables';
import {
  collectQuestions,
  formatRange,
  parseTableText,
  rollTable,
  rowRanges,
  tableFinder,
  totalWeight,
  UNSEEN_TABLE_NOTE,
  type RollOptions,
  type TableLike,
  type TableRollResult,
} from './tables';

/** Hands out the given values as zero-based picks, in order, then repeats. */
const picks = (...values: number[]): Rand => {
  let i = 0;
  return (max) => Math.min(values[i++ % values.length]!, max - 1);
};

const table = (id: string, name: string, ...rows: [number, string][]): TableLike => ({
  id,
  name,
  rows: rows.map(([weight, text]) => ({ weight, text })),
});

const weather = table('w', 'Weather', [3, 'Rain'], [3, 'Fog'], [4, 'Clear']);

describe('ranges', () => {
  it('turns weights into a die', () => {
    const ranges = rowRanges(weather.rows);
    expect(ranges.map(formatRange)).toEqual(['1-3', '4-6', '7-10']);
    expect(totalWeight(weather.rows)).toBe(10);
  });

  it('shows a single value without a dash', () => {
    expect(rowRanges([{ weight: 1 }, { weight: 2 }]).map(formatRange)).toEqual(['1', '2-3']);
  });
});

describe('rollTable', () => {
  it('picks the row whose range holds the roll', () => {
    const at = (zeroBased: number) => {
      const out = rollTable(weather, picks(zeroBased));
      if (!out.ok) throw new Error(out.error);
      return out.result;
    };
    expect(at(0)).toMatchObject({ roll: 1, text: 'Rain', rowIndex: 0, total: 10 });
    expect(at(2).text).toBe('Rain');
    expect(at(3).text).toBe('Fog');
    expect(at(6)).toMatchObject({ roll: 7, text: 'Clear', range: { from: 7, to: 10 } });
    expect(at(9).text).toBe('Clear');
  });

  it('is weighted: heavier rows come up more often', () => {
    const counts: Record<string, number> = {};
    const rand: Rand = (max) => Math.floor(Math.random() * max);
    for (let i = 0; i < 4000; i++) {
      const out = rollTable(weather, rand);
      if (out.ok) counts[out.result.text] = (counts[out.result.text] ?? 0) + 1;
    }
    expect(counts.Clear!).toBeGreaterThan(counts.Rain!);
    expect(counts.Rain! + counts.Fog! + counts.Clear!).toBe(4000);
  });

  it('refuses a table with no rows', () => {
    const out = rollTable(table('e', 'Empty'), picks(0));
    expect(out.ok).toBe(false);
  });

  it('rolls dice written inside a row', () => {
    const loot = table('l', 'Loot', [1, 'A purse with [[2d6]] gp']);
    const out = rollTable(loot, picks(0, 3, 4));
    expect(out.ok && out.result.result).toBe('A purse with 9 gp');
    expect(out.ok && out.result.inline).toHaveLength(1);
  });

  it('chains to another table by name, ignoring case and spaces', () => {
    const encounter = table('e', 'Encounter', [1, 'Bandits in {{ weather }}']);
    const find = tableFinder([weather, encounter]);
    const out = rollTable(encounter, picks(0, 4), find);
    expect(out.ok && out.result.result).toBe('Bandits in Fog');
    const inline = out.ok ? out.result.inline[0] : null;
    expect(inline?.kind).toBe('table');
  });

  it('leaves a missing chain or bad dice as written, and says why', () => {
    const odd = table('o', 'Odd', [1, '{{Nowhere}} and [[wat]]']);
    const out = rollTable(odd, picks(0), tableFinder([odd]));
    expect(out.ok && out.result.result).toBe('{{Nowhere}} and [[wat]]');
    expect(out.ok && out.result.inline.map((i) => i.kind)).toEqual(['missing', 'missing']);
  });

  it('does not loop when tables chain back to themselves', () => {
    const a = table('a', 'A', [1, 'a then {{B}}']);
    const b = table('b', 'B', [1, 'b then {{A}}']);
    const out = rollTable(a, picks(0), tableFinder([a, b]));
    expect(out.ok && out.result.result).toBe('a then b then {{A}}');
  });

  it('stops chaining at a fixed depth', () => {
    const links = Array.from({ length: MAX_CHAIN_DEPTH + 3 }, (_, i) =>
      table(`t${i}`, `T${i}`, [1, `${i}{{T${i + 1}}}`]),
    );
    const out = rollTable(links[0]!, picks(0), tableFinder(links));
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.result.result.length).toBeLessThan(40);
  });
});

describe('rolling when some tables are unseen', () => {
  const secret = table('s', 'Secret plots', [1, 'The duke did it']);
  const omens = table('o', 'Omens', [1, 'A whisper: {{Secret plots}}']);
  // The roller's finder only knows the tables they may see.
  const find = tableFinder([omens]);

  it('shows a neutral note for a chain into a table the roller cannot see', () => {
    const out = rollTable(omens, picks(0), find, [], { neutralUnseen: true });
    expect(out.ok && out.result.result).toBe('A whisper: (nothing comes up)');
    expect(out.ok && out.result.inline).toEqual([
      { kind: 'none', source: '{{Secret plots}}', reason: UNSEEN_TABLE_NOTE },
    ]);
    expect(JSON.stringify(out)).not.toContain('duke');
  });

  it('shows the same neutral note for a name list from a table the roller cannot see', () => {
    const names = table('n', 'Names', [1, 'Greetings, {{name: Secret plots}}.']);
    const seen = tableFinder([names]);
    const out = rollTable(names, picks(0), seen, [], { neutralUnseen: true });
    expect(out.ok && out.result.result).toBe('Greetings, (nothing comes up).');
    expect(out.ok && out.result.inline).toEqual([
      { kind: 'none', source: '{{name: Secret plots}}', reason: UNSEEN_TABLE_NOTE },
    ]);
    // A missing table reads the same, so nothing says which it is.
    const typo = table('t', 'Typos', [1, 'Greetings, {{name: No such table}}.']);
    const same = rollTable(typo, picks(0), tableFinder([typo]), [], { neutralUnseen: true });
    expect(same.ok && same.result.result).toBe('Greetings, (nothing comes up).');
    // The GM, who is not held to the neutral note, still sees which table is missing.
    const gm = rollTable(names, picks(0), seen);
    expect(gm.ok && gm.result.inline[0]).toMatchObject({ kind: 'missing' });
  });

  it('reads the same for a table that does not exist', () => {
    const typo = table('t', 'Typos', [1, 'A whisper: {{Nowhere}}']);
    const hidden = rollTable(omens, picks(0), find, [], { neutralUnseen: true });
    const missing = rollTable(typo, picks(0), tableFinder([typo]), [], { neutralUnseen: true });
    expect(hidden.ok && missing.ok && hidden.result.result).toBe(
      missing.ok && missing.result.result,
    );
  });

  it('without the option a missing chain is still reported as an error to the GM', () => {
    const out = rollTable(omens, picks(0), find);
    expect(out.ok && out.result.inline[0]).toMatchObject({ kind: 'missing' });
    const gm = rollTable(omens, picks(0), tableFinder([omens, secret]));
    expect(gm.ok && gm.result.result).toBe('A whisper: The duke did it');
  });

  it('does not name or copy an unseen table for a name list or a question', () => {
    const names = table('n', 'Names', [1, '{{name: Secret plots}}']);
    const out = rollTable(names, picks(0), tableFinder([names]), [], { neutralUnseen: true });
    expect(out.ok && out.result.inline[0]).toMatchObject({
      kind: 'none',
      reason: UNSEEN_TABLE_NOTE,
    });
    const asking = table('a', 'Asking', [1, '{{ask: Who | Secret plots}}{{$Who}}']);
    expect(collectQuestions(asking, tableFinder([asking]))).toEqual([
      { name: 'Who', choices: ['Secret plots'] },
    ]);
  });
});

describe('parseTableText', () => {
  it('reads ranges, using their width as the weight', () => {
    const { rows, notes } = parseTableText('1-3,Rain\n4-6,Fog\n7,Clear');
    expect(rows).toEqual([
      { weight: 3, text: 'Rain' },
      { weight: 3, text: 'Fog' },
      { weight: 1, text: 'Clear' },
    ]);
    expect(notes).toEqual([]);
  });

  it('reads plain lines as weight 1', () => {
    expect(parseTableText('Rain\nFog\n\nClear').rows.map((r) => r.weight)).toEqual([1, 1, 1]);
  });

  it('keeps commas inside text and honours quotes and tabs', () => {
    expect(parseTableText('Rain, heavy\n"1-2","A ""quoted"", row"').rows).toEqual([
      { weight: 1, text: 'Rain, heavy' },
      { weight: 2, text: 'A "quoted", row' },
    ]);
    expect(parseTableText('1-2\tRain\n3\tFog').rows).toEqual([
      { weight: 2, text: 'Rain' },
      { weight: 1, text: 'Fog' },
    ]);
  });

  it('skips a header row, and reads a weight column when the header says weight', () => {
    expect(
      parseTableText('d100,Result\n1-50,Common\n51-100,Rare').rows.map((r) => r.weight),
    ).toEqual([50, 50]);
    expect(parseTableText('weight,text\n5,Common\n1,Rare').rows.map((r) => r.weight)).toEqual([
      5, 1,
    ]);
  });

  it('reports what it had to change', () => {
    const { rows, notes } = parseTableText('9-2,Backwards\n3,');
    expect(rows).toEqual([{ weight: 1, text: 'Backwards' }]);
    expect(notes).toHaveLength(2);
  });

  it('caps the row count', () => {
    const many = Array.from({ length: MAX_TABLE_ROWS + 5 }, (_, i) => `Row ${i}`).join('\n');
    const { rows, notes } = parseTableText(many);
    expect(rows).toHaveLength(MAX_TABLE_ROWS);
    expect(notes.join(' ')).toContain('first');
  });

  it('gives nothing for empty input', () => {
    expect(parseTableText('  \n\n')).toEqual({ rows: [], notes: [] });
  });
});

describe('generators in rows', () => {
  const pool: EntryPool = {
    types: [['creature'], ['character']],
    entries: [
      { id: 'c1', name: 'Wolf', typeKeys: ['creature'], tags: ['forest'], fields: {} },
      { id: 'c2', name: 'Bog beast', typeKeys: ['creature'], tags: ['swamp'], fields: {} },
      {
        id: 'p1',
        name: 'Aelindra',
        typeKeys: ['character'],
        tags: ['elf'],
        fields: { culture: ['Elvish'] },
      },
      {
        id: 'p2',
        name: 'Faelar',
        typeKeys: ['character'],
        tags: ['elf'],
        fields: { culture: ['Elvish'] },
      },
      {
        id: 'p3',
        name: 'Silvanis',
        typeKeys: ['character'],
        tags: ['elf'],
        fields: { culture: ['Elvish'] },
      },
      {
        id: 'p4',
        name: 'Thorgrim',
        typeKeys: ['character'],
        tags: [],
        fields: { culture: ['Dwarven'] },
      },
    ],
  };
  const roll = (t: TableLike, options: RollOptions = {}, others: TableLike[] = [], seed = 1) => {
    const out = rollTable(t, seeded(seed), tableFinder(others), [], options);
    if (!out.ok) throw new Error(out.error);
    return out.result;
  };

  it('picks an entry as a link and records it', () => {
    const t = table('t', 'Encounter', [1, 'You meet {{entry: Creature #forest}}.']);
    const result = roll(t, { pool });
    expect(result.result).toBe('You meet Wolf.');
    expect(result.parts).toEqual([
      { text: 'You meet ' },
      { entry: { id: 'c1', name: 'Wolf' } },
      { text: '.' },
    ]);
    expect(result.inline).toEqual([
      { kind: 'entry', source: '{{entry: Creature #forest}}', entry: { id: 'c1', name: 'Wolf' } },
    ]);
  });

  it('gives a short plain message when nothing matches, and an error for an unknown type', () => {
    const none = roll(table('t', 'T', [1, '{{entry: Creature #desert}}']), { pool });
    expect(none.result).toBe('(no matching entry)');
    expect(none.inline[0]).toMatchObject({ kind: 'none' });
    const typo = roll(table('t', 'T', [1, '{{entry: Monster}}']), { pool });
    expect(typo.result).toBe('{{entry: Monster}}');
    expect(typo.inline[0]).toMatchObject({
      kind: 'missing',
      reason: 'No entry type called “Monster”',
    });
    const nowhere = roll(table('t', 'T', [1, '{{entry: Creature}}']));
    expect(nowhere.inline[0]).toMatchObject({ kind: 'missing' });
  });

  it('only ever picks from the entries it was given', () => {
    const onlyBog: EntryPool = { ...pool, entries: pool.entries.filter((e) => e.id === 'c2') };
    for (let seed = 1; seed < 30; seed++) {
      expect(
        roll(table('t', 'T', [1, '{{entry: Creature}}']), { pool: onlyBog }, [], seed).result,
      ).toBe('Bog beast');
    }
  });

  it('asks, answers, and reuses the answer in rows, chains and filters', () => {
    const tavern = table('n', 'Tavern', [1, 'A {{$Terrain}} inn']);
    const t = table('t', 'Meeting', [
      1,
      '{{ask: Terrain | forest, swamp}}{{entry: Creature #$Terrain}} near {{Tavern}}',
    ]);
    expect(roll(t, { pool, answers: { terrain: 'swamp' } }, [tavern]).result).toBe(
      'Bog beast near A swamp inn',
    );
    expect(roll(t, { pool, answers: { Terrain: 'forest' } }, [tavern]).result).toBe(
      'Wolf near A forest inn',
    );
  });

  it('answers a blank question at random from its choices, and keeps to it', () => {
    const t = table('t', 'T', [1, '{{ask: Pick | a, b, c}}{{$Pick}}{{$Pick}}{{$Pick}}']);
    const seen = new Set<string>();
    for (let seed = 1; seed < 40; seed++) {
      const text = roll(t, {}, [], seed).result;
      expect(text).toMatch(/^(aaa|bbb|ccc)$/);
      seen.add(text);
    }
    expect(seen.size).toBe(3);
  });

  it('takes choices from a table of the same name, or a named one', () => {
    const culture = table('c', 'Culture', [1, 'Elvish'], [1, 'Dwarven'], [1, '[[1d4]] {{Skip}}']);
    const t = table('t', 'T', [1, '{{ask: Culture}}{{ask: Kin | Culture}}x']);
    expect(collectQuestions(t, tableFinder([culture]))).toEqual([
      { name: 'Culture', choices: ['Elvish', 'Dwarven'] },
      { name: 'Kin', choices: ['Elvish', 'Dwarven'] },
    ]);
    // Questions in chained tables are asked too, once.
    const outer = table('o', 'Outer', [1, '{{T}} {{ask: Culture}}']);
    expect(collectQuestions(outer, tableFinder([culture, t])).map((q) => q.name)).toEqual([
      'Culture',
      'Kin',
    ]);
    // A free-text question has no choices; a blank answer leaves a note.
    const free = table('f', 'F', [1, '{{ask: Name}}{{$Name}}']);
    expect(collectQuestions(free)).toEqual([{ name: 'Name', choices: null }]);
    expect(roll(free).inline.some((i) => i.kind === 'missing')).toBe(true);
    expect(roll(free, { answers: { name: ' Bo ' } }).result).toBe('Bo');
  });

  it('says what is unanswered', () => {
    const result = roll(table('t', 'T', [1, 'Hello {{$Who}}']));
    expect(result.result).toBe('Hello {{$Who}}');
    expect(result.inline[0]).toMatchObject({ kind: 'missing' });
  });

  it('makes a name in the style of a table, or of entries, never copying a training name', () => {
    const names = table(
      'n',
      'Elvish names',
      ...['Aelindra', 'Faelar', 'Silvanis', 'Thalion', 'Elowen', 'Caelith'].map(
        (n): [number, string] => [1, n],
      ),
    );
    const t = table('t', 'T', [1, '{{name: Elvish names}}']);
    const a = roll(t, {}, [names], 5);
    expect(a.result).toMatch(/^\p{Lu}\p{Ll}+$/u);
    expect(['aelindra', 'faelar', 'silvanis', 'thalion', 'elowen', 'caelith']).not.toContain(
      a.result.toLowerCase(),
    );
    expect(roll(t, {}, [names], 5).result).toBe(a.result); // seeded
    expect(a.inline[0]).toMatchObject({ kind: 'name', name: a.result });

    const fromEntries = table('t', 'T', [1, '{{name: entries Character #elf}}']);
    const b = roll(fromEntries, { pool }, [], 9);
    expect(b.result).toMatch(/^\p{Lu}\p{Ll}+$/u);
    // Thorgrim is not tagged elf, so his letters do not teach the model.
    const byField = table('t', 'T', [1, '{{name: entries Character where Culture = $Culture}}']);
    expect(roll(byField, { pool, answers: { Culture: 'Elvish' } }, [], 2).result).toMatch(
      /^\p{Lu}/u,
    );
  });

  it('says so when there are too few names to learn from', () => {
    const few = table('n', 'Few', [1, 'Aelindra'], [1, 'Faelar']);
    const t = table('t', 'T', [
      1,
      '{{name: Few}} {{name: Nope}} {{name: entries Character #dwarf}}',
    ]);
    const result = roll(t, { pool }, [few]);
    expect(result.inline.map((i) => (i.kind === 'missing' ? i.reason : i.kind))).toEqual([
      expect.stringMatching(/at least 3 names/),
      'No table called “Nope”',
      expect.stringMatching(/at least 3 names/),
    ]);
  });

  it('builds the name from the table name chosen by the answer', () => {
    const dwarves = table(
      'd',
      'Dwarven names',
      ...['Thorgrim', 'Dagna', 'Brokk', 'Hilde'].map((n): [number, string] => [1, n]),
    );
    const t = table('t', 'NPC', [
      1,
      '{{ask: Culture | Dwarven}}{{name: $Culture names}} ({{$Culture}})',
    ]);
    expect(roll(t, { answers: { Culture: 'Dwarven' } }, [dwarves]).result).toMatch(
      /^\p{Lu}\p{Ll}+ \(Dwarven\)$/u,
    );
  });

  it('keeps entries as links through chained tables', () => {
    const inner = table('i', 'Inner', [1, 'a {{entry: Creature #swamp}}']);
    const outer = table('o', 'Outer', [1, 'Behold {{Inner}}!']);
    const result = roll(outer, { pool }, [inner]);
    expect(result.result).toBe('Behold a Bog beast!');
    expect(result.parts?.filter((p) => 'entry' in p)).toEqual([
      { entry: { id: 'c2', name: 'Bog beast' } },
    ]);
  });

  it('still reads a table whose name looks like a token', () => {
    const odd = table('x', 'Name: Elves', [1, 'Legolas']);
    expect(roll(table('t', 'T', [1, '{{Name: Elves}}']), {}, [odd]).result).toBe('Legolas');
  });

  it('cannot be smuggled marks, and cuts the output and the work', () => {
    const marked = table('t', 'T', [1, 'x\uE000id\uE001Fake\uE002y']);
    const r = roll(marked);
    expect(r.result).toBe('xidFakey');
    expect(r.parts).toBeUndefined();

    const long = table('l', 'Long', [1, 'z'.repeat(MAX_ROW_TEXT)]);
    const chain = table('c', 'Chain', [1, Array.from({ length: 20 }, () => '{{Long}}').join('')]);
    const out = roll(chain, {}, [long]);
    expect(out.result.length).toBeLessThanOrEqual(MAX_RESULT_LENGTH + 1);
    expect(out.result.endsWith('…')).toBe(true);

    // Twenty tokens in each of four chained tables is far over the budget of one roll.
    const lines = [1, 2, 3, 4].map((n) =>
      table(`t${n}`, `T${n}`, [
        1,
        Array.from({ length: 20 }, () => (n < 4 ? `{{T${n + 1}}}` : '[[1d6]]')).join(' '),
      ]),
    );
    const big = roll(lines[0]!, {}, lines);
    const count = (r: TableRollResult): number =>
      r.inline.reduce(
        (sum, i) =>
          sum + (i.kind === 'missing' ? 0 : 1) + (i.kind === 'table' ? count(i.result) : 0),
        0,
      );
    expect(count(big)).toBeLessThanOrEqual(MAX_INLINE_TOKENS + 5);
    expect(JSON.stringify(big)).toContain('Too much to work out');
  });

  it('works through the ready-made examples', () => {
    for (const example of TABLE_EXAMPLES) {
      const tables: TableLike[] = example.tables.map((t, i) => ({
        id: `${example.key}-${i}`,
        name: t.name,
        rows: t.rows,
      }));
      const main = tables[0]!;
      const answers: Record<string, string> = { Terrain: 'forest', Culture: 'Elvish' };
      for (let seed = 1; seed <= 25; seed++) {
        const result = roll(main, { pool, answers }, tables, seed);
        const problems = result.inline.filter((i) => i.kind === 'missing');
        expect(problems, `${example.key} seed ${seed}`).toEqual([]);
        expect(result.result).not.toMatch(/\{\{|\}\}/);
      }
      for (const t of example.tables) {
        for (const row of t.rows) {
          expect(
            describeProblems(row.text, () => null),
            row.text,
          ).toEqual([]);
        }
      }
    }
  });
});
