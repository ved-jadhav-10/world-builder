import { describe, expect, it } from 'vitest';
import { blankStatBlock, readEncounter } from '@atlas/shared';
import {
  changeFeature,
  cycleSkill,
  emptyFeature,
  mergeCombatants,
  parseRunState,
  partyLevels,
  readEncounterValue,
  resolveCreatures,
  setCreatureCount,
  toggleSave,
  toInteger,
} from './stat-block-ui';

const id1 = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';
const id2 = '4f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';

describe('stat block editing', () => {
  it('toggles a saving throw proficiency', () => {
    const on = toggleSave(blankStatBlock(), 'dex');
    expect(on.saves).toEqual([{ ability: 'dex', bonus: null }]);
    expect(toggleSave(on, 'dex').saves).toEqual([]);
  });

  it('steps a skill through proficient, expertise and none', () => {
    const one = cycleSkill(blankStatBlock(), 'stealth');
    expect(one.skills).toEqual([{ skill: 'stealth', expertise: false, bonus: null }]);
    const two = cycleSkill(one, 'stealth');
    expect(two.skills[0]?.expertise).toBe(true);
    expect(cycleSkill(two, 'stealth').skills).toEqual([]);
  });

  it('changes and removes features', () => {
    let block = blankStatBlock();
    block = { ...block, actions: [{ name: 'Bite', text: '' }, emptyFeature()] };
    block = changeFeature(block, 'actions', 1, { name: 'Claw', text: 'x' });
    expect(block.actions.map((a) => a.name)).toEqual(['Bite', 'Claw']);
    block = changeFeature(block, 'actions', 0, null);
    expect(block.actions.map((a) => a.name)).toEqual(['Claw']);
  });

  it('reads whole numbers from text', () => {
    expect(toInteger('12')).toBe(12);
    expect(toInteger(' -3 ')).toBe(-3);
    expect(toInteger('+4')).toBe(4);
    expect(toInteger('')).toBeNull();
    expect(toInteger('1.5')).toBeNull();
    expect(toInteger('abc')).toBeNull();
  });
});

describe('encounter helpers', () => {
  const empty = readEncounterValue(undefined);

  it('adds, changes and removes creatures by count', () => {
    const one = setCreatureCount(empty, id1, 2);
    expect(one.creatures).toEqual([{ entityId: id1, count: 2 }]);
    const two = setCreatureCount(setCreatureCount(one, id2, 1), id1, 5);
    expect(two.creatures).toEqual([
      { entityId: id1, count: 5 },
      { entityId: id2, count: 1 },
    ]);
    expect(setCreatureCount(two, id1, 0).creatures).toEqual([{ entityId: id2, count: 1 }]);
    expect(setCreatureCount(empty, id1, 500).creatures[0]?.count).toBe(99);
    expect(setCreatureCount(empty, id1, -1).creatures).toEqual([]);
    expect(readEncounter(two)).not.toBeNull();
  });

  it('matches creatures to the roster and counts the ones gone missing', () => {
    const value = setCreatureCount(setCreatureCount(empty, id1, 2), id2, 1);
    const roster = [
      {
        id: id1,
        name: 'Goblin',
        cr: '1/4',
        xp: 50,
        ac: 15,
        hp: 10,
        hpFormula: '3d6',
        initiativeBonus: 2,
      },
    ];
    const { found, missing } = resolveCreatures(value, roster);
    expect(found).toEqual([{ ...roster[0], count: 2 }]);
    expect(missing).toBe(1);
  });

  it('reads levels from the party, and never throws on a bad value', () => {
    expect(
      partyLevels([
        { level: 3, name: '' },
        { level: 5, name: 'Mira' },
      ]),
    ).toEqual([3, 5]);
    expect(readEncounterValue('junk')).toEqual({ creatures: [], party: [], target: 'moderate' });
  });
});

describe('a saved run', () => {
  const state = {
    combatants: [
      {
        id: 'a',
        name: 'Goblin 1',
        initiative: 12,
        hp: 10,
        maxHp: 10,
        conditions: [],
        entityId: null,
      },
      {
        id: 'b',
        name: 'Mira',
        initiative: null,
        hp: null,
        maxHp: null,
        conditions: ['Prone'],
        entityId: null,
      },
    ],
    round: 2,
    turn: 1,
  };

  it('reads back what was saved', () => {
    expect(parseRunState(JSON.stringify(state))).toEqual(state);
  });

  it('gives null for nothing, junk or the wrong shape, and keeps the turn inside the list', () => {
    expect(parseRunState(null)).toBeNull();
    expect(parseRunState('{')).toBeNull();
    expect(parseRunState('{"round":1}')).toBeNull();
    expect(parseRunState(JSON.stringify({ ...state, turn: 9 }))?.turn).toBe(1);
  });

  it('adds combatants to a GM screen list within its limit and keeps ids unique', () => {
    const existing = { ...state, combatants: [state.combatants[0]!], turn: 0 };
    const { state: merged, dropped } = mergeCombatants(existing, state.combatants, 40);
    expect(merged.combatants.map((c) => c.id)).toEqual(['a', 'a-2', 'b']);
    expect(dropped).toBe(0);
    const tight = mergeCombatants(existing, state.combatants, 2);
    expect(tight.state.combatants).toHaveLength(2);
    expect(tight.dropped).toBe(1);
  });
});
