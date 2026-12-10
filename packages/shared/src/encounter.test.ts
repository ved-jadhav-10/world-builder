import { describe, expect, it } from 'vitest';
import {
  buildCombatants,
  emptyEncounter,
  encounterSchema,
  levelFromFieldValue,
  readDifficulty,
  readEncounter,
  totalXp,
  XP_BUDGET_PER_CHARACTER,
  xpBudget,
} from './encounter';

const id = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';

describe('XP Budget per Character (SRD 5.2.1, Combat Encounter Difficulty)', () => {
  it('has a row for each level 1 to 20, rising with the difficulty', () => {
    expect(Object.keys(XP_BUDGET_PER_CHARACTER)).toHaveLength(20);
    for (let level = 1; level <= 20; level++) {
      const row = XP_BUDGET_PER_CHARACTER[level]!;
      expect(row.low).toBeLessThan(row.moderate);
      expect(row.moderate).toBeLessThan(row.high);
      if (level > 1) expect(row.low).toBeGreaterThan(XP_BUDGET_PER_CHARACTER[level - 1]!.low);
    }
  });

  it('has the figures the SRD prints', () => {
    const printed: [number, number, number, number][] = [
      [1, 50, 75, 100],
      [2, 100, 150, 200],
      [3, 150, 225, 400],
      [4, 250, 375, 500],
      [5, 500, 750, 1100],
      [6, 600, 1000, 1400],
      [7, 750, 1300, 1700],
      [8, 1000, 1700, 2100],
      [9, 1300, 2000, 2600],
      [10, 1600, 2300, 3100],
      [11, 1900, 2900, 4100],
      [12, 2200, 3700, 4700],
      [13, 2600, 4200, 5400],
      [14, 2900, 4900, 6200],
      [15, 3300, 5400, 7800],
      [16, 3800, 6100, 9800],
      [17, 4500, 7200, 11700],
      [18, 5000, 8700, 14200],
      [19, 5500, 10700, 17200],
      [20, 6400, 13200, 22000],
    ];
    for (const [level, low, moderate, high] of printed) {
      expect(XP_BUDGET_PER_CHARACTER[level], `level ${level}`).toEqual({ low, moderate, high });
    }
  });

  it("reproduces the SRD's three worked examples", () => {
    // Example 1: low difficulty, four level 1 characters: 50 x 4 = 200 XP.
    expect(xpBudget([1, 1, 1, 1]).low).toBe(200);
    // Example 2: moderate difficulty, five level 3 characters: 225 x 5 = 1,125 XP.
    expect(xpBudget([3, 3, 3, 3, 3]).moderate).toBe(1125);
    // Example 3: high difficulty, six level 15 characters: 7,800 x 6 = 46,800 XP.
    expect(xpBudget([15, 15, 15, 15, 15, 15]).high).toBe(46800);
  });

  it('adds up a mixed party', () => {
    expect(xpBudget([1, 2])).toEqual({ low: 150, moderate: 225, high: 300 });
    expect(xpBudget([])).toEqual({ low: 0, moderate: 0, high: 0 });
  });
});

describe('measuring an encounter', () => {
  const levelOnes = [1, 1, 1, 1];

  it('adds up the XP of each creature times its count', () => {
    // The SRD's examples: 2 Giant Wasps (100 XP each) is 200; 6 Giant Rats (25 XP each) is 150.
    expect(totalXp([{ xp: 100, count: 2 }])).toBe(200);
    expect(totalXp([{ xp: 25, count: 6 }])).toBe(150);
    // 2 Druids (450) and 9 Stirges (25) is 1,125 XP total.
    expect(
      totalXp([
        { xp: 450, count: 2 },
        { xp: 25, count: 9 },
      ]),
    ).toBe(1125);
  });

  it('puts the total in a band: the lowest budget that holds it', () => {
    const at = (total: number) =>
      readDifficulty(levelOnes, [{ xp: total, count: 1 }], 'moderate').band;
    // Four level 1 characters: Low 200, Moderate 300, High 400.
    expect(at(150)).toBe('low');
    expect(at(200)).toBe('low');
    expect(at(201)).toBe('moderate');
    expect(at(300)).toBe('moderate');
    expect(at(301)).toBe('high');
    expect(at(400)).toBe('high');
    expect(at(401)).toBe('over');
  });

  it('says there is nothing to measure without a party or creatures', () => {
    expect(readDifficulty([], [{ xp: 50, count: 1 }], 'low').band).toBe('none');
    expect(readDifficulty(levelOnes, [], 'low').band).toBe('none');
  });

  it('reports what is left of the target budget', () => {
    expect(readDifficulty(levelOnes, [{ xp: 50, count: 2 }], 'low').remaining).toBe(100);
    expect(readDifficulty(levelOnes, [{ xp: 50, count: 5 }], 'low').remaining).toBe(-50);
    const reading = readDifficulty(levelOnes, [{ xp: 50, count: 1 }], 'high');
    expect(reading.total).toBe(50);
    expect(reading.budget.high).toBe(400);
    expect(reading.remaining).toBe(350);
  });
});

describe('the encounter value', () => {
  it('has defaults', () => {
    expect(emptyEncounter()).toEqual({ creatures: [], party: [], target: 'moderate' });
  });

  it('checks creatures, counts and levels', () => {
    const ok = {
      creatures: [{ entityId: id, count: 3 }],
      party: [{ level: 5, name: 'Mira' }, { level: 4 }],
      target: 'high',
    };
    expect(encounterSchema.safeParse(ok).success).toBe(true);
    expect(
      encounterSchema.safeParse({ ...ok, creatures: [{ entityId: id, count: 0 }] }).success,
    ).toBe(false);
    expect(
      encounterSchema.safeParse({ ...ok, creatures: [{ entityId: 'x', count: 1 }] }).success,
    ).toBe(false);
    expect(encounterSchema.safeParse({ ...ok, party: [{ level: 21 }] }).success).toBe(false);
    expect(encounterSchema.safeParse({ ...ok, party: [{ level: 0 }] }).success).toBe(false);
    expect(encounterSchema.safeParse({ ...ok, target: 'deadly' }).success).toBe(false);
    expect(encounterSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(readEncounter(ok)?.party).toHaveLength(2);
    expect(readEncounter('nope')).toBeNull();
    expect(readEncounter([])).toBeNull();
  });
});

describe('the turn order of a run', () => {
  it('rolls initiative for each creature and leaves the players to type theirs in', () => {
    const combatants = buildCombatants(
      [
        { entityId: id, name: 'Goblin Warrior', hp: 10, initiativeBonus: 2, count: 2 },
        { entityId: id, name: 'Owlbear', hp: 59, initiativeBonus: 1, count: 1 },
      ],
      [{ name: 'Mira' }, { name: '' }],
      () => 9,
    );
    expect(combatants.map((c) => c.name)).toEqual([
      'Goblin Warrior 1',
      'Goblin Warrior 2',
      'Owlbear',
      'Mira',
      'Player 2',
    ]);
    // A roll of 10 on the d20 plus the bonus.
    expect(combatants.map((c) => c.initiative)).toEqual([12, 12, 11, null, null]);
    expect(combatants[0]).toMatchObject({ hp: 10, maxHp: 10, entityId: id });
    expect(combatants[3]).toMatchObject({ hp: null, maxHp: null, entityId: null });
    expect(new Set(combatants.map((c) => c.id)).size).toBe(5);
  });
});

describe('a level from a Character entry', () => {
  it('reads a number or the first number in text', () => {
    expect(levelFromFieldValue(5)).toBe(5);
    expect(levelFromFieldValue('Level 7')).toBe(7);
    expect(levelFromFieldValue('3')).toBe(3);
    expect(levelFromFieldValue('20')).toBe(20);
  });

  it('gives null when there is no sensible level', () => {
    expect(levelFromFieldValue(0)).toBeNull();
    expect(levelFromFieldValue(21)).toBeNull();
    expect(levelFromFieldValue(2.5)).toBeNull();
    expect(levelFromFieldValue('veteran')).toBeNull();
    expect(levelFromFieldValue(undefined)).toBeNull();
    expect(levelFromFieldValue(null)).toBeNull();
  });
});
