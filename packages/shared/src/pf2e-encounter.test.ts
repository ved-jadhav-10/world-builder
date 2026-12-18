import { describe, expect, it } from 'vitest';
import { encounterSchema, readEncounter } from './encounter';
import {
  PF2E_BUDGET_FOR_FOUR,
  PF2E_CHARACTER_ADJUSTMENT,
  PF2E_CREATURE_XP,
  isValuedCondition,
  newCondition,
  pf2eBudget,
  pf2eCreatureXp,
  pf2ePartyLevel,
  pf2eReadDifficulty,
  splitCondition,
  stepCondition,
} from './pf2e-encounter';

describe('the encounter budget', () => {
  it('is 40, 60, 80, 120 and 160 for four characters', () => {
    expect(pf2eBudget(4)).toEqual({
      trivial: 40,
      low: 60,
      moderate: 80,
      severe: 120,
      extreme: 160,
    });
    expect(PF2E_BUDGET_FOR_FOUR.moderate).toBe(80);
  });

  it('moves by 10, 20, 20, 30 and 40 for each character more or fewer', () => {
    expect(PF2E_CHARACTER_ADJUSTMENT).toEqual({
      trivial: 10,
      low: 20,
      moderate: 20,
      severe: 30,
      extreme: 40,
    });
    expect(pf2eBudget(5)).toEqual({
      trivial: 50,
      low: 80,
      moderate: 100,
      severe: 150,
      extreme: 200,
    });
    expect(pf2eBudget(6).extreme).toBe(240);
    expect(pf2eBudget(3)).toEqual({ trivial: 30, low: 40, moderate: 60, severe: 90, extreme: 120 });
    expect(pf2eBudget(1).trivial).toBe(10);
    // Never negative, even for no one.
    expect(pf2eBudget(0).trivial).toBe(0);
  });
});

describe('creature XP', () => {
  it('follows the table from 4 levels below to 4 above', () => {
    expect([-4, -3, -2, -1, 0, 1, 2, 3, 4].map((d) => PF2E_CREATURE_XP[d])).toEqual([
      10, 15, 20, 30, 40, 60, 80, 120, 160,
    ]);
    expect(pf2eCreatureXp(3, 3)).toBe(40);
    expect(pf2eCreatureXp(7, 3)).toBe(160);
    expect(pf2eCreatureXp(1, 5)).toBe(10);
  });

  it('gives nothing outside the table', () => {
    expect(pf2eCreatureXp(8, 3)).toBeNull();
    expect(pf2eCreatureXp(-1, 4)).toBeNull();
    expect(pf2eCreatureXp(0, 5)).toBeNull();
  });
});

describe('the party level', () => {
  it('is the average rounded, and nothing without a party', () => {
    expect(pf2ePartyLevel([])).toBeNull();
    expect(pf2ePartyLevel([3, 3, 3, 3])).toBe(3);
    expect(pf2ePartyLevel([3, 4])).toBe(4);
    expect(pf2ePartyLevel([1, 1, 2])).toBe(1);
    expect(pf2ePartyLevel([20, 20])).toBe(20);
  });
});

describe('reading a fight', () => {
  it('names the lowest threat that holds the total', () => {
    const party = [3, 3, 3, 3];
    const read = (creatures: { level: number; count: number }[]) =>
      pf2eReadDifficulty(party, creatures, 'moderate');
    expect(read([]).band).toBe('none');
    expect(read([{ level: 3, count: 1 }]).band).toBe('trivial');
    expect(read([{ level: 3, count: 2 }]).band).toBe('moderate');
    expect(
      read([
        { level: 3, count: 1 },
        { level: 4, count: 1 },
      ]).total,
    ).toBe(100);
    expect(
      read([
        { level: 3, count: 1 },
        { level: 4, count: 1 },
      ]).band,
    ).toBe('severe');
    expect(read([{ level: 3, count: 4 }]).band).toBe('extreme');
    expect(read([{ level: 3, count: 5 }]).band).toBe('over');
    expect(read([{ level: 3, count: 1 }]).remaining).toBe(40);
    expect(read([{ level: 3, count: 3 }]).remaining).toBe(-40);
  });

  it('leaves out creatures too far from the party level and counts them', () => {
    const reading = pf2eReadDifficulty(
      [3, 3, 3, 3],
      [
        { level: 12, count: 2 },
        { level: 3, count: 1 },
      ],
      'low',
    );
    expect(reading.outOfRange).toBe(2);
    expect(reading.total).toBe(40);
    expect(reading.partyLevel).toBe(3);
    expect(reading.partySize).toBe(4);
  });

  it('measures nothing without a party', () => {
    const reading = pf2eReadDifficulty([], [{ level: 3, count: 1 }], 'moderate');
    expect(reading.band).toBe('none');
    expect(reading.total).toBe(0);
  });

  it('uses the budget of the party size', () => {
    expect(
      pf2eReadDifficulty([2, 2, 2, 2, 2], [{ level: 2, count: 2 }], 'moderate').budget.moderate,
    ).toBe(100);
  });
});

describe('conditions with a number', () => {
  it('start at 1 and step up and down', () => {
    expect(isValuedCondition('Frightened')).toBe(true);
    expect(isValuedCondition('prone')).toBe(false);
    expect(newCondition('Frightened')).toBe('Frightened 1');
    expect(newCondition('Prone')).toBe('Prone');
    expect(splitCondition('Frightened 2')).toEqual({ name: 'Frightened', value: 2 });
    expect(splitCondition('Off-guard')).toEqual({ name: 'Off-guard', value: null });
    expect(stepCondition('Frightened 1', 1)).toBe('Frightened 2');
    expect(stepCondition('Frightened 2', -1)).toBe('Frightened 1');
    expect(stepCondition('Frightened 1', -1)).toBeNull();
    expect(stepCondition('Frightened 9', 1)).toBe('Frightened 9');
    expect(stepCondition('Prone', 1)).toBe('Prone');
  });
});

describe('the encounter value', () => {
  it('keeps an old value as it was and takes a Pathfinder target beside the other', () => {
    const old = { creatures: [], party: [], target: 'high' };
    expect(encounterSchema.parse(old)).toEqual(old);
    const both = readEncounter({ ...old, pf2eTarget: 'severe' });
    expect(both?.target).toBe('high');
    expect(both?.pf2eTarget).toBe('severe');
    expect(readEncounter({ ...old, pf2eTarget: 'deadly' })).toBeNull();
  });
});
