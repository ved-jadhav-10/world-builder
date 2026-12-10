import { describe, expect, it } from 'vitest';
import {
  abilityModifier,
  attackExpression,
  averageOfDice,
  blankStatBlock,
  CHALLENGE_RATINGS,
  initiativeBonus,
  passivePerception,
  proficiencyForCr,
  readStatBlock,
  rollHitPoints,
  rollSegments,
  saveBonus,
  skillBonus,
  statBlockMarkdown,
  statBlockProficiency,
  statBlockRollLabel,
  statBlockSchema,
  statBlockSections,
  statBlockSummary,
  statBlockText,
  statBlockXp,
  xpForCr,
  type StatBlockInput,
} from './stat-block';

const SCIMITAR =
  'Melee Attack Roll: +4, reach 5 ft. Hit: 5 (1d6 + 2) Slashing damage, plus 2 (1d4) Slashing damage if the attack roll had Advantage.';

const goblin: StatBlockInput = {
  size: 'Small',
  kind: 'Fey (Goblinoid)',
  alignment: 'Chaotic Neutral',
  ac: 15,
  acNote: 'leather armor, shield',
  hp: 10,
  hpFormula: '3d6',
  speed: '30 ft.',
  abilities: { str: 8, dex: 15, con: 10, int: 10, wis: 8, cha: 8 },
  skills: [{ skill: 'stealth', expertise: true }],
  senses: 'Darkvision 60 ft.',
  languages: 'Common, Goblin',
  cr: '1/4',
  actions: [
    {
      name: 'Scimitar',
      text: SCIMITAR,
    },
  ],
  bonusActions: [{ name: 'Nimble Escape', text: 'The goblin takes the Disengage or Hide action.' }],
};

describe('the Challenge Rating tables (SRD 5.2.1, Monsters)', () => {
  it('has the XP the SRD prints for every rating', () => {
    // "Experience Points by Challenge Rating", read off the PDF.
    const printed: Record<string, number> = {
      '0': 0,
      '1/8': 25,
      '1/4': 50,
      '1/2': 100,
      '1': 200,
      '2': 450,
      '3': 700,
      '4': 1100,
      '5': 1800,
      '6': 2300,
      '7': 2900,
      '8': 3900,
      '9': 5000,
      '10': 5900,
      '11': 7200,
      '12': 8400,
      '13': 10000,
      '14': 11500,
      '15': 13000,
      '16': 15000,
      '17': 18000,
      '18': 20000,
      '19': 22000,
      '20': 25000,
      '21': 33000,
      '22': 41000,
      '23': 50000,
      '24': 62000,
      '25': 75000,
      '26': 90000,
      '27': 105000,
      '28': 120000,
      '29': 135000,
      '30': 155000,
    };
    expect(CHALLENGE_RATINGS).toHaveLength(Object.keys(printed).length);
    for (const cr of CHALLENGE_RATINGS) expect(xpForCr(cr), cr).toBe(printed[cr]);
  });

  it('has the proficiency bonus the SRD prints for every rating', () => {
    // "Proficiency Bonus by Challenge Rating": 0-4 +2, 5-8 +3, 9-12 +4, 13-16 +5, 17-20 +6, 21-24 +7, 25-28 +8, 29-30 +9.
    const bands: [number, number, number][] = [
      [0, 4, 2],
      [5, 8, 3],
      [9, 12, 4],
      [13, 16, 5],
      [17, 20, 6],
      [21, 24, 7],
      [25, 28, 8],
      [29, 30, 9],
    ];
    for (const [from, to, pb] of bands) {
      for (let cr = from; cr <= to; cr++)
        expect(proficiencyForCr(String(cr) as '1'), `${cr}`).toBe(pb);
    }
    expect(proficiencyForCr('1/8')).toBe(2);
    expect(proficiencyForCr('1/2')).toBe(2);
  });
});

describe('ability modifiers', () => {
  it('round down from the score', () => {
    expect(abilityModifier(1)).toBe(-5);
    expect(abilityModifier(8)).toBe(-1);
    expect(abilityModifier(9)).toBe(-1);
    expect(abilityModifier(10)).toBe(0);
    expect(abilityModifier(11)).toBe(0);
    expect(abilityModifier(15)).toBe(2);
    expect(abilityModifier(20)).toBe(5);
    expect(abilityModifier(30)).toBe(10);
  });
});

describe('the stat block schema', () => {
  it('fills in the defaults', () => {
    const block = statBlockSchema.parse(goblin);
    expect(block.saves).toEqual([]);
    expect(block.traits).toEqual([]);
    expect(block.initiative).toBeNull();
    expect(block.proficiencyBonus).toBeNull();
    expect(block.source).toBe('');
  });

  it('refuses things that are not a stat block', () => {
    expect(statBlockSchema.safeParse({ ...goblin, kind: '' }).success).toBe(false);
    expect(statBlockSchema.safeParse({ ...goblin, cr: '31' }).success).toBe(false);
    expect(
      statBlockSchema.safeParse({ ...goblin, abilities: { ...goblin.abilities, str: 31 } }).success,
    ).toBe(false);
    expect(statBlockSchema.safeParse({ ...goblin, ac: -1 }).success).toBe(false);
    expect(statBlockSchema.safeParse({ ...goblin, hpFormula: 'lots' }).success).toBe(false);
    expect(statBlockSchema.safeParse({ ...goblin, extra: true }).success).toBe(false);
    expect(
      statBlockSchema.safeParse({ ...goblin, actions: [{ name: '', text: 'x' }] }).success,
    ).toBe(false);
  });

  it('lists each save and skill once', () => {
    const twice = statBlockSchema.safeParse({
      ...goblin,
      saves: [{ ability: 'dex' }, { ability: 'dex' }],
    });
    expect(twice.success).toBe(false);
    const skills = statBlockSchema.safeParse({
      ...goblin,
      skills: [{ skill: 'stealth' }, { skill: 'stealth' }],
    });
    expect(skills.success).toBe(false);
    expect(statBlockSchema.safeParse({ ...goblin, skills: [{ skill: 'flying' }] }).success).toBe(
      false,
    );
  });

  it('makes a blank one that is valid', () => {
    expect(statBlockSchema.safeParse(blankStatBlock()).success).toBe(true);
  });

  it('reads a stored value without throwing', () => {
    expect(readStatBlock(goblin)?.ac).toBe(15);
    expect(readStatBlock({ ac: 'x' })).toBeNull();
    expect(readStatBlock('goblin')).toBeNull();
    expect(readStatBlock(null)).toBeNull();
    expect(readStatBlock([goblin])).toBeNull();
  });
});

describe('worked-out numbers', () => {
  const block = statBlockSchema.parse(goblin);

  it('takes the proficiency bonus from the CR unless it is overridden', () => {
    expect(statBlockProficiency(block)).toBe(2);
    expect(statBlockProficiency({ ...block, cr: '17' })).toBe(6);
    expect(statBlockProficiency({ ...block, cr: '17', proficiencyBonus: 4 })).toBe(4);
  });

  it('adds proficiency to saves it is proficient in, or uses the override', () => {
    const saves = statBlockSchema.parse({
      ...goblin,
      saves: [{ ability: 'dex' }, { ability: 'wis', bonus: 9 }],
    });
    expect(saveBonus(saves, 'str')).toBe(-1);
    expect(saveBonus(saves, 'dex')).toBe(2 + 2);
    expect(saveBonus(saves, 'wis')).toBe(9);
  });

  it('doubles proficiency for expertise and honours an override', () => {
    // The SRD goblin warrior has Stealth +6: Dex +2, expertise doubles the +2 bonus.
    expect(skillBonus(block, 'stealth')).toBe(6);
    expect(skillBonus(block, 'acrobatics')).toBe(2);
    expect(skillBonus(block, 'athletics')).toBe(-1);
    const plain = statBlockSchema.parse({ ...goblin, skills: [{ skill: 'stealth' }] });
    expect(skillBonus(plain, 'stealth')).toBe(4);
    const set = statBlockSchema.parse({ ...goblin, skills: [{ skill: 'stealth', bonus: 11 }] });
    expect(skillBonus(set, 'stealth')).toBe(11);
  });

  it('works out passive Perception, initiative and XP', () => {
    // Wisdom 8 is -1: passive Perception 9, as the SRD goblin prints.
    expect(passivePerception(block)).toBe(9);
    expect(initiativeBonus(block)).toBe(2);
    expect(initiativeBonus({ ...block, initiative: 4 })).toBe(4);
    expect(statBlockXp(block)).toBe(50);
    expect(statBlockXp({ ...block, cr: '0', xpOverride: 10 })).toBe(10);
  });

  it('averages hit dice rounding down, and rolls them', () => {
    expect(averageOfDice('3d6')).toBe(10);
    expect(averageOfDice('8d8 + 24')).toBe(60);
    expect(averageOfDice('2d8 + 2')).toBe(11);
    expect(averageOfDice('3d6 - 3')).toBe(7);
    expect(averageOfDice('nope')).toBeNull();
    expect(rollHitPoints('2d6 + 3', () => 0)).toBe(5);
    expect(rollHitPoints('2d6 + 3', (max) => max - 1)).toBe(15);
    expect(rollHitPoints('', () => 0)).toBeNull();
    // Never less than 1.
    expect(rollHitPoints('1d4 - 5', () => 0)).toBe(1);
  });
});

describe('dice in an action', () => {
  const kinds = (text: string) =>
    rollSegments(text)
      .filter((s) => s.kind !== 'text')
      .map((s) =>
        s.kind === 'attack'
          ? `attack ${s.bonus}`
          : s.kind === 'damage'
            ? `dice ${s.expression}`
            : '',
      );

  it('finds the attack bonus and every damage roll', () => {
    expect(kinds(SCIMITAR)).toEqual(['attack 4', 'dice 1d6+2', 'dice 1d4']);
  });

  it('reads the older "to hit" wording and a negative bonus', () => {
    expect(kinds('+5 to hit, reach 5 ft. Hit: 7 (2d6) piercing')).toEqual(['attack 5', 'dice 2d6']);
    expect(kinds('Ranged Attack Roll: −1, range 30 ft.')).toEqual(['attack -1']);
  });

  it('reads dice across a line wrap and with a minus', () => {
    expect(kinds('Hit: 5 (1d6\n+ 2) damage')).toEqual(['dice 1d6+2']);
    expect(kinds('takes 7 (2d6 − 1) fire damage')).toEqual(['dice 2d6-1']);
  });

  it('leaves everything else as plain words', () => {
    expect(rollSegments('The goblin takes the Disengage or Hide action.')).toEqual([
      { kind: 'text', text: 'The goblin takes the Disengage or Hide action.' },
    ]);
    // A DC and a distance are not rolls; a bare +4 with no "to hit" or "Attack Roll" is not either.
    expect(kinds('Dexterity Saving Throw: DC 13, within 60 feet, +4 bonus')).toEqual([]);
    expect(rollSegments('')).toEqual([]);
  });

  it('puts the pieces back together as the original text', () => {
    const text = SCIMITAR;
    expect(
      rollSegments(text)
        .map((s) => s.text)
        .join(''),
    ).toBe(text);
  });

  it('writes an attack as a d20 roll', () => {
    expect(attackExpression(4)).toBe('1d20+4');
    expect(attackExpression(-1)).toBe('1d20-1');
    expect(attackExpression(0)).toBe('1d20');
  });
});

describe('stat block in words', () => {
  const block = statBlockSchema.parse(goblin);

  it('gives a one-line summary', () => {
    expect(statBlockSummary(block)).toBe('Small Fey (Goblinoid), AC 15, HP 10 (3d6), CR 1/4');
  });

  it('lists the standing lines the way a stat block reads', () => {
    const lines = Object.fromEntries(statBlockSections(block).map((s) => [s.label, s.text]));
    expect(lines.Type).toBe('Small Fey (Goblinoid), Chaotic Neutral');
    expect(lines['Armor Class']).toBe('15 (leather armor, shield)');
    expect(lines.Initiative).toBe('+2 (12)');
    expect(lines['Hit Points']).toBe('10 (3d6)');
    expect(lines.Skills).toBe('Stealth +6');
    expect(lines.Senses).toBe('Darkvision 60 ft.; Passive Perception 9');
    expect(lines.Challenge).toBe('1/4 (XP 50; PB +2)');
    expect(lines.Abilities).toContain('Dex 15 (+2, save +2)');
  });

  it('writes plain text and Markdown with the actions', () => {
    const text = statBlockText(block);
    expect(text).toContain('Armor Class: 15 (leather armor, shield)');
    expect(text).toContain('Actions\nScimitar. Melee Attack Roll: +4');
    expect(text).toContain('Bonus Actions\nNimble Escape. The goblin takes');
    const md = statBlockMarkdown({ ...block, source: 'SRD 5.2.1' });
    expect(md).toContain('- **Armor Class:** 15 (leather armor, shield)');
    expect(md).toContain('**Actions**');
    expect(md).toContain('- Scimitar. Melee Attack Roll: +4');
    expect(md.endsWith('*SRD 5.2.1*')).toBe(true);
  });
});

describe('statBlockRollLabel', () => {
  it('names the creature and what was rolled', () => {
    expect(statBlockRollLabel('Goblin Warrior', 'Scimitar attack')).toBe(
      'Goblin Warrior: Scimitar attack',
    );
    expect(statBlockRollLabel('  Goblin Warrior ', 'Dex save')).toBe('Goblin Warrior: Dex save');
    expect(statBlockRollLabel(undefined, 'Stealth check')).toBe('Stealth check');
    expect(statBlockRollLabel('', 'Hit dice')).toBe('Hit dice');
  });

  it('is cut to what the roll log accepts', () => {
    const label = statBlockRollLabel('A'.repeat(200), 'Hit dice');
    expect(label.length).toBe(80);
    expect(label.endsWith('…')).toBe(true);
  });
});
