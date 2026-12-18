import { describe, expect, it } from 'vitest';
import { parseDice, rollDice } from './dice';
import { licencesWithPacks, legalNotices, ORC_NOTICE, PF2E_ORC_WORK } from './book-legal';
import { buildFieldValuesSchema, describeFieldValue } from './fields';
import {
  blankPf2eStatBlock,
  checkOutcomeNote,
  criticalDamageExpression,
  degreeOfSuccess,
  hasTrait,
  isAgile,
  multipleAttackPenalty,
  naturalD20,
  pf2eStatBlockMarkdown,
  pf2eStatBlockSchema,
  pf2eStatBlockSections,
  pf2eStatBlockSummary,
  pf2eStatBlockText,
  readPf2eStatBlock,
  strikeAttacks,
  strikeRollWhat,
} from './pf2e-stat-block';
import { SRD_MONSTERS } from './srd-monsters';
import { anyStatBlockSchema, anyStatBlockSummary, readAnyStatBlock } from './stat-block-any';
import { readStatBlock, statBlockSchema } from './stat-block';

const goblin = () => ({
  system: 'pf2e',
  level: 1,
  rarity: 'common',
  size: 'Small',
  traits: ['Humanoid', 'Goblin'],
  perception: 5,
  senses: 'darkvision',
  languages: 'Common, Goblin',
  skills: [
    { name: 'Stealth', bonus: 7 },
    { name: 'Acrobatics', bonus: 7 },
  ],
  abilityMods: { str: 0, dex: 3, con: 1, int: 0, wis: 1, cha: 1 },
  items: 'dagger, leather armor',
  ac: 16,
  saves: { fortitude: 5, reflex: 7, will: 3 },
  hp: 18,
  speed: '25 feet',
  strikes: [
    {
      name: 'dagger',
      kind: 'melee',
      bonus: 7,
      traits: 'agile, finesse, thrown 10 feet',
      damage: [{ dice: '1d4+2', type: 'piercing' }],
    },
    {
      name: 'shortbow',
      kind: 'ranged',
      bonus: 7,
      traits: 'deadly d10',
      damage: [{ dice: '1d6', type: 'piercing' }],
    },
  ],
  abilities: [
    { name: 'Goblin Scuttle', cost: 'reaction', text: 'Steps when an ally moves adjacent.' },
  ],
  actions: [{ name: 'Sneak Attack', cost: 'one', traits: 'attack' }],
  spellcasting: [
    { name: 'Primal Innate Spells', dc: 17, attack: 9, text: 'Cantrips: prestidigitation' },
  ],
  source: 'Homebrew',
});

describe('the Pathfinder 2e stat block', () => {
  it('reads a full block and fills defaults', () => {
    const block = pf2eStatBlockSchema.parse(goblin());
    expect(block.hardness).toBe(0);
    expect(block.abilities[0]?.cost).toBe('reaction');
    expect(block.actions[0]).toMatchObject({ cost: 'one', text: '' });
    expect(readPf2eStatBlock(goblin())).not.toBeNull();
    expect(blankPf2eStatBlock().system).toBe('pf2e');
  });

  it('is strict: no other keys, no missing marker, no unrollable damage, no repeated skill', () => {
    expect(pf2eStatBlockSchema.safeParse({ ...goblin(), extra: 1 }).success).toBe(false);
    expect(pf2eStatBlockSchema.safeParse({ ...goblin(), system: 'dnd' }).success).toBe(false);
    const noMarker: Record<string, unknown> = goblin();
    delete noMarker.system;
    expect(pf2eStatBlockSchema.safeParse(noMarker).success).toBe(false);
    expect(readPf2eStatBlock(noMarker)).toBeNull();
    const badDamage = goblin();
    badDamage.strikes[0]!.damage = [{ dice: 'lots', type: '' }];
    expect(pf2eStatBlockSchema.safeParse(badDamage).success).toBe(false);
    const twice = goblin();
    twice.skills = [
      { name: 'Stealth', bonus: 1 },
      { name: 'stealth', bonus: 2 },
    ];
    expect(pf2eStatBlockSchema.safeParse(twice).success).toBe(false);
    expect(
      pf2eStatBlockSchema.safeParse({
        ...goblin(),
        abilityMods: { str: 20, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
      }).success,
    ).toBe(false);
    const cost = goblin();
    cost.actions = [{ name: 'X', cost: 'four' as never, traits: '', text: '' }] as never;
    expect(pf2eStatBlockSchema.safeParse(cost).success).toBe(false);
  });

  it('is told apart from a 5e one by the marker, and 5e values read exactly as before', () => {
    const fiveE = {
      size: 'Small',
      kind: 'Fey',
      ac: 15,
      hp: 10,
      abilities: { str: 8, dex: 15, con: 10, int: 10, wis: 8, cha: 8 },
      cr: '1/4',
    };
    expect(readAnyStatBlock(fiveE)?.system).toBe('dnd5e');
    expect(readAnyStatBlock(goblin())?.system).toBe('pf2e');
    // The 5e reader still refuses a Pathfinder value (the marker is an unknown key to it).
    expect(readStatBlock(goblin())).toBeNull();
    expect(readAnyStatBlock({ ...fiveE, system: 'pf2e' })).toBeNull();
    expect(readAnyStatBlock('goblin')).toBeNull();
    expect(readAnyStatBlock(null)).toBeNull();
    // Every SRD monster comes back the same through the either-game schema.
    for (const monster of SRD_MONSTERS) {
      const stored = JSON.parse(JSON.stringify(monster.statBlock));
      const viaAny = anyStatBlockSchema.parse(stored);
      expect(viaAny).toEqual(statBlockSchema.parse(stored));
      expect(readAnyStatBlock(stored)).toEqual({
        system: 'dnd5e',
        block: statBlockSchema.parse(stored),
      });
    }
  });

  it('checks a stat block field with the schema of the game it is for', () => {
    const schema = buildFieldValuesSchema([{ key: 'stat_block', label: 'S', type: 'statBlock' }]);
    expect(schema.safeParse({ stat_block: goblin() }).success).toBe(true);
    const bad = schema.safeParse({ stat_block: { ...goblin(), level: 99 } });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.error.issues[0]?.path).toEqual(['stat_block', 'level']);
    expect(schema.safeParse({ stat_block: 'a goblin' }).success).toBe(false);
    expect(schema.safeParse({ stat_block: { ...goblin(), ac: 'x' } }).success).toBe(false);
  });

  it('is described in words', () => {
    const block = pf2eStatBlockSchema.parse(goblin());
    expect(pf2eStatBlockSummary(block)).toBe('Level 1 Small, AC 16, HP 18, Perception +5');
    expect(describeFieldValue(goblin())).toBe('Level 1 Small, AC 16, HP 18, Perception +5');
    expect(anyStatBlockSummary(readAnyStatBlock(goblin())!)).toBe(pf2eStatBlockSummary(block));
    const sections = Object.fromEntries(pf2eStatBlockSections(block).map((s) => [s.label, s.text]));
    expect(sections.Creature).toBe('Level 1; Common, Small, Humanoid, Goblin');
    expect(sections.Perception).toBe('+5; darkvision');
    expect(sections.Skills).toBe('Stealth +7, Acrobatics +7');
    expect(sections.Abilities).toBe('Str +0, Dex +3, Con +1, Int +0, Wis +1, Cha +1');
    expect(sections.Saves).toBe('Fortitude +5, Reflex +7, Will +3');
    expect(sections['Armor Class']).toBe('16');
    const text = pf2eStatBlockText(block);
    expect(text).toContain(
      'Melee (1 action) dagger +7 (agile, finesse, thrown 10 feet), Damage 1d4+2 piercing',
    );
    expect(text).toContain('Goblin Scuttle (reaction). Steps when an ally moves adjacent.');
    expect(text).toContain('Sneak Attack (1 action) (attack)');
    expect(text).toContain('Primal Innate Spells (DC 17, attack +9). Cantrips: prestidigitation');
    expect(text.endsWith('Homebrew')).toBe(true);
    const md = pf2eStatBlockMarkdown(block);
    expect(md).toContain('- **Armor Class:** 16');
    expect(md).toContain('**Strikes**');
    expect(md).toContain('*Homebrew*');
  });
});

describe('the multiple attack penalty', () => {
  it('is 0, -5 and -10, or 0, -4 and -8 for an agile strike', () => {
    expect([1, 2, 3, 4].map((n) => multipleAttackPenalty(n, false))).toEqual([0, -5, -10, -10]);
    expect([1, 2, 3, 4].map((n) => multipleAttackPenalty(n, true))).toEqual([0, -4, -8, -8]);
  });

  it('puts it on each attack of a strike and names the roll', () => {
    const [dagger, bow] = pf2eStatBlockSchema.parse(goblin()).strikes;
    expect(isAgile(dagger!)).toBe(true);
    expect(isAgile(bow!)).toBe(false);
    expect(strikeAttacks(dagger!).map((a) => a.bonus)).toEqual([7, 3, -1]);
    expect(strikeAttacks(bow!).map((a) => a.bonus)).toEqual([7, 2, -3]);
    const second = strikeAttacks(bow!)[1]!;
    expect(strikeRollWhat('shortbow', second)).toBe('shortbow strike, 2nd attack (-5)');
    expect(strikeRollWhat('shortbow', strikeAttacks(bow!)[0]!)).toBe('shortbow strike, 1st attack');
  });

  it('finds a trait among the words, not inside another word', () => {
    expect(hasTrait('Agile, finesse', 'agile')).toBe(true);
    expect(hasTrait('nonagile', 'agile')).toBe(false);
    expect(hasTrait('', 'agile')).toBe(false);
  });
});

describe('critical damage', () => {
  it('doubles the dice and the flat part', () => {
    expect(criticalDamageExpression('1d8+4')).toBe('2d8+8');
    expect(criticalDamageExpression('2d6')).toBe('4d6');
    expect(criticalDamageExpression('1d6+1d4-1')).toBe('2d6+2d4-2');
    expect(criticalDamageExpression('4d6kh3')).toBeNull();
    expect(criticalDamageExpression('1d6!')).toBeNull();
    expect(criticalDamageExpression('nope')).toBeNull();
    expect(parseDice(criticalDamageExpression('1d8+4')!).ok).toBe(true);
  });
});

describe('degrees of success', () => {
  it('goes by 10 over and 10 under the DC', () => {
    const at = (total: number) => degreeOfSuccess(10, total, 20);
    expect(at(30)).toBe('critical_success');
    expect(at(29)).toBe('success');
    expect(at(20)).toBe('success');
    expect(at(19)).toBe('failure');
    expect(at(11)).toBe('failure');
    expect(at(10)).toBe('critical_failure');
  });

  it('moves a step for a natural 20 or 1, never past the ends', () => {
    expect(degreeOfSuccess(20, 15, 20)).toBe('success');
    expect(degreeOfSuccess(20, 5, 20)).toBe('failure');
    expect(degreeOfSuccess(20, 25, 20)).toBe('critical_success');
    expect(degreeOfSuccess(20, 40, 20)).toBe('critical_success');
    expect(degreeOfSuccess(1, 25, 20)).toBe('failure');
    expect(degreeOfSuccess(1, 35, 20)).toBe('success');
    expect(degreeOfSuccess(1, 5, 20)).toBe('critical_failure');
  });

  it('reads a logged d20 roll', () => {
    const roll = (face: number, bonus: number) => {
      const rolled = rollDice(`1d20+${bonus}`, () => face - 1);
      if (!rolled.ok) throw new Error(rolled.error);
      return rolled.result;
    };
    const hit = roll(14, 7);
    expect(naturalD20(hit)).toBe(14);
    expect(checkOutcomeNote(hit, 20)).toBe('Success');
    expect(checkOutcomeNote(hit, null)).toBe('');
    expect(checkOutcomeNote(roll(20, 7), null)).toBe('natural 20');
    expect(checkOutcomeNote(roll(20, 7), 30)).toBe('Success, natural 20');
    expect(checkOutcomeNote(roll(1, 7), 10)).toBe('Critical failure, natural 1');
    // Damage is not a check.
    const rolledDamage = rollDice('2d6+3', () => 2);
    if (!rolledDamage.ok) throw new Error(rolledDamage.error);
    const damage = rolledDamage.result;
    expect(naturalD20(damage)).toBeNull();
    expect(checkOutcomeNote(damage, 10)).toBe('');
  });
});

describe('the Legal page of a Pathfinder 2e world', () => {
  const none = {
    srd52: false,
    srd51: false,
    orc: false,
    orcWorks: [],
    orcReserved: '',
    ccWorks: [],
    copyrightLine: '',
  };
  it('always carries the ORC Notice and the credit, once', () => {
    const once = licencesWithPacks(none, { usesSrd: false, system: 'pf2e_remaster' });
    expect(once.orc).toBe(true);
    expect(once.orcWorks).toEqual([PF2E_ORC_WORK]);
    const twice = licencesWithPacks(once, { usesSrd: false, system: 'pf2e_remaster' });
    expect(twice.orcWorks).toHaveLength(1);
    const text = legalNotices(once)
      .map((n) => n.text)
      .join('\n');
    expect(text).toContain(ORC_NOTICE);
    expect(text).toContain('Paizo Inc.');
    expect(text.toLowerCase()).not.toContain('official');
  });

  it('leaves other worlds alone and keeps the SRD rule', () => {
    expect(licencesWithPacks(none, { usesSrd: false, system: 'dnd5e_2024' })).toEqual(none);
    expect(licencesWithPacks(none, { usesSrd: false, system: 'none' })).toEqual(none);
    expect(licencesWithPacks(none, { usesSrd: true, system: 'dnd5e_2024' }).srd52).toBe(true);
    const both = licencesWithPacks(none, { usesSrd: true, system: 'pf2e_remaster' });
    expect(both.srd52 && both.orc).toBe(true);
  });
});
