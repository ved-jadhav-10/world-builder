import { describe, expect, it } from 'vitest';
import { convertPrice, formatInCurrency, parsePrice } from './currency';
import { currencySetSchema, type Currency } from './schemas/currency';

const gold: Currency = {
  id: 'gold',
  name: 'Gold',
  rate: 1,
  hidden: false,
  units: [
    { name: 'platinum piece', abbreviation: 'pp', value: 10 },
    { name: 'gold piece', abbreviation: 'gp', value: 1 },
    { name: 'silver piece', abbreviation: 'sp', value: 0.1 },
    { name: 'copper piece', abbreviation: 'cp', value: 0.01 },
  ],
};
/** One imperial crown is three gold pieces; a crown is split into twelve pennies. */
const crown: Currency = {
  id: 'crown',
  name: 'Imperial crown',
  rate: 3,
  hidden: false,
  units: [
    { name: 'Imperial crown', abbreviation: 'cr', value: 1 },
    { name: 'penny', abbreviation: 'd', value: 1 / 12 },
  ],
};
/** A currency with a single coin. */
const mark: Currency = {
  id: 'mark',
  name: 'Mark',
  rate: 0.5,
  hidden: false,
  units: [{ name: 'mark', abbreviation: 'mk', value: 1 }],
};
const all = [gold, crown, mark];

describe('parsePrice', () => {
  it('reads an amount in a coin by abbreviation or name, in any case', () => {
    expect(parsePrice('5 gp', all)).toEqual({ value: 5, currencyIds: ['gold'] });
    expect(parsePrice('5gp', all)?.value).toBe(5);
    expect(parsePrice('5 GP', all)?.value).toBe(5);
    expect(parsePrice('5 gold', all)?.value).toBe(5);
    expect(parsePrice('5 gold pieces', all)?.value).toBe(5);
    expect(parsePrice('2 imperial crowns', all)).toEqual({ value: 6, currencyIds: ['crown'] });
    expect(parsePrice('7 sp', all)?.value).toBeCloseTo(0.7);
  });

  it('adds several amounts, even from different currencies', () => {
    const two = parsePrice('2 gp 5 sp', all)!;
    expect(two.value).toBeCloseTo(2.5);
    expect(parsePrice('2 gp, 5 sp and 3 cp', all)?.value).toBeCloseTo(2.53);
    const mixed = parsePrice('1 cr + 1 gp', all)!;
    expect(mixed.value).toBe(4);
    expect(mixed.currencyIds).toEqual(['crown', 'gold']);
  });

  it('reads thousands separators, decimals and fractions', () => {
    expect(parsePrice('1,200 gp', all)?.value).toBe(1200);
    expect(parsePrice('2.5 gp', all)?.value).toBe(2.5);
    expect(parsePrice('1/2 gp', all)?.value).toBe(0.5);
    expect(parsePrice('1 / 4 cr', all)?.value).toBe(0.75);
  });

  it('ignores what follows the amounts', () => {
    expect(parsePrice('5 gp each', all)?.value).toBe(5);
    expect(parsePrice('5 gp or a favour', all)?.value).toBe(5);
    expect(parsePrice('2 gp 3 in stock', all)?.value).toBe(2);
  });

  it('gives up on text that is not a price in a known coin', () => {
    expect(parsePrice('a favour', all)).toBeNull();
    expect(parsePrice('', all)).toBeNull();
    expect(parsePrice('2 swords', all)).toBeNull();
    expect(parsePrice('5 gps', all)).toBeNull();
    expect(parsePrice('about 5 gp', all)).toBeNull();
    expect(parsePrice('5 gp', [])).toBeNull();
  });

  it('does not take the start of a longer word for a coin', () => {
    expect(parsePrice('5 gpx', all)).toBeNull();
    expect(parsePrice('5 cpus', all)).toBeNull();
  });
});

describe('formatInCurrency', () => {
  it('spells an amount out in the coins of a currency, largest first', () => {
    expect(formatInCurrency(12.34, gold).text).toBe('1 pp 2 gp 3 sp 4 cp');
    expect(formatInCurrency(3, gold).text).toBe('3 gp');
    expect(formatInCurrency(0.5, gold).text).toBe('5 sp');
    expect(formatInCurrency(100, gold).text).toBe('10 pp');
  });

  it('shows "≈" when it had to round to the smallest coin', () => {
    // 5 gold is 5/3 crowns: 1 crown and 8 pennies (2/3 of a crown is exactly 8 pennies).
    expect(formatInCurrency(5, crown)).toEqual({ text: '1 cr 8 d', approximate: false });
    // 0.1 gold is 1/30 crown, which is 0.4 penny: rounds to none, so it is "less than".
    expect(formatInCurrency(0.1, crown)).toEqual({ text: '< 1 d', approximate: true });
    // 1 gold is 4 pennies: exact.
    expect(formatInCurrency(1, crown).text).toBe('4 d');
    // 1.25 gold = 5 pennies exactly, 1.3 gold = 5.2 pennies, rounds to 5.
    expect(formatInCurrency(1.3, crown)).toEqual({ text: '≈ 5 d', approximate: true });
  });

  it('carries a rounded-up coin into the next one', () => {
    // 0.999 gold rounds to 100 cp, which is one whole gold piece.
    expect(formatInCurrency(0.999, gold)).toEqual({ text: '≈ 1 gp', approximate: true });
    expect(formatInCurrency(0.996, gold).text).toBe('≈ 1 gp');
  });

  it('writes 2 decimals for a currency with a single coin', () => {
    // 1 gold is 2 marks.
    expect(formatInCurrency(1, mark)).toEqual({ text: '2 mk', approximate: false });
    expect(formatInCurrency(1.7, mark)).toEqual({ text: '3.4 mk', approximate: false });
    expect(formatInCurrency(1 / 3, mark)).toEqual({ text: '≈ 0.67 mk', approximate: true });
    expect(formatInCurrency(1234.5, mark).text).toBe('2,469 mk');
    expect(formatInCurrency(0.001, mark)).toEqual({ text: '< 0.01 mk', approximate: true });
  });

  it('writes zero in the main coin, and never a negative amount', () => {
    expect(formatInCurrency(0, gold)).toEqual({ text: '0 gp', approximate: false });
    expect(formatInCurrency(0, mark).text).toBe('0 mk');
    expect(formatInCurrency(-5, gold).text).toBe('0 gp');
  });

  it('handles coins that are not tidy multiples of each other', () => {
    const odd: Currency = {
      id: 'odd',
      name: 'Odd',
      rate: 1,
      hidden: false,
      units: [
        { name: 'big', abbreviation: 'b', value: 1 },
        { name: 'mid', abbreviation: 'm', value: 0.3 },
        { name: 'tiny', abbreviation: 't', value: 0.1 },
      ],
    };
    expect(formatInCurrency(1.7, odd).text).toBe('1 b 2 m 1 t');
    expect(formatInCurrency(0.9, odd).text).toBe('3 m');
  });
});

describe('convertPrice', () => {
  it('converts across currencies', () => {
    expect(convertPrice('15 gp', all, 'crown')).toEqual({ text: '5 cr', approximate: false });
    expect(convertPrice('3 cr', all, 'gold')).toEqual({ text: '9 gp', approximate: false });
    expect(convertPrice('2 gp 5 sp', all, 'mark')?.text).toBe('5 mk');
  });

  it('adds nothing when the price is already in that currency', () => {
    expect(convertPrice('15 gp', all, 'gold')).toBeNull();
    expect(convertPrice('2 gp 5 sp', all, 'gold')).toBeNull();
    expect(convertPrice('1 cr 1 gp', all, 'gold')?.text).toBe('4 gp');
  });

  it('adds nothing for a price it cannot read or a currency it does not know', () => {
    expect(convertPrice('a favour', all, 'gold')).toBeNull();
    expect(convertPrice('15 gp', all, 'nope')).toBeNull();
    expect(convertPrice('15 gp', [gold], 'crown')).toBeNull();
  });

  it('cannot read a price in a currency it was not given (a hidden one is simply left out)', () => {
    const visible = [gold, mark];
    expect(convertPrice('3 cr', visible, 'gold')).toBeNull();
    expect(convertPrice('15 gp', visible, 'crown')).toBeNull();
  });
});

describe('currencySetSchema', () => {
  const ok = { currencies: [gold, crown, mark] };

  it('accepts a sensible set, filling hidden in', () => {
    expect(currencySetSchema.safeParse(ok).success).toBe(true);
    const bare = { ...gold, hidden: undefined };
    expect(currencySetSchema.parse({ currencies: [bare] }).currencies[0]!.hidden).toBe(false);
    expect(currencySetSchema.safeParse({ currencies: [] }).success).toBe(true);
  });

  it('refuses sets that could not be read back', () => {
    const bad: [string, unknown][] = [
      ['no coin worth one', { currencies: [{ ...mark, units: [{ ...mark.units[0], value: 2 }] }] }],
      [
        'two coins worth one',
        {
          currencies: [
            { ...gold, units: [gold.units[1], { ...gold.units[1], name: 'x', abbreviation: 'x' }] },
          ],
        },
      ],
      ['zero rate', { currencies: [{ ...gold, rate: 0 }] }],
      ['negative rate', { currencies: [{ ...gold, rate: -1 }] }],
      ['no coins', { currencies: [{ ...gold, units: [] }] }],
      ['same id twice', { currencies: [gold, { ...mark, id: 'gold' }] }],
      [
        'same name twice',
        {
          currencies: [
            gold,
            { ...mark, name: 'GOLD', units: [{ name: 'q', abbreviation: 'q', value: 1 }] },
          ],
        },
      ],
      [
        'a word for two coins',
        {
          currencies: [gold, { ...mark, units: [{ name: 'mark', abbreviation: 'sp', value: 1 }] }],
        },
      ],
      [
        'a currency name that is a coin elsewhere',
        { currencies: [gold, { ...mark, name: 'Copper piece' }] },
      ],
      ['a bad id', { currencies: [{ ...gold, id: 'has space' }] }],
      ['an empty name', { currencies: [{ ...gold, name: ' ' }] }],
      [
        'too many currencies',
        {
          currencies: Array.from({ length: 13 }, (_, i) => ({
            ...mark,
            id: `m${i}`,
            name: `M${i}`,
            units: [{ name: `m${i}`, abbreviation: `x${i}`, value: 1 }],
          })),
        },
      ],
    ];
    for (const [name, input] of bad) {
      expect(currencySetSchema.safeParse(input).success, name).toBe(false);
    }
  });
});
